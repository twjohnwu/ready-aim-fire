// Buildings lose points to the throws that reach them: they crack, lose a part, and come down as rubble.
import { Block, MAP_D, MAP_W } from '../contract';
import type { ShellId, Terrain, Vec3, VehicleId, VehicleState } from '../contract';
import { distanceTo, isBite, takenAt } from './bite';
import { VEHICLES } from './data';
import { mulberry32 } from './rng';
import type { Rng } from './rng';
import {
  cellAt, inMap, isTree, LARGE_CRATER_DEPTH, nearDeck, pathExists, PLAIN_GROUND, SHALLOW_CRATER_DEPTH, startsConnected,
} from './terrain';
import type { Building, World3 } from './terrain';
import { distanceToCell } from './vehicle';

/** Every building and cover object, whatever its size, starts with these. */
export const BUILDING_POINTS = 3;
/** What one throw takes: a shell or a boulder, the 1910 bombs of a Mangonel, the 1910 of any other vehicle. */
export const SHELL_POINTS = 1;
export const SPLIT_BOMB_POINTS = 2;
export const BOMB_POINTS = 3;

export function pointsTaken(id: VehicleId, shell: ShellId): number {
  if (shell === 'bomb1910') return id === 'mangonel' ? SPLIT_BOMB_POINTS : BOMB_POINTS;
  return shell === 'shell' || shell === 'boulder' ? SHELL_POINTS : 0;
}

/** Rubble above the ground around: inside the footprint, and where it meets open ground. */
export const RUBBLE_MAX = 2;
export const RUBBLE_EDGE = 1;

/** The rubble of one turn has its own generator, so the rolls of the match stay as they are. */
export function rubbleRng(seed: number, turnNumber: number): Rng {
  return mulberry32(Math.imul(seed, 0x9e3779b1) ^ Math.imul(turnNumber + 1, 0x85ebca6b));
}

function standing({ terrain, ground }: World3, building: Building): number[] {
  return building.collapsed ? [] : building.cells.filter((cell) => terrain.height[cell] > ground[cell]);
}

/** What one shot did to the buildings around it; `left` is what stands of one after the bite. */
export interface Damage {
  cracked: number[][];
  bitten: { cells: number[]; left: number[] }[];
  fallen: number[][];
}

/**
 * Takes points off each building with a standing cell within `radius`, once for a whole throw: `struck` has the
 * places in the list of those that the throw has reached already. With one point left it loses the part around the
 * shot, with none it comes down.
 */
export function strikeBuildings(
  world: World3, buildings: readonly Building[], pos: Vec3, radius: number, points: number, struck: Set<number>,
  vehicles: readonly VehicleState[], rng: Rng,
): Damage {
  const cracked: number[][] = [];
  const bitten: Damage['bitten'] = [];
  const broken: Building[] = [];
  buildings.forEach((building, i) => {
    if (struck.has(i)) return;
    const cells = standing(world, building);
    if (!cells.some((cell) => distanceTo(cell, [pos.x, pos.z]) <= radius)) return;
    struck.add(i);
    building.lost = Math.min(BUILDING_POINTS, (building.lost ?? 0) + points);
    const left = BUILDING_POINTS - building.lost;
    if (left === 0) broken.push(building);
    else if (left === 1) bitten.push(bite(world, cells, pos, radius));
    else cracked.push(cells);
  });
  return { cracked, bitten, fallen: bringDown(world, broken, vehicles, rng) };
}

/** Takes the columns around the shot down to the ground. */
function bite({ terrain, ground }: World3, cells: number[], { x, z }: Vec3, radius: number): Damage['bitten'][number] {
  const gone = takenAt([x, z], radius, cells);
  for (const cell of gone) {
    terrain.height[cell] = ground[cell];
    terrain.kind[cell] = Block.Rubble;
  }
  return { cells: gone, left: cells.filter((cell) => !gone.includes(cell)) };
}

/** Whether a crater cell is as deep, and as black, as digCrater() leaves it; `isByDeck` is that of nearDeck(). */
const isDug = ({ height, kind }: Terrain, ground: Uint8Array, cell: number, isByDeck: (cell: number) => boolean): boolean => (
  kind[cell] === Block.Scorched
    && [SHALLOW_CRATER_DEPTH, ...(isByDeck(cell) ? [] : [LARGE_CRATER_DEPTH])].some((depth) => height[cell] === Math.max(1, ground[cell] - depth))
);

/**
 * Whether the terrain can have come of an earlier one of the same match. Nothing is ever built or filled up: a cell stays
 * as it is unless it becomes a crater, and that for good, a tree on it is felled, or it is one of `struck`, the cells of the
 * buildings that have been bitten or brought down since. Only there a column may rise, to the rubble of one that stood.
 * And only what is `sunk`, the cells of the spans of bridges that have fallen since, has become water, whatever was on it.
 * The cells of `moving`, those of a drawbridge and its boats, are not looked at here.
 */
