// The trains that run over the tracks of a map: when they come, whom they hurt and push where, and who gets to know.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { Difficulty, MatchConfig, Side, Sim, SimEvent, TrainRun, VehicleState } from '../src/contract';
import { duelOf, isCopyOf, PROTOCOL, readMessage, type MatchSetup } from '../src/net/protocol';
import { createDuel, createSim, VEHICLES, type Duel, type Snapshot } from '../src/sim';
import type { Barrage } from '../src/sim/barrage';
import { Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { Tactician, type Drive } from '../src/sim/tactics';
import { generateMap } from '../src/sim/terrain';
import { isOnTrack, type Track } from '../src/sim/train';
import { drive } from '../src/sim/vehicle';
import { aimAt, IDLE, ofType, runUntil } from './helpers';
import { cellOf, guns, HOUSE, line, RANGE, range, wallIn } from './range';
import { copyOf } from './tamper';

const STILL = { player: IDLE, computer: IDLE };
const AWAY = Math.PI; // off the map, at nothing
const LANE = 34; // the middle one of line()

afterEach(() => void vi.restoreAllMocks());

const duelWith = (
  tracks: Track[], more: Partial<MatchConfig> = {}, { barrages = [], fuel = [] }: { barrages?: Barrage[]; fuel?: number[] } = {},
): Duel => {
  range(barrages, undefined, fuel, tracks);
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' }, ...more,
  });
};

/** Plays on, both sides shooting at nothing, until this turn has begun or the match is over. */
function until(duel: Duel, turn: number): SimEvent[] {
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
  }
  return events;
}

const put = (v: VehicleState, x: number, z = LANE + 0.5) => void Object.assign(v, { x, z });

interface Scene { direction?: TrainRun['direction']; track?: Track; more?: Partial<MatchConfig>; fuel?: number[]; barrages?: Barrage[] }

/** The first train has just come, with everything where `set` has put it a turn before. */
function crossed(set: (duel: Duel) => void, { direction = 1, track = line(), more, fuel, barrages }: Scene = {}) {
  const duel = duelWith([track], more, { fuel, barrages });
  until(duel, 4);
  duel.state.trains[0].direction = direction;
  set(duel);
  const events = until(duel, 5);
  const { player, computer } = duel.state;
  return { duel, state: duel.state, player, computer, events, damage: ofType(events, 'damage'), pushed: ofType(events, 'pushed') };
}

describe('when a train comes', () => {
  it('it is announced as a turn begins and comes two turns later, every so many rounds', () => {
    const duel = duelWith([line({ rounds: [3, 3] })]);
    const log: [turn: number, what: string][] = [];
    const all: SimEvent[] = [];
    for (let turn = 1; turn <= 14; turn++) {
      const events = turn === 1 ? duel.step(0, STILL) : until(duel, turn);
      all.push(...events);
      for (const e of events) if (e.type.startsWith('train')) log.push([duel.state.turnNumber, e.type]);
      expect(duel.state.trains.length, `turn ${turn}`).toBe([5, 6, 11, 12].includes(turn) ? 1 : 0);
    }
    expect(log).toEqual([[5, 'trainAnnounced'], [7, 'trainPassed'], [11, 'trainAnnounced'], [13, 'trainPassed']]);
    const [told] = ofType(all, 'trainAnnounced');
    expect(told).toEqual({ type: 'trainAnnounced', track: 'line', direction: told.direction, turns: 2 });
    expect(ofType(all, 'trainPassed')[0]).toEqual({ type: 'trainPassed', track: 'line', direction: told.direction });
  });

  it('never in the first two rounds, however often it runs', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const duel = duelWith([line({ rounds: [1, 2] })], { seed });
      expect(ofType(until(duel, 4), 'trainPassed'), `seed ${seed}`).toEqual([]);
    }
    const often = duelWith([line()]);
    expect(ofType(until(often, 9), 'trainPassed').length).toBe(3); // turns 5, 7 and 9
  });

  it('the rounds between two are drawn from the least to the most, and either way comes up', () => {
    const gaps = new Set<number>();
    const ways = new Set<number>();
    for (let seed = 1; seed <= 8; seed++) {
      const duel = duelWith([line({ rounds: [3, 5] })], { seed });
      let last = 0;
      for (let turn = 2; turn <= 30; turn++) {
        for (const { direction } of ofType(until(duel, turn), 'trainPassed')) {
          ways.add(direction);
          if (last) gaps.add(turn - last);
          last = turn;
        }
      }
    }
    expect([[...gaps].sort((a, b) => a - b), [...ways].sort()]).toEqual([[6, 8, 10], [-1, 1]]);
  });

  it('there is one at a time: of two tracks whose turn has come together, one or the other', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const ran = new Set<string>();
      const duel = duelWith([line(), line({ id: 'branch', along: 'z', lanes: [50, 52] })], { seed });
      for (let turn = 2; turn <= 21; turn++) {
        const passed = ofType(until(duel, turn), 'trainPassed');
        expect([passed.length, duel.state.trains.length]).toEqual([turn >= 5 && turn % 2 ? 1 : 0, turn >= 3 ? 1 : 0]);
        for (const { track } of passed) ran.add(track);
      }
      expect([...ran].sort(), `seed ${seed}`).toEqual(['branch', 'line']); // one that lost a draw has others
    }
  });

  it('it hangs on the seed alone, and uses no roll on a map or in a match without one', () => {
    const play = (seed: number) => {
      const duel = duelWith([line({ rounds: [1, 3] }), line({ id: 'branch', along: 'z', lanes: [50, 52], rounds: [1, 3] })], { seed });
      const events = until(duel, 12);
      return { hash: duel.hash(), passed: ofType(events, 'trainPassed') };
    };
    expect(play(5)).toEqual(play(5));
    expect(play(5).passed).not.toEqual(play(6).passed);
    const [silent, none] = [duelWith([line({ modes: { hell: 'marked' } })]), duelWith([])];
    expect(silent.save().rng).toBe(none.save().rng);
    expect(Object.keys(generateMap(RANGE, mulberry32(1)))).not.toContain('tracks');
  });
});

