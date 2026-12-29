// The shells that a map fires at itself: when and where they land, what they do, and who gets to know.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Difficulty, MatchConfig, Salvo, Side, Sim, SimEvent, VehicleState } from '../src/contract';
import { duelOf, isCopyOf, PROTOCOL, readMessage, type MatchSetup } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot } from '../src/sim';
import type { Barrage } from '../src/sim/barrage';
import { distanceToHull } from '../src/sim/hit';
import { mulberry32 } from '../src/sim/rng';
import { Tactician, type Drive } from '../src/sim/tactics';
import { generateMap, startsConnected, type Starts } from '../src/sim/terrain';
import { drive } from '../src/sim/vehicle';
import { aimAt, IDLE, ofType, runUntil } from './helpers';
import { oldForest } from './oldfield';
import { cellOf, guns, HOUSE, POND, RANGE, range, TREE, wallIn } from './range';
import { copyOf } from './tamper';

const STILL = { player: IDLE, computer: IDLE };
const AWAY = Math.PI; // off the map, at nothing

afterEach(() => void vi.restoreAllMocks());

const duelWith = (barrages: Barrage[], more: Partial<MatchConfig> = {}): Duel => {
  range(barrages);
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' }, ...more,
  });
};

/** Plays on, both sides shooting at nothing, until this turn has begun or the match is over. */
function until(duel: Duel, turn: number, each: () => void = () => {}): SimEvent[] {
  const { state } = duel;
  const events: SimEvent[] = [];
  for (let i = 0; state.turnNumber < turn && state.phase !== 'over'; i++) {
    if (i > 60_000) throw new Error('no such turn');
    if (state.phase === 'move') {
      duel.endMove(state.turn);
      duel.setAim(state.turn, AWAY, 0.3);
      duel.fire(state.turn);
    }
    events.push(...duel.step(1 / 60, STILL));
    each();
  }
  return events;
}

const middle = (cell: number) => ({ x: (cell % MAP_W) + 0.5, y: 3, z: Math.floor(cell / MAP_W) + 0.5 });
const put = (v: VehicleState, cell: number) => {
  const { x, z } = middle(cell);
  Object.assign(v, { x, z });
};

