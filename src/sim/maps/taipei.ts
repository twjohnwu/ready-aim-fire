import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import type { Track } from '../train';
import { Builder, houses, OPEN_GROUND } from './builder';

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The rows of the main road and the columns of the side road that crosses it, from and to. */
export const MAIN_ROAD = [17, 22] as const;
export const SIDE_ROAD = [29, 34] as const;
/** The scooters that come off the bridge below the field and ride up the side road when its light turns green, a round after it is seen to, but on hell. */
export const SCOOTERS: Track = {
  id: 'scooters', kind: 'scooters', along: 'z', lanes: SIDE_ROAD, direction: -1, rounds: [2, 3],
  modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' },
};
/** The player at the left end of the main road, the computer at the right end. */
const STARTS = { first: { x: 7.5, z: 19.5 }, second: { x: 56.5, z: 20.5 } };

/** The same area seen from the other corner of the map: half a turn around its middle. */
const turned = ([x0, x1, z0, z1]: Area): Area => [MAP_W - 1 - x1, MAP_W - 1 - x0, MAP_D - 1 - z1, MAP_D - 1 - z0];
const cellOf = (x: number, z: number) => z * MAP_W + x;

/** A night market stall: so long along the row and one cell deep, lower than a building, and down at one Shell. Of sand, which no crate is, so that it is drawn as a stall. */
export const STALL = { long: 2, high: 2 };
/** Where the stalls of the north-western market can stand, their first cells; the south-eastern one is the same turned. */
export const STALL_COLUMNS = [13, 17, 21, 25] as const;
export const STALL_ROWS = [4, 10] as const;
export const STALLS: readonly [least: number, most: number] = [6, 8];
/** The low shophouses that close each market off at the edge of the map. */
const MARKET_HOUSES: readonly Area[] = [[0, 8, 1, 4], [0, 8, 9, 11]];

/** The temple in its stone yard, north-east: the hall, the posts of the gate and two old trees. */
export const TEMPLE: Area = [39, 45, 1, 4];
const YARD: Area = [38, 47, 0, 13];
const GATE_POSTS = [[39, 11], [45, 11]] as const;
const OLD_TREES = [[38, 7], [47, 8]] as const;
/** Old flats east of the temple. */
const FLATS: readonly Area[] = [[51, 63, 0, 4], [51, 63, 8, 12]];
/** South-west: shops before taller flats. */
const SHOPS: Area = [0, 24, 27, 30];
const BACK_FLATS: Area = [0, 24, 34, 38];

export const CAR = { long: 3, wide: 2 };
export const GARBAGE_TRUCK = { long: 5, wide: 2 };
/** First cells of the parked cars and of the garbage truck, each a cell farther east by chance: never two side by side. */
const CARS = [[17, 17], [38, 17], [46, 21]] as const;
const TRUCK = [21, 21] as const;

/** The fuel tank of the scooter petrol station of each block, and the one at the crossing. */
export const STATIONS = [[11, 13], [52, 26], [36, 9], [27, 30]] as const;
export const CROSSING_TANK = [32, 19] as const;

function stalls(b: Builder, rng: Rng, south: boolean): void {
  const places = STALL_ROWS.flatMap((z) => STALL_COLUMNS.map((x): Area => [x, x + STALL.long - 1, z, z]));
  for (let spare = places.length - randInt(rng, ...STALLS); spare > 0; spare--) places.splice(randInt(rng, 0, places.length - 1), 1);
  for (const place of places) b.fill(...(south ? turned(place) : place), OPEN_GROUND + STALL.high, Block.Sand, { points: 1 });
}

function temple(b: Builder, rng: Rng): void {
  b.land(...YARD, OPEN_GROUND, Block.Stone);
  b.fill(...TEMPLE, OPEN_GROUND + 4, Block.Brick);
  for (const [x, z] of GATE_POSTS) b.fill(x, x, z, z, OPEN_GROUND + 3, Block.Brick);
  for (const [x, z] of OLD_TREES) b.fill(x, x, z, z, OPEN_GROUND + randInt(rng, 3, 5), Block.Leaf);
}

/** A main road from end to end and a side road across it: night markets cater-corner, a temple and flats, shops and flats. */
export function taipei(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  b.land(0, MAP_W - 1, ...MAIN_ROAD, OPEN_GROUND, Block.Road);
  b.land(...SIDE_ROAD, 0, MAP_D - 1, OPEN_GROUND, Block.Road);
  b.tracks.push(SCOOTERS);
  b.starts = STARTS;

  for (const south of [false, true]) {
    for (const area of MARKET_HOUSES) {
      houses(b, rng, south ? turned(area) : area, { kinds: [Block.Concrete], wide: [2, 4], high: [4, 5] });
    }
    stalls(b, rng, south);
  }
  temple(b, rng);
  for (const area of FLATS) houses(b, rng, area, { kinds: [Block.Concrete], wide: [3, 5], high: [5, 8] });
  houses(b, rng, SHOPS, { kinds: [Block.Concrete], wide: [2, 3], high: [4, 5], gap: 0.2 });
  houses(b, rng, BACK_FLATS, { kinds: [Block.Concrete], wide: [3, 5], high: [6, 9], gap: 0.2 });

  for (const [x, z] of CARS) {
    const from = x + randInt(rng, 0, 1);
    b.fill(from, from + CAR.long - 1, z, z + CAR.wide - 1, OPEN_GROUND + 2, Block.Metal);
  }
  const [x, z] = TRUCK;
  const from = x + randInt(rng, 0, 1);
  b.fill(from, from + GARBAGE_TRUCK.long - 1, z, z + GARBAGE_TRUCK.wide - 1, OPEN_GROUND + 3, Block.Stone);
  b.fuel = [...STATIONS, CROSSING_TANK].map(([tx, tz]) => cellOf(tx, tz));
  // The scattered cover keeps off the side road, which is for the scooters, and leaves room to drive onto every tank.
  for (let z = 0; z < MAP_D; z++) for (let sx = SIDE_ROAD[0]; sx <= SIDE_ROAD[1]; sx++) b.keepClear.push(cellOf(sx, z));
  for (const [tx, tz] of [...STATIONS, CROSSING_TANK]) {
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) b.keepClear.push(cellOf(tx + dx, tz + dz));
  }
  return b;
}
