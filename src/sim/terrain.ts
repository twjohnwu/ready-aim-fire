import { Block, MAP_D, MAP_W } from '../contract';
import type { Ferry, Leads, MapId, Scenery, Side, Slab, Span, Terrain, Vec3 } from '../contract';
import type { Barrage, Scheduled } from './barrage';
import { layBarges } from './bargeplan';
import type { ScheduledBarges } from './bargeplan';
import { layBridge } from './bridgeplan';
import type { ScheduledBridge } from './bridgeplan';
import { isBarred, isTooLow, lyingOn } from './deck';
import { VEHICLES } from './data';
import { layFerry, lowerFerry } from './ferryplan';
import { footingOf, hullOf, WIDEST_RADIUS, WIDTHS } from './footing';
import type { Footing } from './footing';
import type { ScheduledFountain } from './fountain';
import { HAZARD_HEIGHT, isHazard } from './kinds';
import { Builder, christmasTree, isFree, OPEN_GROUND, reachesTrack } from './maps/builder';
import type { Strewn } from './maps/builder';
import { type FirstMaps, MAPS } from './maps';
import { randInt } from './rng';
import type { Rng } from './rng';
import { isCovered, renewRoof } from './roof';
import type { Rise, Stage } from './drops';
import { withSuddenDeath } from './shelling';
import { climbedOf, heldBack, layLeads, laySlabs, passingOf, waysThrough } from './slabplan';
import type { Track } from './train';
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

export interface Spot { x: number; z: number }

/** `height`: that of the level ground around it, OPEN_GROUND when left out. The map leads a way down from a higher one. */
export interface Start extends Spot { height?: number }

/** Where the two vehicles start, each facing the other. Who has the first one is for MatchConfig.firstSeat to say. */
export interface Starts { first: Start; second: Start }

const USUAL_STARTS: Starts = { first: { x: PLAYER_SPAWN_X, z: SPAWN_Z }, second: { x: COMPUTER_SPAWN_X, z: SPAWN_Z } };

/** Terrain plus the ground level under each column, so structures can be told from ground. */
export interface World3 {
  terrain: Terrain;
  /** Original height of the drivable ground; a column higher than this carries a structure. */
  ground: Uint8Array;
  /** Of a map that declares its own; on any other they are the usual ones, and 'player' has the first. */
  starts?: Starts;
  /** The cell of the tree that breaks the fuel tanks on and beside its cell as it is felled, if the map has one. */
  bigTree?: number;
  /** The spans of its bridges, which the match takes points off; left out when there are none. */
  spans?: readonly Span[];
  /** The cells of deep water, those under a span too, in their order; left out when there are none. */
  deep?: readonly number[];
  /** The cells of ground from which vehicles get onto a deck, which no crater is dug in; left out when there are none. */
  landings?: readonly number[];
  /** Left out when it has none. */
  ferry?: Ferry;
}

/** The start of each side. */
export function startsOf({ starts }: Pick<World3, 'starts'>, firstSeat: Side = 'player'): Record<Side, Spot> {
  const { first, second } = starts ?? USUAL_STARTS;
  return starts && firstSeat === 'computer' ? { player: second, computer: first } : { player: first, computer: second };
}

export function inMap(x: number, z: number): boolean {
  return x >= 0 && x < MAP_W && z >= 0 && z < MAP_D;
}

export function cellAt(x: number, z: number): number {
  return Math.floor(z) * MAP_W + Math.floor(x);
}

export const middleOf = (cell: number): Spot => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });

/** The top of the ground on a cell, under a tree or building that stands there. Rubble is ground: it is driven on. */
export function surfaceOf({ terrain, ground }: World3, cell: number): number {
  const height = terrain.height[cell];
  return terrain.kind[cell] === Block.Rubble ? height : Math.min(height, ground[cell]);
}

/** Those of the cells on which something lies whose middle, on the ground or on the deck over it, is within `radius` of an explosion that no slab keeps from it. */
export function withinBlast(world: World3, cells: readonly number[], pos: Vec3, radius: number): number[] {
  if (radius <= 0) return [];
  return cells.filter((cell) => {
    const { x, z } = middleOf(cell);
    const y = lyingOn(world, cell);
    return trig.hypot(x - pos.x, y - pos.y, z - pos.z) <= radius && !isCovered(world.terrain, pos, { x, y, z });
  });
}

