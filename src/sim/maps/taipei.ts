import { Block, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, houses, OPEN_GROUND, strew } from './builder';

/** Two wide roads cross in the middle; of the four blocks one has the night market and one is a park. */
export function taipei(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  b.land(16, 47, 0, 39, OPEN_GROUND, Block.Concrete);
  b.land(0, MAP_W - 1, 17, 22, OPEN_GROUND, Block.Road);
  b.land(29, 34, 0, 39, OPEN_GROUND, Block.Road);

  const market = randInt(rng, 0, 3);
  const park = (market + randInt(rng, 1, 3)) % 4;
  for (let block = 0; block < 4; block++) {
    const [x0, x1] = block % 2 === 0 ? [17, 27] : [36, 46];
    /** Rows counted from the pavement of the main road. */
    const rows = (from: number, to: number): [number, number] => (block < 2 ? [15 - to, 15 - from] : [24 + from, 24 + to]);
    if (block === park) {
      b.land(x0, x1, ...rows(0, 15), OPEN_GROUND, Block.Grass);
      b.land(x0 + 5, x0 + 5, ...rows(0, 15), OPEN_GROUND, Block.Stone);
      b.land(x0 + 7, x0 + 9, ...rows(6, 9), OPEN_GROUND - 1, Block.Water);
      b.fill(x0 + 1, x0 + 3, ...rows(7, 9), OPEN_GROUND + 4, Block.Brick); // pavilion
      for (const [x, d] of [[1, 2], [9, 2], [7, 12], [2, 13], [10, 13], [3, 4]]) {
        b.fill(x0 + x, x0 + x, ...rows(d, d), OPEN_GROUND + randInt(rng, 3, 5), Block.Leaf);
      }
      continue;
    }
    // Narrow shophouses in front; taller blocks of flats behind the lane.
    houses(b, rng, [x0, x1, ...rows(1, 4)], { kinds: [Block.Brick], wide: [2, 3], high: [4, 6] });
    houses(b, rng, [x0, x1, ...rows(11, 14)], { kinds: [Block.Brick, Block.Concrete], wide: [3, 4], high: [5, 9] });
    b.land(x0, x1, ...rows(5, 10), OPEN_GROUND, Block.Road);
    if (block !== market) continue;
    for (const d of [6, 9]) {
      for (const x of [x0, x0 + 6]) b.fill(x, x + 4, ...rows(d, d), OPEN_GROUND + randInt(rng, 1, 2), Block.Wood);
    }
  }
  // Scooters along the kerbs.
  for (const z of [16, 23]) {
    strew(b, rng, 5, [18, 45, z, z], 1, 1, (x) => b.fill(x, x, z, z, OPEN_GROUND + 1, Block.Metal));
  }
  return b;
}
