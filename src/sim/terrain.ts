import { Block, MAP_D, MAP_W } from '../contract';
import type { MapId, Terrain, Vec3 } from '../contract';
import { VEHICLES } from './data';
import { Builder, christmasTree, isFree, OPEN_GROUND } from './maps/builder';
import { type FirstMaps, MAPS } from './maps';
import { randInt } from './rng';
import type { Rng } from './rng';
import * as trig from './trig';

export { OPEN_GROUND };
export const SMALL_CRATER_RADIUS = 2;
export const MEDIUM_CRATER_RADIUS = 3; // of each 1910 bomb of a Mangonel
export const LARGE_CRATER_RADIUS = 5;
/** How deep a large crater is inside its outer ring. */
export const LARGE_CRATER_DEPTH = 2;
/** The depth of a smaller crater, and of the outer ring of a large one. */
export const SHALLOW_CRATER_DEPTH = 1;
export const SPAWN_Z = MAP_D / 2;
export const PLAYER_SPAWN_X = 10;
export const COMPUTER_SPAWN_X = 54; // 44 blocks from the player
const SPAWN_CLEAR_RADIUS = 5;

export const MAP_IDS = Object.keys(MAPS) as readonly MapId[];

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

// New York: both city maps keep open ground at the two ends, where the vehicles start.
const CITY_X0 = 16;
const CITY_X1 = 47;
/** First row of each 3-wide avenue; avenues run along x, narrow cross streets along z. */
const AVENUES = [9, 28];
const BLOCK_WIDTH = 4;
const BLOCK_XS = [18, 24, 30, 36, 42];
const BLOCK_ROWS: readonly [number, number][] = [[0, 7], [13, 26], [32, 39]];

function city(rng: Rng): Builder {
  const b = new Builder(Block.Road);
  b.land(0, CITY_X0 - 1, 0, MAP_D - 1, OPEN_GROUND, Block.Grass);
  b.land(CITY_X1 + 1, MAP_W - 1, 0, MAP_D - 1, OPEN_GROUND, Block.Grass);
  const park = randInt(rng, 0, BLOCK_XS.length * BLOCK_ROWS.length - 1);
  const lots: { x0: number; z0: number; z1: number }[] = [];
  BLOCK_XS.forEach((x0, column) => {
    const x1 = x0 + BLOCK_WIDTH - 1;
    // A sidewalk on both sides of each avenue: 5 open cells, enough for the widest vehicle.
    for (const z of AVENUES) {
      for (const side of [z - 1, z + 3]) b.land(x0, x1, side, side, OPEN_GROUND, Block.Concrete);
    }
    BLOCK_ROWS.forEach(([z0, z1], row) => {
      if (column * BLOCK_ROWS.length + row === park) {
        b.land(x0, x1, z0, z1, OPEN_GROUND, Block.Grass);
        for (let z = z0 + 1; z < z1; z += 3) {
          const x = x0 + randInt(rng, 1, 2);
          b.fill(x, x, z, z, randInt(rng, 6, 7), Block.Leaf);
        }
        return;
      }
      b.land(x0, x1, z0, z1, OPEN_GROUND, Block.Concrete);
      // A row of narrow buildings along the block, with a lane through here and there.
      for (let z = z0; z <= z1;) {
        let end = z + randInt(rng, 2, 4) - 1;
        if (end >= z1 - 1) end = z1;
        b.fill(x0, x1, z, end, OPEN_GROUND + randInt(rng, 4, 6), Block.Brick);
        lots.push({ x0, z0: z, z1: end });
        z = end + (rng() < 0.35 ? 3 : 1);
      }
    });
  });
  for (let i = randInt(rng, 3, 5); i > 0; i--) {
    const [lot] = lots.splice(randInt(rng, 0, lots.length - 1), 1);
    b.fill(lot.x0, lot.x0 + BLOCK_WIDTH - 1, lot.z0, lot.z1, OPEN_GROUND + randInt(rng, 7, 9), Block.Concrete);
  }
  return b;
}