describe('when and where a salvo lands', () => {
  const area = { rect: [20, 27, 5, 12] } as const;

  it('it is announced as a turn begins and lands two turns later, every so many rounds', () => {
    const duel = duelWith([guns([], { area, shells: 3, rounds: [3, 3] })]);
    const log: [turn: number, what: string][] = [];
    const { state } = duel;
    const all: SimEvent[] = [];
    for (let turn = 1; turn <= 14; turn++) {
      const events = turn === 1 ? duel.step(0, STILL) : until(duel, turn);
      all.push(...events);
      for (const e of events) if (e.type.startsWith('salvo')) log.push([state.turnNumber, e.type]);
      expect(state.salvos.length, `turn ${turn}`).toBe([5, 6, 11, 12].includes(turn) ? 1 : 0);
    }
    expect(log).toEqual([[5, 'salvoAnnounced'], [7, 'salvoLanded'], [11, 'salvoAnnounced'], [13, 'salvoLanded']]);
    const [first] = ofType(all, 'salvoAnnounced');
    expect(first).toMatchObject({ barrage: 'guns', turns: 2 });
    expect(new Set(first.cells).size).toBe(3);
    for (const cell of first.cells) {
      const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
      expect(x >= 20 && x <= 27 && z >= 5 && z <= 12).toBe(true);
    }
    expect(ofType(all, 'salvoLanded')[0].cells).toEqual(first.cells);
    expect(ofType(all, 'impact').filter((e) => e.barrage).slice(0, 3).map((e) => cellOf(Math.floor(e.pos.x), Math.floor(e.pos.z)))).toEqual(first.cells);
  });

  it('the rounds between two are drawn from the least to the most', () => {
    const gaps = new Set<number>();
    for (let seed = 1; seed <= 6; seed++) {
      const duel = duelWith([guns([cellOf(24, 30)], { rounds: [2, 4] })], { seed });
      let last = 1;
      until(duel, 28, () => {
        const [salvo] = duel.state.salvos;
        if (!salvo || salvo.lands === last) return;
        gaps.add(salvo.lands - last);
        last = salvo.lands;
      });
    }
    expect([...gaps].sort()).toEqual([4, 6, 8]);
  });

  it('never within 5 blocks of a start in the first two rounds, but later', () => {
    const near = (cell: number) => [10, 54].some((x) => Math.hypot(middle(cell).x - x, middle(cell).z - 20) <= 5);
    let later = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const duel = duelWith([
        guns([], { area: { rect: [4, 15, 14, 25] }, shells: 5 }), guns([], { id: 'more', area: { rect: [48, 59, 14, 25] }, shells: 5 }),
      ], { seed });
      expect(duel.state.salvos.map(({ lands }) => lands)).toEqual([3, 3]);
      expect(duel.state.salvos.flatMap(({ cells }) => cells).filter(near), `seed ${seed}`).toEqual([]);
      until(duel, 3);
      expect(duel.state.salvos.map(({ lands }) => lands)).toEqual([5, 5]);
      later += duel.state.salvos.flatMap(({ cells }) => cells).filter(near).length;
    }
    expect(later).toBeGreaterThan(40);
  });

  it('there is none while its whole area is too near', () => {
    const duel = duelWith([guns([cellOf(10, 20)])]);
    expect(duel.state.salvos).toEqual([]);
    until(duel, 3);
    expect(duel.state.salvos.map(({ lands }) => lands)).toEqual([5]);
  });

  it('it hangs on the seed alone, and uses no roll on a map without one', () => {
    const play = (seed: number) => {
      const duel = duelWith([guns([], { area, shells: 2 }), guns([], { id: 'more', area, shells: 1, rounds: [1, 3] })], { seed });
      const events = until(duel, 8);
      return { hash: duel.hash(), landed: ofType(events, 'salvoLanded') };
    };
    expect(play(5)).toEqual(play(5));
    expect(play(5).landed[0].cells).not.toEqual(play(6).landed[0].cells);
    const [silent, none] = [duelWith([guns([1], { modes: { hell: 'marked' } })]), duelWith([])];
    expect(silent.save().rng).toBe(none.save().rng);
  });
});

