import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND } from './builder';

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The player in the yard before the port buildings, the computer on the quay in the south-east, clear of the ship. */
const STARTS = { first: { x: 10.5, z: 20.5 }, second: { x: 54.5, z: 29.5 } };

/** A stack is so long and so wide, one container to a layer, and a layer is so high. */
export const CONTAINER = { long: 4, wide: 2, high: 2 };
/** The lane of the cargo tunnel, on the line between the starts: five rows, less and the widest vehicle does not fit. */
export const TUNNEL: Area = [28, 35, 22, 26];
/** The underside of its roof. */
export const TUNNEL_BOTTOM = OPEN_GROUND + 4;
/** The stacks that are its walls, with their layers. No two of one height touch, so that each is drawn as a stack of its own. */
const WALLS = [[28, 20, 3], [32, 20, 2], [28, 27, 2], [32, 27, 3]] as const;

/** The cells of the ship as it hangs, its keel two containers over the ground. */
export const SHIP: Area = [41, 54, 12, 16];
/** Under it: the first corner of each of the stacks that its cargo is, two by two cells. */
export const CARGO = [[SHIP[0] + 2, SHIP[2]], [SHIP[0] + 6, SHIP[2] + 3], [SHIP[0] + 10, SHIP[2]]] as const;
/** Beside it, north and south: where the two fuel tanks of its cargo come down. */
export const DROPPED = [[SHIP[0] + 4, SHIP[2] - 2], [SHIP[0] + 9, SHIP[3] + 2]] as const;
/** The columns of the two heaps that it is in the end; the five between them lead to the open side of the quay stacks. */
export const HEAPS = [[SHIP[0], SHIP[0] + 5], [SHIP[0] + 11, SHIP[1]]] as const;
/** From the tunnel along the south side of the ship: who keeps north of these gets to the quay under the hull, or around all of it. */
export const QUAY_STACKS = [[36, 18, 3], [41, 18, 2]] as const;

/** The rows of the ways from west to east: north of the tunnel, through it, and south of it. */
export const WAYS = { north: 15, tunnel: 24, south: 31 } as const;
/** From each of these cells to the next one no cover is scattered, nor right beside, which leaves five cells for the widest vehicle. */
const CLEAR_WAYS: readonly Area[] = [
  [16, 40, WAYS.north, WAYS.north], [16, 48, WAYS.tunnel, WAYS.tunnel], [16, 48, WAYS.south, WAYS.south],
  [38, 38, 8, WAYS.north], [38, 58, 8, 8], [58, 58, 8, 22], [50, 50, 17, 24], // around the ship, and out from under it
];

/** The places of the loose stacks, each a little longer than one: on both sides of every way, and none on it. */
export const LOTS: readonly Area[] = [
  [14, 19, 2, 3], [22, 27, 4, 5], [30, 35, 2, 3], [42, 47, 2, 3], [51, 56, 2, 3], [15, 20, 9, 10], [23, 28, 9, 10], [30, 35, 8, 9],
  [18, 23, 19, 20], [18, 23, 27, 28], [40, 45, 27, 28],
  [14, 19, 36, 37], [22, 27, 35, 36], [30, 35, 36, 37], [38, 43, 35, 36], [46, 51, 37, 38],
];
export const LOOSE: readonly [least: number, most: number] = [9, 12];

/** Along the western edge, from north to south: what is built of it, and how high, from and to. The gatehouse is the third one. */
export const PORT: readonly { area: Area; kind: Block; high: readonly [number, number] }[] = [
  { area: [0, 4, 0, 7], kind: Block.Concrete, high: [5, 7] },
  { area: [0, 4, 9, 15], kind: Block.Metal, high: [4, 5] },
  { area: [1, 3, 17, 19], kind: Block.Brick, high: [3, 3] },
  { area: [0, 4, 24, 31], kind: Block.Metal, high: [4, 5] },
  { area: [0, 4, 33, 39], kind: Block.Concrete, high: [4, 6] },
];
/** Fences before the two sheds, and along the quay beside the ship. */
const FENCES: readonly Area[] = [[6, 6, 9, 14], [6, 6, 26, 31], [61, 61, 9, 19]];
/** Where forklifts can be left in the yard, each beside a way, and how many are. */
export const PARKED = [[25, 18], [37, 29], [45, 21], [20, 12], [33, 12], [12, 26], [26, 33], [44, 33]] as const;
export const FORKLIFTS: readonly [least: number, most: number] = [3, 5];

