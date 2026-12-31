// The fuel tanks on the ground: where they lie, who takes them, what breaks them, and what they throw then.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, MUZZLE_SPEED } from '../src/contract';
import type { DriveInput, MapId, MatchState, Obstacle, ShellId, Side, SimEvent, VehicleId } from '../src/contract';
import { createTally } from '../src/awards/tally';
import { Perspective } from '../src/net/perspective';
import { duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup } from '../src/net/protocol';
import { createDuel, VEHICLES, type Duel, type Snapshot } from '../src/sim';
import { direction, launchPoint, scale } from '../src/sim/ballistics';
import type { Barrage } from '../src/sim/barrage';
import type { Stage } from '../src/sim/damage';
import { breakFuel, FUEL_ENERGY, fuelUnder, takeFuel } from '../src/sim/fuel';
import { MAPS } from '../src/sim/maps';
import { isSheltered } from '../src/sim/roof';
import { createMatch } from '../src/sim/match';
import { Projectiles, traceThrow } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { type GeneratedMap, generateMap, generatorOf, MAP_IDS, pathExists, standing, startsOf } from '../src/sim/terrain';
import { START_ENERGY } from '../src/sim/vehicle';
import { aimAt, IDLE, land, ofType, rig, runUntil, stepWhile, throwAt, throwOnto, type Spot } from './helpers';
import { cellOf, guns, line, RANGE, range, TREE } from './range';
import { copyOf } from './tamper';

/** Set to be told of the state in which something is broken or run over, in the match or in a copy of it. */
const hook = vi.hoisted(() => ({ on: null as null | ((state: unknown) => void) }));
vi.mock('../src/sim/obstacles', async (original) => {
  const real = await original<typeof import('../src/sim/obstacles')>();
  const told = <A extends [{ state: unknown }, ...unknown[]], R>(work: (...args: A) => R) => (...args: A): R => {
    hook.on?.(args[0].state);
    return work(...args);
  };
  return { ...real, trample: told(real.trample), breakObstacle: told(real.breakObstacle), breakInBlast: told(real.breakInBlast), standObstacle: told(real.standObstacle) };
});

afterEach(() => {
  hook.on = null;
  vi.restoreAllMocks();
});

const STILL = { player: IDLE, computer: IDLE };
const EAST = Math.PI / 2;
const AWAY = Math.PI; // off the map, at nothing
const middle = (cell: number) => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });
const WIDEST = Math.max(...Object.values(VEHICLES).map(({ radius }) => radius));
const TANK = cellOf(20, 30); // far from everybody and everything
const { x: X, z: Z } = middle(TANK);

/** Two humans on the range, which has these tanks. */
function duelWith(
  fuel: readonly number[], shell: ShellId = 'lance',
  { seed = 1, vehicle = 'abrams' as VehicleId, other = 'abrams' as VehicleId, barrages = [] as Barrage[] } = {},
): Duel {
  range(barrages, undefined, fuel);
  return createDuel({ seed, map: RANGE, playerVehicle: vehicle, computerVehicle: other, playerShell: shell, pvp: { computerShell: 'lance' } });
}

const broken = (events: SimEvent[]) => ofType(events, 'fuelBroken').map(({ cell }) => cell);
const fireballs = (events: SimEvent[]) => ofType(events, 'impact').filter((e) => e.shell === 'molotov' && e.radius > 0);