/** Column height at a point, 0 outside the map. */
export function heightAt(terrain: Terrain, x: number, z: number): number {
  return inMap(x, z) ? terrain.height[cellAt(x, z)] : 0;
}

export function isSolid(terrain: Terrain, x: number, y: number, z: number): boolean {
  if (!inMap(x, z)) return false;
  const cell = cellAt(x, z);
  const { roof } = terrain; // asked at every step of every shot
  return y < terrain.height[cell] || (roof !== undefined && y < roof.top[cell] && y >= roof.bottom[cell]);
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
    if (nearStart({}, x + 0.5, z + 0.5, SPAWN_CLEAR_RADIUS + 1)) continue;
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

const GENERATORS: Record<FirstMaps, (rng: Rng) => Builder> = {
  city, downtown, railway, highway, forest, warehouse, river,
};

export function nearStart({ starts = USUAL_STARTS }: Pick<World3, 'starts'>, x: number, z: number, radius: number): boolean {
  return [starts.first, starts.second].some((start) => trig.hypot(x - start.x, z - start.z) <= radius);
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
  /** Points taken off it; left out until there are any. */
  lost?: number;
  /** What it starts with, if not with what most do: see pointsOf() in collapse.ts. */
  points?: number;
  /** It may bar the way between the starts until it is shot away: see Builder.fill(). Left out for all others. */
  openable?: true;
  /** What of it lies over the ground, which stays as it is under that; its `cells` have none of it. */
  slabs?: readonly Slab[];
  /** Of what stands on a deck: the place in the list of the building whose deck that is, with which it is gone, whatever it has lost by then. */
  on?: number;
  /** Of a deck: the cells of the fuel tanks and the scenery that are on it, and not on the ground under it. */
  holds?: readonly number[];
  /** Of a deck: how one gets off it. With none left it falls, whatever points it has: see strandedBy() in drops.ts. */
  leads?: Leads;
  /** The stages in which those come down; left out when they fall in one go. */
  drop?: readonly Stage[];
  /** How many of them have come about, which follows from `lost`: 0 to begin with. Left out without a `drop`. */
  stage?: number;
  /** Of a dormant building: its cells are open ground until it rises, and again once it is gone. */
  rises?: Rise;
}

/** A generated map, the small cover objects scattered on it, and everything that can collapse. */
export interface GeneratedMap extends World3 {
  cover: CoverObject[];
  buildings: Building[];
  /** What fires at the map itself; left out when nothing does. */
  barrages?: readonly Barrage[];
  /** Left out when no train runs. */
  tracks?: readonly Track[];
  /** Left out when the map has none. */
  drawbridge?: ScheduledBridge;
  /** Left out when the map has none. */
  barges?: ScheduledBarges;
  /** When its sandstorms come; left out when none does. */
  storm?: Scheduled;
  /** The same of its fountain show, with the wall of water. */
  fountain?: ScheduledFountain;
  /** The cells of its fuel tanks, in their order. */
  fuel: number[];
  /** The small things that are driven through, in the order of their cells; left out when there are none. */
  scenery?: readonly Scenery[];
  /** The cells of its fire hydrants, in their order; left out when there are none. */
  hydrants?: readonly number[];
  /** The cells of each building that the map has given a name; left out when it has named none. */
  landmarks?: Readonly<Record<string, readonly number[]>>;
}

const COVER_MIN = 6;
const COVER_MAX = 12;
const COVER_SPAWN_DISTANCE = SPAWN_CLEAR_RADIUS + 3;
/**
 * So often at most is it looked at whether a piece of cover leaves the ways open, which is nearly all that it costs to scatter it. The map keeps
 * the cover that it has by then. A host picks the seed, so a map has to be built in a bounded time for each of them: none of ours comes near this.
 */
export const COVER_CHECKS_MAX = 80;

/** Whether the widest vehicle can get from one start to the other: all of the lane of a ferry is a way. */
export function startsConnected({ terrain, starts = USUAL_STARTS, ferry }: World3): boolean {
  const [start, goal] = [starts.first, starts.second].map(({ x, z }) => cellAt(x, z));
  if (!ferry) return pathExists(terrain, start, goal, WIDEST_RADIUS);
  const [height, kind] = [terrain.height.slice(), terrain.kind.slice()];
  for (const cell of ferry.lane) [height[cell], kind[cell]] = [ferry.height, ferry.kind];
  return pathExists({ ...terrain, height, kind }, start, goal, WIDEST_RADIUS);
}

/**
 * Whether a vehicle of radius `r` can drive from one cell to another, cell centre to cell
 * centre, under the same height rules as canStand() in vehicle.ts.
 */
export function pathExists(terrain: Terrain, start: number, goal: number, r: number, fits = standing(terrain, r)): boolean {
  const { height } = terrain;
  if (start === goal) return true;
  const [goalX, goalZ] = [goal % MAP_W, Math.floor(goal / MAP_W)];
  const seen = new Uint8Array(height.length);
  seen[start] = 1;
  const open = [start];
  // The way that leads to the goal most is tried first: this is asked many times as buildings fall, and mostly there is one.
  while (open.length > 0) {
    const cell = open.pop()!;
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    const [ahead, aside] = [goalX < x ? -1 : 1, goalZ < z ? -1 : 1];
    const isWide = Math.abs(goalX - x) > Math.abs(goalZ - z);
    for (let way = 0; way < 4; way++) {
      const sign = way < 2 ? -1 : 1;
      const isAlong = (way === 0 || way === 3) === isWide;
      const [nx, nz] = isAlong ? [x + sign * ahead, z] : [x, z + sign * aside];
      const next = nz * MAP_W + nx;
      if (!inMap(nx, nz) || seen[next] || height[next] > height[cell] + 1) continue;
      if (next === goal) return true; // whatever stands there is there already, but the way goes on only from where the vehicle fits
      seen[next] = 1; // once is enough to ask whether it fits there
      if (fits(nx, nz)) open.push(next);
    }
  }
  return false;
}

/** standing() for several searches over ground that stays as it is until they are done: each cell is looked at once for all of them. */
export function standingOnce(terrain: Terrain): (r: number) => (x: number, z: number) => boolean {
  const all = new Map<number, (x: number, z: number) => boolean>();
  return (r) => {
    let known = all.get(r);
    if (!known) {
      const [fits, told] = [standing(terrain, r), new Int8Array(terrain.height.length)];
      known = (x, z) => (told[z * MAP_W + x] ||= fits(x, z) ? 1 : -1) > 0;
      all.set(r, known);
    }
    return known;
  };
}

/** Tells whether a vehicle of radius `r` can stand in the middle of a cell, on its ground. */
export function standing(terrain: Terrain, r: number): (x: number, z: number) => boolean {
  const hull = hullOf(r);
  return (x, z) => {
    if (x + 0.5 < r || x + 0.5 > MAP_W - r || z + 0.5 < r || z + 0.5 > MAP_D - r) return false;
    const { height, kind } = terrain;
    const level = height[z * MAP_W + x];
    for (let i = 0; i < hull.length; i++) {
      const [cx, cz] = [x + hull[i][0], z + hull[i][1]];
      if (!inMap(cx, cz)) continue;
      const cell = cz * MAP_W + cx;
      if (kind[cell] === Block.Water || isBarred(terrain, cell, level, hull[i][2], false) || isTooLow(terrain, cell, level, hull[i][2])) return false;
    }
    return true;
  };
}

/**
 * Tanks or hazards that the map laid out, under the place in WIDTHS of the widest vehicle with which each could be driven to before any
 * cover stood, and the `drop` of isMissed() that goes for them.
 */
type Way = readonly [width: number, cells: readonly number[], drop?: number];

/**
 * Whether there is no way to this cell from both of the starts, as pathExists() would find one: from beside it, whatever stands on it.
 * With a `drop`, one that lies more blocks than that below the cell beside it counts only where the vehicle fits on it.
 */
function isMissed({ terrain: { height }, starts = USUAL_STARTS }: World3, footing: Footing, goal: number, width: number, drop = Infinity): boolean {
  return [starts.first, starts.second].some((start) => {
    const reached = footing.from(cellAt(start.x, start.z), width);
    if (reached[goal]) return false;
    const x = goal % MAP_W;
    const isBeside = (cell: number) => reached[cell] === 1 && height[goal] <= height[cell] + 1 && height[cell] - height[goal] <= drop;
    return !((x > 0 && isBeside(goal - 1)) || (x < MAP_W - 1 && isBeside(goal + 1)) || isBeside(goal - MAP_W) || isBeside(goal + MAP_W));
  });
}

/** Few searches for any number of cells: a map may lay out very many. */
function waysTo(world: World3, footing: Footing, cells: readonly number[], drop?: number): Way[] {
  const ways: Way[] = [];
  let left = cells;
  for (let width = 0; width < WIDTHS.length && left.length > 0; width++) {
    const out = new Set(left.filter((cell) => isMissed(world, footing, cell, width, drop)));
    if (out.size < left.length) ways.push([width, left.filter((cell) => !out.has(cell)), drop]);
    left = [...out];
  }
  return ways;
}

/** What the cover has to leave as the map has it. */
interface Kept {
  /** Cells that no cover may stand on. */
  taken: readonly number[];
  /** Cells that no cover may stand on or beside. */
  clear: ReadonlySet<number>;
  /** Whether the way from start to start is open as the ground is now, and stays so whatever comes down in stages: see waysThrough(). */
  isOpen: () => boolean;
  /** The ways to the laid out tanks and hazards, which stay open; looked for as the first object is put down, if one ever is. */
  ways: () => readonly Way[];
}

/**
 * Stands one object on free, level ground away from the starts, one clear cell from any
 * other structure. Null when this random spot does not allow it, a cell of it is on a track, or it does not leave what is kept.
 */
function tryCover(world: World3, map: MapId, rng: Rng, kept: Kept, tracks: readonly Track[], footing: Footing): CoverObject | null {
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
  if (tracks.some((track) => reachesTrack(track, x0, z0, w, d))) return null;

  for (let z = z0 - 1; z <= z0 + d; z++) {
    for (let x = x0 - 1; x <= x0 + w; x++) {
      const cell = z * MAP_W + x;
      if (terrain.height[cell] > ground[cell] || kept.clear.has(cell)) return null;
      if (x < x0 || x >= x0 + w || z < z0 || z >= z0 + d) continue;
      if (kept.taken.includes(cell)) return null;
      // Not on water, a bridge deck, a crater or a change of level.
      if (terrain.kind[cell] === Block.Water || terrain.kind[cell] === Block.Wood) return null;
      if (ground[cell] !== level || terrain.height[cell] !== level || terrain.crater[cell]) return null;
      if (nearStart(world, x + 0.5, z + 0.5, COVER_SPAWN_DISTANCE)) return null;
    }
  }

  const cells: number[] = [];
  for (let z = z0; z < z0 + d; z++) {
    for (let x = x0; x < x0 + w; x++) cells.push(z * MAP_W + x);
  }
  const ways = kept.ways(); // before the object stands
  const under = cells.map((cell) => terrain.kind[cell]);
  for (const cell of cells) {
    terrain.height[cell] = level + rise;
    terrain.kind[cell] = kind;
  }
  footing.renew();
  if (
    kept.isOpen() && (map !== 'highway' || roadOpen(world))
    && ways.every(([width, goals, drop]) => !goals.some((goal) => isMissed(world, footing, goal, width, drop)))
  ) return { shape, cells };
  cells.forEach((cell, i) => {
    terrain.height[cell] = level;
    terrain.kind[cell] = under[i];
  });
  return null;
}

function scatterCover(world: World3, map: MapId, rng: Rng, kept: Kept, tracks: readonly Track[], footing: Footing): CoverObject[] {
  const wanted = randInt(rng, COVER_MIN, COVER_MAX);
  const cover: CoverObject[] = [];
  let checks = 0;
  const counted: Kept = {
    ...kept,
    isOpen: () => {
      checks++;
      return kept.isOpen();
    },
  };
  for (let tries = 0; cover.length < wanted && tries < 2000 && checks < COVER_CHECKS_MAX; tries++) {
    const object = tryCover(world, map, rng, counted, tracks, footing);
    if (object) cover.push(object);
  }
  return cover;
}

/** How far from a start its fuel tank lies, in blocks from the start to the middle of the cell. */
const FUEL_NEAREST = 6;
const FUEL_FARTHEST = 10;
/** And the third one from the middle of the map; more where nobody can drive that near. */
const FUEL_MIDDLE = 6;
const LYING_CLEAR_RADIUS = 2; // around the starts, for what lies there at random

/**
 * The cells of the fuel tanks of a map that does not lay them out itself: one near each start and one near the middle, all
 * on open ground that the widest vehicle can drive to, on no track and on none of the cells that are `held` for later. One for which there is no such place is left out.
 */
function scatterFuel(world: World3, footing: Footing, rng: Rng, tracks: readonly Track[], held: ReadonlySet<number>): number[] {
  const { terrain } = world;
  const { first, second } = world.starts ?? USUAL_STARTS;
  const reached = footing.from(cellAt(first.x, first.z), 0);
  const fuel: number[] = [];
  const lay = (about: Spot, nearest: number, farthest: number): boolean => {
    const left: number[] = [];
    for (let cell = 0; cell < terrain.height.length; cell++) {
      const [cx, cz] = [cell % MAP_W, Math.floor(cell / MAP_W)];
      const [x, z] = [cx + 0.5, cz + 0.5];
      const distance = trig.hypot(x - about.x, z - about.z);
      if (distance < nearest || distance > farthest || nearStart(world, x, z, LYING_CLEAR_RADIUS)) continue;
      if (tracks.some((track) => reachesTrack(track, cx, cz))) continue;
      if (isOpenGround(world, x, z) && !terrain.crater[cell] && !fuel.includes(cell) && !held.has(cell) && footing.fits(cell, 0)) left.push(cell);
    }
    while (left.length > 0) {
      const [cell] = left.splice(randInt(rng, 0, left.length - 1), 1);
      if (reached[cell]) return fuel.push(cell) > 0;
    }
    return false;
  };
  for (const start of [first, second]) lay(start, FUEL_NEAREST, FUEL_FARTHEST);
  for (let radius = FUEL_MIDDLE; radius < MAP_W && !lay({ x: MAP_W / 2, z: MAP_D / 2 }, 0, radius);) radius += FUEL_MIDDLE;
  return fuel.sort((a, b) => a - b);
}

/**
 * Those of the cells on which a hazard of the scenery may stand: as far from both starts as cover, on open ground, and where
 * a vehicle can drive up to it: to its cell, or beside it with no more than the hazard's height between them, or it would pass above.
 * So none is under a slab without room for it, as a vehicle beside it needs more.
 */
function placesForHazard(world: World3, footing: Footing, cells: readonly number[]): Set<number> {
  return new Set(cells.filter((cell) => {
    const { x, z } = middleOf(cell);
    return isOpenGround(world, x, z) && !nearStart(world, x, z, COVER_SPAWN_DISTANCE) && !isMissed(world, footing, cell, WIDTHS.length - 1, HAZARD_HEIGHT);
  }));
}

/**
 * What the map has declared and, after that, what it has strewn: each piece on a free cell drawn from those of its area, or as
 * many as there are such cells. Of two declared for one cell it is the first; one at a start is cleared away as a tree is. None is on
 * the cells that are `taken`.
 */
function layScenery(
  world: World3, footing: Footing, declared: readonly Scenery[], strewn: readonly Strewn[], rng: Rng, taken: readonly number[],
  tracks: readonly Track[],
): Scenery[] {
  const laid = new Map<number, Scenery>();
  const atStart = (cell: number) => nearStart(world, middleOf(cell).x, middleOf(cell).z, LYING_CLEAR_RADIUS);
  for (const one of declared) if (!laid.has(one.cell) && !atStart(one.cell)) laid.set(one.cell, one);
  const isFreeCell = (x: number, z: number) => {
    const cell = z * MAP_W + x;
    return isOpenGround(world, x, z) && !laid.has(cell) && !taken.includes(cell)
      && !tracks.some((track) => reachesTrack(track, x, z)) && !atStart(cell);
  };
  let places: Set<number> | undefined;
  const mayStand = (cell: number) => (places ??= placesForHazard(world, footing, [...world.terrain.height.keys()])).has(cell);
  for (const { kind, count, area: [x0, x1, z0, z1] } of strewn) {
    const left: number[] = [];
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) if (isFreeCell(x, z) && (!isHazard(kind) || mayStand(z * MAP_W + x))) left.push(z * MAP_W + x);
    }
    for (let n = 0; n < count && left.length > 0; n++) {
      const [cell] = left.splice(randInt(rng, 0, left.length - 1), 1);
      laid.set(cell, { kind, cell });
    }
  }
  return [...laid.values()].sort((a, b) => a.cell - b.cell);
}