describe('what a train does to a vehicle', () => {
  it.each<[VehicleState['id']]>([['abrams'], ['tiger2'], ['mortar'], ['howitzer'], ['ballista'], ['quarryback']])(
    'a %s loses what a plain hit of a Shell takes, and is pushed, whatever it has against shots', (vehicle) => {
      const { damage, pushed, player, events } = crossed(({ state }) => put(state.player, 14.3), { more: { playerVehicle: vehicle as 'abrams' } });
      expect(damage).toEqual([{ type: 'damage', side: 'player', amount: 1000, cause: 'train', part: null, crit: false, halved: false, hpAfter: player.maxHp - 1000, by: 'field' }]);
      expect(pushed.length).toBe(1);
      expect(events.filter((e) => ['dodged', 'blocked', 'shield', 'wheelHit'].includes(e.type))).toEqual([]);
    },
  );

  it('only when the middle of its hull is on the track', () => {
    for (const [z, hit] of [[32.99, 0], [33, 1], [35.99, 1], [36, 0]]) {
      expect(crossed(({ state }) => put(state.player, 14.5, z)).damage.length, `${z}`).toBe(hit);
    }
  });

  it.each<[TrainRun['direction'], number, number]>([
    [1, 14.5, 17.5], [1, 14.4, 17.5], [1, 14.6, 18.5], [-1, 14.5, 11.5], [-1, 14.6, 11.5], [-1, 14.4, 10.5],
  ])('it is pushed to the first middle of a cell at least 3 blocks on: direction %i, from %f to %f', (direction, from, to) => {
    const { player, pushed, damage, events } = crossed(({ state }) => {
      put(state.player, from, 33.2);
      Object.assign(state.player, { heading: 0.7, energy: 60 });
    }, { direction });
    expect([player.x, player.y, player.z, player.heading, player.energy, player.pushed]).toEqual([to, 3, 33.5, 0.7, 60, true]);
    expect(pushed).toEqual([{ type: 'pushed', side: 'player', from: { x: from, y: 3, z: 33.2 }, to: { x: to, y: 3, z: 33.5 } }]);
    expect(events.indexOf(damage[0])).toBeLessThan(events.indexOf(pushed[0]));
  });

  it('along a track from top to bottom too', () => {
    const { player } = crossed(({ state }) => put(state.player, 50.5, 10.5), { track: line({ along: 'z', lanes: [50, 52] }) });
    expect([player.x, player.z]).toEqual([50.5, 13.5]);
  });

  /** Where a vehicle goes from (14.5, 34.5) with something in the way. The hull of an Abrams has a radius of 1.6. */
  const pushedPast = (set: (duel: Duel) => void, direction: TrainRun['direction'] = 1) => crossed((duel) => {
    put(duel.state.player, 14.5);
    set(duel);
  }, { direction }).player;
  const fill = (kind: Block, height: number, cells: number[]) => ({ state: { terrain } }: Duel) => {
    for (const cell of cells) Object.assign(terrain.height, { [cell]: height }), Object.assign(terrain.kind, { [cell]: kind });
  };

  it.each<[string, (duel: Duel) => void, number]>([
    ['nothing', () => {}, 17.5],
    ['water beside the track that its hull would reach', fill(Block.Water, 2, [cellOf(17, LANE + 2)]), 19.5],
    ['a building', fill(Block.Brick, 8, [cellOf(18, LANE)]), 21.5],
    ['a wall that it could drive over', fill(Block.Concrete, 4, [cellOf(18, LANE)]), 21.5],
    ['a roof', fill(Block.Brick, 8, [...Array(12).keys()].flatMap((i) => [-2, -1, 0, 1, 2].map((dz) => cellOf(16 + i, LANE + dz)))), 30.5],
    ['a tree', fill(Block.Leaf, 8, [cellOf(18, LANE)]), 21.5],
    ['the other vehicle', ({ state }) => put(state.computer, 18.5, 36.5), 21.5],
    ['rubble, which can be stood on', fill(Block.Rubble, 4, [cellOf(17, LANE)]), 17.5],
    ['a crater', ({ state: { terrain } }) => {
      const cell = cellOf(17, LANE);
      Object.assign(terrain.height, { [cell]: 2 });
      Object.assign(terrain.kind, { [cell]: Block.Scorched });
      Object.assign(terrain.crater, { [cell]: 1 });
    }, 17.5],
  ])('past %s it goes to the first place where it fits', (_name, set, x) => {
    expect(pushedPast(set).x).toBe(x);
  });

  it('it never crosses water: it stays when there is no such place before that', () => {
    const { player } = crossed((duel) => (put(duel.state.player, 14.5), fill(Block.Water, 2, [cellOf(18, LANE)])(duel)));
    expect([player.x, player.pushed]).toEqual([14.5, false]);
  });

  it('it stays, hurt but free to drive, when there is no such place before the edge of the field', () => {
    const at = (x: number, direction: TrainRun['direction']) => {
      const { player, pushed, damage } = crossed(({ state }) => put(state.player, x), { direction });
      return [player.x, player.pushed, pushed.length, damage.length];
    };
    expect(at(59.5, 1)).toEqual([59.5, false, 0, 1]);
    expect(at(58.5, 1)).toEqual([61.5, true, 1, 1]); // the last middle of a cell that leaves room for its hull
    expect(at(4.5, -1)).toEqual([4.5, false, 0, 1]);
    expect(at(5.5, -1)).toEqual([2.5, true, 1, 1]);
    const { player } = crossed((duel) => {
      put(duel.state.player, 14.5);
      fill(Block.Water, 2, [...Array(50).keys()].map((i) => cellOf(14 + i, LANE)).slice(2))(duel);
    });
    expect([player.x, player.pushed]).toEqual([14.5, false]);
  });

  it('two on one track are met in the order in which the train reaches them, and never share a place', () => {
    const both = (direction: TrainRun['direction']) => {
      const { player, computer, pushed, damage } = crossed(({ state }) => (put(state.player, 24.5), put(state.computer, 20.5)), { direction });
      return { order: damage.map(({ side }) => side), pushes: pushed.map(({ side }) => side), at: [player.x, computer.x] };
    };
    // The one behind has no room 3 blocks on, beside the other; the first that it has is past it.
    expect(both(1)).toEqual({ order: ['computer', 'player'], pushes: ['computer', 'player'], at: [32.5, 28.5] });
    expect(both(-1)).toEqual({ order: ['player', 'computer'], pushes: ['player', 'computer'], at: [16.5, 12.5] });
  });

  it('it takes the fuel tank that it lands on', () => {
    const cell = cellOf(17, LANE);
    const { player, state, events } = crossed((duel) => {
      put(duel.state.player, 14.5);
      duel.state.player.energy = 50;
    }, { fuel: [cell] });
    expect([player.energy, state.fuel]).toEqual([60, []]);
    expect(ofType(events, 'fuelTaken')).toEqual([{ type: 'fuelTaken', side: 'player', cell, energy: 10 }]);
    expect(ofType(events, 'fuelBroken')).toEqual([]);
  });

  it.each<TrainRun['direction']>([1, -1])('and those that it is pushed over on the way there, in that order; the train breaks the rest, way %i', (direction) => {
    const way = (n: number) => cellOf(14 + direction * n, LANE);
    const { player, events } = crossed((duel) => {
      put(duel.state.player, 14.5);
      duel.state.player.energy = 50;
    }, { fuel: [way(3), way(4), way(3) + MAP_W, way(8), way(-4)], direction });
    expect(player.x).toBe(14.5 + 3 * direction);
    expect(ofType(events, 'fuelTaken').map(({ cell }) => cell)).toEqual([way(3), way(3) + MAP_W, way(4)]); // the one beside its lane under its side
    expect(player.energy).toBe(80);
    expect(ofType(events, 'fuelBroken').map(({ cell }) => cell).sort()).toEqual([way(8), way(-4)].sort());
  });
});

