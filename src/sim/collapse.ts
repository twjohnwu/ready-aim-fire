// A building that has lost too much of its footprint comes down: the rest of it turns to rubble.
import { Block, MAP_D, MAP_W } from '../contract';
import type { Vec3, VehicleState } from '../contract';
import { VEHICLES } from './data';
import { mulberry32 } from './rng';
import type { Rng } from './rng';
import { cellAt, digCrater, inMap, pathExists, startsConnected } from './terrain';
import type { Building, World3 } from './terrain';
import { distanceToCell } from './vehicle';

/** A building falls when less than this percentage of its original cells still stands. */
const STANDS_FROM = 60;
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

/** Digs a large crater, then brings down the buildings it broke. `fallen` has the cells of each. */
export function blastBuildings(
  world: World3, buildings: readonly Building[], pos: Vec3, vehicles: readonly VehicleState[], rng: Rng,
): { crater: number[]; fallen: number[][] } {
  const before = buildings.map((building) => standing(world, building).length);
  const crater = digCrater(world, pos.x, pos.z, true);
  const fallen: number[][] = [];
  buildings.forEach((building, i) => {
    const cells = standing(world, building);
    if (cells.length === 0 || cells.length === before[i]) return;
    if (cells.length * 100 >= building.cells.length * STANDS_FROM) return;
    building.collapsed = true;
    fallen.push(cells);
  });
  // All of them first, so that one falling building is not a wall to the rubble of the next.
  for (const cells of fallen) {
    for (const cell of cells) {
      world.terrain.height[cell] = world.ground[cell];
      world.terrain.kind[cell] = Block.Rubble;
    }
  }
  if (fallen.length > 0) heap(world, fallen, vehicles, rng);
  return { crater, fallen };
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