const TOWER_WIDTH = 8;
const TOWER_XS = [17, 28, 39];
const TOWER_ROWS: readonly [number, number][] = [[1, 10], [14, 25], [29, 38]];

function downtown(rng: Rng): Builder {
  const b = new Builder(Block.Road);
  b.land(0, CITY_X0 - 1, 0, MAP_D - 1, OPEN_GROUND, Block.Grass);
  b.land(CITY_X1 + 1, MAP_W - 1, 0, MAP_D - 1, OPEN_GROUND, Block.Grass);
  // The diagonal avenue runs corner to corner through the grid, one way or the other.
  const mirrored = rng() < 0.5;
  const slope = 34 / (CITY_X1 + 1 - CITY_X0);
  const fromAvenue = (x: number, z: number) => {
    const across = mirrored ? MAP_D - z - 0.5 : z + 0.5;
    return Math.abs(across - 3 - slope * (x + 0.5 - CITY_X0)) / trig.hypot(1, slope);
  };
  // The plaza takes one of the blocks the avenue does not cross.
  const free: number[] = [];
  TOWER_XS.forEach((_, column) => TOWER_ROWS.forEach((__, row) => {
    if (row !== (mirrored ? TOWER_ROWS.length - 1 - column : column)) free.push(column * TOWER_ROWS.length + row);
  }));
  const plaza = free[randInt(rng, 0, free.length - 1)];
  const glass = randInt(rng, 0, 1);

  TOWER_XS.forEach((x0, column) => {
    TOWER_ROWS.forEach(([z0, z1], row) => {
      const inside = (x: number, z: number) =>
        x >= x0 && x < x0 + TOWER_WIDTH && z >= z0 && z <= z1 && fromAvenue(x, z) > 3;
      const open = column * TOWER_ROWS.length + row === plaza;
      const metal = (column + row) % 2 === glass;
      const core = OPEN_GROUND + randInt(rng, 10, 14);
      // Concrete towers step back near the top: the outer ring of the footprint is lower.
      const ring = metal ? core : core - randInt(rng, 2, 3);
      const tower = b.newFootprint();
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x < x0 + TOWER_WIDTH; x++) {
          if (!inside(x, z)) continue;
          if (open) {
            b.land(x, x, z, z, OPEN_GROUND, Block.Stone);
            continue;
          }
          const edge = !inside(x - 1, z) || !inside(x + 1, z) || !inside(x, z - 1) || !inside(x, z + 1);
          b.fill(x, x, z, z, edge ? ring : core, metal ? Block.Metal : Block.Concrete, tower);
        }
      }
    });
  });
  // One great Christmas tree on the plaza, not in the line between the starts.
  christmasTree(b, TOWER_XS[Math.floor(plaza / TOWER_ROWS.length)] + TOWER_WIDTH / 2, TOWER_ROWS[plaza % TOWER_ROWS.length][0] + 3);
  // Sidewalks along the diagonal, so it reads apart from the streets it cuts.
  for (let z = 0; z < MAP_D; z++) {
    for (let x = CITY_X0; x <= CITY_X1; x++) {
      const distance = fromAvenue(x, z);
      if (distance > 2 && distance <= 3) b.land(x, x, z, z, OPEN_GROUND, Block.Concrete);
    }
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

/** Length and height of what is stuck on the highway: mostly cars, now and then a van or a truck. */
const TRAFFIC: readonly [number, number][] = [[3, 2], [3, 2], [3, 2], [4, 3], [6, 3]];
const CAR_WIDTH = 2;
/** The level parts of the road, and the lane along each of its sides. */
const DECKS: readonly [number, number][] = [[18, 29], [34, 45]];
const LANES = [16, 22];
const CARS_ON_DECK = 4;
const ROAD_Z0 = 15;
const ROAD_Z1 = 24;

/** Leaves a vehicle at a random place of an area, if that is free. The return value takes it away again. */
function park(b: Builder, rng: Rng, [x0, x1, z0, z1]: readonly number[], alongX: boolean): (() => void) | null {
  const [long, high] = TRAFFIC[randInt(rng, 0, TRAFFIC.length - 1)];
  const [w, d] = alongX ? [long, CAR_WIDTH] : [CAR_WIDTH, long];
  const x = randInt(rng, x0, x1 - w + 1);
  const z = randInt(rng, z0, z1 - d + 1);
  if (!isFree(b, x, z, w, d)) return null;
  const { terrain, ground } = b.world;
  const [level, under] = [ground[z * MAP_W + x], terrain.kind[z * MAP_W + x]];
  b.fill(x, x + w - 1, z, z + d - 1, level + high, Block.Metal);
  return () => b.land(x, x + w - 1, z, z + d - 1, level, under);
}

/** Whether the widest vehicle could drive the highway from end to end without leaving it, were the gap bridged. */
export function roadOpen({ terrain }: World3): boolean {
  const height = terrain.height.map((h, i) => {
    const x = i % MAP_W;
    const z = Math.floor(i / MAP_W);
    if (z < ROAD_Z0 || z > ROAD_Z1) return 255;
    return x > DECKS[0][1] && x < DECKS[1][0] ? OPEN_GROUND + 2 : h;
  });
  const row = SPAWN_Z * MAP_W;
  return pathExists({ ...terrain, height }, row + PLAYER_SPAWN_X + 4, row + COMPUTER_SPAWN_X - 5, WIDEST_RADIUS);
}

function highway(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  for (const [x0, x1] of [[17, 29], [34, 46]]) {
    b.land(x0, x1, 15, 24, OPEN_GROUND + 1, Block.Concrete);
    b.land(x0, x1, 16, 23, OPEN_GROUND + 2, Block.Road);
  }
  // Ramps at the two outer ends; the gap in the middle stays a sheer drop.
  b.land(16, 17, 16, 23, OPEN_GROUND + 1, Block.Road);
  b.land(46, 47, 16, 23, OPEN_GROUND + 1, Block.Road);
  b.land(30, 33, 15, 24, OPEN_GROUND, Block.Stone);

  // A traffic jam: cars on both sides of the road, never so many that nothing gets through.
  for (const [x0, x1] of DECKS) {
    for (let tries = 0, done = 0; done < CARS_ON_DECK && tries < 60; tries++) {
      const z = LANES[randInt(rng, 0, 1)];
      const remove = park(b, rng, [x0, x1, z, z + 1], true);
      if (!remove) continue;
      if (roadOpen(b.world)) done++;
      else remove();
    }
  }
  // One went over the edge, and others were left on the grass beside the road.
  park(b, rng, [31, 32, 16, 23], false);
  for (const z0 of [9, 26]) {
    for (let tries = 0, done = 0; done < 2 && tries < 40; tries++) if (park(b, rng, [18, 45, z0, z0 + 4], true)) done++;
  }
  return b;
}

function forest(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  const trees: [number, number][] = [];
  for (let tries = 0; trees.length < 40 && tries < 4000; tries++) {
    const x = randInt(rng, 2, MAP_W - 3);
    const z = randInt(rng, 2, MAP_D - 3);
    // Wide enough between trunks for the widest vehicle.
    if (trees.some(([tx, tz]) => trig.hypot(tx - x, tz - z) < 5)) continue;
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

const GENERATORS: Record<FirstMaps, (rng: Rng) => Builder> = {
  city, downtown, battlefield, railway, highway, forest, warehouse, river, beach,
};

function nearSpawn(x: number, z: number, radius: number): boolean {
  return [PLAYER_SPAWN_X, COMPUTER_SPAWN_X].some((sx) => trig.hypot(x - sx, z - SPAWN_Z) <= radius);
}

export interface CoverObject {
  shape: 'barrier' | 'crates' | 'container';
  cells: number[];
}

/** A structure that comes down as a whole: a building, a wall or a cover object. */
export interface Building {
  /** Its cells as generated. */
  cells: number[];
  collapsed: boolean;
  /** Points taken off it (see BUILDING_POINTS in collapse.ts); left out until there are any. */
  lost?: number;
}

/** A generated map, the small cover objects scattered on it, and everything that can collapse. */
export interface GeneratedMap extends World3 {
  cover: CoverObject[];
  buildings: Building[];
}

const COVER_MIN = 6;
const COVER_MAX = 12;
const COVER_SPAWN_DISTANCE = SPAWN_CLEAR_RADIUS + 3;
const WIDEST_RADIUS = Math.max(...Object.values(VEHICLES).map((v) => v.radius));

/** Whether the widest vehicle can drive from one start to the other. */
export function startsConnected({ terrain }: World3): boolean {
  const start = SPAWN_Z * MAP_W + PLAYER_SPAWN_X;
  return pathExists(terrain, start, SPAWN_Z * MAP_W + COMPUTER_SPAWN_X, WIDEST_RADIUS);
}

/**
 * Whether a vehicle of radius `r` can drive from one cell to another, cell centre to cell
 * centre, under the same height rules as canStand() in vehicle.ts.
 */
export function pathExists(terrain: Terrain, start: number, goal: number, r: number): boolean {
  const reach = Math.ceil(r);
  // Cells under the hull, as offsets from its own, with the rise each may have.
  const hull: [number, number, number][] = [];
  for (let dz = -reach; dz <= reach; dz++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const distance = trig.hypot(Math.max(Math.abs(dx) - 0.5, 0), Math.max(Math.abs(dz) - 0.5, 0));
      if (distance < r) hull.push([dx, dz, 1 + Math.floor(distance)]);
    }
  }
  const fits = (x: number, z: number) => {
    if (x + 0.5 < r || x + 0.5 > MAP_W - r || z + 0.5 < r || z + 0.5 > MAP_D - r) return false;
    const level = terrain.height[z * MAP_W + x];
    return hull.every(([dx, dz, rise]) => {
      if (!inMap(x + dx, z + dz)) return true;
      const cell = (z + dz) * MAP_W + x + dx;
      return terrain.kind[cell] !== Block.Water && terrain.height[cell] <= level + rise;
    });
  };

  const seen = new Uint8Array(terrain.height.length);
  seen[start] = 1;
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head];
    if (cell === goal) return true;
    const x = cell % MAP_W;
    const z = Math.floor(cell / MAP_W);
    for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
      const next = nz * MAP_W + nx;
      if (!inMap(nx, nz) || seen[next]) continue;
      if (terrain.height[next] > terrain.height[cell] + 1) continue;
      // Whatever stands at the goal is there already.
      if (next !== goal && !fits(nx, nz)) continue;
      seen[next] = 1;
      queue.push(next);
    }
  }
  return false;
}

