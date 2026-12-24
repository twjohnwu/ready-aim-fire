import { Block, MAP_D, MAP_W } from '../contract';
import type { MapId, Terrain } from '../contract';
import { randInt } from './rng';
import type { Rng } from './rng';

export const OPEN_GROUND = 3;
export const SMALL_CRATER_RADIUS = 2;
export const LARGE_CRATER_RADIUS = 5;
export const SPAWN_Z = MAP_D / 2;
export const PLAYER_SPAWN_X = 10;
export const COMPUTER_SPAWN_X = 54; // 44 blocks from the player
const SPAWN_CLEAR_RADIUS = 5;

export const MAP_IDS: readonly MapId[] = [
  'city', 'downtown', 'battlefield', 'railway', 'highway', 'forest', 'warehouse', 'river', 'beach',
];

/** Terrain plus the ground level under each column, so structures can be told from ground. */
export interface World3 {
  terrain: Terrain;
  /** Original height of the drivable ground; a column higher than this carries a structure. */
  ground: Uint8Array;
}

export function inMap(x: number, z: number): boolean {
  return x >= 0 && x < MAP_W && z >= 0 && z < MAP_D;
}

export function cellAt(x: number, z: number): number {
  return Math.floor(z) * MAP_W + Math.floor(x);
}

/** Column height at a point, 0 outside the map. */
export function heightAt(terrain: Terrain, x: number, z: number): number {
  return inMap(x, z) ? terrain.height[cellAt(x, z)] : 0;
}

export function isSolid(terrain: Terrain, x: number, y: number, z: number): boolean {
  return inMap(x, z) && y < terrain.height[cellAt(x, z)];
}

class Builder {
  readonly world: World3;

  constructor(top: Block) {
    const size = MAP_W * MAP_D;
    this.world = {
      terrain: {
        height: new Uint8Array(size).fill(OPEN_GROUND),
        kind: new Uint8Array(size).fill(top),
        crater: new Uint8Array(size),
      },
      ground: new Uint8Array(size).fill(OPEN_GROUND),
    };
  }

  /** Drivable ground (or water): x0..x1 and z0..z1, both ends included. */
  land(x0: number, x1: number, z0: number, z1: number, height: number, kind: Block): void {
    this.fill(x0, x1, z0, z1, height, kind);
    for (let z = Math.max(0, z0); z <= Math.min(MAP_D - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(MAP_W - 1, x1); x++) {
        this.world.ground[z * MAP_W + x] = height;
      }
    }
  }

  /** Something standing on the ground: height is the top of the column. */
  fill(x0: number, x1: number, z0: number, z1: number, height: number, kind: Block): void {
    for (let z = Math.max(0, z0); z <= Math.min(MAP_D - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(MAP_W - 1, x1); x++) {
        this.world.terrain.height[z * MAP_W + x] = height;
        this.world.terrain.kind[z * MAP_W + x] = kind;
      }
    }
  }
}

function city(rng: Rng): Builder {
  const b = new Builder(Block.Road);
  b.land(0, 15, 0, MAP_D - 1, OPEN_GROUND, Block.Grass);
  b.land(48, MAP_W - 1, 0, MAP_D - 1, OPEN_GROUND, Block.Grass);
  // Three blocks along the map with 5-wide streets between them.
  for (const [z0, z1] of [[4, 10], [16, 23], [29, 35]]) {
    for (let x = 20; x < 44; x += 6) {
      const kind = rng() < 0.5 ? Block.Brick : Block.Concrete;
      b.fill(x, x + 5, z0, z1, randInt(rng, 7, 12), kind);
    }
  }
  return b;
}

