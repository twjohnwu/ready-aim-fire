// Ground that is alight: what lights it and for how long, whom it sets on fire, what puts it out, and who keeps off it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { BurningCell, DriveInput, MatchConfig, Side, Sim, SimEvent, VehicleState } from '../src/contract';
import { createTally } from '../src/awards/tally';
import { Lockstep } from '../src/net/lockstep';
import { Perspective } from '../src/net/perspective';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type TickInput } from '../src/net/protocol';
import { createDuel, createSim, VEHICLES, type Duel, type Snapshot } from '../src/sim';
import type { Barrage } from '../src/sim/barrage';
import { burnScenery, douseGround, isBurning, lightGround } from '../src/sim/burning';
import type { Stage } from '../src/sim/damage';
import { MAPS } from '../src/sim/maps';
import { Builder, strew } from '../src/sim/maps/builder';
import { Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { Tactician, type Drive } from '../src/sim/tactics';
import { generateMap } from '../src/sim/terrain';
import { isOnTrack, type Track } from '../src/sim/train';
import { drive } from '../src/sim/vehicle';
import { aimAt, IDLE, land, ofType, repeatTick, runUntil, stepWhile, throwAt, throwOnto } from './helpers';
import { farmField } from './oldfield';
import { cellOf, guns, HOUSE, line, RANGE, range, wallIn } from './range';
import { copyOf, FIRE_TAMPERS } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const AWAY = Math.PI; // off the map, at nothing
const SPOT = cellOf(20, 30); // far from everybody and everything
const middle = (cell: number) => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });
const under = ({ x, z }: { x: number; z: number }) => cellOf(Math.floor(x), Math.floor(z));

/** Two humans on the range, whose floor has been made of this. */
function duelWith(
  more: Partial<MatchConfig> = {},
  { floor = Block.Grass, fuel = [], barrages = [], tracks = [] }: { floor?: Block; fuel?: number[]; barrages?: Barrage[]; tracks?: Track[] } = {},
): Duel {
  range(barrages, undefined, fuel, tracks);
  const duel = createDuel({
    seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' }, ...more,
  });
  const { kind } = duel.state.terrain;
  kind.forEach((of, cell) => void (of === Block.Wood && (kind[cell] = floor)));
  return duel;
}

/** Shoots at nothing for the side whose turn it is. */
function pass(duel: Duel): void {
  const { turn } = duel.state;
  duel.endMove(turn);
  duel.setAim(turn, AWAY, 0.3);
  duel.fire(turn);
}

/** Plays on, both sides shooting at nothing, until this turn has begun or the match is over. */
function until(duel: Duel, turn: number): SimEvent[] {
  const { state } = duel;
  const events: SimEvent[] = [];
  stepWhile(() => state.turnNumber < turn && state.phase !== 'over', () => {
    if (state.phase === 'move') pass(duel);
    events.push(...duel.step(1 / 60, STILL));
  }, 'no such turn', 20_000);
  return events;
}

/** One fireball of a Molotov of this side comes down on this cell, in its next turn. */
function drop(duel: Duel, cell: number, side: Side = 'player', y = duel.state.terrain.height[cell] + 0.5): SimEvent[] {
  throwAt(duel, side, [{ ...middle(cell), y }]);
  const copy = copyOf(duel);
  copy.state.projectiles[0].fragment = true;
  duel.load(copy);
  return land(duel);
}

const light = ({ state }: Pick<Duel, 'state'> | Pick<Sim, 'state'>, cells: number[], turns = 3, by?: Side) => {
  state.burning = cells.map((cell): BurningCell => ({ cell, until: state.turnNumber + turns, ...(by && { by }) })).sort((a, b) => a.cell - b.cell);
};
const burns = (events: SimEvent[]) => ofType(events, 'burn').map(({ side, stacks }) => [side, stacks]);
const put = (v: VehicleState, cell: number) => void Object.assign(v, middle(cell));

/** Drives on until `done`. */
function go(duel: Duel, side: Side, way: DriveInput, done: () => boolean): SimEvent[] {
  const events: SimEvent[] = [];
  stepWhile(() => !done(), () => events.push(...duel.step(1 / 60, { ...STILL, [side]: way })), 'it does not get there', 600);
  return events;
}

describe('what lights the ground', () => {
  const fireballs = (events: SimEvent[]) => ofType(events, 'impact').filter((e) => e.shell === 'molotov' && e.radius > 0);
  const sources: [string, (floor: Block, seed: number) => { duel: Duel; events: SimEvent[] }][] = [
    ['a Molotov', (floor, seed) => {
      const duel = duelWith({ playerShell: 'molotov', seed }, { floor });
      return { duel, events: throwOnto(duel, 'player', [{ ...middle(SPOT), y: 3.01 }]) };
    }],
    ['a fuel tank', (floor, seed) => {
      const duel = duelWith({ seed }, { floor, fuel: [SPOT] });
      return { duel, events: throwOnto(duel, 'player', [{ ...middle(SPOT), y: 3.01 }]) };
    }],
  ];

  it.each(sources)('the fireballs of %s, on grass, each the cell that it comes down on', (_name, shot) => {
    for (let seed = 1; seed <= 5; seed++) {
      const { duel, events } = shot(Block.Grass, seed);
      const balls = fireballs(events);
      const lit = ofType(events, 'groundLit');
      expect(balls.length).toBe(4);
      expect(duel.state.burning.length).toBeGreaterThan(0);
      expect(lit.flatMap(({ cells }) => cells).sort((a, b) => a - b)).toEqual(duel.state.burning.map(({ cell }) => cell)); // one event for each, in the order of the cells
      for (const { cells: [cell], until: last } of lit) {
        expect(last).toBe(4);
        const { x, z } = middle(cell);
        expect(balls.some(({ pos }) => Math.abs(pos.x - x) < 0.7 && Math.abs(pos.z - z) < 0.7), `seed ${seed}`).toBe(true);
      }
    }
  });

  const OTHER = Object.values(Block).filter((kind): kind is Block => typeof kind === 'number' && kind !== Block.Grass);
  it.each(sources)('those of %s light nothing on any other ground', (_name, shot) => {
    for (const floor of OTHER) {
      const { duel, events } = shot(floor, 1);
      expect([ofType(events, 'groundLit'), duel.state.burning], Block[floor]).toEqual([[], []]);
    }
  });

  it('not the bottle itself, nor any other shell or fire of a vehicle', () => {
    for (const playerShell of ['shell', 'lance', 'boulder', 'rooster', 'bomb1910', 'mjolnir', 'sword'] as const) {
      const duel = duelWith({ playerShell });
      expect(ofType(throwOnto(duel, 'player', [{ ...middle(SPOT), y: 3.01 }]), 'groundLit'), playerShell).toEqual([]);
    }
    const duel = duelWith({ playerShell: 'molotov' });
    throwAt(duel, 'player', [{ ...middle(SPOT), y: 3.01 }]);
    stepWhile(() => !duel.state.projectiles.some((p) => p.fragment), () => void duel.step(1 / 60, STILL));
    expect(duel.state.burning).toEqual([]);
  });

  it('a tree that a fireball strikes is felled, and is no grass; a standing sword is on some', () => {
    const duel = duelWith({ playerShell: 'molotov' });
    const { state } = duel;
    Object.assign(state.terrain.height, { [SPOT]: 8 });
    Object.assign(state.terrain.kind, { [SPOT]: Block.Leaf });
    const events = drop(duel, SPOT);
    expect([state.terrain.kind[SPOT], ofType(events, 'groundLit')]).toEqual([Block.Grass, []]);
    until(duel, 3);
    state.obstacles = [{ kind: 'sword', cell: SPOT }];
    expect(ofType(drop(duel, SPOT, 'player', 5.5), 'groundLit')).toEqual([{ type: 'groundLit', cells: [SPOT], until: 6 }]);
  });

  it('on the maps: those with grass can burn', () => {
    const grassy = Object.keys(MAPS).filter((map) => generateMap(map as keyof typeof MAPS, mulberry32(1)).terrain.kind.includes(Block.Grass));
    expect(grassy.sort()).toEqual([
      'airport', 'battlefield', 'beach', 'city', 'downtown', 'farm', 'forest', 'highway', 'hongkong', 'paris', 'railway', 'river',
      'shanghai', 'taipei', 'tokyo',
    ]);
  });
});