describe('where they lie', () => {
  it('forest: none at all, the one map without them, for 20 seeds', () => {
    for (let seed = 1; seed <= 20; seed++) expect(generateMap('forest', mulberry32(seed)).fuel, `seed ${seed}`).toEqual([]);
  });

  // These lay their tanks out in another way, each told below or for itself: Highway's, two of them up on its bridges, in map-highway.test.ts.
  const OWN_LAYOUT = ['tokyo', 'forest', 'railway', 'shanghai', 'airport', 'taipei', 'dubai', 'highway'];

  it.each(MAP_IDS.filter((map) => !OWN_LAYOUT.includes(map)))('%s: one near each start and one near the middle, on ground that a vehicle gets to, for 20 seeds', (map) => {
    for (let seed = 1; seed <= 20; seed++) {
      const world = generateMap(map, mulberry32(seed));
      const { terrain, ground, fuel, buildings, cover } = world;
      const say = `seed ${seed}: ${fuel}`;
      const starts = Object.values(startsOf(world, 'player'));
      expect(fuel, say).toHaveLength(3);
      expect([...new Set(fuel)].sort((a, b) => a - b), say).toEqual(fuel);
      const built = new Set([...buildings, ...cover].flatMap(({ cells }) => cells));
      for (const cell of fuel) {
        // The one in the middle of Paris lies under the arch, which hangs over it: a part of that building, on open ground.
        const underArch = map === 'paris' && cell === cellOf(31, 20);
        if (underArch) expect(isSheltered(terrain, cell, Infinity), say).toBe(true);
        expect([built.has(cell), terrain.kind[cell] === Block.Water, terrain.height[cell] - ground[cell], terrain.crater[cell]], say)
          .toEqual([underArch, false, 0, 0]);
        for (const { x, z } of starts) {
          expect(Math.hypot(middle(cell).x - x, middle(cell).z - z), say).toBeGreaterThan(2);
          expect(pathExists(terrain, cellOf(Math.floor(x), Math.floor(z)), cell, WIDEST), say).toBe(true);
        }
      }
      // Each has its own place: some way to give them out has to fit.
      const far = (cell: number, { x, z }: { x: number; z: number }) => Math.hypot(middle(cell).x - x, middle(cell).z - z);
      const isNear = (cell: number, start: { x: number; z: number }) => far(cell, start) >= 6 && far(cell, start) <= 10;
      const fits = fuel.some((a) => fuel.some((b) => fuel.some((c) => new Set([a, b, c]).size === 3
        && isNear(a, starts[0]) && isNear(b, starts[1]) && far(c, { x: MAP_W / 2, z: MAP_D / 2 }) <= 12)));
      expect(fits, say).toBe(true);
    }
  });

  const west = (cell: number) => middle(cell).x < MAP_W / 2;
  const north = (cell: number) => middle(cell).z < MAP_D / 2;
  it.each<[string, number, (fuel: number[]) => unknown, unknown]>([
    // One in each parking lot, north-east and south-west, and one in the middle of the runway.
    ['airport', 3, (fuel) => [
      fuel.filter((c) => !west(c) && middle(c).z < 15).length, fuel.filter((c) => west(c) && middle(c).z > 25).length,
      fuel.filter((c) => Math.abs(middle(c).x - MAP_W / 2) <= 1 && Math.abs(middle(c).z - MAP_D / 2) <= 1).length,
    ], [1, 1, 1]],
    // The petrol station of each of the four blocks, and one at the crossing.
    ['taipei', 5, (fuel) => {
      const crossing = fuel.filter((c) => Math.abs(middle(c).x - MAP_W / 2) <= 3 && Math.abs(middle(c).z - MAP_D / 2) <= 3);
      const blocks = fuel.filter((c) => !crossing.includes(c)).map((c) => `${west(c) ? 'west' : 'east'} ${north(c) ? 'north' : 'south'}`);
      return [crossing.length, blocks.sort()];
    }, [1, ['east north', 'east south', 'west north', 'west south']]],
    // Two on the side of the desert, two on that of the city, and one on the upper promenade.
    ['dubai', 5, (fuel) => {
      const promenade = fuel.filter((c) => middle(c).z > 9 && middle(c).z < 13 && middle(c).x > 18 && middle(c).x < 48);
      const sides = fuel.filter((c) => !promenade.includes(c));
      return [promenade.length, sides.filter(west).length, sides.filter((c) => !west(c)).length];
    }, [1, 2, 2]],
  ])('%s: %i of them as the map lays them out, on ground that a vehicle gets to, for 20 seeds', (map, count, layout, expected) => {
    for (let seed = 1; seed <= 20; seed++) {
      const world = generateMap(map as MapId, mulberry32(seed));
      const { terrain, ground, fuel, buildings, cover } = world;
      const say = `seed ${seed}: ${fuel}`;
      expect(fuel, say).toHaveLength(count);
      expect([...new Set(fuel)].sort((a, b) => a - b), say).toEqual(fuel);
      expect(layout(fuel), say).toEqual(expected);
      const built = new Set([...buildings, ...cover].flatMap(({ cells }) => cells));
      for (const cell of fuel) {
        expect([built.has(cell), terrain.kind[cell] === Block.Water, terrain.height[cell] - ground[cell], terrain.crater[cell]], say)
          .toEqual([false, false, 0, 0]);
        for (const { x, z } of Object.values(startsOf(world, 'player'))) {
          expect(Math.hypot(middle(cell).x - x, middle(cell).z - z), say).toBeGreaterThan(2);
          expect(pathExists(terrain, cellOf(Math.floor(x), Math.floor(z)), cell, WIDEST), say).toBe(true);
        }
      }
    }
  });

  it('tokyo: one in each low block and one at the foot of the great tree, on ground that a vehicle gets to, for 20 seeds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const world = generateMap('tokyo', mulberry32(seed));
      const { terrain, ground, fuel, buildings, cover, bigTree } = world;
      const say = `seed ${seed}: ${fuel}`;
      expect(fuel, say).toHaveLength(3);
      expect([...new Set(fuel)].sort((a, b) => a - b), say).toEqual(fuel);
      const built = new Set([...buildings, ...cover].flatMap(({ cells }) => cells));
      const tree = middle(bigTree!);
      const byTree = fuel.filter((cell) => Math.abs(middle(cell).x - tree.x) <= 2 && Math.abs(middle(cell).z - tree.z) <= 2);
      expect(byTree, say).toHaveLength(1);
      // The low blocks are north-east and south-west of the middle.
      const [first, second] = fuel.filter((cell) => !byTree.includes(cell)).map(middle);
      expect([first.x > MAP_W / 2, first.z < MAP_D / 2, second.x < MAP_W / 2, second.z > MAP_D / 2], say).toEqual([true, true, true, true]);
      for (const cell of fuel) {
        expect([built.has(cell), terrain.kind[cell] === Block.Water, terrain.height[cell] - ground[cell], terrain.crater[cell]], say)
          .toEqual([false, false, 0, 0]);
        for (const { x, z } of Object.values(startsOf(world, 'player'))) {
          expect(Math.hypot(middle(cell).x - x, middle(cell).z - z), say).toBeGreaterThan(2);
          expect(pathExists(terrain, cellOf(Math.floor(x), Math.floor(z)), cell, WIDEST), say).toBe(true);
        }
      }
    }
  });

  it('railway: one on each bank and one at the head of a road bridge, on ground that a vehicle gets to, for 20 seeds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const world = generateMap('railway', mulberry32(seed));
      const { terrain, ground, fuel, buildings, cover } = world;
      const say = `seed ${seed}: ${fuel}`;
      expect(fuel, say).toHaveLength(3);
      expect([...new Set(fuel)].sort((a, b) => a - b), say).toEqual(fuel);
      const built = new Set([...buildings, ...cover].flatMap(({ cells }) => cells));
      for (const bank of [(x: number) => x < MAP_W / 2, (x: number) => x > MAP_W / 2]) {
        expect(fuel.filter((cell) => bank(middle(cell).x)).length, say).toBeGreaterThanOrEqual(1);
      }
      for (const cell of fuel) {
        expect([built.has(cell), terrain.kind[cell] === Block.Water, terrain.height[cell] - ground[cell], terrain.crater[cell]], say)
          .toEqual([false, false, 0, 0]);
        for (const { x, z } of Object.values(startsOf(world, 'player'))) {
          expect(Math.hypot(middle(cell).x - x, middle(cell).z - z), say).toBeGreaterThan(2);
          expect(pathExists(terrain, cellOf(Math.floor(x), Math.floor(z)), cell, WIDEST), say).toBe(true);
        }
      }
    }
  });

  // Shanghai has two on each bank, which no way joins: map-shanghai.test.ts looks at them. So does map-highway.test.ts at Highway's, which jams part.
  const DECLARING = MAP_IDS.filter((map) => map !== 'shanghai' && map !== 'highway' && generatorOf(map)(mulberry32(1)).fuel?.length);

  it.each(DECLARING)('%s: the cover keeps a cell clear of the tanks it lays out, and the widest vehicle takes them, for 20 seeds', (map) => {
    for (let seed = 1; seed <= 20; seed++) {
      const world = generateMap(map, mulberry32(seed));
      const { terrain, fuel, cover } = world;
      const covered = cover.flatMap(({ cells }) => cells);
      const beside = (a: number, b: number) => Math.abs(middle(a).x - middle(b).x) <= 1 && Math.abs(middle(a).z - middle(b).z) <= 1;
      const fits = standing(terrain, WIDEST);
      for (const cell of fuel) {
        const say = `seed ${seed}: ${cell % MAP_W}, ${Math.floor(cell / MAP_W)}`;
        expect(covered.filter((of) => beside(of, cell)), say).toEqual([]);
        // Its middle over the middle of the cell, which is what takes a tank.
        expect(fits(cell % MAP_W, Math.floor(cell / MAP_W)), say).toBe(true);
        for (const { x, z } of Object.values(startsOf(world, 'player'))) {
          expect(pathExists(terrain, cellOf(Math.floor(x), Math.floor(z)), cell, WIDEST), say).toBe(true);
        }
      }
    }
  });

  it('a map that lays them out has those, in the order of their cells, and no roll is used for them', () => {
    const rolls = (fuel?: readonly number[]) => {
      range([], undefined, fuel);
      const rng = mulberry32(1);
      return { fuel: generateMap(RANGE, rng).fuel, place: rng.state };
    };
    expect(rolls([900, 70, 500])).toEqual({ fuel: [70, 500, 900], place: rolls([]).place });
    expect(rolls([]).fuel).toEqual([]);
  });

  it('of two laid out on one cell there is one, and an honest copy of that match is taken', () => {
    const duel = duelWith([TANK, 70, TANK]);
    expect(duel.state.fuel).toEqual([70, TANK]);
    const s = copyOf(duel);
    const match: MatchSetup = {
      seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'lance' }, computer: { vehicle: 'abrams', shell: 'lance' },
    };
    expect([readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null, isCopyOf(s, match, RANGE)]).toEqual([true, true]);
    Object.assign(duel.state.player, middle(TANK - 2));
    stepWhile(() => duel.state.player.x < X, () => duel.step(1 / 60, { player: { x: 1, z: 0 }, computer: IDLE }), 'never got there', 120);
    expect(duel.state.fuel).toEqual([70]);
  });

  it('no cover is put on those that a map lays out', () => {
    const { make } = MAPS.farm;
    const before = generateMap('farm', mulberry32(4)).cover.flatMap(({ cells }) => cells);
    expect(before.length).toBeGreaterThan(5);
    vi.spyOn(MAPS.farm, 'make').mockImplementation((rng) => Object.assign(make(rng), { fuel: before }));
    const world = generateMap('farm', mulberry32(4));
    expect(world.cover.length).toBeGreaterThan(3);
    expect(world.cover.flatMap(({ cells }) => cells).filter((cell) => before.includes(cell))).toEqual([]);
  });

  it('they stop no shot, not even one that comes in low over them', () => {
    const row = [...Array(50).keys()].map((i) => cellOf(12 + i, 14));
    const shots = [[], row].map((fuel) => {
      const duel = duelWith(fuel, 'lance', { vehicle: 'trebuchet' });
      Object.assign(duel.state.player, { z: 14.5 });
      duel.endMove('player');
      duel.setAim('player', EAST, 0);
      const shown = duel.preview('player');
      duel.fire('player');
      return { shown, struck: ofType(land(duel), 'impact')[0].pos };
    });
    expect(shots[1]).toEqual(shots[0]);
    const { x, y, z } = shots[0].struck;
    expect(row).toContain(cellOf(Math.floor(x) - 1, Math.floor(z)));
    expect(y).toBeLessThan(3.3); // a tank is as high as that
  });
});

