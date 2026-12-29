import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W } from '../src/contract';
import { createDuel, createSim, type Duel, VEHICLES } from '../src/sim';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import {
  BOULEVARD, CAMEL_AREAS, CAMELS_PER_AREA, dubai, GOLD_MARKET, LAKE, PROMENADES, SUPERCAR, TANKS, TOWERS, VILLAS,
} from '../src/sim/maps/dubai';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, type GeneratedMap, nearStart, pathExists, startsConnected, startsOf } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { ofType, throwOnto } from './helpers';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 30 }, (_, i) => i + 1);
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const world = (seed: number) => generateMap('dubai', mulberry32(seed));
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
const inArea = (cell: number, [x0, x1, z0, z1]: readonly number[]) => (
  xOf(cell) >= x0 && xOf(cell) <= x1 && zOf(cell) >= z0 && zOf(cell) <= z1
);
/** The buildings of the map itself, without the scattered cover. */
const own = ({ buildings, cover }: GeneratedMap) => buildings.slice(0, buildings.length - cover.length);
const supercars = (map: GeneratedMap) => own(map).filter(({ cells }) => map.terrain.kind[cells[0]] === Block.Stone);

describe('Dubai', () => {
  it('has the lake, and no other water, in the middle between the starts', () => {
    for (const seed of SEEDS) {
      const { terrain, deep, spans } = world(seed);
      for (let c = 0; c < terrain.kind.length; c++) expect(terrain.kind[c] === Block.Water, `${seed}: ${c}`).toBe(inArea(c, LAKE));
      expect([deep, spans]).toEqual([undefined, undefined]);
    }
    expect(LAKE[0] + LAKE[1] + 1).toBe(MAP_W);
  });

  it('starts the first player in the desert and the second in the city, whoever has the first seat', () => {
    const map = world(1);
    const { first, second } = map.starts!;
    expect([first, second]).toEqual([{ x: 10.5, z: 20.5 }, { x: 53.5, z: 20.5 }]);
    expect(map.terrain.kind[cellOf(10, 20)]).toBe(Block.Sand);
    expect(map.terrain.kind[cellOf(53, 20)]).toBe(Block.Road);
    expect(startsOf(map, 'computer')).toEqual({ player: second, computer: first });
    expect(BOULEVARD).toEqual([18, 22]);
  });

  it('leaves the widest vehicle a way from start to start above the lake and below it', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      for (const half of [0, 1]) {
        // With one side of the map walled off, the other way still leads across.
        const terrain = { ...map.terrain, height: map.terrain.height.slice() };
        for (let z = half === 0 ? 20 : 0; z < (half === 0 ? MAP_D : 20); z++) terrain.height[cellOf(32, z)] = 20;
        expect(pathExists(terrain, cellOf(10, 20), cellOf(53, 20), WIDEST), `seed ${seed}, half ${half}`).toBe(true);
      }
    }
  }, 60_000);

  it('has glass towers, a gold market and villas in the city, each a building with points', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      for (const area of TOWERS) {
        const found = own(map).filter(({ cells }) => cells.every((c) => inArea(c, area)));
        expect(found, `seed ${seed}`).toHaveLength(1);
        expect(Math.max(...found[0].cells.map((c) => map.terrain.height[c]))).toBeGreaterThanOrEqual(OPEN_GROUND + 10);
      }
      for (const [area, kind] of [[GOLD_MARKET, Block.Brick], [VILLAS, Block.Concrete]] as const) {
        const shops = own(map).filter(({ cells }) => cells.every((c) => inArea(c, area)));
        expect(shops.length).toBeGreaterThanOrEqual(2);
        for (const { cells } of shops) for (const c of cells) expect(map.terrain.kind[c]).toBe(kind);
      }
    }
  });

  it('has four supercars on the promenades, two on each', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const cars = supercars(map);
      expect(cars).toHaveLength(4);
      for (const { cells } of cars) {
        expect(cells).toHaveLength(SUPERCAR.long * SUPERCAR.wide);
        for (const c of cells) expect(map.terrain.height[c]).toBe(OPEN_GROUND + 2);
      }
      for (const [z0, z1] of PROMENADES) {
        expect(cars.filter(({ cells }) => cells.every((c) => zOf(c) >= z0 && zOf(c) <= z1))).toHaveLength(2);
      }
    }
  });

  it('has palms, and dunes that are ground of at most two steps', () => {
    for (const seed of SEEDS) {
      const { terrain, ground } = world(seed);
      const palms = [...terrain.kind].filter((kind) => kind === Block.Leaf).length;
      expect(palms).toBeGreaterThanOrEqual(10);
      const dunes = [...ground.keys()].filter((c) => ground[c] > OPEN_GROUND);
      expect(dunes.length).toBeGreaterThan(50);
      for (const c of dunes) expect([xOf(c) < 23, ground[c] <= OPEN_GROUND + 2, terrain.kind[c] !== Block.Water]).toEqual([true, true, true]);
    }
  });

  it('has five fuel tanks: two on each side and one on a promenade, all in the open', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.fuel).toHaveLength(5);
      expect(map.fuel.filter((c) => xOf(c) < 23)).toHaveLength(2);
      expect(map.fuel.filter((c) => xOf(c) > 40)).toHaveLength(2);
      expect(map.fuel.filter((c) => xOf(c) >= 23 && xOf(c) <= 40 && PROMENADES.some(([a, b]) => zOf(c) >= a && zOf(c) <= b))).toHaveLength(1);
      for (const c of map.fuel) {
        expect(map.terrain.height[c], `seed ${seed}: ${c}`).toBe(map.ground[c]);
        expect([Block.Water, Block.Leaf]).not.toContain(map.terrain.kind[c]);
        expect(pathExists(map.terrain, cellOf(10, 20), c, WIDEST), `seed ${seed}: ${c}`).toBe(true);
      }
      // One near each start.
      for (const { x, z } of [map.starts!.first, map.starts!.second]) {
        expect(map.fuel.some((c) => Math.hypot(xOf(c) + 0.5 - x, zOf(c) + 0.5 - z) <= 10)).toBe(true);
      }
    }
  });

  it('has 6 to 9 camels on the field, in the desert, off the ways, tanks and starts', () => {
    const seen = new Set<number>();
    const layouts = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const map = world(seed);
      const camels = map.scenery!.map(({ cell }) => cell);
      expect(map.scenery!.every(({ kind }) => kind === 'camel'), `seed ${seed}`).toBe(true);
      for (const area of CAMEL_AREAS) {
        const here = camels.filter((c) => inArea(c, area)).length;
        expect(here, `seed ${seed}`).toBeGreaterThanOrEqual(CAMELS_PER_AREA[0]);
        expect(here, `seed ${seed}`).toBeLessThanOrEqual(CAMELS_PER_AREA[1]);
      }
      for (const c of camels) {
        const say = `seed ${seed}: ${c}`;
        expect(CAMEL_AREAS.some((area) => inArea(c, area)), say).toBe(true);
        expect([map.terrain.height[c], map.terrain.kind[c]], say).toEqual([map.ground[c], Block.Sand]);
        expect(nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5), say).toBe(false);
        expect(TANKS.map(([x, z]) => cellOf(x, z)), say).not.toContain(c);
        expect(PROMENADES.some(([a, b]) => zOf(c) >= a && zOf(c) <= b && xOf(c) >= 18), say).toBe(false);
      }
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      seen.add(camels.length);
      layouts.add(camels.join());
    }
    expect(seen.size).toBeGreaterThan(1);
    expect(layouts.size).toBe(20);
  });

  const duelOn = (): Duel => createDuel({
    seed: 1, map: 'dubai', playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' },
  });

  it('has a camel fall when a vehicle drives over it, which it neither stops nor harms, and nobody is blamed', () => {
    const duel = duelOn();
    const { state } = duel;
    // One with flat ground around it, to drive across.
    const flat = (c: number) => [-2, -1, 0, 1, 2].every((dx) => [-1, 0, 1].every((dz) => state.terrain.height[c + dx + dz * MAP_W] === OPEN_GROUND));
    const { cell } = state.scenery.find(({ cell: c }) => xOf(c) > 2 && flat(c))!;
    Object.assign(state.player, { x: xOf(cell) - 1.5, z: zOf(cell) + 0.5 });
    refreshVehicle(state.player, state.terrain);
    const wheels = [...state.player.wheelsHit];
    const events = Array.from({ length: 180 }, () => duel.step(1 / 60, { player: { x: 1, z: 0 }, computer: { x: 0, z: 0 } })).flat();
    expect(ofType(events, 'sceneryBroken').filter((e) => e.cell === cell))
      .toEqual([{ type: 'sceneryBroken', side: 'player', cell, kind: 'camel', cause: 'vehicle' }]);
    expect(state.player.x).toBeGreaterThan(xOf(cell) + 1);
    expect([state.player.hp, state.player.wheelsHit, state.harmed.player]).toEqual([state.player.maxHp, wheels, 0]);
  });

  it('has a camel fall when it is hit, which stops no shot and hurts nobody', () => {
    const duel = duelOn();
    const { state } = duel;
    const { cell } = state.scenery[0];
    const ground = state.terrain.height[cell];
    const events = throwOnto(duel, 'player', [{ x: xOf(cell) + 0.5, y: 8, z: zOf(cell) + 0.5 }]);
    expect(ofType(events, 'sceneryBroken').map((e) => e.cell)).toContain(cell);
    // The shell went on through the camel to the ground it stood on.
    expect(ofType(events, 'impact')[0].pos.y).toBeLessThanOrEqual(ground + 0.2);
    expect([ofType(events, 'damage'), state.harmed.player]).toEqual([[], 0]);
  });

  it('has a sandstorm and a fountain show, whose water stands in the lake between the starts and off both ways around it', () => {
    for (const seed of SEEDS) {
      const { storm, fountain, terrain, starts } = world(seed);
      expect([storm!.rounds, fountain!.rounds]).toEqual([[3, 5], [2, 3]]);
      const { x0, x1, z0, z1, top } = fountain!.wall;
      expect(top).toBe(OPEN_GROUND - 1 + 10);
      for (let z = 0; z < MAP_D; z++) {
        for (let x = x0; x <= x1; x++) expect(terrain.kind[cellOf(x, z)] === Block.Water).toBe(z >= z0 && z <= z1);
      }
      expect([starts!.first.x < x0, starts!.second.x > x1 + 1]).toEqual([true, true]);
    }
  });

  it('is the same for the same seed', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(world(1).terrain.height).not.toEqual(world(2).terrain.height);
    expect(dubai(mulberry32(3)).world.terrain).toEqual(dubai(mulberry32(3)).world.terrain);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'dubai', seed: 1 }).state.map).toBe('dubai');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner, from either start', (difficulty) => {
    for (const seed of [1, 2, 3]) {
      for (const firstSeat of ['player', 'computer'] as const) {
        const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'dubai', seed, difficulty, firstSeat });
        expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
        expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
      }
    }
  }, 120_000);
});