describe('how long it burns', () => {
  it('through the next two turns, and it is out as the one after them begins', () => {
    const duel = duelWith({ playerShell: 'molotov' });
    const { state } = duel;
    drop(duel, SPOT);
    expect(state.turnNumber).toBe(1);
    for (const turn of [2, 3]) {
      expect(ofType(until(duel, turn), 'groundOut')).toEqual([]);
      expect(state.burning, `turn ${turn}`).toEqual([{ cell: SPOT, until: 4, by: 'player' }]);
    }
    const events = until(duel, 4);
    expect([ofType(events, 'groundOut'), state.burning]).toEqual([[{ type: 'groundOut', cells: [SPOT] }], []]);
    expect(events.findIndex((e) => e.type === 'groundOut')).toBe(events.findIndex((e) => e.type === 'phase' && e.phase === 'move') + 1);
  });

  it('one that is alight has its time from the last fireball on, and is there once', () => {
    const duel = duelWith({ playerShell: 'molotov', pvp: { computerShell: 'molotov' } });
    const { state } = duel;
    drop(duel, SPOT);
    expect(ofType(drop(duel, SPOT, 'computer'), 'groundLit')).toEqual([{ type: 'groundLit', cells: [SPOT], until: 5 }]);
    expect(state.burning).toEqual([{ cell: SPOT, until: 5, by: 'computer' }]); // and is of who threw that one
    expect(ofType(until(duel, 4), 'groundOut')).toEqual([]);
    expect(ofType(until(duel, 5), 'groundOut')).toEqual([{ type: 'groundOut', cells: [SPOT] }]);
  });

  it('it spreads to nothing, and harms no tree, sword or building', () => {
    const duel = duelWith();
    const { state } = duel;
    const [tree, sword] = [cellOf(24, 10), SPOT + 1];
    state.obstacles = [{ kind: 'sword', cell: sword }];
    light(duel, [SPOT, sword, tree + 1, cellOf(HOUSE.x0 - 1, HOUSE.z0)]);
    const before = structuredClone([state.burning, state.obstacles, state.terrain]);
    const events = until(duel, 3);
    expect([state.burning, state.obstacles, state.terrain]).toEqual(before);
    expect([ofType(events, 'groundLit'), duel.save().lost]).toEqual([[], [0]]);
  });

  it.each<['shell' | 'boulder' | 'bomb1910', number]>([['shell', 2], ['boulder', 2], ['bomb1910', 5]])('a crater of a %s puts it out, but not the next cell', (playerShell, radius) => {
    const duel = duelWith({ playerShell });
    light(duel, [SPOT, SPOT + radius + 1]);
    const events = throwOnto(duel, 'player', [{ ...middle(SPOT), y: 3.01 }]);
    expect(duel.state.terrain.crater[SPOT]).toBe(1);
    expect(ofType(events, 'groundOut')).toEqual([{ type: 'groundOut', cells: [SPOT] }]);
    expect(duel.state.burning.map(({ cell }) => cell)).toEqual([SPOT + radius + 1]);
    expect(events.findIndex((e) => e.type === 'groundOut')).toBe(events.findIndex((e) => e.type === 'terrainChanged') + 1);
  });

  it('rubble that comes down on it puts it out', () => {
    const duel = duelWith({ playerShell: 'boulder', playerVehicle: 'trebuchet' });
    const cell = cellOf(HOUSE.x0, HOUSE.z0);
    // As if the grass had been alight under a wall that is about to fall.
    duel.state.burning = [{ cell, until: 4 }];
    const copy = copyOf(duel);
    copy.lost = copy.lostBefore = [2];
    duel.load(copy);
    const events = throwOnto(duel, 'player', [{ ...middle(cell - 1), y: 3.01 }]);
    expect([duel.state.terrain.kind[cell], ofType(events, 'collapse').length]).toEqual([Block.Rubble, 1]);
    expect([ofType(events, 'groundOut'), duel.state.burning]).toEqual([[{ type: 'groundOut', cells: [cell] }], []]);
  });

  it.each([Block.Water, Block.Rubble, Block.Scorched, Block.Dirt])('nothing burns on where there is no grass any more: kind %i', (kind) => {
    const duel = duelWith();
    light(duel, [SPOT, SPOT + 1]);
    duel.state.terrain.kind[SPOT] = kind;
    const events: SimEvent[] = [];
    const stage: Stage = { state: duel.state, emit: (e) => events.push(e) };
    douseGround(stage);
    expect([duel.state.burning.map(({ cell }) => cell), events]).toEqual([[SPOT + 1], [{ type: 'groundOut', cells: [SPOT] }]]);
    lightGround(stage, SPOT);
    expect(duel.state.burning.length).toBe(1);
  });

  it('the scenery on a cell burns with it, and only that', () => {
    const { state } = duelWith();
    const next = { kind: 'bush', cell: SPOT + 1 } as const;
    state.scenery = [{ kind: 'umbrella', cell: SPOT }, next];
    const before = { ...structuredClone(state), scenery: [next] };
    const events: SimEvent[] = [];
    burnScenery({ state, emit: (e) => events.push(e) }, SPOT);
    expect(state).toEqual(before);
    expect(events).toEqual([{ type: 'sceneryBroken', cell: SPOT, kind: 'umbrella', cause: 'fire' }]);
  });
});