describe('taking one', () => {
  /** Drives the player on from the left of the tank until it has it, or for a second. */
  function drivenOnto(energy: number, change: (duel: Duel) => void = () => {}, side: Side = 'player') {
    const duel = duelWith([TANK]);
    change(duel);
    const v = duel.state[side];
    Object.assign(v, { x: X - 3, z: Z, heading: EAST, energy, brokenDown: false });
    const events: SimEvent[] = [];
    let had = energy;
    for (let i = 0; i < 60 && ofType(events, 'fuelTaken').length === 0; i++) {
      had = v.energy;
      events.push(...duel.step(1 / 60, { ...STILL, [side]: { x: 1, z: 0 } }));
    }
    return { duel, v, had, events, taken: ofType(events, 'fuelTaken') };
  }

  it('gives 10 energy as the front of the hull comes against it, once', () => {
    const { duel, v, had, taken } = drivenOnto(50);
    expect(FUEL_ENERGY).toBe(10);
    expect(taken).toEqual([{ type: 'fuelTaken', side: 'player', cell: TANK, energy: 10 }]);
    const front = v.x + 1.85; // what the Abrams reaches ahead
    expect(front).toBeGreaterThanOrEqual(X - 0.55); // where the tank begins
    expect(front).toBeLessThan(X - 0.35); // and not later
    expect(v.energy - had).toBeGreaterThan(9.5); // less what the way of that tick took
    expect(v.energy - had).toBeLessThan(10);
    expect(duel.state.fuel).toEqual([]);
  });

  it('gives no more than there is room for, and is used up by a full one too', () => {
    const { duel, v, taken } = drivenOnto(START_ENERGY - 1);
    expect(v.energy).toBe(START_ENERGY);
    expect(taken[0].energy).toBeGreaterThan(1);
    expect(taken[0].energy).toBeLessThan(5);
    expect(duel.state.fuel).toEqual([]);
    const state = { fuel: [TANK], terrain: duel.state.terrain } as MatchState;
    const events: SimEvent[] = [];
    takeFuel({ state, emit: (e) => events.push(e) }, { ...v, x: X, z: Z, energy: START_ENERGY }, []);
    expect([state.fuel, events]).toEqual([[], [{ type: 'fuelTaken', side: 'player', cell: TANK, energy: 0 }]]);
  });

  it('also in a dodge, while the shot of the other side is in the air', () => {
    const { duel, taken, v } = drivenOnto(50, (d) => {
      d.endMove('player');
      d.setAim('player', AWAY, 1.2);
      d.fire('player');
    }, 'computer');
    expect([duel.state.phase, duel.state.turn]).toEqual(['flight', 'player']);
    expect(taken).toMatchObject([{ side: 'computer', energy: 10 }]);
    expect(v.energy).toBeGreaterThan(55);
  });

  it.each<Side>(['player', 'computer'])('also where the %s only cuts a corner of its cell between two places, in a move and in a dodge', (side) => {
    const duel = duelWith([TANK, TANK + 5]);
    if (side === 'computer') {
      duel.endMove('player');
      duel.setAim('player', AWAY, 1.2);
      duel.fire('player');
    }
    const v = duel.state[side];
    // The corner of the least x and the greatest z of the cell, cut off a few hundredths of a block from it.
    Object.assign(v, { x: X - 0.5 - 0.03, z: Z + 0.5 - 0.05, heading: Math.PI / 4, energy: 50 });
    const events = duel.step(1 / 60, { ...STILL, [side]: { x: 1, z: 1 } });
    expect(cellOf(Math.floor(v.x), Math.floor(v.z))).toBe(TANK + MAP_W); // it has gone on to the next one
    expect(ofType(events, 'fuelTaken')).toEqual([{ type: 'fuelTaken', side, cell: TANK, energy: 10 }]);
    expect(duel.state.fuel).toEqual([TANK + 5]);
  });

  it('those of several cells crossed in one go, in the order of the way, and none that lies clear of that', () => {
    const { state } = duelWith([TANK, TANK + 1, TANK + 2, TANK + 2 * MAP_W]);
    const events: SimEvent[] = [];
    const v = { ...state.player, x: X - 1, z: Z, heading: -EAST, energy: 0 };
    takeFuel({ state, emit: (e) => events.push(e) }, v, [{ x: X + 6, z: Z }, { x: X + 1, z: Z }, { x: X - 1, z: Z }]);
    expect(ofType(events, 'fuelTaken').map(({ cell }) => cell)).toEqual([TANK + 2, TANK + 1, TANK]);
    expect([v.energy, state.fuel]).toEqual([30, [TANK + 2 * MAP_W]]);
  });

  it('not by a vehicle that stands still', () => {
    const duel = duelWith([TANK]);
    Object.assign(duel.state.player, { x: X, z: Z });
    for (let i = 0; i < 30; i++) duel.step(1 / 60, STILL);
    expect(duel.state.fuel).toEqual([TANK]);
  });

  it('by the computer, where it drives', () => {
    const { sim } = rig('abrams', 'abrams', 'shell', { difficulty: 'hell' });
    const { computer } = sim.state;
    vi.spyOn(Tactician.prototype, 'evasion').mockReturnValue({ x: 1, z: 0, distance: 3, time: Infinity });
    computer.energy = 60;
    sim.state.fuel = [cellOf(Math.floor(computer.x) + 1, Math.floor(computer.z))];
    sim.endMove();
    sim.setAim(-EAST, 1);
    sim.fire();
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    expect(ofType(events, 'fuelTaken')).toMatchObject([{ side: 'computer', energy: expect.closeTo(10, 6) }]);
  });
});

