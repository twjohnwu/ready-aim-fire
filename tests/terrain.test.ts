import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import { createSim } from '../src/sim';
import { mulberry32 } from '../src/sim/rng';
import {
  COMPUTER_SPAWN_X, digCrater, generateMap, MAP_IDS, PLAYER_SPAWN_X, SPAWN_Z,
} from '../src/sim/terrain';
import type { World3 } from '../src/sim/terrain';
import { createVehicle, drive } from '../src/sim/vehicle';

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
      for (const seed of [1, 2, 3]) {
        const world = generateMap(map, mulberry32(seed));
        for (const sx of [PLAYER_SPAWN_X, COMPUTER_SPAWN_X]) {
          for (let z = SPAWN_Z - 3; z < SPAWN_Z + 3; z++) {
            for (let x = sx - 3; x < sx + 3; x++) {
              expect(world.terrain.height[z * MAP_W + x]).toBe(3);
              expect(world.terrain.crater[z * MAP_W + x]).toBe(0);
            }
          }
        }
        const cells = reachable(world, PLAYER_SPAWN_X, SPAWN_Z);
        expect(cells.has(SPAWN_Z * MAP_W + COMPUTER_SPAWN_X)).toBe(true);
      }
    });

    it(`${map}: the same seed gives the same match`, () => {
      const make = () => createSim({ playerVehicle: 'tiger2', playerShell: 'shell', seed: 5, map }).state;
      expect(make()).toEqual(make());
    });
  }

  it('starts the vehicles 44 blocks apart', () => {
    const { player, computer } = createSim({ playerVehicle: 'abrams', playerShell: 'shell', seed: 1 }).state;
    expect(computer.x - player.x).toBe(44);
  });

  it('draws every map', () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      seen.add(createSim({ playerVehicle: 'abrams', playerShell: 'shell', seed }).state.map);
    }
    expect(seen.size).toBe(9);
  });

  it('grows about 40 trees, a river with bridges, and a sea', () => {
    const count = (map: 'forest' | 'river' | 'beach', kind: Block) =>
      generateMap(map, mulberry32(3)).terrain.kind.filter((k) => k === kind).length;
    expect(count('forest', Block.Leaf)).toBe(40);
    expect(count('river', Block.Wood)).toBe(2 * 5 * 6);
    expect(count('river', Block.Water)).toBeGreaterThan(100);
    expect(count('beach', Block.Water)).toBe(6 * MAP_W);
  });
});

describe('craters', () => {
  it('small: radius 2, one block down, structures left standing', () => {
    const world = generateMap('downtown', mulberry32(1));
    const cells = digCrater(world, 27, 20, false);
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expect(world.terrain.height[cell]).toBe(2);
    expect(world.terrain.height[20 * MAP_W + 28]).toBe(20);
  });

  it('large: radius 5, two blocks down with a one-block rim, structures removed', () => {
    const world = generateMap('downtown', mulberry32(1));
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
    expect(reachable(world, 10, 20).has(SPAWN_Z * MAP_W + COMPUTER_SPAWN_X)).toBe(true);
  });
});