describe('whom it sets on fire', () => {
  it('who stands on it as the own turn begins: at once with the other fires, for as long as a fireball does', () => {
    const duel = duelWith();
    const { player } = duel.state;
    until(duel, 2);
    light(duel, [under(player)]);
    const events = until(duel, 3);
    const at = events.findIndex((e) => e.type === 'burn');
    expect(events.slice(at - 1)).toMatchObject([
      { type: 'phase', turn: 'player', phase: 'move' }, { type: 'burn', side: 'player', stacks: 1 },
      { type: 'damage', side: 'player', amount: 200, cause: 'burn' },
    ]);
    expect([player.burnStacks, player.burnTurnsLeft]).toEqual([1, 3]);
    put(player, SPOT);
    const rest = until(duel, 8);
    expect(ofType(rest, 'damage').map(({ amount }) => amount)).toEqual([200, 200, 200]); // four in all
    expect(burns(rest)).toEqual([['player', 0]]);
  });

  it('a fireball that lands on a vehicle comes to the same', () => {
    const [ground, ball] = [duelWith(), duelWith({ pvp: { computerShell: 'molotov' } })];
    until(ground, 2);
    light(ground, [under(ground.state.player)], 2);
    until(ball, 2);
    ball.state.terrain.kind.fill(Block.Dirt); // it leaves no fire on the ground
    drop(ball, under(ball.state.player), 'computer', 6);
    const told = [ground, ball].map((duel) => {
      const { player } = duel.state;
      const [began, later] = [until(duel, 3), until(duel, 8)];
      expect([player.burnStacks, player.burnTurnsLeft]).toEqual([0, 0]);
      return [...began, ...later].flatMap((e) => (e.type === 'damage' ? [[e.side, e.amount, e.cause, e.hpAfter]] : []));
    });
    expect(told[0].length).toBe(4);
    expect(told[1]).toEqual(told[0]);
  });

  it('not the other side as that turn begins, nor who stands beside it with half of the hull on it', () => {
    const duel = duelWith();
    const { player, computer } = duel.state;
    until(duel, 2);
    light(duel, [under(computer), under(player) + 1, under(player) - 1]);
    expect(burns(until(duel, 3))).toEqual([]);
  });

  it('who burns already burns stronger, and as long as at first, up to three times', () => {
    for (const [had, has] of [[1, 2], [2, 3], [3, 3]]) {
      const duel = duelWith();
      const { player } = duel.state;
      until(duel, 2);
      light(duel, [under(player)]);
      Object.assign(player, { burnStacks: had, burnTurnsLeft: 1 }); // it would go out now
      expect(burns(until(duel, 3))).toEqual([['player', has]]);
      expect([player.burnStacks, player.burnTurnsLeft]).toEqual([has, 3]);
    }
  });

  it('who ends a move there, with four turns to burn', () => {
    const duel = duelWith();
    const { state } = duel;
    const goal = under(state.player) + 4;
    light(duel, [goal]);
    const way = go(duel, 'player', { x: 1, z: 0 }, () => under(state.player) === goal);
    expect(burns(way)).toEqual([]);
    duel.endMove('player');
    const events = duel.step(1 / 60, STILL);
    expect([burns(events), ofType(events, 'damage')]).toEqual([[['player', 1]], []]);
    expect([state.player.burnTurnsLeft, duel.save().shots.groundLit]).toEqual([4, ['player']]);
  });

  it('not who drives through', () => {
    const duel = duelWith();
    const { state } = duel;
    const from = under(state.player);
    light(duel, [1, 2, 3, 4].map((i) => from + i), 2);
    const events = go(duel, 'player', { x: 1, z: 0 }, () => under(state.player) === from + 5);
    events.push(...until(duel, 3));
    expect([burns(events), ofType(events, 'damage')]).toEqual([[], []]);
  });

  it('once for a turn that begins there, when the vehicle stays; again for one that drives to another such place', () => {
    for (const drives of [false, true]) {
      const duel = duelWith();
      const { state } = duel;
      until(duel, 2);
      const from = under(state.player);
      light(duel, [from, from + 4]);
      const events = until(duel, 3);
      if (drives) events.push(...go(duel, 'player', { x: 1, z: 0 }, () => under(state.player) === from + 4));
      duel.endMove('player');
      events.push(...duel.step(1 / 60, STILL));
      expect(burns(events)).toEqual(drives ? [['player', 1], ['player', 2]] : [['player', 1]]);
    }
  });

  it('who ends a dodge there, as the last shot is down, and not who only stood there meanwhile', () => {
    for (const drives of [true, false]) {
      const duel = duelWith();
      const { state } = duel;
      const { computer } = state;
      const from = under(computer);
      light(duel, [from - 1, from - 3], 2);
      if (!drives) put(computer, from - 3);
      duel.endMove('player');
      duel.setAim('player', AWAY, 0.8);
      duel.fire('player');
      const events: SimEvent[] = [];
      if (drives) events.push(...go(duel, 'computer', { x: -1, z: 0 }, () => under(computer) === from - 3));
      expect([state.projectiles.length, burns(events), duel.save().driven]).toEqual([1, [], drives]); // through the first one, and still under way
      const rest = land(duel);
      expect(burns(rest)).toEqual(drives ? [['computer', 1]] : []);
      expect([state.phase, state.turnNumber, computer.burnTurnsLeft, duel.save().driven]).toEqual(['flight', 1, drives ? 4 : 0, false]);
    }
  });

  it.each<Side>(['player', 'computer'])('the %s, pushed there by a train, and not where the train has met it', (side) => {
    const duel = duelWith({}, { tracks: [line()] });
    until(duel, 4);
    duel.state.trains[0].direction = 1;
    const v = duel.state[side];
    put(v, cellOf(14, 34));
    light(duel, side === 'player' ? [cellOf(17, 34)] : [cellOf(14, 34), cellOf(17, 34)]);
    const events = until(duel, 5);
    expect([v.x, burns(events)]).toEqual([17.5, [[side, 1]]]);
    expect(events.findIndex((e) => e.type === 'burn')).toBeGreaterThan(events.findIndex((e) => e.type === 'pushed'));
    expect([v.burnTurnsLeft, duel.save().shots.groundLit]).toEqual([4, [side]]);
    duel.endMove('player'); // it could not drive
    expect(burns(duel.step(1 / 60, STILL))).toEqual([]);
  });

  it('comes before the fires, the salvos and the trains of that turn, and all are one step', () => {
    const at = cellOf(14, 34);
    const duel = duelWith({}, { tracks: [line()], barrages: [guns([at], { rounds: [2, 2] })] });
    until(duel, 4);
    duel.state.trains[0].direction = 1;
    put(duel.state.player, at);
    duel.state.player.hp = 1700;
    Object.assign(duel.state.computer, { hp: 200, burnStacks: 1, burnTurnsLeft: 2 });
    light(duel, [at]);
    const events = until(duel, 5);
    expect(events.flatMap((e): unknown[] => (e.type === 'burn' ? [[e.side, 'lit']] : e.type === 'damage' ? [[e.side, e.cause, e.hpAfter]] : e.type === 'groundOut' ? ['out'] : [])))
      .toEqual([['player', 'lit'], ['computer', 'burn', 0], ['player', 'burn', 1500], 'out', ['player', 'salvo', 1000], ['player', 'train', 0]]);
    expect([duel.state.phase, duel.state.winner]).toEqual(['over', 'player']);
  });

  it('the computer too, at the end of its move', () => {
    range([]);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty: 'hard' });
    vi.spyOn(Tactician.prototype, 'planDrive').mockReturnValue({ x: -1, z: 0, distance: 3, time: 4 });
    vi.spyOn(Tactician.prototype, 'evasion').mockReturnValue(null);
    const { state } = sim;
    state.terrain.kind.fill(Block.Grass);
    const from = under(state.computer);
    light(sim, [from - 1, from - 3]);
    sim.endMove();
    sim.setAim(AWAY, 0.3);
    sim.fire();
    const events = runUntil(sim, () => state.turn === 'computer' && state.phase === 'aim');
    expect([under(state.computer), burns(events), state.computer.burnTurnsLeft]).toEqual([from - 3, [['computer', 1]], 4]);
  });

  it('the computer too, on easy, at the end of a dodge', () => {
    range([]);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance' });
    sim.state.terrain.kind.fill(Block.Grass);
    light(sim, [...Array(MAP_W * MAP_D).keys()], 2);
    sim.state.computer.hp /= 3; // hurt, it dodges now and then
    const { x } = sim.state.computer;
    const log: SimEvent[] = [];
    for (let i = 0; i < 60 && sim.state.computer.x === x; i++) {
      sim.endMove();
      sim.setAim(AWAY, 0.8);
      sim.fire();
      log.length = 0;
      log.push(...runUntil(sim, () => sim.state.projectiles.length === 0));
      if (sim.state.computer.x !== x) break;
      runUntil(sim, () => sim.state.turn === 'player' && sim.state.phase === 'move');
      light(sim, [...Array(MAP_W * MAP_D).keys()], 2);
      Object.assign(sim.state.player, { hp: 3000 });
      Object.assign(sim.state.computer, { hp: 1000, burnStacks: 0, burnTurnsLeft: 0 });
    }
    expect(sim.state.computer.x).not.toBe(x);
    expect(burns(log)).toEqual([['computer', 1]]);
  });
});

