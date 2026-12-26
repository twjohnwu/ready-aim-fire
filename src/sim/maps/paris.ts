import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, christmasTree, OPEN_GROUND } from './builder';

const PLAZA = 8.5;
const STOREYS = 6;
/** Side of the squares that the blocks are cut into, one building each. */
const LOT = 5;
/** Fewer cells than this between two boulevards become a green. */
const LEAST = 6;

/** Boulevards run out from a round plaza with an arch in it; the blocks between them are all of one height. */
export function paris(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  // The diagonals run with a slope of 3 to 4; each may be left out, but not both.
  const missing = randInt(rng, 0, 2);
  const lots = new Map<number, [number, number][]>();
  const [shiftX, shiftZ] = [randInt(rng, 0, LOT - 1), randInt(rng, 0, LOT - 1)];
  for (let z = 0; z < MAP_D; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const [dx, dz] = [x + 0.5 - 32, z + 0.5 - 20];
      const town = x >= 16 && x <= 47;
      // How far the point lies outside the nearest street.
      let off = Math.abs(dz) - 3;
      if (town) {
        off = Math.min(off, Math.abs(dx) - 3, Math.sqrt(dx * dx + dz * dz) - PLAZA);
        if (missing !== 1) off = Math.min(off, Math.abs(0.6 * dx - 0.8 * dz) - 2);
        if (missing !== 2) off = Math.min(off, Math.abs(0.6 * dx + 0.8 * dz) - 2);
      }
      if (off <= 0) b.land(x, x, z, z, OPEN_GROUND, Block.Road);
      else if (!town) continue;
      else {
        b.land(x, x, z, z, OPEN_GROUND, Block.Concrete);
        if (off <= 1) continue;
        const lot = Math.floor((z + shiftZ) / LOT) * 100 + Math.floor((x + shiftX) / LOT);
        lots.set(lot, [...(lots.get(lot) ?? []), [x, z]]);
      }
    }
  }
  for (const cells of lots.values()) {
    const house = b.newFootprint();
    for (const [x, z] of cells) {
      if (cells.length < LEAST) b.land(x, x, z, z, OPEN_GROUND, Block.Grass);
      else b.fill(x, x, z, z, OPEN_GROUND + STOREYS, Block.Concrete, house);
    }
  }
  // The arch: the way through it is open to the sky, as a column cannot hang.
  b.land(28, 35, 17, 22, OPEN_GROUND, Block.Stone);
  for (const z of [17, 21]) b.fill(30, 33, z, z + 1, OPEN_GROUND + 8, Block.Concrete);
  // Rows of trees behind both starts.
  for (const x0 of [2, 52]) {
    for (let n = 0; n < 6; n++) {
      b.fill(x0 + (n % 3) * 4, x0 + (n % 3) * 4, n < 3 ? 8 : 31, n < 3 ? 8 : 31, OPEN_GROUND + randInt(rng, 4, 5), Block.Leaf);
    }
    // The middle one of each row is a Christmas tree.
    for (const z of [8, 31]) christmasTree(b, x0 + 4, z);
  }
  // Two more at the side of the boulevard to the north and to the south, clear of the way around the arch.
  christmasTree(b, 29, 8);
  christmasTree(b, 34, 31);
  return b;
}
