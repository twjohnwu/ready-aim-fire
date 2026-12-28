import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { MapId, ShellId, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { createSim } from '../src/sim';
import { RUBBLE_EDGE, RUBBLE_MAX, rubbleRng } from '../src/sim/collapse';
import { BLAST_RADIUS } from '../src/sim/damage';
import { VEHICLES } from '../src/sim/data';
import { distanceToHull } from '../src/sim/hit';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { cellAt, digCrater, generateMap, MAP_IDS, pathExists, startsConnected } from '../src/sim/terrain';
import type { Building, GeneratedMap, World3 } from '../src/sim/terrain';
import { createVehicle, distanceToCell, drive, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, msLimit, ofType, runUntil, stepWhile } from './helpers';
import { range, RANGE } from './range';
import { blastBuildings } from './town';

/** Set to make every generated map one on which nothing can collapse. */
const solid = vi.hoisted(() => ({ on: false }));
vi.mock('../src/sim/terrain', async (original) => {
  const real = await original<typeof import('../src/sim/terrain')>();
  return {
    ...real,
    generateMap: (...args: Parameters<typeof real.generateMap>) => {
      const map = real.generateMap(...args);
      return solid.on ? { ...map, buildings: [] } : map;
    },
  };
});
afterEach(() => {
  solid.on = false;
  vi.restoreAllMocks();
});

type Rect = [x0: number, z0: number, w: number, d: number, rise: number];

/** Flat ground with these box-shaped buildings. */
function town(...rects: Rect[]): GeneratedMap {
  const size = MAP_W * MAP_D;
  const terrain = {
    height: new Uint8Array(size).fill(3), kind: new Uint8Array(size).fill(Block.Road), crater: new Uint8Array(size),
  };
  const buildings: Building[] = rects.map(([x0, z0, w, d, rise]) => {
    const cells: number[] = [];
    for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) cells.push(z * MAP_W + x);
    for (const cell of cells) {
      terrain.height[cell] = 3 + rise;
      terrain.kind[cell] = Block.Brick;
    }
    return { cells, collapsed: false };
  });
  return { terrain, ground: new Uint8Array(size).fill(3), cover: [], buildings, fuel: [] };
}

const TOWER: Rect = [28, 16, 10, 10, 12];
const blast = (world: GeneratedMap, x: number, z: number, vehicles: VehicleState[] = [], turn = 1) => (
  blastBuildings(world, world.buildings, { x, y: 3, z }, vehicles, rubbleRng(5, turn))
);
const up = ({ terrain, ground }: World3, cells: number[]) => cells.filter((c) => terrain.height[c] > ground[c]).length;

function expectRubble({ terrain, ground }: World3, cells: number[]): void {
  const own = new Set(cells);
  for (const cell of cells) {
    expect(terrain.kind[cell]).toBe(Block.Rubble);
    expect(terrain.crater[cell]).toBe(0);
    const rise = terrain.height[cell] - ground[cell];
    const street = [1, -1, MAP_W, -MAP_W].some((d) => (
      !own.has(cell + d) && terrain.height[cell + d] <= ground[cell + d] && !terrain.crater[cell + d]
    ));
    expect(rise).toBeGreaterThanOrEqual(0);
    expect(rise).toBeLessThanOrEqual(street ? RUBBLE_EDGE : RUBBLE_MAX);
    const crater = [-MAP_W - 1, -MAP_W, -MAP_W + 1, -1, 1, MAP_W - 1, MAP_W, MAP_W + 1].some((d) => terrain.crater[cell + d]);
    if (crater) expect(rise).toBe(0);
  }
}