describe('whose fire the ground is', () => {
  it('that of the side whose shot has lit it, itself or by a tank, and nobody\'s where the map has broken the tank', () => {
    const owners = (duel: Duel) => {
      expect(duel.state.burning.length).toBeGreaterThan(0);
      return new Set(duel.state.burning.map(({ by }) => by));
    };
    const bottle = duelWith({ playerShell: 'molotov' });
    throwOnto(bottle, 'player', [{ ...middle(SPOT), y: 3.01 }]);
    expect(owners(bottle)).toEqual(new Set(['player']));
    const tank = duelWith({}, { fuel: [SPOT] });
    until(tank, 2);
    throwOnto(tank, 'computer', [{ ...middle(SPOT), y: 3.01 }]);
    expect(owners(tank)).toEqual(new Set(['computer']));
    const salvo = duelWith({}, { fuel: [SPOT], barrages: [guns([SPOT], { rounds: [1, 1] })] });
    const { state } = salvo;
    stepWhile(() => state.burning.length === 0, () => {
      if (state.phase === 'move' && state.fuel.length > 0) pass(salvo);
      salvo.step(1 / 60, STILL);
    }, 'no salvo', 20_000);
    expect(owners(salvo)).toEqual(new Set([undefined]));
    expect(state.burning.every((lit) => !('by' in lit))).toBe(true);
  });

  /** The computer dodges onto ground of this side while a shot of the player is in the air: what the player gets for it. */
  function dodged(by: Side | undefined) {
    const duel = duelWith();
    const { state } = duel;
    const goal = under(state.computer) - 3;
    light(duel, [goal], 1, by);
    duel.endMove('player');
    duel.setAim('player', AWAY, 0.8);
    duel.fire('player');
    const events = go(duel, 'computer', { x: -1, z: 0 }, () => under(state.computer) === goal);
    events.push(...land(duel), ...until(duel, 2));
    const { add } = createTally({ vehicle: 'abrams', computerVehicle: 'abrams', mode: 'pvp' }).count(events, { turnNumber: 2, hp: 1, maxHp: 1, harmed: 0 });
    return { fires: ofType(events, 'burn'), lost: ofType(events, 'damage').reduce((sum, { amount }) => sum + amount, 0), counted: add.damage ?? 0 };
  }
  const FIRE = { type: 'burn', side: 'computer', stacks: 1 } as const;

  it.each([['the map', undefined], ['the one that dodges', 'computer']] as const)('who dodges onto that of %s does not burn by the shot in the air: its damage counts for no award', (_name, by) => {
    expect(dodged(by)).toEqual({ fires: [{ ...FIRE, by: by ?? null }], lost: 200, counted: 0 });
  });

  it('who dodges onto that of the shooter burns by it', () => {
    expect(dodged('player')).toEqual({ fires: [{ ...FIRE, by: 'player' }], lost: 200, counted: 200 });
  });

  /** The same ground, by who stops there and when: what is told of the fire, and what the player gets for the damage of it. */
  const STOPS: [string, (by: Side | undefined) => SimEvent[]][] = [
    ['at the end of its own move', (by) => {
      const duel = duelWith();
      const { state } = duel;
      until(duel, 2);
      const goal = under(state.computer) - 3;
      light(duel, [goal], 2, by);
      const events = go(duel, 'computer', { x: -1, z: 0 }, () => under(state.computer) === goal);
      pass(duel);
      return [...events, ...until(duel, 3)];
    }],
    ['as its turn begins', (by) => {
      const duel = duelWith();
      light(duel, [under(duel.state.computer)], 2, by);
      return until(duel, 2);
    }],
    ['pushed there by a train', (by) => {
      const track = line();
      const duel = duelWith({}, { tracks: [track] });
      const { state } = duel;
      stepWhile(() => state.trains.length === 0, () => (state.phase === 'move' && pass(duel), duel.step(1 / 60, STILL)), 'no train', 20_000);
      const { arrives } = state.trains[0];
      until(duel, arrives - 1);
      put(state.player, cellOf(5, 5));
      put(state.computer, cellOf(30, 34));
      light(duel, Array.from({ length: MAP_W }, (_, x) => cellOf(x, 34)), 3, by);
      return until(duel, arrives + 1);
    }],
  ];
  it.each(STOPS)('a vehicle that is on it %s burns by who lit it, and counts for that side alone', (_name, stop) => {
    for (const by of ['player', 'computer', undefined] as const) {
      const events = stop(by);
      const fires = ofType(events, 'burn').filter(({ side, stacks }) => side === 'computer' && stacks > 0);
      expect(fires.length, `${by}`).toBeGreaterThan(0);
      expect(new Set(fires.map((e) => e.by)), `${by}`).toEqual(new Set([by ?? null]));
      const lost = ofType(events, 'damage').reduce((sum, { side, amount, cause }) => sum + (side === 'computer' && cause === 'burn' ? amount : 0), 0);
      const { add } = createTally({ vehicle: 'abrams', computerVehicle: 'abrams', mode: 'pvp' }).count(events, { turnNumber: 2, hp: 1, maxHp: 1, harmed: 0 });
      expect(lost).toBeGreaterThan(0);
      expect(add.damage ?? 0, `${by}`).toBe(by === 'player' ? lost : 0);
    }
  });

  it('is told to each player as it is on that device', () => {
    const { state } = duelWith();
    const seen = (by: Side | null | undefined) => new Perspective(state, 'computer').event({ ...FIRE, ...(by !== undefined && { by }) });
    expect([seen('player'), seen('computer'), seen(null), seen(undefined)]).toEqual([
      { ...FIRE, side: 'player', by: 'computer' }, { ...FIRE, side: 'player', by: 'player' }, { ...FIRE, side: 'player', by: null }, { ...FIRE, side: 'player' },
    ]);
  });

  it('is in the copy and the hash of a match, and is seen from the other side as its own', () => {
    const [mine, theirs] = (['player', 'computer'] as const).map((by) => {
      const duel = duelWith();
      light(duel, [SPOT], 3, by);
      return duel;
    });
    expect(mine.hash()).not.toBe(theirs.hash());
    const other = duelWith();
    other.load(copyOf(mine));
    expect([other.state.burning, other.hash()]).toEqual([[{ cell: SPOT, until: 4, by: 'player' }], mine.hash()]);
    expect((['player', 'computer'] as const).map((local) => new Perspective(mine.state, local).state.burning[0].by)).toEqual(['player', 'computer']);
  });
});