/** The connected cells of each footprint that still stand after the starts were cleared. */
function listBuildings({ terrain, ground }: World3, footprint: Uint16Array, points: ReadonlyMap<number, number>, openable: ReadonlySet<number>): Building[] {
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
    const own = points.get(footprint[first]);
    buildings.push({ cells, collapsed: false, ...(own !== undefined && { points: own }), ...(openable.has(footprint[first]) && { openable: true as const }) });
  }
  return buildings;
}

/** What lays this map out, wherever its generator is. */
export const generatorOf = (map: MapId): (rng: Rng) => Builder => MAPS[map].make ?? GENERATORS[map as FirstMaps];

/** Salvos and trains are told apart by these ids, in the match as in a copy of it: one twice is a mistake in the map. */
function requireOwnIds(what: string, all: readonly { id: string }[]): void {
  const twice = all.find(({ id }, i) => all.findIndex((other) => other.id === id) < i);
  if (twice) throw new Error(`the map declares two ${what} with the id ${twice.id}`);
}

/** A declared hazard on a cell that it may not stand on is a mistake in the map too; one that is strewn keeps off those. */
function requirePlaces(world: World3, footing: Footing, hazards: readonly Scenery[]): void {
  if (hazards.length === 0) return;
  const places = placesForHazard(world, footing, hazards.map(({ cell }) => cell));
  const wrong = hazards.find(({ cell }) => !places.has(cell));
  if (wrong) throw new Error(`the map declares a ${wrong.kind} on cell ${wrong.cell}, near a start, off open ground or out of reach`);
}