describe('a building hit by the 1910 shell', () => {
  it.each([['in the middle', 33, 21], ['by one cell at its corner', 25.2, 13]])('turns to low rubble as a whole, touched %s', (_name, x, z) => {
    const world = town(TOWER);
    const { cells } = world.buildings[0];
    const plain = town();
    const { crater, fallen } = blast(world, x, z);
    expect(fallen).toEqual([cells]);
    expectRubble(world, cells);
    expect(up(world, cells)).toBeGreaterThan(0);
    // The open ground is dug as ever.
    expect(crater).toEqual(digCrater(plain, x, z, true).filter((c) => !cells.includes(c)));
    for (const c of crater) expect(world.terrain.height[c]).toBe(plain.terrain.height[c]);
  });

  it('stays as it is with every cell beyond the crater', () => {
    const world = town(TOWER);
    expect(blast(world, 23.4, 21.5).fallen).toEqual([]);
    expect(up(world, world.buildings[0].cells)).toBe(100);
  });

  it('is not touched again once it is rubble, except by a new crater', () => {
    const world = town(TOWER);
    const { fallen } = blast(world, 33, 21);
    const again = blast(world, 36, 24, [], 2);
    expect(again.fallen).toEqual([]);
    for (const cell of fallen[0]) if (again.crater.includes(cell)) expect(world.terrain.height[cell]).toBeLessThan(3);
  });

  it('leaves a neighbour that it does not reach alone, wall to wall', () => {
    const world = town([28, 16, 4, 4, 5], [28, 20, 4, 12, 6], [32, 16, 4, 4, 5]);
    const { fallen } = blast(world, 25, 15);
    expect(fallen).toHaveLength(1);
    expect(world.buildings.map((b) => b.collapsed)).toEqual([true, false, false]);
    for (const { cells } of world.buildings.slice(1)) expect(up(world, cells)).toBe(cells.length);
  });

  it('stepped back from a lower part, as one footprint on a map: the lower ring and the core are one building', () => {
    range([], undefined, undefined, undefined, undefined, (builder) => {
      const whole = builder.newFootprint();
      builder.fill(44, 53, 4, 13, 9, Block.Concrete, whole);
      builder.fill(46, 51, 6, 11, 15, Block.Concrete, whole);
    });
    const world = generateMap(RANGE, mulberry32(1));
    const stepped = world.buildings.filter(({ cells }) => cells.includes(4 * MAP_W + 44) || cells.includes(6 * MAP_W + 46));
    expect(stepped.map(({ cells }) => cells.length)).toEqual([100]);
    const [{ cells }] = stepped;
    expect(new Set(cells.map((c) => world.terrain.height[c]))).toEqual(new Set([9, 15]));
    const { fallen } = blast(world, 49, 9);
    const rest = cells.filter((c) => world.terrain.crater[c] === 0);
    expect(fallen.find((f) => f.includes(rest[0]))?.sort()).toEqual(rest.sort());
    for (const c of rest) expect(world.terrain.height[c]).toBeLessThanOrEqual(3 + RUBBLE_MAX);
  });

  it('every built cell above the ground belongs to exactly one building, trees and ground to none', () => {
    for (const map of MAP_IDS) {
      const { terrain, ground, buildings } = generateMap(map, mulberry32(3));
      const cells = buildings.filter((b) => !b.rises).flatMap((b) => b.cells); // the others stand only later
      const built = [...terrain.height.keys()].filter((c) => terrain.height[c] > ground[c] && terrain.kind[c] !== Block.Leaf);
      expect(cells.sort((a, b) => a - b), map).toEqual(built);
    }
  });
});

/** Nothing under the hull is higher than the rules let a vehicle stand against. */
function standsFree(v: VehicleState, { height }: { height: Uint8Array }): boolean {
  const r = VEHICLES[v.id].radius;
  return [...height.keys()].every((c) => {
    const distance = distanceToCell(v.x, v.z, c % MAP_W, Math.floor(c / MAP_W));
    return distance >= r || height[c] <= height[cellAt(v.x, v.z)] + 1 + Math.floor(distance);
  });
}

describe('vehicles at a collapsing building', () => {
  it.each<[string, Rect, number, number]>([
    ['beside it', TOWER, 28 - 1.8, 24],
    ['on its roof', [28, 16, 10, 10, 1], 29.5, 24.5],
    ['half on its edge', [28, 16, 10, 10, 1], 28.2, 25],
  ])('%s: ends on the ground, clear of rubble, and can drive away', (_, rect, x, z) => {
    for (const id of ['quarryback', 'mortar', 'tiger2'] as VehicleId[]) {
      const world = town(rect);
      const v = { ...createVehicle('player', id, world.terrain), x, z };
      const foe = createVehicle('computer', 'abrams', world.terrain);
      refreshVehicle(v, world.terrain);
      const { fallen } = blast(world, 34, 20, [v, foe]);
      expect(fallen).toHaveLength(1);
      refreshVehicle(v, world.terrain);
      expect(v.y).toBe(world.terrain.height[cellAt(v.x, v.z)]);
      expect(world.terrain.crater[cellAt(v.x, v.z)]).toBe(0);
      expect(v.y).toBe(3);
      for (const cell of fallen[0]) {
        if (distanceToCell(v.x, v.z, cell % MAP_W, Math.floor(cell / MAP_W)) < VEHICLES[id].radius) {
          expect(world.terrain.height[cell]).toBe(3);
        }
      }
      expect(standsFree(v, world.terrain)).toBe(true);
      expect(drive({ ...v }, foe, world.terrain, -1, 0, 0.5)).toBeGreaterThan(0.5);
    }
  });
});

