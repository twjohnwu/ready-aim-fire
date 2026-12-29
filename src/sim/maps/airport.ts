import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND } from './builder';

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The rows of the runway, from and to, and those of the grass on both sides of it. */
export const RUNWAY = [15, 24] as const;
export const VERGES = [[13, 14], [25, 26]] as const;
/** The player at the left end of the runway, the computer at the right one. */
const STARTS = { first: { x: 6.5, z: 19.5 }, second: { x: 57.5, z: 20.5 } };

/**
 * What is built of an aircraft, from its tail (row 0) to its nose: the first and last column, the row, and how high over
 * the ground. A later entry goes over an earlier one.
 */
export type Shape = readonly (readonly [x0: number, x1: number, row: number, rise: number])[];
export const JET: Shape = [[1, 3, 0, 2], [2, 2, 0, 3], [2, 2, 1, 2], [0, 4, 2, 2], [1, 3, 3, 2], [2, 2, 4, 2], [2, 2, 5, 2]];
export const HELICOPTER: Shape = [[1, 1, 0, 3], [1, 1, 1, 2], [0, 2, 2, 2], [0, 2, 3, 2], [1, 1, 3, 3], [0, 2, 4, 2]];
/** What is left of them: one wing of the jet is gone, and the fins and masts are down. */
export const JET_WRECK: Shape = [[1, 3, 0, 2], [2, 2, 1, 2], [0, 3, 2, 2], [1, 2, 3, 2], [2, 2, 4, 2], [2, 2, 5, 2]];
export const HELICOPTER_WRECK: Shape = [[1, 1, 0, 2], [1, 1, 1, 2], [0, 2, 2, 2], [0, 2, 3, 2], [0, 1, 4, 2]];

/** A hangar, its back wall to the edge of the field and its front open towards the runway. */
export const HANGAR = { wide: 13, deep: 9, high: 5, roof: 2 };
/** The two of the north-west corner, by their first column and row; those of the south-east are the same, turned. */
export const HANGARS = [[2, 1], [17, 1]] as const;
/** The first column of each jet in a hangar, counted from the hangar's, and the row of their tails. */
const BAYS = [1, 7] as const;
const BAY_ROW = 4;
/** The parking lot of the north-east corner: the columns of its jets and its helicopters, and its two rows. */
export const PARKING = { jets: [36, 43, 50], helicopters: [37, 44, 51] };
const LOT_TANK = { x: 58, z: 8 };
const RUNWAY_TANK = { x: 32, z: 20 };
/** Blocks from the player within which one bomb of each round comes down on hell, wherever the helicopter that drops it is. */
export const NEAR_PLAYER = 8;

const cellOf = (x: number, z: number) => z * MAP_W + x;
/** The same area seen from the other corner of the map: half a turn around its middle. */
const turned = ([x0, x1, z0, z1]: Area): Area => [MAP_W - 1 - x1, MAP_W - 1 - x0, MAP_D - 1 - z1, MAP_D - 1 - z0];
/** And in a mirror that changes north and south places. */
const mirrored = ([x0, x1, z0, z1]: Area): Area => [x0, x1, MAP_D - 1 - z1, MAP_D - 1 - z0];

/**
 * One aircraft, a building of its own, in the area from (x, z) on. Its nose points to the south; `put` says where each
 * part of that goes.
 */
function aircraft(b: Builder, shape: Shape, x: number, z: number, kind: Block, put: (area: Area) => Area = (area) => area): void {
  const craft = b.newFootprint();
  for (const [x0, x1, row, rise] of shape) b.fill(...put([x + x0, x + x1, z + row, z + row]), OPEN_GROUND + rise, kind, craft);
}

/** Three walls of sheet steel with the jets inside, and a roof over the back of them. */
function hangar(b: Builder, x: number, z: number, put: (area: Area) => Area): void {
  const { wide: w, deep, high, roof } = HANGAR;
  const walls = b.newFootprint();
  const [east, south] = [x + w - 1, z + deep - 1];
  for (const area of [[x, east, z, z], [x, x, z, south], [east, east, z, south]] as const) {
    b.fill(...put(area), OPEN_GROUND + high, Block.Metal, walls);
  }
  for (const bay of BAYS) aircraft(b, JET, x + bay, BAY_ROW, Block.Metal, put);
  b.slab(...put([x + 1, east - 1, z + 1, z + roof]), { kind: Block.Metal, bottom: OPEN_GROUND + high });
  // Nothing is scattered inside.
  const [x0, x1, z0, z1] = put([x + 1, east - 1, z + 1, south]);
  for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) b.keepClear.push(cellOf(cx, cz));
}

/**
 * One parking lot, its aircraft in two rows with noses to the runway; whether the jets or the helicopters are at the back,
 * and whether one stands a column over, is up to chance.
 */
function parking(b: Builder, rng: Rng, put: (area: Area) => Area): void {
  const jetsBack = rng() < 0.5;
  const [jetRow, helicopterRow] = jetsBack ? [1, 8] : [7, 1];
  for (const x of PARKING.jets) aircraft(b, JET, x + randInt(rng, 0, 1), jetRow, Block.Metal, put);
  for (const x of PARKING.helicopters) aircraft(b, HELICOPTER, x + randInt(rng, 0, 1), helicopterRow, Block.Metal, put);
}

/**
 * What has crashed on the runway: two jets across it, which close the straight way, and two helicopters on the sides of
 * the middle. All are of brick, so that the picture has them burnt black.
 */
function wrecks(b: Builder, rng: Rng): void {
  const flipped = rng() < 0.5;
  const put = (area: Area) => (flipped ? mirrored(area) : area);
  const turnedPut = (area: Area) => put(turned(area));
  // The second of each pair is the first one turned, then moved a little on its own.
  for (const turn of [put, turnedPut]) {
    aircraft(b, JET_WRECK, 18 + randInt(rng, -1, 1), 16 + randInt(rng, -1, 0), Block.Brick, turn);
    aircraft(b, HELICOPTER_WRECK, 26 + randInt(rng, 0, 1), 14 + randInt(rng, 0, 1), Block.Brick, turn);
  }
}

/** A runway from end to end between hangars in two corners and parked aircraft in the other two, with helicopters that drop bombs. */
export function airport(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  b.land(0, MAP_W - 1, ...RUNWAY, OPEN_GROUND, Block.Road);
  for (const [from, to] of VERGES) b.land(0, MAP_W - 1, from, to, OPEN_GROUND, Block.Grass);
  b.starts = STARTS;

  for (const [x, z] of HANGARS) {
    hangar(b, x, z, (area) => area);
    hangar(b, x, z, turned);
  }
  parking(b, rng, (area) => area);
  parking(b, rng, turned);
  wrecks(b, rng);

  const lot = cellOf(LOT_TANK.x, LOT_TANK.z);
  // The other lot is the same one turned.
  b.fuel = [lot, MAP_W * MAP_D - 1 - lot, cellOf(RUNWAY_TANK.x, RUNWAY_TANK.z)];
  // No cover is scattered on the runway: what stands there has crashed there.
  for (let z = RUNWAY[0]; z <= RUNWAY[1]; z++) {
    for (let x = 0; x < MAP_W; x++) b.keepClear.push(cellOf(x, z));
  }

  b.barrages.push({
    id: 'bombs', area: { rect: [0, MAP_W - 1, 0, MAP_D - 1] }, shells: 3, rounds: [1, 1], helicopters: true,
    modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' }, nearPlayer: { hell: NEAR_PLAYER },
  });
  return b;
}