describe('what the shells do', () => {
  /** A salvo at these cells has landed, with the vehicles where `set` has put them. */
  function landed(cells: number[], set: (duel: Duel) => void = () => {}) {
    const duel = duelWith([guns(cells)]);
    set(duel);
    const events = until(duel, 3);
    return { duel, events, terrain: duel.state.terrain, damage: ofType(events, 'damage') };
  }

  it('they dig a small crater, and none in water', () => {
    const { terrain, events } = landed([cellOf(24, 30), POND]);
    expect([24, 25, 26, 27].map((x) => terrain.crater[cellOf(x, 30)])).toEqual([1, 1, 1, 0]);
    expect([terrain.height[cellOf(24, 30)], terrain.kind[cellOf(24, 30)]]).toEqual([2, Block.Scorched]);
    expect([38, 40, 42].map((x) => terrain.crater[cellOf(x, 30)])).toEqual([0, 0, 0]);
    expect(ofType(events, 'impact').filter((e) => e.barrage === 'guns')).toMatchObject([
      { shell: 'shell', on: 'ground', radius: 2, pos: { x: 40.5, y: 2, z: 30.5 } }, { pos: { x: 24.5, y: 3, z: 30.5 } },
    ].reverse());
  });

  it('they fell the trees and break the swords in reach', () => {
    const [sword, far] = [cellOf(26, 12), cellOf(30, 12)]; // the first one is beside the crater, but in the blast
    const { terrain, events, duel } = landed([TREE + MAP_W], ({ state }) => {
      state.obstacles = [sword, far].map((cell) => ({ kind: 'sword', cell }));
    });
    expect([terrain.height[TREE] < 8, terrain.kind[TREE] === Block.Leaf]).toEqual([true, false]);
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell: sword, cause: 'blast' }]);
    expect(duel.state.obstacles).toEqual([{ kind: 'sword', cell: far }]);
  });

  it('a building loses one point to a whole salvo: it cracks, is bitten, and falls', () => {
    const { x0, z0 } = HOUSE;
    const duel = duelWith([guns([cellOf(x0, z0), cellOf(x0 + 3, z0), cellOf(x0 + 1, z0 + 4)])]);
    const told = [3, 5, 7].map((turn) => {
      const events = until(duel, turn);
      const { lost, lostBefore } = duel.save();
      expect(lostBefore).toEqual(lost); // it is not the throw of the turn that took it
      return [lost[0], ...(['buildingHit', 'buildingBitten', 'collapse'] as const).map((type) => ofType(events, type).length)];
    });
    expect(told).toEqual([[1, 1, 0, 0], [2, 0, 1, 0], [3, 0, 0, 1]]);
  });

  it('one that comes down in water takes none, however near the building', () => {
    const beside = cellOf(HOUSE.x0 - 1, HOUSE.z0);
    const lost = [Block.Wood, Block.Water].map((kind) => landed([beside], ({ state }) => void (state.terrain.kind[beside] = kind)).duel.save().lost);
    expect(lost).toEqual([[1], [0]]);
  });

  it('two salvos of one turn take two points', () => {
    const duel = duelWith([guns([cellOf(HOUSE.x0, HOUSE.z0)]), guns([cellOf(HOUSE.x0 + 3, HOUSE.z0)], { id: 'more' })]);
    until(duel, 3);
    expect(duel.save().lost).toEqual([2]);
  });

  it('a vehicle takes the blast of a Shell from each in reach, of either side, and nothing beyond', () => {
    const at = cellOf(24, 30);
    const { damage, duel } = landed([at, at + 1, cellOf(40, 5)], ({ state }) => {
      put(state.player, at);
      put(state.computer, cellOf(40, 10)); // 5 blocks off, with a hull of less than 3
    });
    expect(damage.map(({ side, amount, cause, part }) => [side, amount, cause, part])).toEqual([
      ['player', 500, 'salvo', null], ['player', 500, 'salvo', null],
    ]);
    expect(duel.state.player.y).toBe(2); // it stands in the crater
    expect(duel.state.quietTurns).toBe(0);
  });
});

describe('a salvo that destroys', () => {
  const [HERE, THERE] = [cellOf(24, 30), cellOf(44, 6)];
  function end(hp: Record<Side, number>, change: (duel: Duel) => void = () => {}, more: Partial<MatchConfig> = {}) {
    const duel = duelWith([guns([HERE, THERE])], more);
    const { player, computer } = duel.state;
    put(player, HERE);
    put(computer, THERE);
    Object.assign(player, { hp: hp.player });
    Object.assign(computer, { hp: hp.computer });
    change(duel);
    const events = until(duel, 4);
    return { events, state: duel.state };
  }

  it.each<[string, Record<Side, number>, Side | null]>([
    ['the player: the computer wins', { player: 500, computer: 3000 }, 'computer'],
    ['the computer: the player wins', { player: 3000, computer: 500 }, 'player'],
    ['both: lots are drawn', { player: 500, computer: 400 }, null],
  ])('ends the match as the turn begins, %s', (_name, hp, winner) => {
    const { state, events } = end(hp);
    expect([state.phase, state.winner, state.turnNumber, state.turn]).toEqual(['over', winner ?? state.winner, 3, 'player']);
    expect(ofType(events, 'damage').map(({ side }) => side).sort()).toEqual(['computer', 'player']); // all of it is applied first
    expect(ofType(events, 'over')).toEqual([{ type: 'over', winner: state.winner, ...(!winner && { lots: true }) }]);
    expect(events.at(-1)!.type).toBe('over');
    expect(state.salvos).toEqual([]); // the next one is not drawn
  });

  it('is one step with the fires of that turn', () => {
    const { state, events } = end({ player: 400, computer: 500 }, ({ state: { player } }) => Object.assign(player, { burnStacks: 1, burnTurnsLeft: 4 }));
    // 200 at turn 2 and 200 at turn 3; the shell adds nothing to what is gone.
    expect(ofType(events, 'damage').map(({ side, cause, hpAfter }) => [side, cause, hpAfter])).toEqual([
      ['player', 'burn', 200], ['player', 'burn', 0], ['computer', 'salvo', 0],
    ]);
    expect(state.winner).toBe('player');
  });

  it('splits a Kamikaze Tank, which goes on', () => {
    const { state } = end({ player: 500, computer: 3000 }, () => {}, { playerVehicle: 'runner' });
    expect([state.player.id, state.winner, state.turnNumber]).toEqual(['runnerBike', null, 4]);
  });

  it('comes too late for sudden death, which is decided as the turn before ends', () => {
    const { state, events } = end({ player: 500, computer: 500 }, (duel) => void (duel.state.quietTurns = 28));
    expect([state.phase, state.winner, state.turnNumber, state.quietTurns]).toEqual(['over', 'player', 2, 30]);
    expect(ofType(events, 'salvoLanded')).toEqual([]);
  });
});