/**
 * What the map has declared of spans and deep water, once it has laid all else out. A span has kept its deck, with all of a
 * building on it or none, and no big tree; nobody starts near one, nor near deep water.
 */
function layWater(world: World3, spans: readonly Span[], declared: ReadonlySet<number>, footprint: Uint16Array, bigTree?: number): Pick<World3, 'spans' | 'deep'> {
  const { terrain, ground } = world;
  const decks = new Set(spans.flatMap(({ cells }) => cells));
  // Water laid between the two would hide it from the builder.
  if (decks.size < spans.reduce((all, { cells }) => all + cells.length, 0)) throw new Error('the map has two spans over one cell');
  // The map may have laid ground over some of it since.
  const deep = [...declared].filter((cell) => decks.has(cell) || terrain.kind[cell] === Block.Water).sort((a, b) => a - b);
  const near = [...deep, ...decks].find((cell) => nearStart(world, middleOf(cell).x, middleOf(cell).z, SPAWN_CLEAR_RADIUS));
  if (near !== undefined) throw new Error(`the map has a start near cell ${near}, which is deep water or a bridge that can fall`);
  const lost = [...decks].find((cell) => terrain.kind[cell] === Block.Water || cell === bigTree);
  if (lost !== undefined) throw new Error(`the map has water or its big tree on cell ${lost} of a span`);
  const isBuilt = (cell: number) => footprint[cell] > 0 && terrain.height[cell] > ground[cell];
  for (const { cells } of spans) {
    const own = new Set(cells);
    const built = new Set(cells.filter(isBuilt).map((cell) => footprint[cell]));
    if (built.size > 0 && footprint.some((of, cell) => built.has(of) && isBuilt(cell) && !own.has(cell))) {
      throw new Error('the map has a building with only a part of it on a span');
    }
  }
  return { ...(spans.length > 0 && { spans }), ...(deep.length > 0 && { deep }) };
}

