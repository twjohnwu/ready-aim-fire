import { Block, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, houses, OPEN_GROUND, strew } from './builder';

/** Terraces around a square on one side of the main road; embankment, river and bridge on the other. */
export function london(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  b.land(16, 47, 0, 26, OPEN_GROUND, Block.Concrete);
  b.land(16, 47, 0, 1, OPEN_GROUND, Block.Road);
  b.land(0, MAP_W - 1, 17, 22, OPEN_GROUND, Block.Road);

  for (const [x0, x1] of [[17, 25], [38, 46]]) {
    houses(b, rng, [x0, x1, 11, 15], { kinds: [Block.Brick, Block.Brick, Block.Concrete], wide: [2, 3], high: [4, 5] });
    b.land(x0, x1, 8, 10, OPEN_GROUND, Block.Road);
    houses(b, rng, [x0, x1, 3, 7], { kinds: [Block.Brick], wide: [2, 3], high: [4, 6] });
  }
  // The square: a column between two basins, trees in the corners.
  b.land(26, 37, 2, 15, OPEN_GROUND, Block.Stone);
  b.fill(31, 32, 8, 9, OPEN_GROUND + randInt(rng, 9, 10), Block.Concrete);
  for (const x of [28, 34]) b.land(x, x + 1, 8, 9, OPEN_GROUND - 1, Block.Water);
  for (const x of [27, 36]) for (const z of [3, 14]) b.fill(x, x, z, z, OPEN_GROUND + randInt(rng, 4, 5), Block.Leaf);

  b.land(29, 34, 23, 26, OPEN_GROUND, Block.Road);
  for (const [x0, x1] of [[17, 27], [36, 46]]) {
    houses(b, rng, [x0, x1, 24, 26], { kinds: [Block.Brick, Block.Concrete], wide: [3, 4], high: [4, 6], gap: 0.4 });
  }
  b.land(0, MAP_W - 1, 27, 29, OPEN_GROUND, Block.Stone);
  b.land(0, MAP_W - 1, 30, 34, OPEN_GROUND - 1, Block.Water);
  b.land(0, MAP_W - 1, 35, 36, OPEN_GROUND, Block.Stone);
  b.land(29, 34, 27, 36, OPEN_GROUND, Block.Concrete); // the bridge and its approaches
  for (let x = 3; x < MAP_W; x += 7) if (x < 28 || x > 35) b.fill(x, x, 38, 38, OPEN_GROUND + randInt(rng, 3, 5), Block.Leaf);

  // Buses stand on one side of the road at a time, so there is always room to pass.
  for (const [x0, x1, z] of [[18, 28, 17], [35, 45, 22]]) {
    strew(b, rng, 2, [x0, x1, z, z], 4, 1, (x) => b.fill(x, x + 3, z, z, OPEN_GROUND + 2, Block.Brick));
  }
  for (const [x0, x1, z] of [[30, 45, 16], [18, 27, 23]]) {
    strew(b, rng, 2, [x0, x1, z, z], 1, 1, (x) => b.fill(x, x, z, z, OPEN_GROUND + 2, Block.Brick)); // phone boxes
  }
  return b;
}