describe('a vehicle that was pushed', () => {
  const EAST = { player: { x: 0, z: -1 }, computer: { x: 0, z: -1 } };
  const drivenIn = (duel: Duel, v: VehicleState, steps = 20) => {
    const from = { x: v.x, z: v.z, heading: v.heading, energy: v.energy };
    for (let i = 0; i < steps; i++) duel.step(1 / 60, EAST);
    return JSON.stringify(from) !== JSON.stringify({ x: v.x, z: v.z, heading: v.heading, energy: v.energy });
  };

  it('of the side whose turn has begun cannot drive in it, but can change its shell, aim and fire, and drives in the next', () => {
    const { duel, state, player } = crossed((d) => put(d.state.player, 14.5));
    expect([state.turn, state.phase, drivenIn(duel, player)]).toEqual(['player', 'move', false]);
    expect([duel.changeShell('player', 'shell'), duel.endMove('player')]).toEqual([true, true]);
    duel.setAim('player', AWAY, 0.4);
    expect([player.yaw, player.pitch, duel.fire('player')]).toEqual([AWAY, 0.4, true]);
    put(player, 14.5, 10.5); // off the track, on which trains go on running
    until(duel, 6);
    expect(player.pushed).toBe(false);
    until(duel, 7);
    expect([state.turn, state.phase, drivenIn(duel, player)]).toEqual(['player', 'move', true]);
  });

  it('of the other side loses its coming move, though it may dodge before that', () => {
    const { duel, state, computer } = crossed((d) => put(d.state.computer, 44.5));
    expect(computer.pushed).toBe(true);
    duel.endMove('player');
    duel.setAim('player', AWAY, 0.3);
    duel.fire('player');
    expect([state.phase, drivenIn(duel, computer, 5)]).toEqual(['flight', true]);
    until(duel, 6);
    expect([state.turn, state.phase, computer.pushed, drivenIn(duel, computer)]).toEqual(['computer', 'move', true, false]);
    expect(duel.endMove('computer')).toBe(true);
    expect(duel.fire('computer')).toBe(true);
    put(computer, 44.5, 10.5);
    until(duel, 8);
    expect([state.turn, computer.pushed, drivenIn(duel, computer)]).toEqual(['computer', false, true]);
  });

  it('is no longer held back after a turn that it lost to a shock', () => {
    const { duel, player, events } = crossed(({ state }) => {
      put(state.player, 14.5);
      state.player.paralysis = 'paralysed';
    });
    expect([ofType(events, 'pushed').length, ofType(events, 'turnSkipped').length, duel.state.turnNumber, player.pushed]).toEqual([1, 1, 6, false]);
  });
});