const cellOf = (x: number, z: number) => z * MAP_W + x;

/** Containers on top of each other, from west to east: one building. */
function stack(b: Builder, x: number, z: number, layers: number): void {
  b.fill(x, x + CONTAINER.long - 1, z, z + CONTAINER.wide - 1, OPEN_GROUND + layers * CONTAINER.high, Block.Metal);
}

/**
 * The ship in the slings of its crane. The first hit lets its cargo fall, with two fuel tanks, the second one the ship, onto that,
 * and the third one breaks it up into two heaps of rubble.
 */
function ship(b: Builder): void {
  const [x0, x1, z0, z1] = SHIP;
  const hull = b.slab(...SHIP, { kind: Block.Metal, bottom: OPEN_GROUND + 4, top: OPEN_GROUND + 8, model: 'hangingShip' });
  const cargo = CARGO.map(([x, z]) => b.dormant(x, x + 1, z, z + 1, { kind: Block.Metal, height: OPEN_GROUND + 3 }));
  const wreck = b.dormant(x0, x1, z0, z1, { kind: Block.Metal, height: OPEN_GROUND + 4, wreck: true });
  const heaps = HEAPS.map(([from, to]) => b.dormant(from, to, z0, z1, { kind: Block.Rubble, height: OPEN_GROUND + 2 }));
  b.drop([
    { harm: 1000, stands: cargo, tanks: DROPPED.map(([x, z]) => cellOf(x, z)) },
    { falls: [hull], harm: 'kill', stands: [wreck] },
    { clears: [wreck], stands: heaps },
  ]);
}

/** A port yard with the sea to the east and the south: a tunnel of containers in the middle, and a ship that hangs over the short way north of it. */
export function warehouse(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  for (const row of Object.values(WAYS)) b.land(5, MAP_W - 4, row - 1, row + 1, OPEN_GROUND, Block.Road);
  b.land(MAP_W - 2, MAP_W - 1, 0, MAP_D - 1, OPEN_GROUND, Block.Stone); // the edge of the quay
  b.land(5, MAP_W - 1, MAP_D - 1, MAP_D - 1, OPEN_GROUND, Block.Stone);
  b.starts = STARTS;

  for (const { area, kind, high } of PORT) b.fill(...area, OPEN_GROUND + randInt(rng, ...high), kind);
  for (const [x, z, layers] of [...WALLS, ...QUAY_STACKS]) stack(b, x, z, layers);
  b.slab(...TUNNEL, { kind: Block.Metal, bottom: TUNNEL_BOTTOM, top: TUNNEL_BOTTOM + CONTAINER.high });
  ship(b);

  const lots = [...LOTS];
  for (let spare = lots.length - randInt(rng, ...LOOSE); spare > 0; spare--) lots.splice(randInt(rng, 0, lots.length - 1), 1);
  for (const [x0, x1, z0] of lots) stack(b, randInt(rng, x0, x1 - CONTAINER.long + 1), z0, randInt(rng, 1, 3));

  for (const [x0, x1, z0, z1] of CLEAR_WAYS) {
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) b.keepClear.push(cellOf(x, z));
  }
  for (const [x0, x1, z0, z1] of FENCES) {
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) b.scenery.push({ kind: 'fence', cell: cellOf(x, z) });
  }
  const parked = [...PARKED];
  for (let left = randInt(rng, ...FORKLIFTS); left > 0; left--) {
    const [[x, z]] = parked.splice(randInt(rng, 0, parked.length - 1), 1);
    b.scenery.push({ kind: 'forklift', cell: cellOf(x, z) });
  }
  return b;
}