/** A match with the 1910 shell between the towers of downtown. */
function bombMatch(seed: number, rng = mulberry32(seed)) {
  return createMatch({
    playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'bomb1910', seed, map: 'downtown',
  }, rng);
}
function bombard(sim: ReturnType<typeof bombMatch>, pitch: number): SimEvent[] {
  sim.endMove();
  sim.setAim(Math.PI / 2, pitch);
  sim.fire();
  return runUntil(sim, () => sim.state.projectiles.length === 0);
}
/** Seeds and pitches at which the first shot brings a building down. */
const FALLS = [0, 0.2, 0.3].flatMap((pitch) => [...Array(20).keys()].map((seed) => [seed, pitch] as const))
  .filter(([seed, pitch]) => ofType(bombard(bombMatch(seed), pitch), 'collapse').length > 0);

describe('a collapse in a match', () => {
  it('is told once, after the change of the terrain that holds its cells, and hurts nobody beyond the blast', () => {
    expect(FALLS.length).toBeGreaterThan(2);
    let hurtless = 0;
    for (const [seed, pitch] of FALLS) {
      const sim = bombMatch(seed);
      const { state } = sim;
      sim.endMove();
      sim.setAim(Math.PI / 2, pitch);
      sim.fire();
      const events: SimEvent[] = [];
      let before = structuredClone([state.computer, state.player]);
      stepWhile(() => state.projectiles.length > 0, () => {
        before = structuredClone([state.computer, state.player]);
        events.push(...sim.step(1 / 60, IDLE));
      });
      const [changed] = ofType(events, 'terrainChanged');
      const falls = ofType(events, 'collapse');
      expect(events.indexOf(falls[0])).toBe(events.indexOf(changed) + 1);
      expect(new Set(changed.cells).size).toBe(changed.cells.length);
      for (const { cells } of falls) for (const c of cells) expect(changed.cells).toContain(c);
      // The blast itself, by where they stood, and nothing on top of it.
      const [{ pos }] = ofType(events, 'impact');
      const blasted = before.filter((v) => distanceToHull(v, pos) <= BLAST_RADIUS.bomb1910).map(({ side }) => [side, 500, 'blast']);
      if (seed === 0 && pitch === 0) expect(blasted).toEqual([['player', 500, 'blast']]);
      if (blasted.length === 0) hurtless++;
      expect(ofType(events, 'damage').map((e) => [e.side, e.amount, e.cause]), `seed ${seed}, pitch ${pitch}`).toEqual(blasted);
      expect(state.player.hp + state.computer.hp).toBe(20000 - 500 * blasted.length);
    }
    expect(FALLS).toContainEqual([0, 0]);
    expect(hurtless).toBeGreaterThan(2);
    expect(hurtless).toBeLessThan(FALLS.length);
  });

  it('is the same for the same seed, and the rubble differs from turn to turn', () => {
    const [[seed, pitch]] = FALLS;
    const [a, b] = [bombMatch(seed), bombMatch(seed)];
    expect(bombard(a, pitch)).toEqual(bombard(b, pitch));
    expect(a.state).toEqual(b.state);
    const draw = (turn: number) => Array.from({ length: 20 }, rubbleRng(seed, turn));
    expect(draw(1)).toEqual(draw(1));
    expect(draw(1)).not.toEqual(draw(2));
  });

  it('uses no roll of the match generator', () => {
    for (const [seed, pitch] of FALLS) {
      const play = (stands: boolean) => {
        solid.on = stands;
        const base = mulberry32(seed);
        const rolls: number[] = [];
        const sim = bombMatch(seed, () => {
          rolls.push(base());
          return rolls[rolls.length - 1];
        });
        const events = bombard(sim, pitch);
        const atBlast = rolls.length;
        // On through the computer's draws: its shell, its aim and its launch.
        runUntil(sim, () => sim.state.turn === 'computer' && sim.state.phase === 'flight');
        return { rolls, atBlast, shell: sim.state.computerShell, falls: ofType(events, 'collapse').length };
      };
      const [real, still] = [play(false), play(true)];
      expect([real.falls > 0, still.falls]).toEqual([true, 0]);
      expect(real.rolls.length).toBeGreaterThan(real.atBlast);
      expect({ ...real, falls: 0 }).toEqual(still);
    }
  });

  it('Shell and Boulder leave every structure as it is', () => {
    for (const shell of ['shell', 'boulder'] as ShellId[]) {
      for (let seed = 0; seed < 12; seed++) {
        const config = { playerVehicle: 'howitzer', playerShell: shell, seed, map: 'city', computerVehicle: 'abrams' } as const;
        const world = generateMap('city', mulberry32(seed));
        const sim = createSim(config);
        sim.endMove();
        sim.setAim(Math.PI / 2 + (seed - 6) * 0.05, 0.05 + seed * 0.04);
        sim.fire();
        const events = runUntil(sim, () => sim.state.projectiles.length === 0);
        expect(ofType(events, 'collapse')).toEqual([]);
        for (const c of world.buildings.flatMap((b) => b.cells)) {
          expect([sim.state.terrain.height[c], sim.state.terrain.kind[c]]).toEqual([world.terrain.height[c], world.terrain.kind[c]]);
        }
      }
    }
  });
});