function downtown(rng: Rng): Builder {
  const b = new Builder(Block.Road);
  b.land(0, 15, 0, MAP_D - 1, OPEN_GROUND, Block.Grass);
  b.land(48, MAP_W - 1, 0, MAP_D - 1, OPEN_GROUND, Block.Grass);
  b.fill(28, 35, 16, 23, 20, Block.Concrete);
  b.fill(30, 33, 18, 21, 24, Block.Metal);
  for (const [x, z] of [[20, 5], [30, 4], [40, 5], [19, 17], [41, 17], [20, 30], [30, 31], [40, 30]]) {
    b.fill(x, x + 3, z, z + 4, randInt(rng, 6, 7), Block.Brick);
  }
  return b;
}

function battlefield(rng: Rng): Builder {
  const b = new Builder(Block.Dirt);
  for (let i = 0; i < MAP_W * MAP_D; i++) {
    if (rng() < 0.45) b.world.terrain.kind[i] = Block.Grass;
  }
  for (const x of [22, 40]) {
    for (let z = 3; z <= 36; z++) {
      const bend = Math.floor(z / 6) % 2;
      b.land(x + bend, x + bend + 1, z, z, OPEN_GROUND - 1, Block.Dirt);
    }
  }
  for (let i = 0; i < 5; i++) {
    digCrater(b.world, randInt(rng, 18, 46), randInt(rng, 4, 36), false);
  }
  return b;
}

function railway(): Builder {
  const b = new Builder(Block.Grass);
  for (const x of [21, 37]) {
    b.land(x, x + 5, 0, MAP_D - 1, OPEN_GROUND + 1, Block.Stone);
    b.land(x + 1, x + 4, 0, MAP_D - 1, OPEN_GROUND + 2, Block.Stone);
    b.land(x + 2, x + 3, 0, MAP_D - 1, OPEN_GROUND + 2, Block.Rail);
  }
  return b;
}

function highway(): Builder {
  const b = new Builder(Block.Grass);
  for (const [x0, x1] of [[17, 29], [34, 46]]) {
    b.land(x0, x1, 15, 24, OPEN_GROUND + 1, Block.Concrete);
    b.land(x0, x1, 16, 23, OPEN_GROUND + 2, Block.Road);
  }
  // Ramps at the two outer ends; the gap in the middle stays a sheer drop.
  b.land(16, 17, 16, 23, OPEN_GROUND + 1, Block.Road);
  b.land(46, 47, 16, 23, OPEN_GROUND + 1, Block.Road);
  b.land(30, 33, 15, 24, OPEN_GROUND, Block.Stone);
  return b;
}

function forest(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  const trees: [number, number][] = [];
  for (let tries = 0; trees.length < 40 && tries < 4000; tries++) {
    const x = randInt(rng, 2, MAP_W - 3);
    const z = randInt(rng, 2, MAP_D - 3);
    // Wide enough between trunks for the widest vehicle.
    if (trees.some(([tx, tz]) => Math.hypot(tx - x, tz - z) < 5)) continue;
    if (nearSpawn(x + 0.5, z + 0.5, SPAWN_CLEAR_RADIUS + 1)) continue;
    trees.push([x, z]);
    b.fill(x, x, z, z, randInt(rng, 7, 10), Block.Leaf);
  }
  return b;
}

function warehouse(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  for (const z0 of [2, 15, 28]) {
    const z1 = z0 + 9;
    b.fill(19, 44, z0, z1, 7, Block.Metal);
    b.fill(20, 43, z0 + 1, z1 - 1, OPEN_GROUND, Block.Concrete);
    // Doors at both ends, 6 wide.
    b.fill(19, 19, z0 + 2, z1 - 2, OPEN_GROUND, Block.Concrete);
    b.fill(44, 44, z0 + 2, z1 - 2, OPEN_GROUND, Block.Concrete);
    // Crates stand against the side walls so the middle lane stays open.
    for (let x = 22; x <= 40; x += 6) {
      const z = rng() < 0.5 ? z0 + 1 : z1 - 2;
      const cx = x + randInt(rng, 0, 2);
      b.fill(cx, cx + 1, z, z + 1, randInt(rng, 5, 6), Block.Wood);
    }
  }
  return b;
}