describe('a fire that destroys as the turn begins', () => {
  function end(hp: Record<Side, number>, more: Partial<MatchConfig> = {}) {
    const duel = duelWith(more);
    const { state } = duel;
    until(duel, 2);
    state.player.hp = hp.player;
    state.computer.hp = hp.computer;
    Object.assign(state.computer, { burnStacks: 1, burnTurnsLeft: 2 }); // from before
    light(duel, [under(state.player)]);
    return { duel, state, events: until(duel, 3) };
  }

  it('the side whose turn it is: the other one wins', () => {
    const { state, events } = end({ player: 200, computer: 3000 });
    expect([state.phase, state.winner, state.turnNumber]).toEqual(['over', 'computer', 3]);
    expect(events.at(-1)).toEqual({ type: 'over', winner: 'computer' });
  });

  it('both: the side whose turn begins wins, after all of it has been applied', () => {
    const { state, events } = end({ player: 200, computer: 200 });
    expect([state.phase, state.winner]).toEqual(['over', 'player']);
    expect(ofType(events, 'damage').map(({ side, hpAfter }) => [side, hpAfter])).toEqual([['computer', 0], ['player', 0]]);
  });

  it('a Kamikaze Tank splits, and its bike does not burn', () => {
    const { duel, state } = end({ player: 200, computer: 3000 }, { playerVehicle: 'runner' });
    const { player } = state;
    expect([player.id, player.hp, player.burnStacks, state.winner]).toEqual(['runnerBike', VEHICLES.runnerBike.maxHp, 0, null]);
    duel.endMove('player');
    expect(burns(duel.step(1 / 60, STILL))).toEqual([]);
  });

  it('puts sudden death off, as any HP lost does', () => {
    const duel = duelWith();
    until(duel, 2);
    duel.state.quietTurns = 28;
    light(duel, [under(duel.state.player)]);
    until(duel, 4);
    expect([duel.state.winner, duel.state.quietTurns]).toEqual([null, 0]);
  });
});

