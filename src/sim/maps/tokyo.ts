import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import type { Track } from '../train';
import { Builder, christmasTree, CHRISTMAS_TREE, houses, OPEN_GROUND } from './builder';

/** The rows of the two tracks, each from and to, with two clear rows between them. */
export const TRACK_LANES: Record<'upper' | 'lower', Track['lanes']> = { upper: [16, 18], lower: [21, 23] };
/** The columns of the road, from and to. */
export const ROAD = [29, 34] as const;

const SCHEDULE: Pick<Track, 'along' | 'rounds' | 'modes'> = {
  along: 'x', rounds: [3, 5], modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' },
};

type Area = readonly [x0: number, x1: number, z0: number, z1: number];
type Row = Parameters<typeof houses>[3];

/** The same area seen from the other corner of the map: half a turn around its middle. */
const turned = ([x0, x1, z0, z1]: Area): Area => [MAP_W - 1 - x1, MAP_W - 1 - x0, MAP_D - 1 - z1, MAP_D - 1 - z0];
const cellOf = (x: number, z: number) => z * MAP_W + x;

// The two northern blocks; each southern one is its neighbour across the middle, turned.
const NORTH_WEST: readonly Area[] = [[2, 25, 0, 4], [2, 25, 7, 11]];
/** A low block with an open yard to the street, x 51..58, where its fuel tank lies. */
const NORTH_EAST: readonly Area[] = [[38, 61, 0, 4], [38, 50, 7, 11], [59, 61, 7, 11]];
/** And the one of them with the shrine in its western half. */
const BESIDE_SHRINE: readonly Area[] = [[50, 61, 0, 4], [59, 61, 7, 11]];
const YARD_TANK = { x: 54, z: 8 };
/** On the road, the nearest cell beside the great tree on which the widest vehicle gets its middle; it falls onto it. */
const TREE_TANK = { x: 34, z: 5 };

const TALL: Row = { kinds: [Block.Brick, Block.Concrete, Block.Metal], wide: [3, 6], high: [9, 12], gap: 0.25 };
// Four blocks or more: brick of three is drawn in the red of the shrine, metal of two as a car.
const LOW: Row = { kinds: [Block.Brick, Block.Brick, Block.Concrete], wide: [2, 4], high: [4, 5], gap: 0.25 };

/** The shrine in its garden, 11 by 12, its hall at the edge of the map and its gate towards the tracks. */
function shrine(b: Builder, rng: Rng, south: boolean): void {
  const at = (area: Area) => (south ? turned(area) : area);
  b.land(...at([38, 48, 0, 11]), OPEN_GROUND, Block.Grass);
  b.land(...at([42, 44, 5, 11]), OPEN_GROUND, Block.Stone);
  b.fill(...at([40, 46, 1, 4]), OPEN_GROUND + 3, Block.Brick); // the hall
  for (const x of [41, 45]) b.fill(...at([x, x, 10, 10]), OPEN_GROUND + 3, Block.Brick); // posts of the gate
  for (const [x, z] of [[38, 2], [48, 3], [39, 7], [47, 8]]) {
    b.fill(...at([x, x, z, z]), OPEN_GROUND + randInt(rng, 3, 4), Block.Leaf);
  }
}

/** Two tracks across the middle, a road over them from north to south, and four blocks: tall and low ones cater-corner. */
export function tokyo(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  for (const [id, lanes] of Object.entries(TRACK_LANES)) {
    b.tracks.push({ id, lanes, ...SCHEDULE });
    b.land(0, MAP_W - 1, ...lanes, OPEN_GROUND, Block.Stone);
  }
  b.land(...ROAD, 0, MAP_D - 1, OPEN_GROUND, Block.Road);
  // The deck of the level crossing; no cover is scattered on wood.
  b.land(...ROAD, TRACK_LANES.upper[0], TRACK_LANES.lower[1], OPEN_GROUND, Block.Wood);
  b.starts = { first: { x: 9.5, z: 17.5 }, second: { x: 54.5, z: 22.5 } };

  const shrineSouth = rng() < 0.5;
  for (const area of NORTH_WEST) {
    houses(b, rng, area, TALL);
    houses(b, rng, turned(area), TALL);
  }
  for (const south of [false, true]) {
    for (const area of south === shrineSouth ? BESIDE_SHRINE : NORTH_EAST) houses(b, rng, south ? turned(area) : area, LOW);
  }
  shrine(b, rng, shrineSouth);

  // Two cars north of the crossing and two south of it, one to a side of the road, never side by side: a vehicle gets
  // between them. In the north the one at the west side is nearer the edge, which leaves the way to the tank by the tree.
  for (const [upper, lower] of [[4, 11], [25, 32]]) {
    const west = upper < MAP_D / 2 || rng() < 0.5;
    for (const [x, z] of [[west ? ROAD[0] : ROAD[1] - 1, upper], [west ? ROAD[1] - 1 : ROAD[0], lower]]) {
      const from = z + randInt(rng, 0, 1);
      b.fill(x, x + 1, from, from + 2, OPEN_GROUND + 2, Block.Metal);
    }
  }

  // Small Christmas trees on the pavements, and the great one at the north end with a fuel tank at its foot.
  for (const [x, rows] of [[28, [2, 9, 29, 36]], [35, [8, 12, 29, 36]]] as const) {
    for (const z of rows) christmasTree(b, x, z + randInt(rng, 0, 1));
  }
  b.bigTree = cellOf(36, 3);
  b.fill(36, 36, 3, 3, CHRISTMAS_TREE + 4, Block.Leaf);
  const yard = cellOf(YARD_TANK.x, YARD_TANK.z);
  // The other yard is the same one turned.
  b.fuel = [cellOf(TREE_TANK.x, TREE_TANK.z), yard, MAP_W * MAP_D - 1 - yard];
  return b;
}