describe('what else is on the track', () => {
  it('its swords are broken, its trees felled and its tanks broken, which throw their fireballs; nothing beside it is', () => {
    const on = { sword: cellOf(40, 33), tree: cellOf(45, 35), tank: cellOf(8, 34) };
    const beside = { sword: cellOf(40, 32), tree: cellOf(45, 36), tank: cellOf(8, 36) };
    const { state, events } = crossed(({ state: { terrain, obstacles } }) => {
      obstacles.push({ kind: 'sword', cell: beside.sword }, { kind: 'sword', cell: on.sword });
      for (const cell of [on.tree, beside.tree]) Object.assign(terrain.height, { [cell]: 8 }), Object.assign(terrain.kind, { [cell]: Block.Leaf });
    }, { fuel: [on.tank, beside.tank] });
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell: on.sword, cause: 'train' }]);
    expect(state.obstacles).toEqual([{ kind: 'sword', cell: beside.sword }]);
    expect(ofType(events, 'terrainChanged').map(({ cells }) => cells)).toEqual([[on.tree]]);
    expect([on.tree, beside.tree].map((cell) => state.terrain.height[cell])).toEqual([3, 8]);
    expect(ofType(events, 'fuelBroken')).toEqual([{ type: 'fuelBroken', cell: on.tank }]);
    expect(state.fuel).toEqual([beside.tank]);
    expect(state.projectiles.filter((p) => p.fragment && p.shell === 'molotov').length).toBe(4);
  });

  it('buildings, craters and rubble stay as they are, and do not stop it', () => {
    const { x0, z0 } = HOUSE;
    const { duel, player, damage } = crossed(({ state }) => {
      state.terrain.crater[cellOf(20, z0)] = 1;
      state.terrain.kind[cellOf(22, z0)] = Block.Rubble;
      put(state.player, 45.5, z0 + 0.5);
      put(state.computer, 10.5, 5.5);
    }, { track: line({ lanes: [z0, z0 + 1] }) });
    const { terrain } = duel.state;
    expect([damage.length, player.x]).toEqual([1, 48.5]); // behind the house
    expect([terrain.height[cellOf(x0, z0)], terrain.crater[cellOf(20, z0)], terrain.kind[cellOf(22, z0)]]).toEqual([8, 1, Block.Rubble]);
    expect(duel.save().lost).toEqual([0]);
  });
});