function river(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  b.land(27, 36, 0, MAP_D - 1, OPEN_GROUND, Block.Sand);
  b.land(29, 34, 0, MAP_D - 1, OPEN_GROUND - 1, Block.Water);
  for (const z of [randInt(rng, 5, 9), randInt(rng, 26, 30)]) {
    b.land(29, 34, z, z + 4, OPEN_GROUND, Block.Wood);
  }
  return b;
}

function beach(rng: Rng): Builder {
  const b = new Builder(Block.Sand);
  b.land(0, MAP_W - 1, 0, randInt(rng, 6, 9), OPEN_GROUND, Block.Grass);
  b.land(0, MAP_W - 1, 30, 33, OPEN_GROUND - 1, Block.Sand);
  b.land(0, MAP_W - 1, 34, MAP_D - 1, OPEN_GROUND - 2, Block.Water);
  // Low seawall with two openings.
  const gap = randInt(rng, 26, 32);
  b.fill(18, 45, 27, 27, OPEN_GROUND + 2, Block.Stone);
  b.fill(gap, gap + 4, 27, 27, OPEN_GROUND, Block.Sand);
  b.fill(gap + 9, gap + 13, 27, 27, OPEN_GROUND, Block.Sand);
  return b;
}

const GENERATORS: Record<MapId, (rng: Rng) => Builder> = {
  city, downtown, battlefield, railway, highway, forest, warehouse, river, beach,
};

function nearSpawn(x: number, z: number, radius: number): boolean {
  return [PLAYER_SPAWN_X, COMPUTER_SPAWN_X].some((sx) => Math.hypot(x - sx, z - SPAWN_Z) <= radius);
}

export function generateMap(map: MapId, rng: Rng): World3 {
  const { world } = GENERATORS[map](rng);
  const { terrain, ground } = world;
  for (let i = 0; i < terrain.height.length; i++) {
    const x = (i % MAP_W) + 0.5;
    const z = Math.floor(i / MAP_W) + 0.5;
    if (!nearSpawn(x, z, SPAWN_CLEAR_RADIUS)) continue;
    terrain.height[i] = ground[i] = OPEN_GROUND;
    terrain.crater[i] = 0;
  }
  return world;
}

/**
 * Digs a crater and returns the changed cells. Depth counts from the original
 * ground, so repeated hits do not dig deeper, and the outer ring of a large
 * crater is one block deep: together this keeps every crater climbable.
 */
export function digCrater(world: World3, x: number, z: number, large: boolean): number[] {
  const { terrain, ground } = world;
  const radius = large ? LARGE_CRATER_RADIUS : SMALL_CRATER_RADIUS;
  const changed: number[] = [];
  for (let cz = Math.max(0, Math.floor(z - radius)); cz <= Math.min(MAP_D - 1, Math.floor(z + radius)); cz++) {
    for (let cx = Math.max(0, Math.floor(x - radius)); cx <= Math.min(MAP_W - 1, Math.floor(x + radius)); cx++) {
      const cell = cz * MAP_W + cx;
      const distance = Math.hypot(cx + 0.5 - x, cz + 0.5 - z);
      if (distance > radius || terrain.kind[cell] === Block.Water) continue;
      const structure = terrain.height[cell] > ground[cell];
      if (structure && !large) continue;
      const depth = large && distance <= radius - 1 ? 2 : 1;
      const level = Math.max(1, ground[cell] - depth);
      terrain.height[cell] = Math.min(terrain.height[cell], level);
      terrain.kind[cell] = Block.Scorched;
      terrain.crater[cell] = 1;
      changed.push(cell);
    }
  }
  return changed;
}

/** True where a shell strikes ground rather than a structure, water or the outside of the map. */
export function isOpenGround(world: World3, x: number, z: number): boolean {
  if (!inMap(x, z)) return false;
  const cell = cellAt(x, z);
  return world.terrain.kind[cell] !== Block.Water && world.terrain.height[cell] <= world.ground[cell];
}