export function generateMap(map: MapId, rng: Rng): GeneratedMap {
  const builder = generatorOf(map)(rng);
  const {
    world, footprint, points, openable, starts, barrages, tracks, fuel: declared, scenery, strewn, landmarks, bigTree, keepClear, spans, deep, bridge, ferryPlan, bargePlan, storm, fountain, hydrants: posts,
  } = builder;
  requireOwnIds('barrages', withSuddenDeath(barrages));
  requireOwnIds('tracks', tracks);
  if (starts) world.starts = starts;
  Object.assign(world, layWater(world, spans, deep, footprint, bigTree));
  const { terrain, ground } = world;
  const { first, second } = starts ?? USUAL_STARTS;
  for (let i = 0; i < terrain.height.length; i++) {
    const { x, z } = middleOf(i);
    const start = [first, second].find((of) => trig.hypot(x - of.x, z - of.z) <= SPAWN_CLEAR_RADIUS);
    if (!start) continue;
    terrain.height[i] = ground[i] = start.height ?? OPEN_GROUND;
    terrain.crater[i] = 0;
  }
  const isNearStart = (cell: number) => nearStart(world, middleOf(cell).x, middleOf(cell).z, SPAWN_CLEAR_RADIUS);
  const drawbridge = bridge && layBridge(world, spans, bridge, isNearStart);
  if (ferryPlan) world.ferry = layFerry(world, ferryPlan, isNearStart, builder);
  const barges = bargePlan && layBarges(world, bargePlan, world.ferry, builder);
  const lane = world.ferry?.lane ?? [];
  const roofed = laySlabs(world, builder, isNearStart);
  renewRoof(terrain, roofed);
  const passing = passingOf(world, bridge?.spans);
  const barring = openable.size === 0 ? [] : [...footprint.keys()].filter((cell) => openable.has(footprint[cell]) && terrain.height[cell] > ground[cell]);
  layLeads(world, roofed, passing, barring);
  const landings = landingsOf(world);
  if (landings.length > 0) world.landings = landings;
  const footing = footingOf(terrain);
  const harmOfStages = waysThrough(world, roofed, footing, passing, barring);
  const why = roofed.some(({ drop, slabs = [] }) => drop || slabs.some(({ deck }) => deck)) ? harmOfStages() : null;
  if (why) throw new Error(`the map has a ${roofed.some(({ drop }) => drop) ? 'drop table whose stages' : 'deck whose fall'} can ${why}`);
  const held = heldBack(roofed);
  const buildings = listBuildings(world, footprint, points, openable);
  if (bigTree !== undefined && isTree(world, bigTree)) world.bigTree = bigTree; // unless a start has cleared it away
  const named = Object.entries(landmarks).flatMap(([name, cell]) => {
    const building = buildings.find(({ cells }) => cells.includes(cell));
    return building ? [[name, building.cells] as const] : [];
  });
  const tanks = declared ?? [];
  const raised = new Set(roofed.flatMap(({ holds = [] }) => holds)); // these are driven to over their decks, on which no cover stands
  const hazards = scenery.filter(({ kind }) => isHazard(kind));
  requirePlaces(world, footing, hazards); // before the cover, which leaves the ways to them open
  const hydrants = [...posts].sort((a, b) => a - b);
  const offGround = hydrants.find((cell) => !isOpenGround(world, middleOf(cell).x, middleOf(cell).z));
  if (offGround !== undefined) throw new Error(`the map declares a hydrant on cell ${offGround}, off open ground`);
  let ways: Way[] | undefined;
  const cover = scatterCover(world, map, rng, {
    taken: [...tanks, ...scenery.map(({ cell }) => cell), ...spans.flatMap(({ cells }) => cells), ...(terrain.roof?.slabs ?? []).flatMap(({ cells }) => cells), ...held, ...lane],
    clear: new Set([...keepClear, ...landings, ...tanks]),
    isOpen: () => harmOfStages() === null && climbedOf(world, roofed) === undefined,
    ways: () => ways ??= [...waysTo(world, footing, tanks.filter((cell) => !raised.has(cell))), ...waysTo(world, footing, hazards.map(({ cell }) => cell), HAZARD_HEIGHT)],
  }, tracks, footing);
  for (const { cells } of cover) buildings.push({ cells, collapsed: false });
  const before = buildings.length; // these are the last ones, so that all others have the places that they had without
  buildings.push(...roofed.map((one) => ({
    ...one, ...(one.rises && one.rises.by !== null && { rises: { ...one.rises, by: one.rises.by + before } }), ...(one.on !== undefined && { on: one.on + before }),
    ...(one.leads && { leads: { ...one.leads, to: one.leads.to.map((to) => to + before) } }),
  })));
  renewRoof(terrain, buildings); // by their places in the whole list
  footing.renew();
  const fuel = declared ? [...new Set(declared)].sort((a, b) => a - b) : scatterFuel(world, footing, rng, tracks, new Set([...held, ...lane, ...hydrants]));
  const laid = layScenery(world, footing, scenery, strewn, rng, [...fuel, ...lane], tracks); // the last of its rolls
  if (world.ferry) lowerFerry(world, world.ferry);
  return Object.assign(world, {
    cover, buildings, ...(barrages.length > 0 && { barrages }), ...(tracks.length > 0 && { tracks }), ...(drawbridge && { drawbridge }), ...(barges && { barges }), ...(storm && { storm }), ...(fountain && { fountain }), fuel,
    ...(laid.length > 0 && { scenery: laid }), ...(hydrants.length > 0 && { hydrants }), ...(named.length > 0 && { landmarks: Object.fromEntries(named) }),
  });
}

