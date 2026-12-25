import { Block, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND, strew } from './builder';

const CROPS = [Block.Sand, Block.Grass, Block.Dirt]; // ripe wheat, greens, a ploughed field

/** Strips of crops on both sides of a dirt track; the farmyard on one side, a pond on the other. */
export function farm(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  for (const [z0, z1] of [[0, 15], [24, 39]]) {
    let crop = randInt(rng, 0, 2);
    for (let x = 0; x < MAP_W;) {
      const end = Math.min(MAP_W - 1, x + randInt(rng, 6, 9));
      b.land(x, end, z0, z1, OPEN_GROUND, CROPS[crop]);
      // A hedge between two fields, with a gate wide enough for any vehicle.
      if (x > 0 && x < MAP_W - 1 && Math.abs(x - 32) < 17) {
        const gate = randInt(rng, z0 + 1, z1 - 6);
        const top = OPEN_GROUND + randInt(rng, 1, 2);
        b.fill(x, x, z0 + 1, gate - 1, top, Block.Leaf);
        b.fill(x, x, gate + 5, z1 - 1, top, Block.Leaf);
      }
      crop = (crop + randInt(rng, 1, 2)) % 3;
      x = end + 1;
    }
  }
  b.land(0, MAP_W - 1, 19, 21, OPEN_GROUND, Block.Dirt);
  for (const z of [17, 23]) {
    for (const x of [18, 27, 36]) if (rng() < 0.6) b.fill(x, x + randInt(rng, 5, 7), z, z, OPEN_GROUND + 1, Block.Wood);
  }

  const north = rng() < 0.5;
  /** Rows counted from the far side of the yard or pond towards the track. */
  const rows = (from: number, to: number, there: boolean): [number, number] => (there ? [from, to] : [39 - to, 39 - from]);
  b.land(23, 43, ...rows(1, 15, north), OPEN_GROUND, Block.Dirt);
  b.fill(25, 29, ...rows(9, 12, north), OPEN_GROUND + 4, Block.Concrete); // farmhouse
  b.fill(31, 37, ...rows(3, 7, north), OPEN_GROUND + 6, Block.Brick); // barn
  b.fill(24, 27, ...rows(3, 5, north), OPEN_GROUND + 4, Block.Brick);
  for (const x of [39, 42]) b.fill(x, x + 1, ...rows(4, 5, north), OPEN_GROUND + randInt(rng, 7, 9), Block.Metal); // silos

  const pond = randInt(rng, 27, 36);
  b.land(pond - 5, pond + 5, ...rows(4, 12, !north), OPEN_GROUND, Block.Grass);
  for (const [half, from, to] of [[3, 5, 11], [4, 6, 10]]) {
    b.land(pond - half, pond + half, ...rows(from, to, !north), OPEN_GROUND - 1, Block.Water);
  }

  // Hay bales are Sand: the colour of straw, and they wear at the edges like it.
  const bale = (x: number, z: number) => b.fill(x, x + 1, z, z, OPEN_GROUND + randInt(rng, 1, 2), Block.Sand);
  strew(b, rng, 4, [18, 45, 1, 14], 2, 1, bale);
  strew(b, rng, 4, [18, 45, 25, 38], 2, 1, bale);
  // An orchard behind each start.
  for (const x0 of [2, 51]) {
    const [z0] = rows(3, 3, rng() < 0.5);
    for (let n = 0; n < 6; n++) {
      const x = x0 + (n % 3) * 4;
      const z = z0 < 20 ? z0 + (n > 2 ? 5 : 0) : z0 - (n > 2 ? 5 : 0);
      b.fill(x, x, z, z, OPEN_GROUND + randInt(rng, 3, 4), Block.Leaf);
    }
  }
  return b;
}
