import { describe, expect, it } from 'vitest';
import { Block, type MapId, MAP_D, MAP_W } from '../src/contract';
import { createSim } from '../src/sim';
import { MAPS } from '../src/sim/maps';
import { AVENUE, BUS, CROSS_STREETS } from '../src/sim/maps/downtown';
import { mulberry32 } from '../src/sim/rng';
import { cellAt, digCrater, generateMap, MAP_IDS, startsOf } from '../src/sim/terrain';
import type { Start, World3 } from '../src/sim/terrain';
import { createVehicle, drive } from '../src/sim/vehicle';
import { bestOf, msLimit } from './helpers';

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

/** Cells the widest vehicle can reach from (x, z), driving cell centre to cell centre. */
function reachable(world: World3, x: number, z: number): Set<number> {
  const v = createVehicle('player', 'quarryback', world.terrain);
  const other = { ...createVehicle('computer', 'mortar', world.terrain), x: -50, z: -50 };
  const start = Math.floor(z) * MAP_W + Math.floor(x);
  const seen = new Set([start]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      v.x = (cell % MAP_W) + 0.5;
      v.z = Math.floor(cell / MAP_W) + 0.5;
      v.y = world.terrain.height[cell];
      v.speed = 4;
      v.energy = 100;
      const nx = v.x + dx;
      const nz = v.z + dz;
      const next = Math.floor(nz) * MAP_W + Math.floor(nx);
      if (nx < 0 || nx >= MAP_W || nz < 0 || nz >= MAP_D || seen.has(next)) continue;
      for (let i = 0; i < 40 && Math.hypot(nx - v.x, nz - v.z) > 0.05; i++) {
        if (drive(v, other, world.terrain, dx, dz, 0.05 / v.speed) === 0) break;
      }
      if (Math.hypot(nx - v.x, nz - v.z) > 0.06) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

describe('maps', () => {
  for (const map of MAP_IDS) {
    it(`${map}: both spawns are flat, clear and connected`, () => {
      for (const seed of SEEDS) {
        const world = generateMap(map, mulberry32(seed));
        const { player, computer } = startsOf(world);
        for (const { x: sx, z: sz, height = 3 } of [player, computer] as Start[]) {
          for (let z = Math.floor(sz) - 3; z < Math.floor(sz) + 3; z++) {
            for (let x = Math.floor(sx) - 3; x < Math.floor(sx) + 3; x++) {
              expect(world.terrain.height[z * MAP_W + x]).toBe(height);
              expect(world.terrain.crater[z * MAP_W + x]).toBe(0);
            }
          }
        }
        const cells = reachable(world, player.x, player.z);
        expect(cells.has(cellAt(computer.x, computer.z))).toBe(map !== 'shanghai' && map !== 'highway'); // its banks are cut off until the ferry is a rule, and Highway's ramps by jams to shoot open
      }
    });

    it(`${map}: the same seed gives the same match`, () => {
      const make = () => createSim({ playerVehicle: 'tiger2', playerShell: 'shell', seed: 5, map }).state;
      expect(make()).toEqual(make());
    });
  }

  for (const map of MAP_IDS) {
    it(`${map}: 6 to 12 cover objects, away from the starts`, () => {
      for (const seed of SEEDS) {
        const world = generateMap(map, mulberry32(seed));
        const { terrain, ground, cover } = world;
        // The forest has no cover objects: its trees are all there is. London is water but for its bridge, which takes none. New York and Highway lay all their own out.
        const bare = map === 'forest' || map === 'london' || map === 'shanghai' || map === 'downtown' || map === 'highway';
        expect(cover.length).toBeGreaterThanOrEqual(bare ? 0 : 6);
        expect(cover.length).toBeLessThanOrEqual(bare ? 0 : 12);
        for (const { shape, cells } of cover) {
          const [kind, sizes, rises] = {
            barrier: [Block.Concrete, [2, 3], [1]],
            crates: [Block.Wood, [1, 2, 4], [1, 2]],
            container: [Block.Metal, [8], [2]],
          }[shape] as [Block, number[], number[]];
          expect(sizes).toContain(cells.length);
          for (const cell of cells) {
            expect(terrain.kind[cell]).toBe(kind);
            expect(rises).toContain(terrain.height[cell] - ground[cell]);
            const x = (cell % MAP_W) + 0.5;
            const z = Math.floor(cell / MAP_W) + 0.5;
            for (const start of Object.values(startsOf(world))) {
              expect(Math.hypot(x - start.x, z - start.z)).toBeGreaterThan(8);
            }
          }
        }
        if (!MAPS[map].containers) {
          expect(cover.map((c) => c.shape)).not.toContain('container');
        }
        // 24 is the tallest column any map has had; shots and cameras are tuned around it.
        expect(Math.max(...terrain.height)).toBeLessThanOrEqual(24);
      }
    });
  }

  it('generates the rebuilt maps quickly on every seed, also one on which the cover finds few places', () => {
    const limit = msLimit(1000);
    for (const map of ['battlefield', 'beach', 'tokyo'] as const) {
      let [slowest, slow] = [0, 0];
      for (let seed = 1; seed <= 50; seed++) {
        const taken = bestOf(limit, () => {
          const from = performance.now();
          generateMap(map, mulberry32(seed));
          return performance.now() - from;
        });
        if (taken > slowest) [slowest, slow] = [taken, seed];
      }
      console.log(`${map}: the slowest of 50 seeds is ${slow}, ${Math.round(slowest)} ms`);
      expect(slowest, `${map}, seed ${slow}`).toBeLessThan(limit);
    }
  }, 120_000);

  it('puts shipping containers on the maps that have them', () => {
    // Highway is left out: its row still says so, but it strews no cover.
    const maps = MAP_IDS.filter((map) => MAPS[map].containers && map !== 'highway');
    expect(maps).toEqual(['warehouse', 'airport']);
    for (const map of maps) {
      const shapes = SEEDS.flatMap((seed) => generateMap(map, mulberry32(seed)).cover.map((c) => c.shape));
      expect(shapes).toContain('container');
    }
  });

  it('city: two 3-wide Road avenues with room for the widest vehicle, low blocks and mid-rises', () => {
    for (const seed of SEEDS) {
      const { terrain, cover } = generateMap('city', mulberry32(seed));
      const covered = new Set(cover.flatMap((c) => c.cells));
      for (const z0 of [9, 28]) {
        for (let z = z0; z < z0 + 3; z++) {
          for (let x = 16; x < 48; x++) {
            const cell = z * MAP_W + x;
            if (covered.has(cell)) continue;
            expect([terrain.kind[cell], terrain.height[cell]]).toEqual([Block.Road, 3]);
          }
        }
      }
      const tops = (kind: Block) => [...terrain.height.keys()]
        .filter((i) => terrain.kind[i] === kind && terrain.height[i] > 4 && !covered.has(i))
        .map((i) => terrain.height[i] - 3);
      expect(Math.min(...tops(Block.Brick))).toBeGreaterThanOrEqual(4);
      expect(Math.max(...tops(Block.Brick))).toBeLessThanOrEqual(6);
      expect(Math.min(...tops(Block.Concrete))).toBeGreaterThanOrEqual(7);
      expect(Math.max(...tops(Block.Concrete))).toBeLessThanOrEqual(9);
      expect(tops(Block.Leaf).length).toBeGreaterThan(0);
    }
  });

  it('downtown: Concrete and glass towers 18 to 21 high, none of them on the avenue or on a cross street', () => {
    for (const seed of SEEDS) {
      const { terrain } = generateMap('downtown', mulberry32(seed));
      const tallest = (kind: Block) =>
        Math.max(...terrain.height.filter((_, i) => terrain.kind[i] === kind)) - 3;
      for (const kind of [Block.Metal, Block.Concrete]) {
        expect(tallest(kind)).toBeGreaterThanOrEqual(18);
        expect(tallest(kind)).toBeLessThanOrEqual(21);
      }
      // What stands in the streets is no higher than the bus, but for the beam that hangs over the avenue.
      for (let z = 0; z < MAP_D; z++) {
        for (let x = 0; x < MAP_W; x++) {
          const street = (z >= AVENUE[0] && z <= AVENUE[1]) || CROSS_STREETS.some(([x0, x1]) => x >= x0 && x <= x1);
          if (street) expect(terrain.height[z * MAP_W + x], `${x}, ${z}`).toBeLessThanOrEqual(3 + BUS.high);
        }
      }
    }
  });

  // Where the vehicles stand, as each map lays it out; the first maps and those that declare no starts have the usual ones.
  it.each<[MapId, number, number, number, number]>([
    ['city', 10, 20, 54, 20], ['airport', 6.5, 19.5, 57.5, 20.5], ['downtown', 6.5, 20.5, 57.5, 20.5], ['dubai', 10.5, 20.5, 53.5, 20.5],
    ['hongkong', 4.5, 20.5, 59.5, 19.5], ['paris', 10, 20, 54, 20], ['shanghai', 22.5, 33.5, 41.5, 6.5], ['taipei', 7.5, 19.5, 56.5, 20.5],
    ['warehouse', 10.5, 20.5, 54.5, 29.5],
  ])('%s: starts the vehicles at %d, %d and %d, %d', (map, x0, z0, x1, z1) => {
    const { player, computer } = createSim({ playerVehicle: 'abrams', playerShell: 'shell', seed: 1, map }).state;
    expect([player.x, player.z, computer.x, computer.z]).toEqual([x0, z0, x1, z1]);
  });

  it('draws every map', () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      seen.add(createSim({ playerVehicle: 'abrams', playerShell: 'shell', seed }).state.map);
    }
    expect([...seen].sort()).toEqual([...MAP_IDS].sort());
  });

  it('grows a forest thick with trees, a river with bridges, and a beach with a forest and its sea off the field', () => {
    // Crates are Wood too, so cover is left out of the count.
    const count = (map: 'forest' | 'river' | 'beach', kind: Block) => {
      const { terrain, cover } = generateMap(map, mulberry32(3));
      const covered = new Set(cover.flatMap((c) => c.cells));
      return terrain.kind.filter((k, i) => k === kind && !covered.has(i)).length;
    };
    expect(count('forest', Block.Leaf)).toBeGreaterThanOrEqual(90);
    expect(count('forest', Block.Leaf)).toBeLessThanOrEqual(130);
    expect(count('river', Block.Wood)).toBe(2 * 5 * 6);
    expect(count('river', Block.Water)).toBeGreaterThan(100);
    expect(count('beach', Block.Water)).toBe(0); // the sea is drawn outside the field
    expect(count('beach', Block.Sand)).toBeGreaterThan(1000);
    expect(count('beach', Block.Leaf)).toBeGreaterThanOrEqual(40);
  });
});