describe('the computer and burning ground', () => {
  function scene(change: (sim: Sim) => void = () => {}) {
    range([]);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', difficulty: 'hell' });
    put(sim.state.player, cellOf(20, 30));
    put(sim.state.computer, cellOf(44, 30));
    change(sim);
    return sim;
  }
  const ground = new Uint8Array(MAP_W * MAP_D).fill(3);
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

  it.each(['hard', 'hell'] as const)('%s leaves it for a place as good, and for one without its cover', (mode) => {
    const sim = scene();
    expect(brainOf(sim, mode).planDrive()).toBeNull(); // flat ground: nowhere is better
    light(sim, [under(sim.state.computer)]);
    const plan = brainOf(sim, mode).planDrive();
    expect(plan).not.toBeNull();
    expect(isBurning(sim.state, endOf(sim, plan))).toBe(false);
    // Behind a wall it stays, once it is where it likes to be, but not when all that is behind the wall burns.
    const { terrain } = sim.state;
    for (let z = 26; z <= 34; z++) terrain.height[cellOf(38, z)] = 8;
    sim.state.burning = [];
    for (let i = 0, plan = brainOf(sim, mode).planDrive(); plan; plan = brainOf(sim, mode).planDrive()) {
      if (++i > 10) throw new Error('it never stays');
      Object.assign(sim.state.computer, endOf(sim, plan));
    }
    expect(sim.state.computer.x).toBeGreaterThan(38);
    light(sim, [...Array(MAP_W * MAP_D).keys()].filter((c) => Math.abs(middle(c).z - 30.5) < 5 && middle(c).x > 38));
    expect(isBurning(sim.state, endOf(sim, brainOf(sim, mode).planDrive()))).toBe(false);
  });

  it.each(['hard', 'hell'] as const)('%s does not end a move on it', (mode) => {
    const sim = scene(({ state: { terrain, computer } }) => void (terrain.crater[under(computer)] = 1));
    const first = endOf(sim, brainOf(sim, mode).planDrive());
    expect(first.x).not.toBe(sim.state.computer.x); // out of the crater
    light(sim, [under(first)]);
    const other = endOf(sim, brainOf(sim, mode).planDrive());
    expect(other.x).not.toBe(sim.state.computer.x);
    expect(isBurning(sim.state, other)).toBe(false);
  });

  it.each(['hard', 'hell'] as const)('%s leaves it also when it cannot drive as far as it would like to', (mode) => {
    const sim = scene(({ state }) => {
      put(state.computer, cellOf(46, 30));
      wallIn(state.terrain);
    });
    expect(brainOf(sim, mode).planDrive()).toBeNull();
    light(sim, [28, 29, 30, 31].flatMap((z) => [44, 45, 46, 47, 48].map((x) => cellOf(x, z))));
    const plan = brainOf(sim, mode).planDrive();
    expect(plan).not.toBeNull();
    expect(plan!.distance).toBeLessThan(3);
    expect(isBurning(sim.state, endOf(sim, plan))).toBe(false);
  });

  it.each([
    ['hard', 'to a wall', true], ['hell', 'to a wall', true], ['hard', 'across the field', false], ['hell', 'across the field', false],
  ] as const)('%s stops on the one safe cell on its way %s, though the way ends on fire', (mode, _way, walled) => {
    const sim = scene(({ state }) => {
      put(state.computer, cellOf(46, 30));
      if (walled) wallIn(state.terrain);
    });
    const safe = cellOf(46, 31);
    light(sim, [...Array(MAP_W * MAP_D).keys()].filter((cell) => cell !== safe));
    const plan = brainOf(sim, mode).planDrive();
    expect(plan).not.toBeNull();
    expect([plan!.distance < 3, under(endOf(sim, plan))]).toEqual([true, safe]);
  });

  it('hell does not back onto it', () => {
    const sim = scene(({ state }) => put(state.computer, cellOf(24, 30)));
    const first = endOf(sim, brainOf(sim, 'hell').retreat());
    light(sim, [under(first)]);
    const plan = brainOf(sim, 'hell').retreat();
    expect(plan).not.toBeNull();
    expect([isBurning(sim.state, first), isBurning(sim.state, endOf(sim, plan))]).toEqual([true, false]);
  });

  it('hell dodges to the other side of a shot when one burns and both are as near', () => {
    const way = (cells: number[]) => {
      const sim = scene();
      light(sim, cells);
      const asked = vi.spyOn(Tactician.prototype, 'evasion');
      sim.endMove();
      aimAt(sim);
      sim.fire();
      const plan = asked.mock.results[0].value as Drive;
      asked.mockRestore();
      return { plan, end: endOf(sim, plan), sim };
    };
    const free = way([]);
    expect(free.plan).not.toBeNull();
    const other = way([under(free.end)]);
    expect(other.plan.distance).toBe(free.plan.distance);
    expect([isBurning(other.sim.state, free.end), isBurning(other.sim.state, other.end)]).toEqual([true, false]);
  });

  it('easy plays the same with ground that burns as without, but for what it loses there', () => {
    const play = (alight: boolean) => {
      range([]);
      const sim = createSim({ seed: 4, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance' });
      sim.state.computer.hp /= 3; // it dodges now and then
      sim.state.terrain.kind.fill(Block.Grass);
      const places: number[][] = [];
      let lit = 0;
      runUntil(sim, () => {
        const { state } = sim;
        const { computer } = state;
        lit = Math.max(lit, computer.burnStacks);
        Object.assign(computer, { hp: 900, burnStacks: 0, burnTurnsLeft: 0 });
        state.player.hp = 3000;
        if (state.turn === 'player' && state.phase === 'move') {
          if (alight) light(sim, [...Array(MAP_W * MAP_D).keys()].filter((c) => c % MAP_W > 32));
          sim.endMove();
          sim.setAim(AWAY, 0.8);
          sim.fire();
        }
        places.push([computer.x, computer.z, computer.yaw, computer.pitch]);
        return state.turnNumber === 13;
      }, 300);
      return { places, lit };
    };
    const [without, with_] = [play(false), play(true)];
    expect(new Set(without.places.map(([x]) => x)).size).toBeGreaterThan(5); // it did drive
    expect(with_.places).toEqual(without.places);
    expect([without.lit, with_.lit]).toEqual([0, 1]);
  });

  it('a look ahead leaves the fires of the match alone, also where a shot is about to dig them up', () => {
    const sim = scene();
    const { state } = sim;
    state.terrain.kind.fill(Block.Grass);
    const all = [...Array(MAP_W * MAP_D).keys()];
    light(sim, all);
    const before = JSON.stringify(state.burning);
    const forecast = vi.spyOn(Projectiles.prototype, 'forecast');
    sim.endMove();
    aimAt(sim);
    sim.fire();
    const { impacts } = forecast.mock.results[0].value as ReturnType<Projectiles['forecast']>;
    expect(impacts.some(({ radius }) => radius === 2)).toBe(true);
    expect(JSON.stringify(state.burning)).toBe(before);
    for (const mode of ['hard', 'hell'] as const) {
      const brain = brainOf(sim, mode);
      brain.retreat();
      brain.planDrive();
      brain.aim(brain.chooseShell());
    }
    expect(JSON.stringify(state.burning)).toBe(before);
  });

  it('a look ahead has a list of its own', () => {
    const { state } = scene();
    state.burning = [{ cell: SPOT, until: 3 }];
    const lists: unknown[] = [];
    const seen = vi.spyOn(Projectiles.prototype, 'step').mockImplementation(function (this: Projectiles) {
      const { state: copy } = (this as unknown as { arena: Stage }).arena;
      lists.push(copy.burning);
      copy.projectiles = [];
    });
    state.projectiles = [{ id: 1, owner: 'player', shell: 'shell', pos: { x: 5, y: 9, z: 5 }, vel: { x: 0, y: 0, z: 0 }, proc: false, fuse: 0, rolling: false, fragment: false }];
    const flight = new Projectiles({ state, world: { terrain: state.terrain, ground }, rng: () => 0, emit: () => {} }, [], 1);
    flight.load({ nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [{ id: 1, damage: 1000, throw: 0 }] });
    flight.forecast(1 / 60);
    seen.mockRestore();
    expect(lists).toEqual([[{ cell: SPOT, until: 3 }]]);
    expect(lists[0]).not.toBe(state.burning);
  });
});

describe('two devices', () => {
  const setup: MatchSetup = {
    seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'mangonel', shell: 'molotov' }, computer: { vehicle: 'abrams', shell: 'molotov' },
  };
  const isTaken = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s: structuredClone(s) }) !== null;
  const TANKS = [cellOf(16, 20), cellOf(14, 34), cellOf(30, 34), cellOf(44, 21), cellOf(48, 34)];
  /** Grass from edge to edge, with tanks, a battery that strikes some of them, and a train. */
  const meadow = () => range(
    [guns([cellOf(16, 21), cellOf(44, 21)], { rounds: [1, 2] })], { first: { x: 10, z: 30 }, second: { x: 50, z: 30 } }, TANKS,
    [line({ lanes: [28, 31], rounds: [1, 2] })], Block.Grass,
  );

  /** Both shoot at each other, or change shells now and then, and drive about, in every third match towards what burns, and in every third not at all: they stay on the track. `each` is told of every moment and all that was done. */
  function fight(match: MatchSetup, each: (duel: Duel, tick: number, inputs: Record<Side, Map<number, TickInput>>) => void): SimEvent[] {
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    const dice = mulberry32(match.seed + 77);
    const events: SimEvent[] = [];
    const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
    let ways: Record<Side, DriveInput> = STILL;
    for (let tick = 0; state.phase !== 'over' && state.turnNumber < 11;) {
      if (tick > 20_000) throw new Error('no end');
      if (tick % 25 === 0 && match.seed % 3 > 0) ways = { player: { x: dice() * 2 - 1, z: dice() * 2 - 1 }, computer: { x: dice() * 2 - 1, z: dice() * 2 - 1 } };
      if (match.seed % 3 === 1 && state.phase === 'move' && state.burning.length > 0) {
        const v = state[state.turn];
        const [goal] = state.burning.map(({ cell }) => ({ x: middle(cell).x - v.x, z: middle(cell).z - v.z })).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
        const far = Math.max(1, Math.hypot(goal.x, goal.z));
        ways = { ...STILL, [state.turn]: { x: goal.x / far, z: goal.z / far } };
      }
      events.push(...duel.step(1 / 60, ways));
      for (const side of ['player', 'computer'] as const) inputs[side].set(tick, { drive: [ways[side].x, ways[side].z] });
      if (state.phase === 'move' && dice() < 0.02) {
        const { turn } = state;
        const [me, foe] = [state[turn], state[turn === 'player' ? 'computer' : 'player']];
        const shell = dice() < 0.8 ? 'molotov' : 'shell';
        duel.changeShell(turn, shell);
        duel.endMove(turn);
        const aim = boundAim(Math.atan2(foe.x - me.x, foe.z - me.z) + (dice() - 0.5) * 0.2, 0.05 + dice() * 0.4);
        duel.setAim(turn, ...aim);
        duel.fire(turn);
        inputs[turn].get(tick)!.acts = [{ shell }, 'endMove', { aim }, 'fire'];
      }
      each(duel, ++tick, inputs);
    }
    return events;
  }

  it('play the same match, also one that gets it while ground burns', () => {
    meadow();
    let joined = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const match = { ...setup, seed };
      const hashes: number[] = [];
      // One that joins as much burns, and one as the ground has lit somebody: from there on both go on as the original does.
      const others: { duel: Duel; told: SimEvent[] }[] = [];
      let hasLit = false;
      const events = fight(match, (duel, tick, inputs) => {
        hashes.push(duel.hash());
        for (const other of others) {
          other.told.push(...repeatTick(other.duel, inputs, tick - 1));
          if (other.duel.hash() !== duel.hash()) throw new Error(`gone another way, seed ${seed}, tick ${tick}`);
        }
        const lights = !hasLit && duel.save().shots.groundLit.length > 0;
        hasLit ||= lights;
        if (!lights && (others.length > 0 || duel.state.burning.length < 4)) return;
        joined++;
        const copy = copyOf(duel);
        expect(isTaken(copy)).toBe(true);
        const other = createDuel(duelOf(match));
        other.load(copy);
        expect(other.hash()).toBe(duel.hash());
        expect(other.state).toEqual(duel.state);
        others.push({ duel: other, told: [] });
      });
      for (const { told } of others) expect(told).toEqual(events.slice(events.length - told.length));
      expect(others.some(({ told }) => ofType(told, 'burn').length > 0)).toBe(true);
      expect(ofType(events, 'groundLit').length).toBeGreaterThan(0);
      let tick = 0;
      fight(match, (duel) => void expect(duel.hash()).toBe(hashes[tick++]));
    }
    expect(joined).toBeGreaterThan(4);
  }, 60_000);

  it('take a copy after every step, and none that was tampered with', () => {
    meadow();
    const tampered: Record<string, { all: number; undone: number }> = {};
    const seen = { lit: 0, stopped: 0, pushed: 0, dodged: 0, out: 0 };
    for (let seed = 1; seed <= 12; seed++) {
      const vehicles = (['mangonel', 'abrams', 'runner'] as const);
      const match: MatchSetup = { ...setup, seed, player: { vehicle: vehicles[seed % 3], shell: 'molotov' }, computer: { vehicle: vehicles[(seed + 1) % 3], shell: 'molotov' } };
      const world = mapOf(match);
      const luck = mulberry32(seed + 900);
      const known: { tick: number; match: Snapshot }[] = [{ tick: 0, match: structuredClone(createDuel(duelOf(match)).save()) }];
      const events = fight(match, (duel, tick, inputs) => {
        const s = duel.save();
        if (tick % 60 === 0) known.unshift({ tick, match: structuredClone(s) });
        const then = known[tick % Math.min(5, known.length)];
        const { state, shots: { groundLit } } = s;
        if (groundLit.length > 0) {
          if (state.phase === 'move') seen.pushed++;
          if (state.phase === 'flight' && groundLit.some((of) => of === state.turn && !state[of].pushed)) seen.stopped++;
          if (state.phase === 'flight' && groundLit.some((of) => of !== state.turn && !state[of].pushed)) seen.dodged++;
        }
        if (!isTaken(s) || !isCopyOf(s, match, RANGE, world, tick % 10 ? then.match : undefined) || (tick % 5 === 0 && !isCopyOf(s, match, RANGE, world, s))) {
          throw new Error(`refused, seed ${seed}, tick ${tick}, from ${then.tick}: ${JSON.stringify({ ...s, terrain: null })}`);
        }
        if (state.burning.length === 0 || luck() > (groundLit.length > 0 ? 0.02 : 0.004)) return;
        const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
        Object.assign(guest, { tick, agreed: then, inputs, repairDue: true });
        const takes = (t: Snapshot) => isTaken(t) && guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(t) });
        const honest = JSON.stringify(s);
        for (const [kind, tamper] of Object.entries(FIRE_TAMPERS)) {
          const t = JSON.parse(honest) as Snapshot;
          tamper(t, world, luck);
          if (JSON.stringify(t) === honest) continue;
          const tally = (tampered[kind] ??= { all: 0, undone: 0 });
          tally.all++;
          if (isTaken(t) && isCopyOf(t, match, RANGE, world, s)) tally.undone++;
          if (takes(t)) throw new Error(`taken with ${kind}, seed ${seed}, tick ${tick}`);
        }
        if (!takes(JSON.parse(honest) as Snapshot)) throw new Error(`an honest repair refused, seed ${seed}, tick ${tick}`);
      });
      seen.lit += ofType(events, 'groundLit').length;
      seen.out += ofType(events, 'groundOut').length;
    }
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(5);
    for (const kind of Object.keys(FIRE_TAMPERS)) expect(tampered[kind]?.all, kind).toBeGreaterThan(5);
    // Whoever knows the match at that very moment needs no inputs to tell that nothing burns longer or shorter there.
    for (const kind of ['a burning cell less', 'a cell that is out sooner']) expect(tampered[kind].undone, kind).toBe(0);
  }, 120_000);

  /** The player has just stopped on ground that a tank has lit, in its second move. */
  function stopped(): { s: Snapshot; before: Snapshot; match: MatchSetup } {
    const tank = cellOf(16, 20);
    range([guns([tank])], undefined, [tank], [], Block.Grass);
    const match: MatchSetup = { ...setup, seed: 2, player: { vehicle: 'abrams', shell: 'lance' }, computer: { vehicle: 'abrams', shell: 'lance' } };
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    until(duel, 3);
    land(duel);
    const before = copyOf(duel);
    const goal = state.burning.map(({ cell }) => middle(cell)).sort((a, b) => Math.hypot(a.x - 10, a.z - 20) - Math.hypot(b.x - 10, b.z - 20))[0];
    stepWhile(() => !isBurning(state, state.player), () => void duel.step(1 / 60, { ...STILL, player: { x: goal.x - state.player.x, z: goal.z - state.player.z } }));
    duel.endMove('player');
    duel.step(1 / 60, STILL);
    return { s: copyOf(duel), before, match };
  }

  it.each<[string, (s: Snapshot) => void]>([
    ['ground alight that is no grass', ({ state }) => state.burning.push({ cell: cellOf(40, 30), until: 6 })],
    ['a cell twice', ({ state }) => state.burning.push(state.burning.at(-1)!)],
    ['one off the map', ({ state }) => state.burning.push({ cell: MAP_W * MAP_D, until: 6 })],
    ['them in another order', ({ state }) => state.burning.reverse()],
    ['one that should be out', ({ state }) => (state.burning[0].until = state.turnNumber)],
    ['one that burns too long', ({ state }) => (state.burning[0].until = state.turnNumber + 4)],
    ['more than the tank can have lit', ({ state }) => state.burning.unshift(...[0, 1, 2, 3, 4].map((cell) => ({ cell, until: 6 })))],
    ['one lit in a turn in which there was no fire', ({ state }) => state.burning.unshift(...[0, 1, 2, 3, 4].map((cell) => ({ cell, until: 5 })))],
    ['a fire that nothing has lit', ({ shots }) => (shots.groundLit = [])],
    ['a fire of the other side too', ({ state, shots }) => {
      Object.assign(state.computer, { burnStacks: 1, burnTurnsLeft: 4 });
      shots.groundLit = ['computer', 'player'];
    }],
    ['a side that it has lit twice', ({ shots }) => shots.groundLit.push('player')],
    ['a side that it has lit and that does not burn', ({ state }) => Object.assign(state.player, { burnStacks: 0, burnTurnsLeft: 0 })],
    ['one whose fire is older', ({ state }) => (state.player.burnTurnsLeft = 3)],
    ['one that is not on burning ground', ({ state }) => (state.player.x -= 5)],
    ['no burning ground under it', ({ state }) => (state.burning = state.burning.filter(({ cell }) => cell !== under(state.player)))],
    ['a side that drives while it aims', (s) => (s.driven = true)],
    ['a side that was not on turn', ({ state }) => (state.burning[0].by = 'computer')],
    ['nobody that there is', ({ state }) => Object.assign(state.burning[0], { by: 'map' })],
    ['something else about a cell', ({ state }) => Object.assign(state.burning[0], { more: 1 })],
  ])('refuse a copy with %s', (_name, change) => {
    const { s, match } = stopped();
    const fits = () => isTaken(s) && isCopyOf(s, match, RANGE);
    expect([s.state.phase, s.shots.groundLit, fits()]).toEqual(['aim', ['player'], true]);
    change(s);
    expect(fits()).toBe(false);
  });

  it('refuse one in which ground is alight, out or has its time anew, for all that they knew before', () => {
    const { s, before, match } = stopped();
    const since = (change: (t: Snapshot) => void) => {
      const t = structuredClone(s);
      change(t);
      return isTaken(t) && isCopyOf(t, match, RANGE, undefined, before);
    };
    const free = [...Array(MAP_W).keys()].find((cell) => !s.state.burning.some((lit) => lit.cell === cell))!;
    const other = s.state.burning.findIndex(({ cell }) => cell !== under(s.state.player));
    expect(since(() => {})).toBe(true);
    expect(since(({ state }) => state.burning.unshift({ cell: free, until: 6 }))).toBe(false); // the tank had thrown all by then
    expect(since(({ state }) => state.burning.splice(other, 1))).toBe(false);
    expect(since(({ state }) => (state.burning[other].until = 5))).toBe(false);
    // A turn later the player can have lit it, but who has seen it burn before knows better.
    const duel = createDuel(duelOf(match));
    duel.load(structuredClone(s));
    pass(duel); // it is aiming already
    until(duel, 4);
    const later = copyOf(duel);
    expect([isTaken(later), isCopyOf(later, match, RANGE, undefined, before)]).toEqual([true, true]);
    later.state.burning[0].by = 'player';
    expect([isTaken(later), isCopyOf(later, match, RANGE), isCopyOf(later, match, RANGE, undefined, before)]).toEqual([true, true, false]);
  });

  it('refuse one with ground that no side has lit where the map breaks no tank, and with a shot that has yet to be', () => {
    range([], undefined, [], [], Block.Grass);
    const match: MatchSetup = { ...setup, player: { vehicle: 'abrams', shell: 'molotov' }, computer: { vehicle: 'abrams', shell: 'molotov' } };
    const duel = createDuel(duelOf(match));
    const fits = (change: (t: Snapshot) => void) => {
      const t = copyOf(duel);
      change(t);
      return isTaken(t) && isCopyOf(t, match, RANGE);
    };
    drop(duel, SPOT);
    until(duel, 2);
    expect(duel.state.burning).toEqual([{ cell: SPOT, until: 4, by: 'player' }]);
    expect(fits(() => {})).toBe(true);
    expect(fits(({ state }) => delete state.burning[0].by)).toBe(false);
    expect(fits(({ state }) => (state.burning[0].by = 'computer'))).toBe(false);
    expect(fits(({ state }) => (state.burning[0] = { cell: SPOT, until: 5, by: 'computer' }))).toBe(false); // it has yet to fire
  });
});