describe('the matches that it fires in', () => {
  const at = cellOf(24, 30);
  const sim = (modes: Barrage['modes'], difficulty: Difficulty): Sim => {
    range([guns([at], { modes })]);
    return createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty });
  };

  it.each(['easy', 'hard', 'hell'] as const)('%s: only when it is named', (mode) => {
    expect(sim({ [mode]: 'marked' }, mode).state.salvos).toEqual([{ barrage: 'guns', cells: [at], lands: 3, hidden: false }]);
    for (const other of (['easy', 'hard', 'hell'] as const).filter((of) => of !== mode)) expect(sim({ [mode]: 'marked' }, other).state.salvos).toEqual([]);
  });

  it('two players: only when that is named, though their difficulty reads easy', () => {
    const both = duelWith([guns([at], { modes: { easy: 'marked' } })]);
    expect([both.state.difficulty, both.state.salvos]).toEqual(['easy', []]);
    expect(duelWith([guns([at], { modes: { pvp: 'marked' } })]).state.salvos.length).toBe(1);
    expect(sim({ pvp: 'marked' }, 'easy').state.salvos).toEqual([]);
  });

  it('hidden on hell: it is in the state and lands, but is not announced', () => {
    const match = sim({ easy: 'marked', hell: 'hidden' }, 'hell');
    const { state } = match;
    expect(state.salvos).toEqual([{ barrage: 'guns', cells: [at], lands: 3, hidden: true }]);
    match.endMove();
    match.setAim(AWAY, 0.3);
    match.fire();
    const events = runUntil(match, () => state.turnNumber === 3, 60);
    expect([ofType(events, 'salvoAnnounced').length, ofType(events, 'salvoLanded').length]).toEqual([0, 1]);
    expect(state.terrain.crater[at]).toBe(1);
  });
});

