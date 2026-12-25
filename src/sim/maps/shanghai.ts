import { Block, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, houses, OPEN_GROUND } from './builder';

/** A promenade along the river, the old stone fronts across the road, and lanes of brick houses behind them. */
export function shanghai(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  b.land(0, MAP_W - 1, 0, 4, OPEN_GROUND - 1, Block.Water);
  b.land(0, MAP_W - 1, 5, 9, OPEN_GROUND, Block.Stone);
  b.land(0, MAP_W - 1, 10, 16, OPEN_GROUND, Block.Road);
  b.land(16, 47, 17, 39, OPEN_GROUND, Block.Concrete);
  for (let x = 4; x < MAP_W; x += 6) b.fill(x, x, 7, 7, OPEN_GROUND + randInt(rng, 3, 4), Block.Leaf);

  // Two pavilions stand in the open between the starts.
  for (const x of [20, 37]) {
    const x0 = x + randInt(rng, 0, 2);
    b.fill(x0, x0 + 4, 18, 21, OPEN_GROUND + randInt(rng, 4, 5), Block.Concrete);
  }
  const clock = randInt(rng, 28, 32);
  houses(b, rng, [17, clock - 1, 25, 30], { kinds: [Block.Concrete], wide: [4, 5], high: [6, 8] });
  b.fill(clock, clock + 3, 25, 30, OPEN_GROUND + 12, Block.Concrete);
  houses(b, rng, [clock + 4, 46, 25, 30], { kinds: [Block.Concrete], wide: [4, 5], high: [6, 8] });
  b.land(16, 47, 31, 33, OPEN_GROUND, Block.Road);
  for (const z of [34, 38]) houses(b, rng, [17, 46, z, z + 1], { kinds: [Block.Brick], wide: [3, 5], high: [4, 5], gap: 0.4 });
  return b;
}