describe('craters', () => {
  /** Flat ground with one 8 by 8 tower, 20 high, at x 28..35 and z 16..23. */
  function towerWorld(): World3 {
    const size = MAP_W * MAP_D;
    const world = {
      terrain: {
        height: new Uint8Array(size).fill(3), kind: new Uint8Array(size).fill(Block.Road), crater: new Uint8Array(size),
      },
      ground: new Uint8Array(size).fill(3),
    };
    for (let z = 16; z < 24; z++) world.terrain.height.fill(20, z * MAP_W + 28, z * MAP_W + 36);
    return world;
  }

  it('small: radius 2, one block down, structures left standing', () => {
    const world = towerWorld();
    const cells = digCrater(world, 27, 20, false);
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expect(world.terrain.height[cell]).toBe(2);
    expect(world.terrain.height[20 * MAP_W + 28]).toBe(20);
  });

  it('large: radius 5, two blocks down with a one-block rim, structures removed', () => {
    const world = towerWorld();
    digCrater(world, 28, 20, true);
    expect(world.terrain.height[20 * MAP_W + 28]).toBe(1);
    expect(world.terrain.height[20 * MAP_W + 32]).toBe(2);
    expect(world.terrain.height[20 * MAP_W + 34]).toBe(20);
  });

  it('a vehicle can always climb out, however often the spot is hit', () => {
    const world = generateMap('forest', mulberry32(1));
    for (let i = 0; i < 4; i++) {
      digCrater(world, 10.3, 20.4, true);
      digCrater(world, 12.1, 20, false);
    }
    expect(Math.min(...world.terrain.height)).toBe(1);
    expect(reachable(world, 10, 20).has(cellAt(54, 20))).toBe(true);
  });
});
