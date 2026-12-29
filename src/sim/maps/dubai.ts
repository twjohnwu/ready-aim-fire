import { Block, MAP_D, MAP_W } from '../../contract';
import { FOUNTAIN_HEIGHT, type Wall } from '../fountain';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, houses, OPEN_GROUND, strew } from './builder';

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The fountain lake in the middle, between the starts. */
export const LAKE: Area = [25, 38, 13, 26];
/** The water that its fountain throws up, along the two rows of nozzles that the picture has there: across every line from start to start. */
export const FOUNTAIN: Wall = { x0: 31, x1: 32, z0: LAKE[2], z1: LAKE[3], top: OPEN_GROUND - 1 + FOUNTAIN_HEIGHT };
/** The rows of the two ways around it, and the columns that they run over. */
export const PROMENADES: readonly (readonly [z0: number, z1: number])[] = [[9, 12], [27, 30]];
export const PROMENADE_COLUMNS = [18, 47] as const;
/** The columns of the walk at each side of the lake. */
export const LAKE_WALKS: readonly (readonly [x0: number, x1: number])[] = [[23, 24], [39, 40]];
/** The first column of the city, and the rows of its road to the right edge. */
export const CITY = 41;
export const BOULEVARD = [18, 22] as const;
/** The desert at the left for the player (of two, the host), the city at the right for the computer. */
const STARTS = { first: { x: 10.5, z: 20.5 }, second: { x: 53.5, z: 20.5 } };

/** Glass towers, each stepped back from a lower part. */
export const TOWERS: readonly Area[] = [
  [42, 47, 0, 5], [53, 58, 0, 5], [42, 47, 34, 39], [54, 59, 34, 39], [61, 63, 8, 13], [61, 63, 27, 32],
];
/** The shops of the gold market, of brick, and the villas across the city from them. */
export const GOLD_MARKET: Area = [48, 59, 11, 13];
export const VILLAS: Area = [48, 59, 27, 29];
/** A supercar, and the first cells of those on the promenades, each a cell farther east by chance. */
export const SUPERCAR = { long: 3, wide: 2 };
const SUPERCARS = [[26, 11], [34, 11], [26, 27], [34, 27]] as const;
/** The low dunes, drivable ground of two steps. */
const DUNES: readonly Area[] = [[1, 7, 2, 7], [13, 20, 1, 6], [1, 6, 32, 37], [12, 20, 32, 37]];
/** Palms: so many in an area. */
const PALMS: readonly (readonly [count: number, area: Area])[] = [
  [4, [1, 10, 8, 12]], [4, [1, 10, 27, 31]], [3, [17, 22, 14, 26]], [1, [46, 47, 14, 16]], [1, [46, 47, 24, 25]],
];
/** Where camels stand, so many in each: in the desert, off the ways around the lake and clear of the player's start. */
export const CAMEL_AREAS: readonly Area[] = [[1, 11, 1, 14], [1, 11, 26, 38], [16, 22, 15, 25]];
export const CAMELS_PER_AREA = [2, 3] as const;
/** What no cover stands on, so that neither way around the lake is closed: along each, and from each start to both. */
const WAYS: readonly Area[] = [[12, 44, 6, 8], [12, 44, 31, 33], [12, 14, 9, 30], [42, 44, 9, 30]];
/** Two fuel tanks on each side and one on the upper promenade. */
export const TANKS = [[14, 15], [18, 34], [50, 24], [50, 4], [32, 10]] as const;

const cellOf = (x: number, z: number) => z * MAP_W + x;

function tower(b: Builder, rng: Rng, [x0, x1, z0, z1]: Area): void {
  const whole = b.newFootprint();
  const top = OPEN_GROUND + randInt(rng, 10, 14);
  b.fill(x0, x1, z0, z1, top - randInt(rng, 4, 6), Block.Metal, whole);
  const inset = randInt(rng, 1, x1 - x0 > 3 ? 2 : 1);
  const west = rng() < 0.5;
  b.fill(west ? x0 : x0 + inset, west ? x1 - inset : x1, z0, z1, top, Block.Metal, whole);
}

/** Desert at the left, the city at the right, and a lake between the starts with a promenade above and below it. */
export function dubai(rng: Rng): Builder {
  const b = new Builder(Block.Sand);
  for (const [x0, x1, z0, z1] of DUNES) {
    const east = randInt(rng, 0, 1);
    b.land(x0 + east, x1 + east, z0, z1, OPEN_GROUND + 1, Block.Sand);
    b.land(x0 + east + 2, x1 + east - 2, z0 + 2, z1 - 2, OPEN_GROUND + 2, Block.Sand);
  }
  b.land(CITY, MAP_W - 1, 0, MAP_D - 1, OPEN_GROUND, Block.Concrete);
  b.land(CITY, MAP_W - 1, ...BOULEVARD, OPEN_GROUND, Block.Road);
  for (const rows of PROMENADES) b.land(...PROMENADE_COLUMNS, ...rows, OPEN_GROUND, Block.Stone);
  for (const columns of LAKE_WALKS) b.land(...columns, LAKE[2], LAKE[3], OPEN_GROUND, Block.Stone);
  b.land(...LAKE, OPEN_GROUND - 1, Block.Water);
  b.starts = STARTS;

  for (const area of TOWERS) tower(b, rng, area);
  houses(b, rng, GOLD_MARKET, { kinds: [Block.Brick], wide: [2, 3], high: [3, 4], gap: 0.3 });
  houses(b, rng, VILLAS, { kinds: [Block.Concrete], wide: [3, 4], high: [3, 5], gap: 0.3 });
  // Of stone, which nothing else that is built here is, so that they are drawn as cars.
  for (const [x, z] of SUPERCARS) {
    const from = x + randInt(rng, 0, 1);
    b.fill(from, from + SUPERCAR.long - 1, z, z + SUPERCAR.wide - 1, OPEN_GROUND + 2, Block.Stone);
  }

  b.fuel = TANKS.map(([x, z]) => cellOf(x, z));
  // The scattered cover leaves room to drive onto every tank.
  for (const [x, z] of TANKS) {
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) b.keepClear.push(cellOf(x + dx, z + dz));
  }

  for (const [x0, x1, z0, z1] of WAYS) {
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) b.keepClear.push(cellOf(x, z));
  }

  const palm = (x: number, z: number) => b.fill(x, x, z, z, OPEN_GROUND + randInt(rng, 4, 5), Block.Leaf);
  for (const [count, area] of PALMS) strew(b, rng, count, area, 1, 1, palm);
  b.storm = { id: 'storm', rounds: [3, 5], modes: { easy: 'marked', hard: 'marked', pvp: 'marked', hell: 'hidden' } };
  b.fountain = { id: 'fountain', rounds: [2, 3], modes: { easy: 'marked', hard: 'marked', pvp: 'marked', hell: 'hidden' }, wall: FOUNTAIN };
  // Laid out once all else is there, so that none stands in a palm, the cover, a tank or a start.
  for (const area of CAMEL_AREAS) b.strewn.push({ kind: 'camel', count: randInt(rng, ...CAMELS_PER_AREA), area });
  return b;
}
