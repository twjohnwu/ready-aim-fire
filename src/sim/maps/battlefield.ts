import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND } from './builder';

/** An area before its random shift: its first cell and its size along x and z. */
type Lot = readonly [x: number, z: number, w: number, d: number];
type Area = [x0: number, x1: number, z0: number, z1: number];

// Laid out so that no two can grow together however they are shifted, and so that the widest vehicle still finds its way
// round: moving one of them needs the route checked over many seeds again. The first of the holes, of the mounds and of the
// wrecks lies across the row of the starts. Nothing comes within 5 blocks of a start.
const HOLES: readonly Lot[] = [[20, 19, 4, 5], [27, 3, 4, 4], [33, 34, 4, 4], [16, 34, 4, 4]];
const MOUNDS: readonly Lot[] = [[36, 17, 5, 7], [15, 12, 4, 3], [26, 28, 3, 4], [16, 27, 3, 4]];
/** Trucks are 6 long and 3 high, cars 3 long and 2 high, both 2 wide. */
const WRECKS: readonly Lot[] = [
  [30, 19, 2, 6], [24, 14, 3, 2], [15, 4, 6, 2], [35, 28, 6, 2], [25, 36, 3, 2], [45, 17, 3, 2], [34, 5, 3, 2],
];
const RUINS: readonly Lot[] = [[41, 33, 6, 5], [43, 4, 6, 5], [44, 25, 5, 5]];

const BELL_TOWER: Lot = [30, 13, 3, 3];
const BELL_HEIGHT = 9;
/** In the corner on the side of the second start, with room around it for the sails. */
const MILL: Lot = [56, 4, 3, 3];
const MILL_HEIGHT = 6;

/** A war-torn field: wrecks, ruins, dirt mounds and flooded shell holes, a bell tower and a windmill house, and shells from outside. */
export function battlefield(rng: Rng): Builder {
  const b = new Builder(Block.Dirt);
  for (let i = 0; i < MAP_W * MAP_D; i++) {
    if (rng() < 0.45) b.world.terrain.kind[i] = Block.Grass;
  }
  // North and south change places; the row of the starts stays where it is.
  const flipped = rng() < 0.5;
  const place = ([x, z, w, d]: Lot, dx = 0, dz = 0): Area => {
    const [z0, z1] = [z + dz, z + dz + d - 1];
    return [x + dx, x + dx + w - 1, flipped ? MAP_D - z1 : z0, flipped ? MAP_D - z0 : z1];
  };
  const shifted = (lot: Lot): Area => place(lot, randInt(rng, -1, 1), randInt(rng, -1, 1));
  /** The cells of an area without its four corners. */
  const rounded = ([x0, x1, z0, z1]: Area, put: (x: number, z: number) => void) => {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if (!((x === x0 || x === x1) && (z === z0 || z === z1))) put(x, z);
      }
    }
  };

  // No cover beside a hole or a mound: beside a mound it would be a step up onto it.
  for (const lot of HOLES) {
    rounded(shifted(lot), (x, z) => {
      b.land(x, x, z, z, OPEN_GROUND - 1, Block.Water);
      b.keepClear.push(z * MAP_W + x);
    });
  }
  // Two blocks sheer at the foot, which no vehicle climbs, and a third in the middle.
  for (const lot of MOUNDS) {
    const area = shifted(lot);
    rounded(area, (x, z) => {
      b.land(x, x, z, z, OPEN_GROUND + 2, Block.Dirt);
      b.keepClear.push(z * MAP_W + x);
    });
    const [x0, x1, z0, z1] = area;
    b.land(x0 + 1, x1 - 1, z0 + 1, z1 - 1, OPEN_GROUND + 3, Block.Dirt);
  }
  for (const lot of WRECKS) {
    const high = Math.max(lot[2], lot[3]) === 6 ? 3 : 2;
    b.fill(...shifted(lot), OPEN_GROUND + high, Block.Metal);
  }
  for (const lot of RUINS) ruin(b, rng, shifted(lot));

  const bell = place(BELL_TOWER, randInt(rng, -1, 1));
  b.fill(...bell, OPEN_GROUND + BELL_HEIGHT, Block.Brick);
  b.landmarks.bell = bell[2] * MAP_W + bell[0];
  const mill = place(MILL);
  b.fill(...mill, OPEN_GROUND + MILL_HEIGHT, Block.Brick);
  b.landmarks.windmill = mill[2] * MAP_W + mill[0];

  b.barrages.push({
    id: 'shelling', area: { rect: [0, MAP_W - 1, 0, MAP_D - 1] }, shells: 1, rounds: [2, 4],
    modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' },
  });
  return b;
}

/** What is left of a house: a long wall and an end wall that meet at a corner, and a stump of the other end, all of uneven height. */
function ruin(b: Builder, rng: Rng, [x0, x1, z0, z1]: Area): void {
  const kind = rng() < 0.65 ? Block.Brick : Block.Concrete;
  const [wallZ, inward] = rng() < 0.5 ? [z0, 1] : [z1, -1];
  const [endX, otherX] = rng() < 0.5 ? [x0, x1] : [x1, x0];
  const cells: [number, number][] = [];
  for (let x = x0; x <= x1; x++) cells.push([x, wallZ]);
  for (let z = z0; z <= z1; z++) if (z !== wallZ) cells.push([endX, z]);
  cells.push([otherX, wallZ + inward]);

  const house = b.newFootprint();
  for (const [x, z] of cells) {
    // The corner still stands to its full height.
    const rise = x === endX && z === wallZ ? 5 : randInt(rng, 2, 4);
    b.fill(x, x, z, z, OPEN_GROUND + rise, kind, house);
  }
}