/** See World3.landings, with all decks up: right beside one, and no more than a block higher or lower. */
function landingsOf({ terrain: { roof }, ground }: World3): number[] {
  const top = roof?.decks?.top;
  if (!top) return [];
  const leadsOn = (cell: number, to: number) => top[to] > 0 && Math.abs(top[to] - ground[cell]) <= 1;
  return [...top.keys()].filter((cell) => {
    const x = cell % MAP_W;
    return top[cell] === 0 && ((x > 0 && leadsOn(cell, cell - 1)) || (x < MAP_W - 1 && leadsOn(cell, cell + 1)) || leadsOn(cell, cell - MAP_W) || leadsOn(cell, cell + MAP_W));
  });
}

/** What keeps the craters near it flat. */
export type Bridged = Pick<World3, 'spans' | 'landings' | 'ferry'>;

/**
 * Tells how deep a crater may be on a cell: one block on the deck of a span or beside one, so that the way onto it stays open, and beside
 * the lane of a ferry. So too beside the ground that leads onto a deck, which itself is never dug: a deck may be a block higher already.
 */
export function deepestAt({ spans = [], landings = [], ferry }: Bridged): (cell: number) => number {
  let decks: Set<number> | undefined; // most who ask for this never get to a crater
  return (cell) => {
    decks ??= new Set([...spans.flatMap(({ cells }) => cells), ...landings, ...(ferry?.lane ?? [])]);
    if (decks.size === 0) return LARGE_CRATER_DEPTH;
    if (landings.includes(cell)) return 0;
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    const isBeside = [-1, 0, 1].some((dz) => [-1, 0, 1].some((dx) => inMap(x + dx, z + dz) && decks!.has(cell + dz * MAP_W + dx)));
    return isBeside ? SHALLOW_CRATER_DEPTH : LARGE_CRATER_DEPTH;
  };
}