describe('matches full of 1910 shells', () => {
  const all = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);

  function play(map: MapId, seed: number): { falls: number; closed: number } {
    const dice = mulberry32(seed + 1000);
    const sim = createSim({
      playerVehicle: all[seed % all.length], playerShell: 'bomb1910', seed, map, computerVehicle: all[(seed * 5 + 1) % all.length],
    });
    const { state } = sim;
    const { ground } = generateMap(map, mulberry32(seed));
    let falls = 0;
    let closed = 0;
    let lastTurn = 0;
    let acted = true;
    const both = [state.player, state.computer];
    const ways = (terrain = state.terrain) => [
      startsConnected({ terrain, ground }),
      ...[[0, 1], [1, 0]].map(([a, b]) => pathExists(
        terrain, cellAt(both[a].x, both[a].z), cellAt(both[b].x, both[b].z), VEHICLES[both[a].id].radius,
      )),
    ];
    for (let ticks = 0; state.phase !== 'over'; ticks++) {
      if (ticks > 60 * 3600) throw new Error(`${map} ${seed} does not end`);
      if (state.turn === 'player' && state.phase === 'move') {
        sim.step(0.5, { x: dice() * 2 - 1, z: dice() * 2 - 1 });
        sim.endMove();
        const yaw = Math.atan2(state.computer.x - state.player.x, state.computer.z - state.player.z);
        sim.setAim(yaw + (dice() - 0.5) * 0.9, -0.05 + dice() * 0.5);
        sim.fire();
      }
      const events = sim.step(1 / 60, state.turn === 'computer' ? { x: 0, z: seed % 2 ? 1 : -1 } : IDLE);
      if (state.turnNumber !== lastTurn) {
        expect(acted).toBe(true); // each side shot or passed in the turn that has ended
        lastTurn = state.turnNumber;
        acted = false;
      }
      if (events.some((e) => e.type === 'fired' || e.type === 'passed') || state.phase === 'flight') acted = true;
      const down = ofType(events, 'collapse');
      if (down.length === 0) continue;
      falls += down.length;
      const now = ways();
      if (!now[0]) closed++;
      // Whatever way is open over the bare footprint is open over the rubble. A crater that a later bomb of the same step dug there stays.
      const bare = structuredClone(state.terrain);
      for (const { cells } of down) for (const c of cells) bare.height[c] = Math.min(bare.height[c], ground[c]);
      ways(bare).forEach((open, i) => { if (open) expect(now[i]).toBe(true); });
      for (const v of both) {
        // A drowned vehicle lies where its span fell: there is water under it, not a deck.
        if (v.hp === 0 && state.terrain.kind[cellAt(v.x, v.z)] === Block.Water) continue;
        expect(v.y).toBe(state.terrain.height[cellAt(v.x, v.z)]);
        for (const { cells } of down) for (const c of cells) {
          if (distanceToCell(v.x, v.z, c % MAP_W, Math.floor(c / MAP_W)) < VEHICLES[v.id].radius) {
            // A later bomb of the same step may have dug in the rubble.
            if (state.terrain.crater[c]) expect(state.terrain.height[c]).toBeLessThan(ground[c]);
            else expect(state.terrain.height[c]).toBe(ground[c]);
          }
        }
      }
    }
    expect(state.winner).not.toBeNull();
    return { falls, closed };
  }

  it.each(MAP_IDS)('%s: 50 matches end, with clear vehicles and no way closed by rubble', (map) => {
    let falls = 0;
    let closed = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const result = play(map, seed);
      falls += result.falls;
      closed += result.closed;
    }
    console.log(`${map}: ${falls} collapses, ${closed} with the starts cut off by craters`);
    if (map === 'city' || map === 'downtown' || map === 'warehouse') expect(falls).toBeGreaterThan(20);
  }, 120_000);

  it('a collapse on the densest map is quick to work out', () => {
    const times: number[] = [];
    for (let k = 0; k < 60; k++) {
      const world = generateMap('city', mulberry32(k));
      const v = [createVehicle('player', 'quarryback', world.terrain), createVehicle('computer', 'quarryback', world.terrain)];
      const start = performance.now();
      const { fallen } = blast(world, 20 + (k % 25), 16 + (k % 9), v);
      if (fallen.length > 0) times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(`collapse on city: median ${times[times.length >> 1].toFixed(2)} ms, longest ${times.at(-1)!.toFixed(2)} ms`);
    expect(times.length).toBeGreaterThan(20);
    expect(times[times.length >> 1]).toBeLessThan(msLimit(15)); // far above what it takes, for a busy machine
  });
});