/**
 * Stands one object on free, level ground away from the starts, one clear cell from any
 * other structure. Null when this random spot does not allow it.
 */
function tryCover(world: World3, map: MapId, rng: Rng): CoverObject | null {
  const { terrain, ground } = world;
  const roll = randInt(rng, 0, MAPS[map].containers ? 2 : 1);
  const shape = (['barrier', 'crates', 'container'] as const)[roll];
  let w: number;
  let d: number;
  let rise: number;
  let kind: Block;
  if (shape === 'crates') {
    [w, d, rise, kind] = [randInt(rng, 1, 2), randInt(rng, 1, 2), randInt(rng, 1, 2), Block.Wood];
  } else {
    const [long, wide] = shape === 'barrier' ? [randInt(rng, 2, 3), 1] : [4, 2];
    [w, d] = rng() < 0.5 ? [long, wide] : [wide, long];
    [rise, kind] = shape === 'barrier' ? [1, Block.Concrete] : [2, Block.Metal];
  }
  const x0 = randInt(rng, 12, MAP_W - 12 - w);
  const z0 = randInt(rng, 2, MAP_D - 2 - d);
  const level = ground[z0 * MAP_W + x0];

  for (let z = z0 - 1; z <= z0 + d; z++) {
    for (let x = x0 - 1; x <= x0 + w; x++) {
      const cell = z * MAP_W + x;
      if (terrain.height[cell] > ground[cell]) return null;
      if (x < x0 || x >= x0 + w || z < z0 || z >= z0 + d) continue;
      // Not on water, a bridge deck, a crater or a change of level.
      if (terrain.kind[cell] === Block.Water || terrain.kind[cell] === Block.Wood) return null;
      if (ground[cell] !== level || terrain.height[cell] !== level || terrain.crater[cell]) return null;
      if (nearSpawn(x + 0.5, z + 0.5, COVER_SPAWN_DISTANCE)) return null;
    }
  }

  const cells: number[] = [];
  for (let z = z0; z < z0 + d; z++) {
    for (let x = x0; x < x0 + w; x++) cells.push(z * MAP_W + x);
  }
  const under = cells.map((cell) => terrain.kind[cell]);
  for (const cell of cells) {
    terrain.height[cell] = level + rise;
    terrain.kind[cell] = kind;
  }
  if (startsConnected(world) && (map !== 'highway' || roadOpen(world))) return { shape, cells };
  cells.forEach((cell, i) => {
    terrain.height[cell] = level;
    terrain.kind[cell] = under[i];
  });
  return null;
}