describe('a train that destroys', () => {
  function end(hp: Record<Side, number>, change: (duel: Duel) => void = () => {}, scene: Scene = {}) {
    return crossed((duel) => {
      const { player, computer } = duel.state;
      put(player, 14.5);
      put(computer, 44.5);
      player.hp = hp.player;
      computer.hp = hp.computer;
      change(duel);
    }, scene);
  }

  it.each<[string, Record<Side, number>, Side | null]>([
    ['the player: the computer wins', { player: 1000, computer: 3000 }, 'computer'],
    ['the computer: the player wins', { player: 3000, computer: 900 }, 'player'],
    ['both: lots are drawn', { player: 1000, computer: 400 }, null],
  ])('ends the match as the turn begins, %s', (_name, hp, winner) => {
    for (const direction of [1, -1] as const) {
      const { state, events, damage, pushed } = end(hp, () => {}, { direction });
      expect([state.phase, state.winner, state.turnNumber, state.turn]).toEqual(['over', winner ?? state.winner, 5, 'player']);
      expect(damage.map(({ side }) => side)).toEqual(direction === 1 ? ['player', 'computer'] : ['computer', 'player']); // all of it is applied first
      expect(pushed.map(({ side }) => side)).toEqual((['player', 'computer'] as const).filter((side) => state[side].hp > 0)); // a wreck stays
      expect(ofType(events, 'over')).toEqual([{ type: 'over', winner: state.winner, ...(!winner && { lots: true }) }]);
      expect(events.at(-1)!.type).toBe('over');
      expect(state.trains).toEqual([]); // the next one is not drawn
    }
  });

  it('is one step with the fires and the salvos of that turn, and comes last', () => {
    // The salvo of turn 5 strikes both.
    const barrages = [guns([cellOf(14, LANE), cellOf(44, LANE)], { rounds: [2, 2] })];
    const { damage, state, events } = end({ player: 1600, computer: 1500 }, ({ state: { player } }) => {
      Object.assign(player, { burnStacks: 1, burnTurnsLeft: 3 });
    }, { barrages });
    expect(damage.map(({ side, cause, hpAfter }) => [side, cause, hpAfter])).toEqual([
      ['player', 'burn', 1400], ['player', 'salvo', 900], ['computer', 'salvo', 1000], ['player', 'train', 0], ['computer', 'train', 0],
    ]);
    expect(ofType(events, 'over')).toEqual([{ type: 'over', winner: state.winner, lots: true }]);
    expect(events.findIndex((e) => e.type === 'salvoLanded')).toBeLessThan(events.findIndex((e) => e.type === 'trainPassed'));
  });

  it('does nothing more to what a salvo of that turn has destroyed', () => {
    const { damage, pushed, state } = end({ player: 500, computer: 3000 }, () => {}, { barrages: [guns([cellOf(14, LANE)], { rounds: [2, 2] })] });
    expect(damage.map(({ side, cause }) => [side, cause])).toEqual([['player', 'salvo'], ['computer', 'train']]);
    expect([pushed.map(({ side }) => side), state.winner]).toEqual([['computer'], 'computer']);
  });

  it('splits a Kamikaze Tank, whose driver is pushed and goes on', () => {
    const { player, state } = end({ player: 1000, computer: 3000 }, () => {}, { more: { playerVehicle: 'runner' } });
    expect([player.id, player.hp, player.x, player.pushed, state.winner]).toEqual(['runnerBike', VEHICLES.runnerBike.maxHp, 17.5, true, null]);
  });

  it('comes too late for sudden death, which is decided as the turn before ends', () => {
    const { state, events } = end({ player: 500, computer: 500 }, ({ state: of }) => void (of.quietTurns = 29));
    expect([state.phase, state.winner, state.turnNumber]).toEqual(['over', 'player', 4]);
    expect(ofType(events, 'trainPassed')).toEqual([]);
  });

  it('and one that hurts puts sudden death off', () => {
    const { state } = end({ player: 3000, computer: 3000 }, ({ state: of }) => void (of.quietTurns = 28));
    expect([state.winner, state.quietTurns]).toEqual([null, 0]);
  });
});

