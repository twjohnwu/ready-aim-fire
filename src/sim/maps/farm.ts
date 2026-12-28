import { Block, MAP_D, MAP_W } from '../../contract';
import type { SceneryKind } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND } from './builder';

/** The rows of the road from west to east and the columns of the road from north to south, from and to. */
export const ROAD_ROWS = [17, 22] as const;
export const ROAD_COLS = [29, 34] as const;
/** The rows and columns of the fences that line the roads. */
export const FENCE_ROWS = [ROAD_ROWS[0] - 1, ROAD_ROWS[1] + 1] as const;
export const FENCE_COLS = [ROAD_COLS[0] - 1, ROAD_COLS[1] + 1] as const;
/** The columns of the gates, one in each of the two fences along a row, a little before and past the crossing. */
export const GATES = [[23, 26], [37, 40]] as const;

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The same area seen from the other corner of the map: half a turn around its middle. */
const turned = ([x0, x1, z0, z1]: Area): Area => [MAP_W - 1 - x1, MAP_W - 1 - x0, MAP_D - 1 - z1, MAP_D - 1 - z0];
const cellOf = (x: number, z: number) => z * MAP_W + x;

/** The fields with the animals: north-west and south-east. The other two have a barn and a windmill each. */
export const PASTURES: readonly Area[] = [
  [0, FENCE_COLS[0] - 1, 0, FENCE_ROWS[0] - 1],
  [FENCE_COLS[1] + 1, MAP_W - 1, FENCE_ROWS[1] + 1, MAP_D - 1],
];

// The usual places, which are the two ends of the road from west to east.
const STARTS = { first: { x: 10, z: 20 }, second: { x: 54, z: 20 } };
/** No animal this near a start, in blocks; and no Merino that near, as the rules have it for what has horns. */
const ANIMAL_CLEAR = 5;
const MERINO_CLEAR = 8;
/** A Merino stands among at least so many sheep within so many blocks. */
const FLOCK = 2;
const FLOCK_REACH = 3;

/** Whether the middle of a cell is more than `radius` blocks from both starts. */
function awayFromStarts(cell: number, radius: number): boolean {
  return Object.values(STARTS).every(({ x, z }) => {
    const [dx, dz] = [(cell % MAP_W) + 0.5 - x, Math.floor(cell / MAP_W) + 0.5 - z];
    return dx * dx + dz * dz > radius * radius;
  });
}

function near(a: number, b: number): boolean {
  const [dx, dz] = [(a % MAP_W) - (b % MAP_W), Math.floor(a / MAP_W) - Math.floor(b / MAP_W)];
  return dx * dx + dz * dz <= FLOCK_REACH * FLOCK_REACH;
}

/** Not on the outermost ring of cells. */
function inside(cell: number): boolean {
  const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
  return x > 0 && x < MAP_W - 1 && z > 0 && z < MAP_D - 1;
}

/** Sheep and cows strewn over a pasture, and `merinos` of the other kind of sheep among the sheep. */
function herd(b: Builder, rng: Rng, [x0, x1, z0, z1]: Area, merinos: number): void {
  const all: number[] = [];
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) if (awayFromStarts(cellOf(x, z), ANIMAL_CLEAR)) all.push(cellOf(x, z));
  }
  // Again, in the unlikely case that the sheep stand so far apart that there is no place to hide one.
  for (;;) {
    const free = [...all];
    const take = () => free.splice(randInt(rng, 0, free.length - 1), 1)[0];
    const sheep = Array.from({ length: randInt(rng, 14, 20) }, take);
    const cows = Array.from({ length: randInt(rng, 4, 7) }, take);
    const hidden: number[] = [];
    while (hidden.length < merinos) {
      const places = free.filter((cell) => (
        // No vehicle gets up to a corner of the map, and the rules refuse what has horns where none can.
        inside(cell) && awayFromStarts(cell, MERINO_CLEAR) && sheep.filter((one) => near(one, cell)).length >= FLOCK
      ));
      if (places.length === 0) break;
      const cell = places[randInt(rng, 0, places.length - 1)];
      free.splice(free.indexOf(cell), 1);
      hidden.push(cell);
    }
    if (hidden.length < merinos) continue;
    const put = (kind: SceneryKind, cells: number[]) => b.scenery.push(...cells.map((cell) => ({ kind, cell })));
    put('sheep', sheep);
    put('cow', cows);
    put('merino', hidden);
    return;
  }
}

/** Fences along both sides of both roads, open at the crossing and at one gate into each field. */
function fences(b: Builder): void {
  const fence = (x: number, z: number) => b.scenery.push({ kind: 'fence', cell: cellOf(x, z) });
  for (const z of FENCE_ROWS) {
    for (let x = 0; x < MAP_W; x++) {
      const crossing = x > FENCE_COLS[0] && x < FENCE_COLS[1];
      if (!crossing && !GATES.some(([from, to]) => x >= from && x <= to)) fence(x, z);
    }
  }
  for (const x of FENCE_COLS) {
    for (let z = 0; z < MAP_D; z++) if (z < FENCE_ROWS[0] || z > FENCE_ROWS[1]) fence(x, z);
  }
}

/** A crossroad of two dirt roads with fences along them: pastures and yards with a barn and a windmill, cater-corner. */
export function farm(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  b.land(0, MAP_W - 1, ...ROAD_ROWS, OPEN_GROUND, Block.Dirt);
  b.land(...ROAD_COLS, 0, MAP_D - 1, OPEN_GROUND, Block.Dirt);
  b.starts = STARTS;

  // The south-western yard, and the north-eastern one the same turned.
  const [dx, dz] = [randInt(rng, -2, 2), randInt(rng, -1, 1)];
  const barn: Area = [14 + dx, 19 + dx, 31 + dz, 34 + dz];
  const mill: Area = [6 + dx, 8 + dx, 30 + dz, 32 + dz];
  for (const area of [barn, turned(barn)]) b.fill(...area, OPEN_GROUND + 5, Block.Brick);
  for (const area of [mill, turned(mill)]) b.fill(...area, OPEN_GROUND + 6, Block.Concrete);
  // One building can have the name: the western mill, whose sails look in towards the road.
  b.landmarks.windmill = cellOf(mill[0], mill[2]);

  fences(b);
  const merinos = randInt(rng, 3, 8);
  const odd = randInt(rng, 0, 1); // which pasture has one more, when they do not share out evenly
  PASTURES.forEach((area, i) => herd(b, rng, area, Math.floor((merinos + (i === odd ? 1 : 0)) / 2)));

  // Random cover would close a road or a gate.
  for (let x = 0; x < MAP_W; x++) for (let z = ROAD_ROWS[0]; z <= ROAD_ROWS[1]; z++) b.keepClear.push(cellOf(x, z));
  for (let z = 0; z < MAP_D; z++) for (let x = ROAD_COLS[0]; x <= ROAD_COLS[1]; x++) b.keepClear.push(cellOf(x, z));
  for (const z of FENCE_ROWS) for (const [from, to] of GATES) for (let x = from; x <= to; x++) b.keepClear.push(cellOf(x, z));

  // One beside the road near each start, and one on the crossing, on either side of its middle.
  const beside = cellOf(16, ROAD_ROWS[0]);
  b.fuel = [beside, MAP_W * MAP_D - 1 - beside, rng() < 0.5 ? cellOf(31, 19) : cellOf(32, 20)];
  return b;
}
