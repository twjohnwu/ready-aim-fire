import { Block, MAP_D, MAP_W } from '../../contract';
import type { SceneryKind } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import * as trig from '../trig';
import { Builder, OPEN_GROUND } from './builder';

type Point = readonly [x: number, z: number];

const STARTS = { first: { x: 10, z: MAP_D / 2 }, second: { x: 54, z: MAP_D / 2 } };
/** The winding way from start to start, rows as counted from the side of the first bend; each bend moves a little by seed. */
const WAY: Point[] = [[10, 20], [17, 20], [23, 9], [32, 9], [37, 30], [46, 30], [50, 21], [54, 20]];
/** Narrow paths off the way, to the clearings. */
const PATHS: [Point, Point][] = [
  [[12, 24], [20, 32]], [[20, 32], [36, 30]], [[32, 9], [45, 6]], [[52, 24], [56, 33]], [[12, 16], [9, 7]],
];
/** Middle and radius: the two of the starts first. */
const CLEARINGS = [[10, 20, 8], [54, 20, 8], [20, 32, 4.5], [45, 6, 4.5], [56, 33, 4], [9, 7, 4]] as const;
/** The trunks that close the straight way: column, first and last row. */
const WALLS = [[27, 13, 29], [43, 11, 21]] as const;

/** No trunk this near the way, or a narrow path; and no animal this near the way, so that it can be driven untouched. */
const WAY_CLEAR = 3.2;
const PATH_CLEAR = 1.8;
const ANIMAL_CLEAR = 3;
/** A deer by the way stands no farther from it than this. */
const DEER_BESIDE = 4.4;
/** And none has a trunk this near: it is plain to see, and the narrowest vehicle can get to it. */
const DEER_OPEN = 2.3;
/** Blocks high, nearly all the lowest: a taller tree costs more to draw, and the budget of a map goes on more trees. */
const HEIGHTS = [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 5];

function fromSegment(x: number, z: number, [ax, az]: Point, [bx, bz]: Point): number {
  const [dx, dz] = [bx - ax, bz - az];
  const along = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
  return trig.hypot(x - ax - along * dx, z - az - along * dz);
}

/** A peaceful forest: trees in clumps, bushes, rabbits and deer, and nothing else. */
export function forest(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  b.starts = STARTS;
  b.fuel = [];
  // No cover objects: every cell is kept clear of them.
  for (let cell = 0; cell < MAP_W * MAP_D; cell++) b.keepClear.push(cell);

  const flipped = rng() < 0.5;
  const turn = ([x, z]: Point): Point => [x, flipped ? MAP_D - z : z];
  const way = WAY.map(([x, z], i) => (
    i === 0 || i === WAY.length - 1 ? turn([x, z]) : turn([x + randInt(rng, -1, 1), z + randInt(rng, -1, 1)])
  ));
  const paths = PATHS.map(([from, to]) => [turn(from), turn(to)] as const);
  const clearings = CLEARINGS.map(([x, z, r]) => [...turn([x, z]), r] as const);

  /** Blocks from the middle of a cell to a point, to the way, to the nearest narrow path and to the nearer start. */
  const from = (cell: number, x: number, z: number) => trig.hypot((cell % MAP_W) + 0.5 - x, Math.floor(cell / MAP_W) + 0.5 - z);
  const offWay = (cell: number) => Math.min(...way.slice(1).map(
    (to, i) => fromSegment((cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5, way[i], to),
  ));
  const offPath = (cell: number) => Math.min(...paths.map(
    ([a, c]) => fromSegment((cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5, a, c),
  ));
  const offStart = (cell: number) => Math.min(from(cell, STARTS.first.x, STARTS.first.z), from(cell, STARTS.second.x, STARTS.second.z));

  const trunks = new Set<number>();
  const tree = (cell: number) => {
    trunks.add(cell);
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    b.fill(x, x, z, z, OPEN_GROUND + HEIGHTS[randInt(rng, 0, HEIGHTS.length - 1)], Block.Leaf);
  };
  // Two rows apart and a column to one side or the other: nothing drives between them until one is felled.
  for (const [x, first, last] of WALLS) {
    for (let row = first; row <= last; row += 2) tree((flipped ? MAP_D - 1 - row : row) * MAP_W + x + randInt(rng, 0, 1));
  }
  const clumps = Array.from({ length: 30 }, (): Point => [randInt(rng, 1, MAP_W - 2), randInt(rng, 1, MAP_D - 2)]);
  const wanted = randInt(rng, 100, 102);
  for (let tries = 0; trunks.size < wanted && tries < 12000; tries++) {
    // Around the middle of a clump; anywhere once the clumps have little room left.
    const [cx, cz] = tries < 4000 ? clumps[randInt(rng, 0, clumps.length - 1)] : [randInt(rng, 1, MAP_W - 2), randInt(rng, 1, MAP_D - 2)];
    const x = cx + randInt(rng, -2, 2);
    const z = cz + randInt(rng, -2, 2);
    if (x < 0 || x >= MAP_W || z < 0 || z >= MAP_D) continue;
    const cell = z * MAP_W + x;
    if ([...trunks].some((other) => from(other, x + 0.5, z + 0.5) < 2)) continue;
    if (clearings.some(([ax, az, r]) => from(cell, ax, az) < r) || offStart(cell) < 8.5) continue;
    if (offWay(cell) < WAY_CLEAR || offPath(cell) < PATH_CLEAR) continue;
    tree(cell);
  }

  const cells = Array.from({ length: MAP_W * MAP_D }, (_, cell) => cell);
  const taken = new Set(trunks);
  /** Declares up to `count` of a kind on cells drawn from those that fit, `apart` blocks from each other. */
  const stand = (kind: SceneryKind, count: number, fits: (cell: number) => boolean, apart = 0) => {
    const left = cells.filter((cell) => !taken.has(cell) && offStart(cell) > 5.5 && fits(cell));
    const stood: number[] = [];
    while (stood.length < count && left.length > 0) {
      const [cell] = left.splice(randInt(rng, 0, left.length - 1), 1);
      if (stood.some((other) => from(other, (cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5) < apart)) continue;
      stood.push(cell);
      taken.add(cell);
      b.scenery.push({ kind, cell });
    }
  };
  const inClearing = (cell: number, inner: number, outer: number) => clearings.some(([x, z, r]) => {
    const d = from(cell, x, z);
    return d >= r - inner && d < r + outer;
  });
  // Deer first, the few that have the fewest places: beside the way or at the edge of a clearing.
  stand('deer', randInt(rng, 5, 7), (cell) => (
    offStart(cell) > 9 && offWay(cell) >= ANIMAL_CLEAR && (offWay(cell) < DEER_BESIDE || inClearing(cell, 2, -0.5))
    && ![...trunks].some((trunk) => from(trunk, (cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5) < DEER_OPEN)
  ), 7);
  stand('rabbit', randInt(rng, 13, 17), (cell) => (
    offWay(cell) >= ANIMAL_CLEAR && (offPath(cell) < 1 || clearings.some(([x, z, r]) => from(cell, x, z) < r - 1))
  ), 2);
  stand('bush', randInt(rng, 54, 66), (cell) => {
    const d = offWay(cell);
    return (d >= 2.2 && d < 3.8) || inClearing(cell, 1.5, 0.5);
  });
  return b;
}