describe('the matches in which trains run', () => {
  const sim = (modes: Track['modes'], difficulty: Difficulty): Sim => {
    range([], undefined, [], [line({ modes })]);
    return createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty });
  };
  /** Until the turn as which begins the first one comes. */
  const events = (match: Sim) => runUntil(match, () => {
    if (match.state.turn === 'player' && match.state.phase === 'move' && match.state.turnNumber < 5) {
      match.endMove();
      match.setAim(AWAY, 0.3);
      match.fire();
    }
    return match.state.turnNumber === 5;
  }, 120);
  const count = (all: SimEvent[]) => [ofType(all, 'trainAnnounced').length, ofType(all, 'trainPassed').length];

  it.each(['easy', 'hard', 'hell'] as const)('%s: only when it is named', (mode) => {
    expect(count(events(sim({ [mode]: 'marked' }, mode)))).toEqual([2, 1]); // at turn 5 the next one is announced
    for (const other of (['easy', 'hard', 'hell'] as const).filter((of) => of !== mode)) expect(count(events(sim({ [mode]: 'marked', pvp: 'marked' }, other)))).toEqual([0, 0]);
  });

  it('two players: only when that is named, though their difficulty reads easy', () => {
    const both = duelWith([line({ modes: { easy: 'marked' } })]);
    expect([both.state.difficulty, ofType(until(both, 5), 'trainPassed')]).toEqual(['easy', []]);
    expect(ofType(until(duelWith([line({ modes: { pvp: 'marked' } })]), 5), 'trainPassed').length).toBe(1);
  });

  it('hidden on hell: it is in the state and comes, but is not announced', () => {
    const match = sim({ hard: 'marked', hell: 'hidden' }, 'hell');
    const all = events(match);
    expect(count(all)).toEqual([0, 1]);
    expect(match.state.trains).toEqual([{ track: 'line', direction: expect.any(Number), arrives: 7, hidden: true }]);
  });
});