function scatterCover(world: World3, map: MapId, rng: Rng): CoverObject[] {
  const wanted = randInt(rng, COVER_MIN, COVER_MAX);
  const cover: CoverObject[] = [];
  for (let tries = 0; cover.length < wanted && tries < 2000; tries++) {
    const object = tryCover(world, map, rng);
    if (object) cover.push(object);
  }
  return cover;
}

/** The connected cells of each footprint that still stand after the starts were cleared. */
function listBuildings({ terrain, ground }: World3, footprint: Uint16Array): Building[] {
  const buildings: Building[] = [];
  const seen = new Uint8Array(footprint.length);
  const part = (cell: number, of: number) => (
    !seen[cell] && footprint[cell] === of && terrain.height[cell] > ground[cell]
  );
  for (let first = 0; first < footprint.length; first++) {
    if (footprint[first] === 0 || !part(first, footprint[first])) continue;
    const cells = [first];
    seen[first] = 1;
    for (let head = 0; head < cells.length; head++) {
      const x = cells[head] % MAP_W;
      const z = Math.floor(cells[head] / MAP_W);
      for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
        const next = nz * MAP_W + nx;
        if (!inMap(nx, nz) || !part(next, footprint[first])) continue;
        seen[next] = 1;
        cells.push(next);
      }
    }
    buildings.push({ cells, collapsed: false });
  }
  return buildings;
}