describe('random cover and small things on a map with tracks', () => {
  it('small things keep off with every cell of theirs', () => {
    const cellsOf = (tracks: Track[]) => {
      const b = new Builder(Block.Grass);
      b.tracks.push(...tracks);
      const cells: number[] = [];
      strew(b, mulberry32(1), 60, [0, MAP_W - 1, 0, MAP_D - 1], 3, 2, (x, z) => {
        for (let i = 0; i < 6; i++) cells.push(cellOf(x + (i % 3), z + Math.floor(i / 3)));
      });
      return cells;
    };
    const tracks: Track[] = [line({ lanes: [18, 21] }), line({ along: 'z', lanes: [30, 33] })];
    const isOn = (cell: number) => tracks.some((track) => isOnTrack(track, middle(cell)));
    expect(cellsOf([]).filter(isOn).length).toBeGreaterThan(10);
    expect(cellsOf(tracks).length).toBe(360);
    expect(cellsOf(tracks).filter(isOn)).toEqual([]);
  });

  it('random cover is put on none of them, where it was on some without', () => {
    const make = farmField; // these tracks lie across the fields of the old one, and on roads of the new
    const tracks: Track[] = [line({ lanes: [18, 21] }), line({ id: 'branch', along: 'z', lanes: [30, 33] })];
    const put_ = (declared: Track[], seed: number) => {
      vi.spyOn(MAPS.farm, 'make').mockImplementation((rng) => {
        const b = make(rng);
        b.tracks.push(...declared);
        return b;
      });
      return generateMap('farm', mulberry32(seed)).cover.flatMap(({ cells }) => cells);
    };
    let [on, kept] = [0, 0];
    for (let seed = 1; seed <= 40; seed++) {
      const isOn = (cell: number) => tracks.some((track) => isOnTrack(track, middle(cell)));
      on += put_([], seed).filter(isOn).length;
      const cells = put_(tracks, seed);
      kept += cells.length;
      expect(cells.filter(isOn), `seed ${seed}`).toEqual([]);
    }
    expect(on).toBeGreaterThan(10); // there it would have been
    expect(kept).toBeGreaterThan(200);
  });
});