describe('the computer and a train', () => {
  const TRACK = line({ lanes: [29, 31] });
  function scene(change: (sim: Sim) => void = () => {}) {
    range([]);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', difficulty: 'hell' });
    put(sim.state.player, 20.5, 30.5);
    put(sim.state.computer, 46.5, 30.5);
    change(sim);
    return sim;
  }
  const ground = new Uint8Array(MAP_W * 40).fill(3);
  const coming = (hidden = false): TrainRun => ({ track: 'line', direction: 1, arrives: 5, hidden });
  const brainOf = ({ state }: Sim, mode: 'hard' | 'hell') => new Tactician(mode, state, mulberry32(3), ground, [TRACK]);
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

  it.each(['hard', 'hell'] as const)('%s leaves the track of an announced one, for a worse place too', (mode) => {
    const sim = scene();
    expect(brainOf(sim, mode).planDrive()).toBeNull(); // flat ground: nowhere is better
    sim.state.trains = [coming()];
    expect(isOnTrack(TRACK, endOf(sim, brainOf(sim, mode).planDrive()))).toBe(false);
    // A salvo lands wherever it can go, but not where it stands, and all but the track is a crater.
    const { terrain, computer } = sim.state;
    terrain.crater.fill(1).fill(0, 29 * MAP_W, 32 * MAP_W);
    const cells = [...Array(MAP_W * 40).keys()].filter((c) => Math.hypot((c % MAP_W) + 0.5 - computer.x, Math.floor(c / MAP_W) + 0.5 - computer.z) > 3.7);
    sim.state.salvos = [{ barrage: 'guns', cells, lands: 5, hidden: false }];
    expect(isOnTrack(TRACK, endOf(sim, brainOf(sim, mode).planDrive()))).toBe(false);
  });

  it.each(['hard', 'hell'] as const)('%s does not end a move on it', (mode) => {
    // In a crater beside the track, and all the ground but the track is cratered too.
    const sim = scene(({ state: { terrain, computer } }) => {
      put(computer, 46.5, 33.5);
      terrain.crater.fill(1);
      for (let x = 0; x < MAP_W; x++) for (const z of [29, 30, 31]) terrain.crater[cellOf(x, z)] = 0;
    });
    expect(isOnTrack(TRACK, endOf(sim, brainOf(sim, mode).planDrive()))).toBe(true);
    sim.state.trains = [coming()];
    expect(isOnTrack(TRACK, endOf(sim, brainOf(sim, mode).planDrive()))).toBe(false);
  });

  it.each(['hard', 'hell'] as const)('%s leaves it also when it cannot drive as far as it would like to', (mode) => {
    const sim = scene(({ state }) => wallIn(state.terrain));
    expect(brainOf(sim, mode).planDrive()).toBeNull();
    sim.state.trains = [coming()];
    const plan = brainOf(sim, mode).planDrive();
    expect(plan).not.toBeNull();
    expect(plan!.distance).toBeLessThan(3);
    expect(isOnTrack(TRACK, endOf(sim, plan))).toBe(false);
  });

  it('hell does not back onto it', () => {
    const sim = scene(({ state }) => {
      put(state.player, 20.5, 24.5);
      put(state.computer, 20.5, 28.2);
    });
    const alone = endOf(sim, brainOf(sim, 'hell').retreat());
    expect(isOnTrack(TRACK, alone)).toBe(true);
    sim.state.trains = [coming()];
    const plan = brainOf(sim, 'hell').retreat();
    expect(plan).not.toBeNull();
    expect(isOnTrack(TRACK, endOf(sim, plan))).toBe(false);
  });

  it('in a match it is off the track when the train comes, though it stood on it', () => {
    for (const mode of ['hard', 'hell'] as const) {
      for (let seed = 1; seed <= 5; seed++) {
        range([], undefined, [], [line({ lanes: [19, 21] })]);
        const sim = createSim({ seed, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty: mode });
        const all = runUntil(sim, () => {
          const { state } = sim;
          if (state.turn === 'player' && state.phase === 'move') {
            sim.endMove();
            sim.setAim(AWAY, 0.3);
            sim.fire();
          }
          return state.turnNumber >= 9 || state.phase === 'over';
        }, 200);
        expect(ofType(all, 'trainPassed').length, `${mode} ${seed}`).toBeGreaterThan(1);
        expect(ofType(all, 'pushed').filter(({ side }) => side === 'computer'), `${mode} ${seed}`).toEqual([]);
      }
    }
  });

  it.each(['easy', 'hard', 'hell'] as const)('%s aims and fires in a turn in which it cannot drive', (mode) => {
    range([], undefined, [], [line({ modes: { [mode]: 'hidden' } })]);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty: mode });
    const { state } = sim;
    const shoot = () => {
      sim.endMove();
      sim.setAim(AWAY, 0.3);
      sim.fire();
    };
    shoot();
    runUntil(sim, () => state.turnNumber === 3);
    shoot();
    runUntil(sim, () => state.turnNumber === 4);
    runUntil(sim, () => state.phase === 'flight');
    put(state.computer, 30.5);
    put(state.player, 27.5, 31.5); // so close that hell would back away
    runUntil(sim, () => state.turnNumber === 5);
    expect(state.computer.pushed).toBe(true);
    put(state.player, state.computer.x, state.computer.z - 4);
    Object.assign(state.terrain.crater, { [cellOf(Math.floor(state.computer.x), LANE)]: 1 }); // nor would it like to stay
    shoot();
    runUntil(sim, () => state.turnNumber === 6);
    const from = { x: state.computer.x, z: state.computer.z };
    const all = runUntil(sim, () => state.phase === 'flight');
    expect(ofType(all, 'fired')).toMatchObject([{ side: 'computer' }]);
    expect({ x: state.computer.x, z: state.computer.z }).toEqual(from);
    put(state.computer, 30.5, 10.5); // off the track, on which the next train comes
    runUntil(sim, () => state.turnNumber === 7);
    expect(state.computer.pushed).toBe(false);
  });

  it.each(['hard', 'hell'] as const)('%s decides alike with and without a hidden one, and does not look at it', (mode) => {
    /** All that it decides in a turn of its own and during the player's shot. */
    const decide = (trains: TrainRun[], near: boolean) => {
      const sim = scene(({ state }) => {
        if (near) put(state.computer, 20.5, 26.8);
        state.trains = trains;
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
    const secret = coming(true);
    for (const key of ['track', 'direction', 'arrives'] as const) {
      Object.defineProperty(secret, key, { enumerable: true, get: () => { throw new Error(`read ${key}`); } });
    }
    for (const near of [false, true]) expect(decide([secret], near)).toEqual(decide([], near));
    expect(decide([coming()], false)).not.toEqual(decide([], false)); // it would make a difference
  });

  it('easy plays the same with an announced one as with a hidden one', () => {
    const play = (how: 'marked' | 'hidden') => {
      range([], undefined, [], [line({ lanes: [19, 21], modes: { easy: how } })]);
      const sim = createSim({ seed: 4, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance' });
      return runUntil(sim, () => {
        if (sim.state.turn === 'player' && sim.state.phase === 'move') {
          sim.endMove();
          sim.setAim(AWAY, 0.3);
          sim.fire();
        }
        return sim.state.turnNumber === 7;
      }, 200).filter((e) => e.type !== 'trainAnnounced');
    };
    expect(play('marked')).toEqual(play('hidden'));
    expect(ofType(play('hidden'), 'pushed').some(({ side }) => side === 'computer')).toBe(true); // it stays on the track
  });

  it('a look ahead moves no vehicle and leaves the train where it is', () => {
    const forecast = vi.spyOn(Projectiles.prototype, 'forecast');
    const sim = scene(({ state }) => void (state.trains = [coming()]));
    const { computer, player, trains } = sim.state;
    sim.endMove();
    aimAt(sim);
    const before = JSON.stringify([computer, player, trains]);
    sim.fire();
    expect(forecast).toHaveBeenCalled();
    expect(JSON.stringify([computer, player, trains])).toBe(before);
  });
});

describe('a copy of a match with trains', () => {
  const setup: MatchSetup = {
    seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'lance' }, computer: { vehicle: 'abrams', shell: 'lance' },
  };
  const fits = (s: Snapshot, then?: Snapshot) => (
    readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null && isCopyOf(s, setup, RANGE, undefined, then)
  );
  /** Copies as turns 3 to 7 begin: both vehicles are pushed at turn 5. */
  function copies(): Record<3 | 4 | 5 | 6 | 7, Snapshot> {
    range([], { first: { x: 14, z: 34.5 }, second: { x: 44, z: 34.5 } }, [], [
      line({ rounds: [2, 3], modes: { pvp: 'marked' } }), line({ id: 'branch', along: 'z', lanes: [50, 52], rounds: [4, 5], modes: { pvp: 'hidden' } }),
    ]);
    // The first track has its first train with some seeds a round later.
    const seed = [...Array(40).keys()].find((n) => {
      const duel = createDuel(duelOf({ ...setup, seed: n }));
      until(duel, 3);
      return duel.state.trains[0]?.track === 'line';
    })!;
    setup.seed = seed;
    const duel = createDuel(duelOf(setup));
    const at = (turn: number) => (until(duel, turn), copyOf(duel));
    return { 3: at(3), 4: at(4), 5: at(5), 6: at(6), 7: at(7) };
  }

  it('is taken at every turn, whatever earlier one is known', () => {
    const all = copies();
    expect([all[5].state.player.pushed, all[5].state.computer.pushed, all[6].state.player.pushed, all[6].state.computer.pushed, all[7].state.computer.pushed])
      .toEqual([true, true, false, true, false]);
    for (const now of [3, 4, 5, 6, 7] as const) {
      expect(fits(all[now]), `turn ${now}`).toBe(true);
      for (const then of [3, 4, 5, 6, 7] as const) if (then <= now) expect(fits(all[now], all[then]), `turn ${now} from ${then}`).toBe(true);
    }
  });

  it.each<[string, 3 | 4 | 5 | 6 | 7, (s: Snapshot) => void]>([
    ['a track that is not there', 4, (s) => (s.state.trains[0].track = 'ghost')],
    ['one on which none can have been drawn yet', 4, (s) => (s.state.trains[0].track = 'branch', s.state.trains[0].hidden = true)],
    ['a direction that there is not', 4, (s) => (s.state.trains[0].direction = 0 as 1)],
    ['another turn', 4, (s) => (s.state.trains[0].arrives = 6)],
    ['a secret', 4, (s) => (s.state.trains[0].hidden = true)],
    ['two trains', 4, (s) => s.state.trains.push(s.state.trains[0])],
    ['a schedule too many', 4, (s) => s.nextTrains.push(7)],
    ['one too few', 4, (s) => s.nextTrains.pop()],
    ['a draw in a turn of the other side', 4, (s) => (s.nextTrains[0] = 8)],
    ['a draw that is overdue', 4, (s) => (s.nextTrains[1] = 3)],
    ['a draw later than it waits', 4, (s) => (s.nextTrains[1] = 15)],
    ['a vehicle pushed before any train came', 4, (s) => (s.state.player.pushed = true)],
    ['the first side still held back a turn later', 6, (s) => (s.state.player.pushed = true)],
    ['a vehicle pushed off the middle of its cell', 5, (s) => (s.state.player.x += 0.25)],
    ['a vehicle pushed off the track', 5, (s) => (s.state.computer.z += 3)],
    ['a push that cost no HP', 5, (s) => (s.hpLost = false)],
  ])('is refused by itself with %s', (_name, turn, change) => {
    const s = copies()[turn];
    expect(fits(s)).toBe(true);
    change(s);
    expect(fits(s)).toBe(false);
  });

  it.each<[string, 3 | 4 | 5 | 6 | 7, 3 | 4 | 5 | 6 | 7, (s: Snapshot) => void]>([
    ['another way', 4, 3, (s) => (s.state.trains[0].direction *= -1)],
    ['no train any more', 4, 3, (s) => (s.state.trains = [])],
    ['another schedule', 4, 3, (s) => (s.nextTrains[1] += s.nextTrains[1] > 7 ? -2 : 2)],
    ['a vehicle free to drive', 6, 5, (s) => (s.state.computer.pushed = false)],
    ['one held back that was not pushed', 7, 6, (s) => (s.state.player.pushed = true, s.hpLost = true)],
  ])('is refused by one who knew better with %s', (_name, now, then, change) => {
    const all = copies();
    const s = all[now];
    expect(fits(s, all[then])).toBe(true);
    change(s);
    expect(fits(s, all[then])).toBe(false);
  });
});
