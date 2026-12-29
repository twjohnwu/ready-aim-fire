import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND } from './builder';

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The rows of the avenue from west to east, both ends included, pavements and all: the beam lies in its middle one. */
export const AVENUE = [14, 26] as const;
/** The columns of the two cross streets, side ways that end at the edge of the map. */
export const CROSS_STREETS = [[18, 22], [41, 45]] as const;
/** The six blocks between them: their columns, and north and south of the avenue the rows before and behind. */
export const BLOCK_COLUMNS = [[0, 17], [23, 40], [46, 63]] as const;
export const BLOCK_ROWS = [{ front: [7, 13], back: [0, 6] }, { front: [27, 33], back: [34, 39] }] as const;
/**
 * Over open ground. The top of the tallest is at about the apex of a shot at 45 degrees, and the picture has room for columns of
 * 24 blocks and no more (render/volume.ts).
 */
export const TOWER_HIGH = [18, 21] as const;
/** Art Deco stone, and twice as much glass: the set-back tops of the stone ones are what takes the most to draw. */
const TOWER_KINDS = [Block.Concrete, Block.Metal, Block.Metal];
const STARTS = { first: { x: 6.5, z: 20.5 }, second: { x: 57.5, z: 20.5 } };

/** The beam as it hangs from the crane, and where it lies afterwards: the same cells. */
export const BEAM: Area = [28, 35, 20, 20];
export const BEAM_BOTTOM = OPEN_GROUND + 6;

/** Parked and stopped: a cab is of sand and a bus of stone, so that each is drawn in its own colours (themes/newyork.ts). */
export const CAB = { long: 3, wide: 2, high: 2, kind: Block.Sand };
export const BUS = { long: 4, wide: 2, high: 3, kind: Block.Stone };
/** The row of the one place that is in the middle of the road, before the start. */
const MIDDLE = 19;
/**
 * The first cells of the places of one half, the other half is its mirror image: at the curbs, and one in the middle of the
 * road. None is near the beam, and by one of the two sides of each the widest vehicle gets past.
 */
const LOTS = [[12, 14], [19, 14], [19, 25], [12, MIDDLE]] as const;
/** So many of them are taken, the same ones in both halves; one of all of these at a curb is the bus. */
const PARKED = 3;
/** Where the hot dog carts of one half can stand, on the pavements, and how many do: in the other half at the mirrored places. */
const CART_PLACES = [[17, 14], [17, 26], [24, 14], [24, 26]] as const;
const CARTS = 2;

const mirrored = (x: number, long = 1) => MAP_W - x - long;

/** The first cells of all places, west and east. */
export const PARKING = [...LOTS.map(([x, z]) => [x, z] as const), ...LOTS.map(([x, z]) => [mirrored(x, BUS.long), z] as const)];
export const CART_SPOTS = [...CART_PLACES, ...CART_PLACES.map(([x, z]) => [mirrored(x), z] as const)];
/** The fire hydrants along the avenue, always the same ones: see hydrants.ts. */
export const HYDRANTS = [[10, 14], [23, 26], [27, 14]].flatMap(([x, z]) => [[x, z], [mirrored(x), z]]);

/** So many of them, by chance. */
function some<T>(rng: Rng, all: readonly T[], count: number): T[] {
  const left = [...all];
  while (left.length > count) left.splice(randInt(rng, 0, left.length - 1), 1);
  return left;
}

/** Six blocks of towers: two on the avenue and one behind them in each, every one a building of its own. */
function towers(b: Builder, rng: Rng): void {
  const tower = (x0: number, x1: number, [z0, z1]: readonly [number, number]) => {
    b.fill(x0, x1, z0, z1, OPEN_GROUND + randInt(rng, ...TOWER_HIGH), TOWER_KINDS[randInt(rng, 0, TOWER_KINDS.length - 1)]);
  };
  for (const [x0, x1] of BLOCK_COLUMNS) {
    for (const { front, back } of BLOCK_ROWS) {
      const cut = x0 + randInt(rng, 7, 11);
      tower(x0, cut - 1, front);
      tower(cut, x1, front);
      tower(x0, x1, back);
    }
  }
}

/** A building crane's beam over the avenue: any shot drops it, who is under it is killed, and there it lies as cover. */
function beam(b: Builder): void {
  const hanging = b.slab(...BEAM, { kind: Block.Metal, bottom: BEAM_BOTTOM, top: BEAM_BOTTOM + 2, model: 'steelBeam' });
  const lying = b.dormant(...BEAM, { kind: Block.Metal, height: OPEN_GROUND + 2 });
  b.drop([{ any: true, falls: [hanging], harm: 'kill', stands: [lying] }]);
}

/** So many of the places of one half, by chance, and the mirrored ones of the other: neither start has more cover before it. */
function inBothHalves<T>(rng: Rng, all: readonly T[], count: number): T[] {
  const half = all.length / 2;
  return some(rng, [...Array(half).keys()], count).flatMap((i) => [all[i], all[half + i]]);
}

/** Cabs and a bus at the curbs and in the lanes, each half as many. The bus is longer than a cab: never in the middle of the road. */
function traffic(b: Builder, rng: Rng): void {
  const places = inBothHalves(rng, PARKING, PARKED);
  const curbs = places.flatMap(([, z], i) => (z === MIDDLE ? [] : [i]));
  const bus = curbs[randInt(rng, 0, curbs.length - 1)];
  places.forEach(([x, z], i) => {
    const { long, wide, high, kind } = i === bus ? BUS : CAB;
    // A cab is shorter than its place, and stands at the end of it that is farther from the start of its half.
    const from = x < MAP_W / 2 ? x + BUS.long - long : x;
    b.fill(from, from + long - 1, z, z + wide - 1, OPEN_GROUND + high, kind);
  });
}

/** A straight avenue through a canyon of skyscrapers, two cross streets, and a crane's beam over the middle. */
export function downtown(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  for (const [x0, x1] of CROSS_STREETS) b.land(x0, x1, 0, MAP_D - 1, OPEN_GROUND, Block.Road);
  b.land(0, MAP_W - 1, AVENUE[0] + 1, AVENUE[1] - 1, OPEN_GROUND, Block.Road);
  b.starts = STARTS;

  towers(b, rng);
  beam(b);
  traffic(b, rng);
  // Hot dog carts: cover of one point.
  for (const [x, z] of inBothHalves(rng, CART_SPOTS, CARTS)) {
    b.slab(x, x, z, z, { kind: Block.Wood, bottom: OPEN_GROUND + 1, top: OPEN_GROUND + 2, points: 1 });
  }
  b.hydrants.push(...HYDRANTS.map(([x, z]) => z * MAP_W + x));
  // All the cover of this map is laid out: none is scattered.
  for (let cell = 0; cell < MAP_W * MAP_D; cell++) b.keepClear.push(cell);
  return b;
}