describe('the computer and a salvo', () => {
  function scene(change: (sim: Sim) => void = () => {}, computerVehicle: 'abrams' | 'mortar' = 'abrams') {
    range([]);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle, playerShell: 'shell', difficulty: 'hell' });
    put(sim.state.player, cellOf(20, 30));
    put(sim.state.computer, cellOf(44, 30));
    change(sim);
    return sim;
  }
  const ground = new Uint8Array(MAP_W * MAP_D).fill(3);
  const mark = (cells: number[], hidden = false): Salvo => ({ barrage: 'guns', cells, lands: 3, hidden });
  const brainOf = ({ state }: Sim, mode: 'hard' | 'hell') => new Tactician(mode, state, mulberry32(3), ground);
  /** Where this drive ends. */
  function endOf({ state: { computer, player, terrain } }: Sim, plan: Drive | null): VehicleState {
    const v = { ...computer };
    for (let left = plan?.distance ?? 0; left > 1e-6;) {
      const moved = drive(v, player, terrain, plan!.x, plan!.z, Math.min(0.5, left) / v.speed);
      if (moved === 0) break;
      left -= moved;
    }
    return v;
  }
  const cellUnder = ({ x, z }: VehicleState) => cellOf(Math.floor(x), Math.floor(z));
  const away = (v: VehicleState, cell: number) => distanceToHull(v, middle(cell));

  it.each(['hard', 'hell'] as const)('%s leaves a marked blast for a place as good', (mode) => {
    const sim = scene();
    expect(brainOf(sim, mode).planDrive()).toBeNull(); // flat ground: nowhere is better
    const at = cellUnder(sim.state.computer);
    sim.state.salvos = [mark([at])];
    const plan = brainOf(sim, mode).planDrive();
    expect(plan).not.toBeNull();
    expect(away(endOf(sim, plan), at)).toBeGreaterThan(2);
  });

  it.each(['hard', 'hell'] as const)('%s does not drive into one', (mode) => {
    const sim = scene(({ state: { terrain, computer } }) => void (terrain.crater[cellUnder(computer)] = 1));
    const first = endOf(sim, brainOf(sim, mode).planDrive());
    const at = cellUnder(first);
    expect(first.x).not.toBe(sim.state.computer.x); // out of the crater
    sim.state.salvos = [mark([at])];
    const other = endOf(sim, brainOf(sim, mode).planDrive());
    expect(other.x).not.toBe(sim.state.computer.x);
    expect(away(other, at)).toBeGreaterThan(2);
  });

  it.each(['hard', 'hell'] as const)('%s leaves one also when it cannot drive as far as it would like to', (mode) => {
    const sim = scene(({ state }) => {
      put(state.computer, cellOf(46, 30));
      wallIn(state.terrain);
    });
    expect(brainOf(sim, mode).planDrive()).toBeNull();
    const at = cellOf(46, 27);
    sim.state.salvos = [mark([at])];
    expect(away(sim.state.computer, at)).toBeLessThan(2);
    const plan = brainOf(sim, mode).planDrive();
    expect(plan).not.toBeNull();
    expect(plan!.distance).toBeLessThan(3);
    expect(away(endOf(sim, plan), at)).toBeGreaterThan(2);
  });

  it('hell does not back into one', () => {
    const sim = scene(({ state }) => put(state.computer, cellOf(24, 30)));
    const first = endOf(sim, brainOf(sim, 'hell').retreat());
    const at = cellUnder(first);
    sim.state.salvos = [mark([at])];
    const other = endOf(sim, brainOf(sim, 'hell').retreat());
    expect(away(first, at)).toBeLessThan(2);
    expect(away(other, at)).toBeGreaterThan(2);
    expect(Math.hypot(other.x - sim.state.player.x, other.z - sim.state.player.z)).toBeGreaterThan(6);
  });

  it('hell dodges to the other side of a shot when one is marked and both are as near', () => {
    const way = (salvos: Salvo[]) => {
      const sim = scene();
      sim.state.salvos = salvos;
      const asked = vi.spyOn(Tactician.prototype, 'evasion');
      sim.endMove();
      aimAt(sim);
      sim.fire();
      const plan = asked.mock.results[0].value as Drive;
      asked.mockRestore();
      return { plan, end: endOf(sim, plan) };
    };
    const free = way([]);
    expect(free.plan).not.toBeNull();
    const at = cellOf(Math.floor(free.end.x), Math.floor(free.end.z + 3 * Math.sign(free.plan.z)));
    expect(away(free.end, at)).toBeLessThan(2);
    const other = way([mark([at])]);
    expect(other.plan.distance).toBe(free.plan.distance);
    expect(away(other.end, at)).toBeGreaterThan(2);
  });

  it.each(['hard', 'hell'] as const)('%s decides alike with and without a hidden one, and does not look at it', (mode) => {
    /** All that it decides in a turn of its own and during the player's shot. */
    const decide = (salvos: Salvo[], near: boolean) => {
      const sim = scene(({ state }) => {
        if (near) put(state.computer, cellOf(24, 30));
        state.salvos = salvos;
      });
      const brain = brainOf(sim, mode);
      const [retreat, plan] = [brain.retreat(), brain.planDrive()];
      const shell = brain.chooseShell();
      const aim = brain.aim(shell);
      const asked = vi.spyOn(Tactician.prototype, 'evasion');
      sim.endMove();
      aimAt(sim);
      sim.fire();
      const dodge = asked.mock.results[0].value as Drive | null;
      asked.mockRestore();
      return { retreat, plan, shell, aim, dodge };
    };
    for (const near of [false, true]) {
      const secret = mark([], true);
      for (const key of ['cells', 'lands', 'barrage'] as const) {
        Object.defineProperty(secret, key, { enumerable: true, get: () => { throw new Error(`read ${key}`); } });
      }
      const without = decide([], near);
      expect(decide([secret], near)).toEqual(without);
      expect(decide([mark([cellOf(near ? 24 : 44, 30)], true)], near)).toEqual(without);
      expect(decide([mark([cellOf(near ? 24 : 44, 30)])], near)).not.toEqual(without); // it would make a difference
    }
  });

  it('easy plays the same shots with a marked one as with a hidden one', () => {
    const play = (how: 'marked' | 'hidden') => {
      range([guns([cellOf(54, 26)], { modes: { easy: how } })]);
      const sim = createSim({ seed: 4, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance' });
      sim.endMove();
      sim.setAim(AWAY, 0.3);
      sim.fire();
      return runUntil(sim, () => sim.state.turnNumber === 3, 60).filter((e) => e.type !== 'salvoAnnounced');
    };
    expect(play('marked')).toEqual(play('hidden'));
  });
});