describe('what breaks one', () => {
  /** A throw of the player that comes down here, and all until nothing is in the air. */
  function hit(shell: ShellId, x: number, z = Z, { vehicle = 'abrams' as VehicleId, y = 3.01, fuel = [TANK] } = {}) {
    const duel = duelWith(fuel, shell, { vehicle });
    const spot: Spot = { x, y, z };
    return { duel, events: throwOnto(duel, 'player', [spot]) };
  }

  it.each<[ShellId, number]>([['shell', 2], ['boulder', 2], ['bomb1910', 5]])('the blast of a %s, which reaches %d blocks', (shell, radius) => {
    const { duel, events } = hit(shell, X + radius - 0.1);
    expect([broken(events), duel.state.fuel]).toEqual([[TANK], []]);
    expect(fireballs(events)).toHaveLength(4);
    // A 1910 digs as far, but in the air there is no crater.
    const none = hit(shell, X + radius + 0.1, Z, { fuel: [TANK] });
    const dug = none.duel.state.terrain.crater[TANK] === 1;
    expect(broken(none.events)).toEqual(dug ? [TANK] : []);
  });

  it('a blast that is near enough on the ground, but too high', () => {
    const there = (y: number) => {
      const duel = duelWith([TANK], 'bomb1910');
      const state = duel.state;
      const flight = new Projectiles({ state, world: { terrain: state.terrain, ground: generateMap(RANGE, mulberry32(1)).ground }, rng: () => 0.5, emit: () => {} }, [], 1);
      const pos = { x: X, y, z: Z };
      const vel = { x: 0, y: 0, z: 0 };
      state.phase = 'flight';
      state.projectiles.push({ id: 1, owner: 'player', shell: 'bomb1910', pos, vel, proc: false, fuse: 0, rolling: false, fragment: false });
      flight.load({ nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [{ id: 1, damage: 500, throw: 0, track: { body: { pos, vel, fuse: 0, rolling: false, lit: true }, from: pos, ahead: 0 } }] });
      flight.step(1 / 60);
      return state.fuel;
    };
    expect([there(7.9), there(8.1)]).toEqual([[], [TANK]]);
  });

  it.each<ShellId>(['lance', 'rooster', 'sword', 'molotov', 'mjolnir'])('a %s that comes down on its cell, and not on the next one', (shell) => {
    expect(broken(hit(shell, X + 0.45).events)).toContain(TANK);
    const { duel, events } = hit(shell, X + (shell === 'sword' ? 1.5 : 0.55)); // the arms of a sword come down beside it
    if (shell !== 'molotov') expect([broken(events), duel.state.fuel]).toEqual([[], [TANK]]);
    // A bottle beside it breaks it only with a fireball, which comes later.
    else expect(events.findIndex((e) => e.type === 'fuelBroken')).not.toBe(events.findIndex((e) => e.type === 'impact') + 1);
  });

  it('a fireball of a Molotov that lands on its cell', () => {
    let hits = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const all = [...Array(25).keys()].map((i) => cellOf(18 + (i % 5), 28 + Math.floor(i / 5))).filter((cell) => cell !== TANK);
      const duel = duelWith(all, 'molotov', { seed });
      const events = throwOnto(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
      const balls = fireballs(events);
      for (const [i, { pos }] of balls.slice(0, 4).entries()) {
        const cell = cellOf(Math.floor(pos.x), Math.floor(pos.z));
        if (!all.includes(cell)) continue;
        hits++;
        const at = events.indexOf(balls[i]);
        expect(broken(events.slice(0, at + 3)), `seed ${seed}`).toContain(cell);
      }
    }
    expect(hits).toBeGreaterThan(5);
  });

  it('the beam, over every cell that it passes, however high, in that order', () => {
    const row = [cellOf(14, 20), cellOf(26, 20), cellOf(26, 18), cellOf(5, 20)];
    const duel = duelWith(row, 'beam');
    Object.assign(duel.state.computer, { x: 60, z: 35 });
    duel.endMove('player');
    duel.setAim('player', EAST - 0.0001, 0.3);
    duel.fire('player');
    const events = duel.step(1 / 60, STILL);
    expect(broken(events)).toEqual([row[0], row[1]]);
    expect(duel.state.fuel).toEqual([cellOf(26, 18), cellOf(5, 20)]);
    expect(duel.state.projectiles).toHaveLength(8);
    events.push(...land(duel));
    expect(fireballs(events)).toHaveLength(8);
  });

  it('the line of a beam: along an edge, across a corner, and backwards', () => {
    const under = (x0: number, z0: number, x1: number, z1: number) => (
      fuelUnder({ fuel: [cellOf(4, 4), cellOf(5, 5), cellOf(6, 5)] }, { x: x0, z: z0 }, { x: x1, z: z1 })
    );
    expect(under(0, 5, 9, 5)).toEqual([cellOf(5, 5), cellOf(6, 5)]);
    expect(under(9, 5.5, 0, 5.5)).toEqual([cellOf(6, 5), cellOf(5, 5)]);
    expect(under(3, 6, 6, 3)).toEqual([cellOf(4, 4)]); // only a corner of (5, 5) would be at 5, 5 on x + z = 10
    expect(under(4, 6, 6, 4)).toEqual([]);
    expect(under(5.5, 0, 5.5, 4.9)).toEqual([]);
  });

  it('the blast of a shell that hits a vehicle beside it', () => {
    const duel = duelWith([TANK], 'shell', { other: 'tiger2' });
    const { computer } = duel.state;
    Object.assign(computer, { x: X + 3, z: Z });
    const events = throwOnto(duel, 'player', [{ x: X + 0.5, y: 4, z: Z, vel: { x: 30, y: 0, z: 0 } }]);
    expect(ofType(events, 'impact')[0].on).toBe('vehicle');
    expect(broken(events)).toEqual([TANK]);
  });

  it('a shell of a salvo; what it throws comes down in the turn that has begun, without anybody waiting', () => {
    const duel = duelWith([TANK], 'lance', { barrages: [guns([TANK + 1])] });
    const { state } = duel;
    const events: SimEvent[] = [];
    for (let i = 0; state.turnNumber < 3; i++) {
      if (i > 9000) throw new Error('no such turn');
      if (state.phase === 'move') {
        duel.endMove(state.turn);
        duel.setAim(state.turn, AWAY, 0.3);
        duel.fire(state.turn);
      }
      events.push(...duel.step(1 / 60, STILL));
    }
    expect([broken(events), state.phase, state.projectiles.length]).toEqual([[TANK], 'move', 4]);
    const rest = land(duel);
    expect([fireballs(rest).length, state.phase, state.turnNumber, state.projectiles.length]).toEqual([4, 'move', 3, 0]);
  });

  it('when its ground is dug away under it, where the blast does not reach', () => {
    const [near, far] = [4.8, 5.1].map((off) => hit('bomb1910', X + off, Z, { y: 5.5 })); // so high above the ground
    expect(Math.hypot(4.8, 2.5)).toBeGreaterThan(5);
    expect([near.duel.state.terrain.crater[TANK], broken(near.events)]).toEqual([1, [TANK]]);
    expect([far.duel.state.terrain.crater[TANK], broken(far.events)]).toEqual([0, []]);
  });

  it('the beam that hits a vehicle just as it comes to its cell', () => {
    const face = X - 0.5; // of the cell
    const reach = VEHICLES.tiger2.parts.find(({ role }) => role === 'body')!.size[0] / 2;
    const shoot = (x: number) => {
      const duel = duelWith([TANK, TANK + 1], 'beam', { other: 'tiger2' });
      Object.assign(duel.state.player, { x, z: Z });
      Object.assign(duel.state.computer, { x: face - 0.01 + reach, z: Z, heading: 0, yaw: 0, brokenDown: false });
      duel.endMove('player');
      duel.setAim('player', EAST, -0.0625);
      duel.fire('player');
      const events = duel.step(0, STILL);
      return { events, beam: ofType(events, 'beam')[0] };
    };
    // It goes on in small steps: stand so that one of them ends on the very edge.
    let x = face - 6;
    let shot = shoot(x);
    for (let i = 0; shot.beam.to.x !== face; i++) {
      if (i > 50) throw new Error('no step ends there');
      x += face - shot.beam.to.x;
      shot = shoot(x);
    }
    expect(shot.beam.result).toBe('vehicle');
    expect(broken(shot.events)).toEqual([TANK]);
  });

  describe('under a tree', () => {
    const { x: TX, z: TZ } = middle(TREE);

    it('a blast as near to its foot as anywhere, and not one that only reaches the top of the tree', () => {
      const { duel, events } = hit('shell', TX + 1.9, TZ, { fuel: [TREE] });
      expect(broken(events)).toEqual([TREE]);
      expect(duel.state.terrain.height[TREE]).toBe(3);
      expect(broken(hit('shell', TX + 2.1, TZ, { fuel: [TREE] }).events)).toEqual([]);
      expect(broken(hit('bomb1910', TX + 4, TZ, { y: 8.5, fuel: [TREE] }).events)).toEqual([]); // 8.5 is the top and a half
    });

    it('it throws its fireballs from there, also while the tree still stands', () => {
      const duel = duelWith([TREE], 'beam');
      Object.assign(duel.state.player, { x: 10.5, z: TZ });
      Object.assign(duel.state.computer, { x: 60, z: 35 });
      duel.endMove('player');
      duel.setAim('player', EAST, 0.6);
      duel.fire('player');
      expect(broken(duel.step(0, STILL))).toEqual([TREE]);
      expect(duel.state.terrain.height[TREE]).toBe(8);
      expect(duel.state.projectiles.map(({ pos }) => pos)).toEqual(Array(4).fill({ x: TX, y: 3, z: TZ }));
    });
  });

  it('a shot that ends the match: it is gone, and throws nothing', () => {
    const duel = duelWith([TANK], 'shell', { other: 'tiger2' });
    Object.assign(duel.state.computer, { x: X + 3, z: Z, hp: 1 });
    const events = throwOnto(duel, 'player', [{ x: X + 0.5, y: 4, z: Z, vel: { x: 30, y: 0, z: 0 } }]);
    expect([duel.state.phase, broken(events), duel.state.fuel, duel.state.projectiles]).toEqual(['over', [TANK], [], []]);
  });
});