export function isWornFrom(
  { ground, spans }: Pick<World3, 'ground' | 'spans'>, then: Terrain, now: Terrain, struck: ReadonlySet<number>, sunk: ReadonlySet<number> = new Set(),
  moving: ReadonlySet<number> = new Set(),
): boolean {
  const isByDeck = nearDeck({ spans });
  return now.height.every((height, cell) => {
    if (moving.has(cell)) return true;
    if (sunk.has(cell)) return now.kind[cell] === Block.Water;
    if (height === then.height[cell] && now.kind[cell] === then.kind[cell] && now.crater[cell] === then.crater[cell]) return true;
    const was = then.kind[cell];
    if (was === Block.Water) return false;
    const tree = isTree({ terrain: then, ground }, cell);
    const stood = then.height[cell] > ground[cell] && !tree && was !== Block.Rubble;
    if (stood && !struck.has(cell)) return false;
    if (now.crater[cell]) return height <= then.height[cell] && isDug(now, ground, cell, isByDeck);
    if (then.crater[cell]) return false;
    if (stood) return now.kind[cell] === Block.Rubble && height <= ground[cell] + RUBBLE_MAX;
    return tree && height === ground[cell] && PLAIN_GROUND.includes(now.kind[cell]);
  });
}

/**
 * Whether the terrain can be what is left of a building of this map, as generated, that has `lost` so many points. A bite
 * has to be what one explosion takes, with one of the `radii` that the throws of the match have.
 */
export function isLeftOf(
  { terrain: whole, ground, spans }: World3, { cells }: Building, lost: number, terrain: Terrain, radii: readonly number[],
): boolean {
  const isByDeck = nearDeck({ spans });
  const isDown = (cell: number, rubble: number) => {
    const rise = terrain.height[cell] - ground[cell];
    if (!terrain.crater[cell]) return terrain.kind[cell] === Block.Rubble && rise >= 0 && rise <= rubble;
    return isDug(terrain, ground, cell, isByDeck);
  };
  if (lost === BUILDING_POINTS) return cells.every((cell) => isDown(cell, RUBBLE_MAX));
  const gone = cells.filter((cell) => (
    (['height', 'kind', 'crater'] as const).some((layer) => terrain[layer][cell] !== whole[layer][cell])
  ));
  if (lost < BUILDING_POINTS - 1) return gone.length === 0;
  const taken = new Set(gone);
  return gone.every((cell) => isDown(cell, 0))
    && isBite(gone, cells.filter((cell) => !taken.has(cell)), radii);
}

/** All that stands. */
export const standingCells = (world: World3, buildings: readonly Building[]): number[] => (
  buildings.flatMap((building) => standing(world, building))
);

/** What stands of the buildings that have lost points. */
export const crackedCells = (world: World3, buildings: readonly Building[]): number[] => (
  standingCells(world, buildings.filter(({ lost }) => lost))
);

/** Turns these buildings to rubble; returns the cells of each. */
function bringDown(world: World3, broken: readonly Building[], vehicles: readonly VehicleState[], rng: Rng): number[][] {
  const fallen = broken.map((building) => standing(world, building));
  for (const building of broken) building.collapsed = true;
  // All of them first, so that one falling building is not a wall to the rubble of the next.
  for (const cells of fallen) {
    for (const cell of cells) {
      world.terrain.height[cell] = world.ground[cell];
      world.terrain.kind[cell] = Block.Rubble;
    }
  }
  if (fallen.length > 0) heap(world, fallen, vehicles, rng);
  return fallen;
}

/** Piles rubble on the level footprints, as high as leaves every way open that is open without it. */
function heap(world: World3, fallen: number[][], vehicles: readonly VehicleState[], rng: Rng): void {
  const { terrain, ground } = world;
  const cells = fallen.flat();
  const limits = fallen.flatMap((building) => rubbleLimits(world, building, vehicles));
  const rises = limits.map((limit) => Math.min(limit, Math.floor(rng() * (RUBBLE_MAX + 1))));
  const open = openWays(world, vehicles);
  for (let cap = RUBBLE_MAX; cap >= 0; cap--) {
    cells.forEach((cell, i) => (terrain.height[cell] = ground[cell] + Math.min(rises[i], cap)));
    if (openWays(world, vehicles).every((way, i) => way || !open[i])) return;
  }
}

/** How high each cell may be piled: not at all under a vehicle or at a crater, which stays climbable. */
function rubbleLimits(world: World3, cells: number[], vehicles: readonly VehicleState[]): number[] {
  const { terrain, ground } = world;
  const own = new Set(cells);
  return cells.map((cell) => {
    const x = cell % MAP_W;
    const z = Math.floor(cell / MAP_W);
    if (vehicles.some((v) => distanceToCell(v.x, v.z, x, z) < VEHICLES[v.id].radius)) return 0;
    let limit = RUBBLE_MAX;
    for (let nz = Math.max(0, z - 1); nz <= Math.min(MAP_D - 1, z + 1); nz++) {
      for (let nx = Math.max(0, x - 1); nx <= Math.min(MAP_W - 1, x + 1); nx++) {
        const next = nz * MAP_W + nx;
        if (terrain.crater[next]) return 0;
        const beside = nx === x || nz === z;
        if (beside && !own.has(next) && terrain.height[next] <= ground[next]) limit = RUBBLE_EDGE;
      }
    }
    return limit;
  });
}

/** Which drives are possible: from start to start, and from each vehicle to the other. */
function openWays(world: World3, vehicles: readonly VehicleState[]): boolean[] {
  const ways = [startsConnected(world)];
  for (const v of vehicles) {
    for (const other of vehicles) {
      if (v === other || !inMap(v.x, v.z) || !inMap(other.x, other.z)) continue;
      ways.push(pathExists(world.terrain, cellAt(v.x, v.z), cellAt(other.x, other.z), VEHICLES[v.id].radius));
    }
  }
  return ways;
}