describe('the starts of a map', () => {
  const STARTS: Starts = { first: { x: 32, z: 34 }, second: { x: 12, z: 6 } };
  const setupOf = (host: Side): MatchSetup => ({
    seed: 1, map: RANGE, host, delay: 6, player: { vehicle: 'abrams', shell: 'shell' }, computer: { vehicle: 'mortar', shell: 'shell' },
  });
  const places = ({ state: { player, computer } }: { state: Sim['state'] }) => [player, computer].map(({ x, z }) => ({ x, z }));

  it('the player has the first one, and each faces the other', () => {
    range([], STARTS);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', playerShell: 'shell' });
    expect(places(sim)).toEqual([STARTS.first, STARTS.second]);
    const { player, computer } = sim.state;
    expect(player.heading).toBeCloseTo(Math.atan2(-20, -28), 12);
    expect([computer.heading, computer.yaw]).toEqual([expect.closeTo(Math.atan2(20, 28), 12), computer.heading]);
  });

  it('of two players the host has it, whichever side it plays', () => {
    range([], STARTS);
    expect(places(createDuel(duelOf(setupOf('player'))))).toEqual([STARTS.first, STARTS.second]);
    expect(places(createDuel(duelOf(setupOf('computer'))))).toEqual([STARTS.second, STARTS.first]);
  });

  it('are kept clear, reachable from each other, and guarded from the first salvos', () => {
    range([guns([], { area: { rect: [27, 37, 29, 39] }, shells: 30 })], STARTS);
    const world = generateMap(RANGE, mulberry32(1));
    expect([world.starts, startsConnected(world), world.barrages?.length]).toEqual([STARTS, true, 1]);
    const [salvo] = createDuel(duelOf(setupOf('computer'))).state.salvos;
    expect(salvo.cells.every((cell) => Math.hypot(middle(cell).x - 32, middle(cell).z - 34) > 5)).toBe(true);
  });

  it('change nothing on a map without its own: the side that moves first is on the left', () => {
    oldForest(); // a map that declares nothing of its own
    for (const host of ['player', 'computer'] as const) {
      expect(places(createDuel(duelOf({ ...setupOf(host), map: 'forest' })))).toEqual([{ x: 10, z: 20 }, { x: 54, z: 20 }]);
    }
    expect(Object.keys(generateMap('forest', mulberry32(1))).sort()).toEqual(['buildings', 'cover', 'fuel', 'ground', 'terrain']);
  });
});