describe('what it throws', () => {
  it.each([1, 2, 3, 4, 5])('is what a Molotov throws that breaks at that spot, seed %i', (seed) => {
    const [bottle, tank] = (['molotov', 'lance'] as const).map((shell) => {
      const duel = duelWith(shell === 'lance' ? [TANK] : [], shell, { seed });
      Object.assign(duel.state.computer, { x: X + 3, z: Z + 1 });
      throwAt(duel, 'player', [{ x: X, y: 3 + 1e-9, z: Z }]); // the bottle breaks a hair above the ground
      duel.load({ ...copyOf(duel), rng: seed * 1e6 }); // a launch may have rolled for a kill
      return { events: land(duel), computer: duel.state.computer };
    });
    const landed = ({ events }: { events: SimEvent[] }) => fireballs(events).map(({ pos, on, radius }) => [on, radius, ...[pos.x, pos.y, pos.z].map((n) => n.toFixed(5))]);
    expect(landed(tank)).toHaveLength(4);
    expect(landed(tank)).toEqual(landed(bottle));
    expect(ofType(tank.events, 'burn')).toEqual(ofType(bottle.events, 'burn'));
    expect(ofType(tank.events, 'damage')).toEqual([]);
    expect(tank.computer.burnStacks).toBe(bottle.computer.burnStacks);
  });

  it('sets a vehicle on fire once for each tank, either side, and on top of the fire of a Molotov of that turn', () => {
    const stacks = { one: new Set<number>(), both: new Set<number>(), own: 0 };
    for (let seed = 1; seed <= 30; seed++) {
      const one = duelWith([TANK], 'lance', { seed });
      Object.assign(one.state.computer, { x: X + 2, z: Z });
      Object.assign(one.state.player, { x: X - 2, z: Z });
      throwOnto(one, 'player', [{ x: X, y: 3.01, z: Z }]);
      stacks.one.add(one.state.computer.burnStacks);
      stacks.own += one.state.player.burnStacks;
      const both = duelWith([TANK], 'molotov', { seed });
      Object.assign(both.state.computer, { x: X + 2, z: Z });
      throwOnto(both, 'player', [{ x: X, y: 3.01, z: Z }]);
      stacks.both.add(both.state.computer.burnStacks);
    }
    expect([...stacks.one].sort()).toEqual([0, 1]);
    expect([...stacks.both].sort()).toEqual([0, 1, 2]);
    expect(stacks.own).toBeGreaterThan(3);
  });

  it('breaks the next one, which throws its own: each tank breaks once, and it ends', () => {
    const field = [...Array(121).keys()].map((i) => cellOf(15 + (i % 11), 25 + Math.floor(i / 11)));
    let most = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const duel = duelWith(field, 'lance', { seed });
      const events = throwOnto(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
      const gone = broken(events);
      expect(new Set(gone).size).toBe(gone.length);
      expect(fireballs(events)).toHaveLength(4 * gone.length);
      expect([...gone, ...duel.state.fuel].sort((a, b) => a - b)).toEqual(field);
      most = Math.max(most, gone.length);
    }
    expect(most).toBeGreaterThan(20);
  });
});

describe('whose fire it is', () => {
  /** A tank that a salvo or the shot of the side on turn breaks, and that side's shot in the air as its fireballs come down on the other. */
  function burnt(by: 'the map' | 'the shot', seed: number) {
    const duel = duelWith([TANK], 'lance', { seed, barrages: by === 'the map' ? [guns([TANK])] : [] });
    const { state } = duel;
    const events: SimEvent[] = [];
    const step = () => {
      const now = duel.step(1 / 60, STILL);
      events.push(...now);
      return now;
    };
    const shootAtNothing = () => {
      duel.endMove(state.turn);
      duel.setAim(state.turn, AWAY, 0.3);
      duel.fire(state.turn);
    };
    if (by === 'the map') {
      for (let i = 0; broken(events).length === 0; i++) {
        if (i > 20_000) throw new Error('no salvo');
        if (state.phase === 'move') shootAtNothing();
        step();
      }
    }
    const me = state.turn;
    const foe = me === 'player' ? 'computer' : 'player';
    Object.assign(state[foe], { x: X + 3.5, z: Z });
    if (by === 'the map') shootAtNothing();
    else {
      throwAt(duel, me, [{ x: X, y: 3.01, z: Z }]);
      events.push({ type: 'fired', side: me, shell: 'lance', proc: false }); // gone in the making of that throw
    }
    for (let i = 0; state.turn === me; i++) {
      if (i > 20_000) throw new Error('no end of the turn');
      step();
    }
    const view = new Perspective(state, me);
    const seen = events.map((e) => view.event(e)); // as the side whose shot it was sees it
    const { add } = createTally({ vehicle: 'abrams', computerVehicle: 'abrams', mode: 'pvp' })
      .count(seen, { turnNumber: 3, hp: 1, maxHp: 1, harmed: 0 });
    const lost = ofType(seen, 'damage').filter((e) => e.side === 'computer' && e.cause === 'burn').reduce((sum, e) => sum + e.amount, 0);
    return { me, fires: ofType(seen, 'burn').filter((e) => e.side === 'computer' && e.stacks > 0), lost, counted: add.damage ?? 0 };
  }
  const seeds = Array.from({ length: 24 }, (_, i) => i + 1);

  it('nobody\'s when the map broke the tank, whatever is in the air by then: its damage counts for no award', () => {
    const lit = seeds.map((seed) => burnt('the map', seed)).filter(({ fires }) => fires.length > 0);
    expect(lit.length).toBeGreaterThan(2);
    for (const { fires, lost, counted } of lit) {
      expect(fires.map(({ by }) => by)).toEqual(fires.map(() => null));
      expect(lost).toBeGreaterThan(0);
      expect(counted).toBe(0);
    }
  });

  it('that of the side whose shot broke it', () => {
    const lit = seeds.map((seed) => burnt('the shot', seed)).filter(({ fires }) => fires.length > 0);
    expect(lit.length).toBeGreaterThan(2);
    for (const { fires, lost, counted } of lit) {
      expect(fires.every((e) => !('by' in e))).toBe(true);
      expect(lost).toBeGreaterThan(0);
      expect(counted).toBe(lost);
    }
  });

  it('is told alike to both players', () => {
    const { state } = duelWith([]);
    const fire: SimEvent = { type: 'burn', side: 'player', stacks: 1, by: null };
    expect(new Perspective(state, 'computer').event(fire)).toEqual({ ...fire, side: 'computer' });
    expect(new Perspective(state, 'player').event(fire)).toEqual(fire);
  });
});