/**
 * Digs a crater and returns the changed cells. Depth counts from the original
 * ground, so repeated hits do not dig deeper, and the outer ring of a large
 * crater is one block deep: together this keeps every crater climbable.
 * Only a large one takes structures, but not the cells to `spare`; a smaller one may be given another radius.
 * The deck of a span or a ferry is never dug, and beside one no crater is deep: see deepestAt(). Nor is what a slab keeps from the
 * explosion, which is at the height `y`: a crater takes no more than the blast gets to.
 */
export function digCrater(
  world: World3, x: number, z: number, large: boolean, radius = large ? LARGE_CRATER_RADIUS : SMALL_CRATER_RADIUS,
  spare: ReadonlySet<number> = new Set(), y = 0,
): number[] {
  const { terrain, ground } = world;
  const changed: number[] = [];
  const decks = new Set([...(world.spans ?? []).flatMap(({ cells }) => cells), ...(world.ferry?.lane ?? [])]);
  const deepest = deepestAt(world);
  for (let cz = Math.max(0, Math.floor(z - radius)); cz <= Math.min(MAP_D - 1, Math.floor(z + radius)); cz++) {
    for (let cx = Math.max(0, Math.floor(x - radius)); cx <= Math.min(MAP_W - 1, Math.floor(x + radius)); cx++) {
      const cell = cz * MAP_W + cx;
      const distance = trig.hypot(cx + 0.5 - x, cz + 0.5 - z);
      if (distance > radius || terrain.kind[cell] === Block.Water || decks.has(cell)) continue;
      const structure = terrain.height[cell] > ground[cell];
      if (structure && (!large || spare.has(cell))) continue;
      if (isCovered(terrain, { x, y, z }, { ...middleOf(cell), y: surfaceOf(world, cell) })) continue;
      const depth = Math.min(large && distance <= radius - 1 ? LARGE_CRATER_DEPTH : SHALLOW_CRATER_DEPTH, deepest(cell));
      if (depth === 0) continue;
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
 * itself; returns their cells. As for a vehicle's hull, height counts only above or below the tree. None is felled that a slab
 * keeps it from, on the straight way to the nearest height of the tree.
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
      if (trig.hypot(cx + 0.5 - pos.x, cz + 0.5 - pos.z, vertical) > radius) continue;
      const y = Math.min(terrain.height[cell], Math.max(ground[cell], pos.y));
      if (!isCovered(terrain, pos, { ...middleOf(cell), y })) fell(cell);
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