describe('a copy of a match with barrages', () => {
  const { x0, z0 } = HOUSE;
  const BARRAGES = [
    guns([], { area: { rect: [x0 - 2, x0 + 5, z0 - 2, z0 + 5] }, shells: 2 }),
    guns([], { id: 'coast', area: { rect: [4, 40, 5, 35] }, shells: 5, rounds: [1, 3] }),
    guns([cellOf(10, 20)], { id: 'start', rounds: [1, 2] }),
  ];
  const setupOf = (seed: number, vehicle: MatchSetup['player']['vehicle']): MatchSetup => ({
    seed, map: RANGE, host: 'player', delay: 6, player: { vehicle, shell: 'shell' }, computer: { vehicle: 'mangonel', shell: 'bomb1910' },
  });
  const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;

  /** Copies of all moments of a match in which both shoot at the house; the shots of a Mangonel fly on after one hit. */
  function copies(setup: MatchSetup): Snapshot[] {
    const duel = createDuel(duelOf(setup));
    const { state } = duel;
    const all = [copyOf(duel)];
    for (let i = 0; state.turnNumber < 11 && state.phase !== 'over'; i++) {
      if (state.phase === 'move') {
        const { x, z } = state[state.turn];
        duel.endMove(state.turn);
        duel.setAim(state.turn, Math.atan2(32 - x, 20 - z), 0.25);
        duel.fire(state.turn);
      }
      duel.step(1 / 60, STILL);
      if (i % 25 === 0) all.push(copyOf(duel));
    }
    all.push(copyOf(duel));
    return all;
  }

  it('is taken at every moment, whatever earlier one is known', () => {
    range(BARRAGES);
    let hit = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const setup = setupOf(seed, seed % 2 ? 'mangonel' : 'abrams');
      const world = generateMap(RANGE, mulberry32(seed));
      const all = copies(setup);
      all.forEach((now, i) => {
        const say = `seed ${seed}, copy ${i}, turn ${now.state.turnNumber}`;
        expect(isRead(now), say).toBe(true);
        expect(isCopyOf(now, setup, RANGE, world), say).toBe(true);
        for (let k = Math.max(0, i - 6); k <= i; k++) expect(isCopyOf(now, setup, RANGE, world, all[k]), `${say}, from ${k}`).toBe(true);
        for (let k = 0; k < i; k += 15) expect(isCopyOf(now, setup, RANGE, world, all[k]), `${say}, from ${k}`).toBe(true);
      });
      hit += all.at(-1)!.lost[0];
    }
    expect(hit).toBeGreaterThan(6);
  }, 60_000);

  it('is taken with a salvo at most of the field', () => {
    range([guns([], { area: { rect: [0, MAP_W - 1, 0, MAP_D - 1] }, shells: MAP_W * MAP_D })]);
    const setup = setupOf(1, 'abrams');
    const s = copyOf(createDuel(duelOf(setup)));
    expect(s.state.salvos[0].cells.length).toBeGreaterThan(2000);
    expect([isRead(s), isCopyOf(s, setup, RANGE)]).toEqual([true, true]);
    s.state.salvos[0].cells.push(s.state.salvos[0].cells[0]);
    expect(isRead(s)).toBe(false);
  });

  it('is taken with a bite by a salvo right after a Mangonel has cracked the building', () => {
    range([guns([cellOf(x0 + 4, z0 + 1)])]);
    const setup: MatchSetup = { ...setupOf(1, 'mangonel'), computer: { vehicle: 'mangonel', shell: 'shell' } };
    const duel = createDuel(duelOf(setup));
    until(duel, 2);
    const then = copyOf(duel);
    duel.endMove('computer');
    duel.setAim('computer', -AWAY / 2, 0.15);
    duel.fire('computer');
    until(duel, 3);
    const now = copyOf(duel);
    expect([then.lost, now.lost]).toEqual([[0], [2]]);
    expect(isRead(now) && isCopyOf(now, setup, RANGE, undefined, then)).toBe(true);
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['one shell less', (s) => s.state.salvos[1].cells.pop()],
    ['a cell outside of its area', (s) => (s.state.salvos[0].cells = [1, 2])],
    ['a cell beside a start in the first rounds', (s) => (s.state.salvos[1].cells[0] = cellOf(10, 19))],
    ['another turn', (s) => (s.state.salvos[0].lands = 4)],
    ['a secret', (s) => (s.state.salvos[0].hidden = true)],
    ['a battery that is not there', (s) => (s.state.salvos[0].barrage = 'ship')],
    ['one twice', (s) => s.state.salvos.push(s.state.salvos[0])],
    ['them in another order', (s) => s.state.salvos.reverse()],
    ['a schedule too many', (s) => s.nextSalvos.push(3)],
    ['a draw in a turn of the other side', (s) => (s.nextSalvos[0] = 4)],
    ['a draw that is overdue', (s) => (s.nextSalvos[0] = 1)],
    ['a draw later than it waits', (s) => (s.nextSalvos[1] = 9)],
  ])('is refused by itself with %s', (_name, change) => {
    range([BARRAGES[0], { ...BARRAGES[1], rounds: [1, 2] }]);
    const setup = setupOf(1, 'abrams');
    // The second one does not fire at once with every seed.
    const s = [...Array(40).keys()].map((seed) => copyOf(createDuel(duelOf({ ...setup, seed })))).find(({ state }) => state.salvos.length === 2)!;
    expect(isRead(s) && isCopyOf(s, setup, RANGE)).toBe(true);
    change(s);
    expect(isRead(s) && isCopyOf(s, setup, RANGE)).toBe(false);
  });

  it('is refused when the salvo or its schedule is another than was known, or a building lost more than it can have', () => {
    range([guns([cellOf(x0, z0)]), guns([], { id: 'coast', area: { rect: [4, 15, 5, 35] }, shells: 2, rounds: [2, 3] })]);
    const setup = setupOf(1, 'abrams');
    const duel = createDuel(duelOf(setup));
    until(duel, 4);
    const then = copyOf(duel);
    until(duel, 5);
    const now = copyOf(duel);
    const fits = (from: Snapshot, change: (s: Snapshot) => void) => {
      const s = structuredClone(from);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, undefined, from === now ? then : from);
    };
    expect([then.lost, now.lost]).toEqual([[1], [2]]);
    expect([fits(now, () => {}), fits(then, () => {})]).toEqual([true, true]);
    const others = (cells: number[]) => (cells[0] === cellOf(5, 30) ? [cellOf(5, 31), cellOf(5, 32)] : [cellOf(5, 30), cellOf(5, 31)]);
    const salvoOf = (s: Snapshot) => s.state.salvos.find(({ barrage }) => barrage === 'coast');
    // One of the two has a salvo of the second battery on its way, or its next draw is known.
    expect(fits(then, (s) => (s.nextSalvos[1] += 2))).toBe(false);
    expect(fits(then, (s) => {
      const coast = salvoOf(s);
      if (coast) coast.cells = others(coast.cells);
      else s.nextSalvos[1] -= 2;
    })).toBe(false);
    expect(fits(now, (s) => (s.lostBefore = s.lost = [3], s.collapsed = [0]))).toBe(false);
    expect(fits(now, (s) => (s.state.salvos = s.state.salvos.slice(1)))).toBe(false);
  });
});