describe('two devices', () => {
  const setup: MatchSetup = {
    seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'mangonel', shell: 'molotov' }, computer: { vehicle: 'runner', shell: 'shell' },
  };
  const isTaken = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
  const PACE = 0.2;
  const around = (x: number) => [...Array(40).keys()].map((i) => cellOf(x + (i % 8), 16 + 2 * Math.floor(i / 8)));

  /**
   * Both shoot at each other among many tanks, and dodge, slowly, for each takes all that it gets to; `each` is told of every moment, and by its second argument does
   * the last step in another match too.
   */
  function fight(seed: number, each: (duel: Duel, again: (other: Duel) => SimEvent[]) => void, vehicle: VehicleId = 'mangonel', shell: ShellId = 'molotov'): { duel: Duel; events: SimEvent[]; match: MatchSetup } {
    range([guns([cellOf(12, 21), cellOf(52, 19)])], undefined, [...around(6), ...around(48)].sort((a, b) => a - b));
    const match = { ...setup, seed, player: { vehicle, shell } };
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    const dice = mulberry32(seed + 77);
    const slowly = () => (dice() * 2 - 1) * PACE;
    const events: SimEvent[] = [];
    let ways: Record<Side, DriveInput> = STILL;
    for (let i = 0; state.phase !== 'over' && state.turnNumber < 9; i++) {
      if (i > 20_000) throw new Error('no end');
      if (i % 20 === 0) ways = { player: { x: slowly(), z: slowly() }, computer: { x: slowly(), z: slowly() } };
      const { turn } = state;
      let shoots = (_: Duel) => {};
      if (state.phase === 'move' && dice() < 0.03) {
        const [me, foe] = [state[turn], state[turn === 'player' ? 'computer' : 'player']];
        const aim = [Math.atan2(foe.x - me.x, foe.z - me.z) + (dice() - 0.5) * 0.1, 0.12 + dice() * 0.1] as const;
        shoots = (one) => {
          if (one.state.beamCooldown[turn] > 0) one.changeShell(turn, 'lance');
          one.endMove(turn);
          one.setAim(turn, ...aim);
          one.fire(turn);
        };
      }
      const drives = ways;
      const go = (one: Duel) => {
        shoots(one);
        return one.step(1 / 60, drives);
      };
      events.push(...go(duel));
      each(duel, go);
    }
    return { duel, events, match };
  }

  it('play the same match, also one that gets it with fireballs in the air', () => {
    const hashes: number[][] = [[], []];
    const joined = { flying: 0, lit: 0 };
    for (const list of hashes) fight(3, (duel) => void list.push(duel.hash()));
    expect(hashes[1]).toEqual(hashes[0]);
    for (let seed = 1; seed <= 6; seed++) {
      // One joins with the first fireballs in the air, one when such a tank has lit somebody: both go on as the original does.
      const others: Partial<Record<keyof typeof joined, { duel: Duel; told: SimEvent[] }>> = {};
      const { events } = fight(seed, (duel, again) => {
        for (const other of Object.values(others)) {
          other.told.push(...again(other.duel));
          if (other.duel.hash() !== duel.hash()) throw new Error(`gone another way, seed ${seed}, turn ${duel.state.turnNumber}`);
        }
        const { fuel } = duel.save().shots;
        for (const [when, is] of [['flying', fuel.length > 0], ['lit', fuel.some(({ lit }) => lit.length > 0)]] as const) {
          if (!is || others[when]) continue;
          joined[when]++;
          const copy = copyOf(duel);
          expect(isTaken(copy)).toBe(true);
          const other = createDuel(duelOf({ ...setup, seed }));
          other.load(copy);
          expect(other.state).toEqual(duel.state);
          others[when] = { duel: other, told: [] };
        }
      });
      for (const { told } of Object.values(others)) expect(told).toEqual(events.slice(events.length - told.length));
    }
    expect(joined.flying).toBe(6);
    expect(joined.lit).toBeGreaterThan(3);
  }, 60_000);

  it('take a copy of every moment of it, whatever earlier one they know', () => {
    let [mixed, lit, waiting] = [0, 0, 0];
    for (let seed = 1; seed <= 10; seed++) {
      const known: Snapshot[] = [];
      let tick = 0;
      let world: GeneratedMap | undefined; // once for all copies, after fight() has laid it out
      const shell = (['molotov', 'shell', 'beam', 'sword', 'bomb1910'] as const)[seed % 5];
      const match: MatchSetup = { ...setup, seed, player: { vehicle: seed % 2 ? 'mangonel' : 'abrams', shell } };
      fight(seed, (duel) => {
        if (tick++ % 4) return;
        const s = copyOf(duel);
        const say = `seed ${seed}, tick ${tick}, turn ${s.state.turnNumber} ${s.state.phase}`;
        if (s.shots.fuel.length > 0 && s.shots.throws.length > 0) mixed++;
        if (s.shots.fuelLit.length > 0) lit++;
        if (s.state.phase === 'move' && s.shots.fuel.length > 0) waiting++;
        expect(isTaken(s), say).toBe(true);
        world ??= mapOf(match);
        for (const then of [undefined, known.at(-1), known.at(-8), known.at(-60)]) expect(isCopyOf(s, match, RANGE, world, then), say).toBe(true);
        known.push(s);
      }, match.player.vehicle, shell);
    }
    for (const n of [mixed, lit, waiting]) expect(n).toBeGreaterThan(20);
  }, 180_000);

  it('take one with all fireballs of a train over hundreds of tanks in the air', () => {
    const lanes = [27, 28, 29, 30, 31, 32];
    range([], undefined, lanes.flatMap((z) => [...Array(MAP_W).keys()].map((x) => cellOf(x, z))), [line({ lanes: [27, 32] })]);
    const match: MatchSetup = { ...setup, player: { vehicle: 'abrams', shell: 'lance' } };
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    stepWhile(() => state.turnNumber < 5, () => {
      if (state.phase === 'move') {
        const { turn } = state;
        duel.endMove(turn);
        duel.setAim(turn, AWAY, 0.3);
        duel.fire(turn);
      }
      duel.step(1 / 60, STILL);
    }, 'no such turn', 20_000);
    expect([state.projectiles.length, state.fuel]).toEqual([4 * 6 * MAP_W, []]);
    const s = copyOf(duel);
    expect([isTaken(s), isCopyOf(s, match, RANGE)]).toEqual([true, true]);
  });

  /** With fireballs of a Molotov and of a tank in the air, and the computer lit by the tank. */
  function burning(): { s: Snapshot; match: MatchSetup } {
    for (let seed = 1; seed <= 40; seed++) {
      let found: Snapshot | null = null;
      const { match } = fight(seed, (duel) => {
        const s = found ? null : copyOf(duel);
        if (s && s.state.phase === 'flight' && s.shots.fuel.some(({ lit }) => lit.length > 0) && s.shots.throws.length > 0) found = s;
      });
      if (found) return { s: found, match };
    }
    throw new Error('no such moment');
  }

  it.each<[string, (s: Snapshot) => void]>([
    ['a tank that has not been there', ({ state }) => state.fuel.push(MAP_W * MAP_D - 1)],
    ['one twice', ({ state }) => state.fuel.push(state.fuel.at(-1)!)],
    ['one off the map', ({ state }) => state.fuel.push(MAP_W * MAP_D)],
    ['them in another order', ({ state }) => state.fuel.reverse()],
    ['the one there that is burning', ({ state, shots }) => (state.fuel = [...state.fuel, shots.fuel[0].cell].sort((a, b) => a - b))],
    ['fireballs of one that has not been there', ({ shots }) => {
      const { cell } = shots.fuel[0];
      shots.fuel[0].cell = 0;
      for (const p of shots.payloads) if (p.fuel === cell) p.fuel = 0;
    }],
    ['a fire that nothing has lit', ({ shots }) => Object.assign(shots, { fuelLit: [], throws: [[]] })],
    ['damage in a fireball', ({ shots }) => (shots.payloads.find((p) => p.fuel !== undefined)!.damage = 1)],
    ['a fireball of a throw too', ({ shots }) => (shots.payloads.find((p) => p.fuel !== undefined)!.throw = 0)],
    ['a shot of nothing', ({ shots }) => delete shots.payloads.find((p) => p.fuel !== undefined)!.fuel],
    ['a tank that has thrown nothing', ({ shots }) => shots.fuel.push({ cell: 1, lit: [] })],
    ['a fifth fireball', ({ state, shots }) => {
      const { cell } = shots.fuel[0];
      const one = shots.payloads.find((p) => p.fuel === cell)!;
      const ball = state.projectiles.find(({ id }) => id === one.id)!;
      for (let i = 0; i < 4; i++) {
        state.projectiles.push({ ...ball, id: shots.nextId });
        shots.payloads.push({ ...one, id: shots.nextId++ });
      }
    }],
    ['another shell in its place', ({ state, shots }) => {
      const { id } = shots.payloads.find((p) => p.fuel !== undefined)!;
      state.projectiles.find((p) => p.id === id)!.shell = 'shell';
    }],
    ['something else about a tank', ({ shots }) => Object.assign(shots.fuel[0], { more: 1 })],
  ])('refuse a copy with %s', (_name, change) => {
    const { s, match } = burning();
    const fits = () => isTaken(s) && isCopyOf(s, match, RANGE);
    expect(fits()).toBe(true);
    change(s);
    expect(fits()).toBe(false);
  });

  it('tell the fireballs of a tank in the air from those of a Molotov after a copy, for the guest too, and send that in one place only', () => {
    const { s, match } = burning();
    // The bottle's own may have landed by then: one of the tank's is made one of them.
    const one = s.shots.payloads.find((p) => p.fuel !== undefined)!;
    delete one.fuel;
    one.throw = 0;
    const duel = createDuel(duelOf(match));
    duel.load(structuredClone(s));
    const from = new Map(s.shots.payloads.map((p) => [p.id, p.fuel]));
    expect(new Set(from.values()).size).toBeGreaterThan(1);
    for (const local of ['player', 'computer'] as const) {
      const { projectiles } = new Perspective(duel.state, local).state;
      expect(projectiles.map((p) => [p.id, p.fuel])).toEqual(s.state.projectiles.map(({ id }) => [id, from.get(id)]));
    }
    expect(copyOf(duel)).toEqual(s);
    expect(s.state.projectiles.some((p) => 'fuel' in p)).toBe(false);
  });

  it('refuse one in which a tank is there again, or one that lit nobody has', () => {
    const { s, match } = burning();
    const before = structuredClone(s);
    before.state.fuel = before.state.fuel.slice(1);
    before.shots.fuel = [];
    expect(isCopyOf(s, match, RANGE, undefined, before)).toBe(false);
    expect(isCopyOf(s, match, RANGE, undefined, s)).toBe(true);
  });

  it('refuse one in which a tank still lies in a crater that has been dug deeper', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'abrams', shell: 'bomb1910' }, computer: { vehicle: 'abrams', shell: 'lance' } };
    range([], undefined, [TANK], [], Block.Wood, (b) => {
      const { terrain } = b.world; // as deep as a small one
      terrain.height[TANK] = 2;
      terrain.kind[TANK] = Block.Scorched;
      terrain.crater[TANK] = 1;
    });
    const duel = createDuel(duelOf(match));
    const before = copyOf(duel);
    expect([before.state.fuel, isCopyOf(before, match, RANGE)]).toEqual([[TANK], true]);
    throwOnto(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
    const s = copyOf(duel);
    expect([duel.state.terrain.height[TANK], s.state.fuel, isCopyOf(s, match, RANGE)]).toEqual([1, [], true]);
    s.state.fuel = [TANK];
    s.shots = before.shots; // nothing tells of it but the ground
    s.state.projectiles = [];
    expect([isCopyOf(s, match, RANGE), isCopyOf(s, match, RANGE, undefined, before)]).toEqual([false, false]);
  });

  it('refuse one in which a tank that was broken has a fireball in the air again', () => {
    const { s, match } = burning();
    const before = structuredClone(s);
    const { id, fuel } = before.shots.payloads.find((p) => p.fuel !== undefined)!;
    expect(before.shots.payloads.filter((p) => p.fuel === fuel).length).toBeGreaterThan(1);
    before.shots.payloads = before.shots.payloads.filter((p) => p.id !== id);
    before.state.projectiles = before.state.projectiles.filter((p) => p.id !== id);
    expect([isTaken(s), isTaken(before)]).toEqual([true, true]);
    expect(isCopyOf(s, match, RANGE, undefined, before)).toBe(false); // it had come down by then
    expect(isCopyOf(before, match, RANGE, undefined, s)).toBe(true);
    const renamed = structuredClone(s); // as many, but another one
    renamed.shots.payloads.find((p) => p.id === id)!.id = renamed.shots.nextId;
    renamed.state.projectiles.find((p) => p.id === id)!.id = renamed.shots.nextId++;
    expect(isCopyOf(renamed, match, RANGE, undefined, s)).toBe(false);
    before.shots.payloads = before.shots.payloads.filter((p) => p.fuel !== fuel); // and not when all of it had
    before.state.projectiles = before.state.projectiles.filter(({ id }) => before.shots.payloads.some((p) => p.id === id));
    before.shots.fuel = before.shots.fuel.filter(({ cell }) => cell !== fuel);
    expect(isCopyOf(s, match, RANGE, undefined, before)).toBe(false);
  });

  it('refuse one in which a tank with fireballs in the air no longer has a side that it had lit', () => {
    const { s, match } = burning();
    const now = structuredClone(s);
    const tank = now.shots.fuel.find(({ lit }) => lit.length > 0)!;
    tank.lit = [];
    expect(isTaken(now)).toBe(true); // by itself nothing is wrong with it
    expect(isCopyOf(now, match, RANGE, undefined, s)).toBe(false);
    // One that has thrown its last is no longer in the list, and one may light somebody meanwhile.
    expect(isCopyOf(s, match, RANGE, undefined, now)).toBe(true);
  });
});

