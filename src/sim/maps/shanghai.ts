import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, houses, OPEN_GROUND } from './builder';

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The rows of the river, from and to: the new bank is above it and the old one below. */
export const RIVER = [15, 24] as const;
/** The wooden piers of the ferry, one out from each bank: a cell long, so there is some way to go between them, and as wide as the widest vehicle needs. */
export const PIERS: readonly Area[] = [[30, 34, 15, 15], [30, 34, 24, 24]];
/** Its deck at the old bank, where it waits first, and how far it goes from there. */
export const FERRY: Area = [30, 34, 19, 23];
export const CROSSING = -3;
/** The player on the old bank, the computer across the river on the new one. */
const STARTS = { first: { x: 22.5, z: 33.5 }, second: { x: 41.5, z: 6.5 } };

/** The stone embankment and the road of each bank, the new one first. */
export const PROMENADES: readonly (readonly [number, number])[] = [[13, 14], [25, 26]];
export const ROADS: readonly (readonly [number, number])[] = [[10, 11], [28, 29]];

export const CLOCK: Area = [44, 47, 36, 39];
export const CLOCK_HEIGHT = 14;
/** The old stone fronts: a row along the bottom edge on both sides of the start, the clock tower in it, and a block at each flank. */
export const OLD: readonly Area[] = [[0, 13, 36, 39], [32, 43, 36, 39], [48, 63, 36, 39], [0, 7, 31, 33], [56, 63, 31, 33]];
/** The first corner of each glass tower of the new bank, four cells a side. */
export const TOWERS = [
  [1, 0], [8, 0], [15, 0], [22, 0], [29, 0], [50, 0], [57, 0], [3, 6], [11, 6], [51, 6], [59, 6],
] as const;
export const TOWER_SIDE = 4;

/** The Pearl Tower: a slab that a vehicle drives under. It falls as a whole. */
export const PEARL: Area = [23, 26, 7, 10];
export const PEARL_POINTS = 6;
/** Its underside and its top, over open ground. */
export const PEARL_BOTTOM = 4;
/** Up to the lower sphere: the shaft, upper sphere and mast above are picture only, so that no shot stops in the air beside them. */
export const PEARL_TOP = 9;

/** The first column of each old car on the road of the old bank, give or take one; a car is 3 by 2. */
const CARS = [5, 13, 36, 52] as const;
export const CAR = { long: 3, wide: 2 };
/** On the edge of the water, so that the trees take no room of a vehicle's way. */
export const PLANE_ROW = 25;
export const PLANE_COLUMNS = [3, 9, 15, 21, 27, 36, 42, 48, 54, 60] as const;
/** Two on each bank, the new one first; the first of each is the one near its start. */
export const TANKS = [[33, 6], [19, 12], [30, 33], [45, 31]] as const;

const cellOf = (x: number, z: number) => z * MAP_W + x;

/**
 * The old bank along the bottom with its stone fronts, clock tower, plane trees and old cars, the river across the middle, and the
 * new bank along the top with glass towers and the Pearl Tower. There is no bridge: a ferry is the only way across.
 */
export function shanghai(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  b.deepWater(0, MAP_W - 1, ...RIVER);
  for (const rows of PROMENADES) b.land(0, MAP_W - 1, ...rows, OPEN_GROUND, Block.Stone);
  b.land(0, MAP_W - 1, RIVER[1] + 1, MAP_D - 1, OPEN_GROUND, Block.Stone);
  for (const rows of ROADS) b.land(0, MAP_W - 1, ...rows, OPEN_GROUND, Block.Road);
  for (const pier of PIERS) b.land(...pier, OPEN_GROUND, Block.Wood);
  b.ferry(...FERRY, 'z', CROSSING, { kind: Block.Wood });
  b.starts = STARTS;
  // No random cover: its cover is what is declared here.
  for (let cell = 0; cell < MAP_W * MAP_D; cell++) b.keepClear.push(cell);

  for (const area of OLD) houses(b, rng, area, { kinds: [Block.Concrete], wide: [4, 5], high: [5, 7] });
  b.fill(...CLOCK, OPEN_GROUND + CLOCK_HEIGHT, Block.Concrete);
  for (const [x, z] of TOWERS) b.fill(x, x + TOWER_SIDE - 1, z, z + TOWER_SIDE - 1, OPEN_GROUND + randInt(rng, 9, 13), Block.Metal);
  b.slab(...PEARL, { kind: Block.Brick, bottom: OPEN_GROUND + PEARL_BOTTOM, top: OPEN_GROUND + PEARL_TOP, points: PEARL_POINTS });

  for (const at of CARS) {
    const x = at + randInt(rng, 0, 1);
    b.fill(x, x + CAR.long - 1, ...ROADS[1], OPEN_GROUND + 2, Block.Metal);
  }
  for (const x of PLANE_COLUMNS) b.fill(x, x, PLANE_ROW, PLANE_ROW, OPEN_GROUND + randInt(rng, 3, 4), Block.Leaf);
  b.fuel = TANKS.map(([x, z]) => cellOf(x, z));
  return b;
}