export function generateMap(map: MapId, rng: Rng): GeneratedMap {
  const make = MAPS[map].make ?? GENERATORS[map as FirstMaps];
  const { world, footprint } = make(rng);
  const { terrain, ground } = world;
  for (let i = 0; i < terrain.height.length; i++) {
    const x = (i % MAP_W) + 0.5;
    const z = Math.floor(i / MAP_W) + 0.5;
    if (!nearSpawn(x, z, SPAWN_CLEAR_RADIUS)) continue;
    terrain.height[i] = ground[i] = OPEN_GROUND;
    terrain.crater[i] = 0;
  }
  const buildings = listBuildings(world, footprint);
  const cover = scatterCover(world, map, rng);
  for (const { cells } of cover) buildings.push({ cells, collapsed: false });
  return Object.assign(world, { cover, buildings });
}

/**
 * Digs a crater and returns the changed cells. Depth counts from the original
 * ground, so repeated hits do not dig deeper, and the outer ring of a large
 * crater is one block deep: together this keeps every crater climbable.
 * Only a large one takes structures, but not the cells to `spare`; a smaller one may be given another radius.
 */
export function digCrater(
  world: World3, x: number, z: number, large: boolean, radius = large ? LARGE_CRATER_RADIUS : SMALL_CRATER_RADIUS,
  spare: ReadonlySet<number> = new Set(),
): number[] {
  const { terrain, ground } = world;
  const changed: number[] = [];
  for (let cz = Math.max(0, Math.floor(z - radius)); cz <= Math.min(MAP_D - 1, Math.floor(z + radius)); cz++) {
    for (let cx = Math.max(0, Math.floor(x - radius)); cx <= Math.min(MAP_W - 1, Math.floor(x + radius)); cx++) {
      const cell = cz * MAP_W + cx;
      const distance = trig.hypot(cx + 0.5 - x, cz + 0.5 - z);
      if (distance > radius || terrain.kind[cell] === Block.Water) continue;
      const structure = terrain.height[cell] > ground[cell];
      if (structure && (!large || spare.has(cell))) continue;
      const depth = large && distance <= radius - 1 ? LARGE_CRATER_DEPTH : SHALLOW_CRATER_DEPTH;
      const level = Math.max(1, ground[cell] - depth);
      terrain.height[cell] = Math.min(terrain.height[cell], level);
      terrain.kind[cell] = Block.Scorched;
      terrain.crater[cell] = 1;
      changed.push(cell);
    }
  }
  return changed;
}

