import { Block, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND, strew } from './builder';

/** A road nine wide between glass towers and low villas, with palms on the sand down to the water. */
export function dubai(rng: Rng): Builder {
  const b = new Builder(Block.Sand);
  b.land(0, MAP_W - 1, 15, 23, OPEN_GROUND, Block.Road);
  b.land(16, 47, 0, 14, OPEN_GROUND, Block.Concrete);
  for (const x of [24, 34]) b.land(x, x + 2, 0, 14, OPEN_GROUND, Block.Road);
  for (const x0 of [17, 27, 37]) {
    // A tower steps back from its podium on one side.
    const tower = b.newFootprint();
    const top = OPEN_GROUND + randInt(rng, 10, 14);
    const inset = randInt(rng, 1, 2);
    b.fill(x0, x0 + 6, 4, 11, top - randInt(rng, 4, 6), Block.Metal, tower);
    b.fill(x0 + (rng() < 0.5 ? 0 : inset), x0 + 6 - inset, 4, 11 - inset, top, Block.Metal, tower);
    if (rng() < 0.6) b.fill(x0 + 1, x0 + 5, 0, 1, OPEN_GROUND + randInt(rng, 4, 5), Block.Concrete);
  }
  const without = randInt(rng, 0, 3);
  [18, 25, 33, 40].forEach((x, n) => {
    if (n !== without) b.fill(x, x + randInt(rng, 3, 4), 26, 29, OPEN_GROUND + randInt(rng, 4, 5), Block.Concrete);
  });
  b.land(0, MAP_W - 1, 32, 34, OPEN_GROUND - 1, Block.Sand);
  b.land(0, MAP_W - 1, 35, 39, OPEN_GROUND - 2, Block.Water);

  const palm = (x: number, z: number) => b.fill(x, x, z, z, OPEN_GROUND + randInt(rng, 4, 5), Block.Leaf);
  for (const area of [[1, 15, 2, 11], [48, 62, 2, 11], [1, 15, 28, 31], [48, 62, 28, 31]]) strew(b, rng, 3, area, 1, 1, palm);
  strew(b, rng, 4, [17, 46, 25, 31], 1, 1, palm);
  return b;
}