describe('a look ahead', () => {
  const SALVO = { barrage: 'guns', cells: [5], lands: 3, hidden: false };
  const TRAIN = { track: 'line', direction: 1, arrives: 5, hidden: false } as const;
  const swords = (...cells: number[]): Obstacle[] => cells.sort((a, b) => a - b).map((cell) => ({ kind: 'sword', cell }));

  /** Changes the lists of every state but the match's own; returns how often, and has the match checked afterwards. */
  function spoilCopies(real: MatchState): { count: number } {
    const seen = { count: 0 };
    hook.on = (of) => {
      const state = of as MatchState;
      if (state === real) return;
      seen.count++;
      if (!state.fuel) return; // a look at the swords alone has no more than those
      state.salvos.length = 0;
      state.trains.length = 0;
      state.fuel.push(1);
      state.fuel.splice(0, 1);
    };
    return seen;
  }
  const lists = (state: MatchState) => {
    state.salvos = [structuredClone(SALVO)];
    state.trains = [structuredClone(TRAIN)];
    state.fuel = [TANK];
    return () => expect([state.salvos, state.trains, state.fuel]).toEqual([[SALVO], [TRAIN], [TANK]]);
  };

  it('of a shot in the air leaves the salvos, the train and the tanks of the match alone', () => {
    const duel = duelWith([TANK], 'shell');
    const { state } = duel;
    const check = lists(state);
    const flight = new Projectiles({
      state, world: { terrain: state.terrain, ground: generateMap(RANGE, mulberry32(1)).ground }, rng: () => { throw new Error('a roll'); }, emit: () => { throw new Error('an event'); },
    }, [], 1);
    state.phase = 'flight';
    state.projectiles.push({ id: 1, owner: 'player', shell: 'shell', pos: { x: X, y: 5, z: Z }, vel: { x: 0, y: 0, z: 0 }, proc: false, fuse: 0, rolling: false, fragment: false });
    flight.load({ nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [{ id: 1, damage: 1000, throw: 0 }] });
    const seen = spoilCopies(state);
    expect(flight.forecast(1 / 60).impacts).toHaveLength(1); // that breaks the tank in the copy, whose fireballs are left out
    expect(seen.count).toBeGreaterThan(0);
    check();
  });

  it.each(['a fuel tank', 'a Molotov'])('leaves out the fireballs of %s that are in the air already: they fell a tree in the way or do not', (from) => {
    const ahead = (withBall: boolean) => {
      const { state } = duelWith([]);
      const world = { terrain: state.terrain, ground: generateMap(RANGE, mulberry32(1)).ground };
      const flight = new Projectiles({ state, world, rng: () => 0.5, emit: () => {} }, [], 1);
      const { x, z } = middle(TREE);
      const shot = { owner: 'player', proc: false, fuse: 0, rolling: false } as const;
      state.phase = 'flight';
      if (withBall) state.projectiles.push({ ...shot, id: 1, shell: 'molotov', pos: { x, y: 8.05, z }, vel: { x: 0, y: -10, z: 0 }, fragment: true });
      state.projectiles.push({ ...shot, id: 2, shell: 'lance', pos: { x: x - 3, y: 6, z }, vel: { x: 20, y: 0, z: 0 }, fragment: false });
      const tank = from === 'a fuel tank';
      flight.load({
        nextId: 3, throws: [[]], struck: [[]], fuel: withBall && tank ? [{ cell: 1, lit: [] }] : [], fuelLit: [], groundLit: [],
        payloads: [...(withBall ? [{ id: 1, damage: 0, ...(tank ? { fuel: 1 } : { throw: 0 }) }] : []), { id: 2, damage: 1000, throw: 0 }],
      });
      const { impacts } = flight.forecast(1 / 60);
      expect(state.projectiles).toHaveLength(withBall ? 2 : 1);
      return impacts.map(({ step, pos, radius }) => ({ step, pos, radius }));
    };
    const without = ahead(false);
    expect(without).toHaveLength(1);
    expect(without[0].pos.x).toBeLessThan(24); // at the tree
    expect(ahead(true)).toEqual(without);
  });

  it('of a thrown sword does so too', () => {
    const { sim } = rig('trebuchet', 'abrams', 'sword');
    const { state } = sim;
    const check = lists(state);
    state.obstacles = swords(...[17, 18, 19, 20, 21, 22].map((z) => cellOf(24, z)));
    const seen = spoilCopies(state);
    const from = launchPoint(state.player, state.computer, state.terrain);
    const ground = new Uint8Array(MAP_W * MAP_D).fill(3);
    traceThrow('trebuchet', from, scale(direction(EAST, 0.05), MUZZLE_SPEED), state.computer, state, ground);
    expect(seen.count).toBeGreaterThan(0);
    check();
  });

  it('of a drive among swords does so too, and one over a tank takes nothing', () => {
    const { sim } = rig('abrams', 'abrams', 'shell', { difficulty: 'hell' });
    const { state } = sim;
    const check = lists(state);
    const { computer } = state;
    const near = [...Array(49).keys()].map((i) => cellOf(Math.floor(computer.x) - 6 + 2 * (i % 7), Math.floor(computer.z) - 6 + 2 * Math.floor(i / 7)));
    state.obstacles = swords(...near);
    state.terrain.crater[cellOf(Math.floor(computer.x), Math.floor(computer.z))] = 1; // it wants to leave
    const seen = spoilCopies(state);
    const brain = new Tactician('hell', state, () => 0.5, new Uint8Array(MAP_W * MAP_D).fill(3));
    const { energy } = computer;
    brain.planDrive();
    expect(seen.count).toBeGreaterThan(0);
    check();
    expect(computer.energy).toBe(energy);
  });

  it('during a whole match of the computer among tanks: nothing goes but by an event', () => {
    let [asked, gone] = [0, 0];
    for (const mode of ['hard', 'hell'] as const) {
      for (let seed = 1; seed <= 3; seed++) {
        range([], undefined, [...Array(30).keys()].map((i) => cellOf(42 + (i % 6) * 3, 10 + 4 * Math.floor(i / 6))));
        const sim = createMatch({ seed, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', difficulty: mode }, mulberry32(seed));
        const { state } = sim;
        const forecast = vi.spyOn(Projectiles.prototype, 'forecast');
        for (let i = 0; i < 3000 && state.phase !== 'over'; i++) {
          if (state.turn === 'player' && state.phase === 'move') {
            sim.endMove();
            aimAt(sim);
            sim.fire();
          }
          const before = state.fuel.length;
          const events = sim.step(1 / 60, IDLE);
          const told = ofType(events, 'fuelTaken').length + broken(events).length;
          expect(before - state.fuel.length).toBe(told);
          gone += told;
        }
        asked += forecast.mock.calls.length;
        forecast.mockRestore();
      }
    }
    expect(asked).toBeGreaterThan(3);
    expect(gone).toBeGreaterThan(5);
  });
});

it('a broken tank is gone before it throws, so nothing breaks it twice', () => {
  const state = { fuel: [3, 7] } as MatchState;
  const events: SimEvent[] = [];
  const stage: Stage = { state, emit: (e) => events.push(e) };
  expect([breakFuel(stage, [7, 7, 9]), state.fuel, broken(events)]).toEqual([[7], [3], [7]]);
});