/** Whether a tree, or a piece of a hedge, stands on a cell. */
export function isTree({ terrain, ground }: World3, cell: number): boolean {
  return terrain.kind[cell] === Block.Leaf && terrain.height[cell] > ground[cell];
}

/** What a felled tree may have stood on. */
export const PLAIN_GROUND = [Block.Grass, Block.Dirt, Block.Sand, Block.Stone, Block.Road, Block.Concrete];

/** The ground of a felled tree: that of most open cells around it, those beside it counting twice, or bare earth amid craters. */
function groundUnder({ terrain, ground }: World3, cell: number): Block {
  const x = cell % MAP_W;
  const z = Math.floor(cell / MAP_W);
  const votes = PLAIN_GROUND.map(() => 0);
  for (let nz = Math.max(0, z - 1); nz <= Math.min(MAP_D - 1, z + 1); nz++) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(MAP_W - 1, x + 1); nx++) {
      const next = nz * MAP_W + nx;
      const kind = PLAIN_GROUND.indexOf(terrain.kind[next]);
      if (kind >= 0 && terrain.height[next] === ground[next] && !terrain.crater[next]) votes[kind] += nx === x || nz === z ? 2 : 1;
    }
  }
  const most = Math.max(...votes);
  return most > 0 ? PLAIN_GROUND[votes.indexOf(most)] : Block.Dirt;
}

/**
 * Fells the trees within `radius` of an explosion, and the one on the cell `struck` by the shot
 * itself; returns their cells. As for a vehicle's hull, height counts only above or below the tree.
 */
export function fellTrees(world: World3, pos: Vec3, radius: number, struck: number | null): number[] {
  const { terrain, ground } = world;
  const felled: number[] = [];
  const fell = (cell: number) => {
    terrain.kind[cell] = groundUnder(world, cell);
    terrain.height[cell] = ground[cell];
    felled.push(cell);
  };
  if (struck !== null && isTree(world, struck)) fell(struck);
  if (radius <= 0) return felled;
  for (let cz = Math.max(0, Math.floor(pos.z - radius)); cz <= Math.min(MAP_D - 1, Math.floor(pos.z + radius)); cz++) {
    for (let cx = Math.max(0, Math.floor(pos.x - radius)); cx <= Math.min(MAP_W - 1, Math.floor(pos.x + radius)); cx++) {
      const cell = cz * MAP_W + cx;
      if (!isTree(world, cell)) continue;
      const vertical = Math.max(ground[cell] - pos.y, 0, pos.y - terrain.height[cell]);
      if (trig.hypot(cx + 0.5 - pos.x, cz + 0.5 - pos.z, vertical) <= radius) fell(cell);
    }
  }
  return felled;
}

/** True where a shell strikes ground rather than a structure, water or the outside of the map. */
export function isOpenGround(world: World3, x: number, z: number): boolean {
  if (!inMap(x, z)) return false;
  const cell = cellAt(x, z);
  return world.terrain.kind[cell] !== Block.Water && world.terrain.height[cell] <= world.ground[cell];
}
