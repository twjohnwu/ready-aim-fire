import { Block, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, christmasTree, houses, OPEN_GROUND, strew } from './builder';

const SHOPS = [Block.Brick, Block.Brick, Block.Concrete, Block.Metal];

/** A wide crossing among narrow blocks, a shrine garden, and a raised railway along the south side. */
export function tokyo(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  b.land(16, 47, 0, 29, OPEN_GROUND, Block.Concrete);
  b.land(0, MAP_W - 1, 17, 22, OPEN_GROUND, Block.Road);
  b.land(29, 34, 0, 29, OPEN_GROUND, Block.Road);
  b.land(26, 37, 14, 25, OPEN_GROUND, Block.Road);

  const shrineEast = rng() < 0.5;
  const [town, garden] = shrineEast ? [17, 36] : [38, 17];
  // Three thin blocks with alleys between them.
  for (const x of [town, town + 4, town + 8]) {
    const plaza = shrineEast ? x + 1 >= 26 : x <= 38;
    houses(b, rng, [x, Math.min(46, x + (x === town + 8 ? 1 : 2)), 0, plaza ? 12 : 15], {
      kinds: SHOPS, wide: [2, 3], high: [4, 8],
    });
  }
  b.land(garden, garden + 10, 0, 13, OPEN_GROUND, Block.Grass);
  b.land(garden + 4, garden + 6, 5, 13, OPEN_GROUND, Block.Stone);
  b.fill(garden + 2, garden + 8, 1, 4, OPEN_GROUND + 3, Block.Brick); // the hall
  for (const x of [3, 7]) b.fill(garden + x, garden + x, 11, 11, OPEN_GROUND + 3, Block.Brick); // posts of the gate
  for (const [x, z] of [[0, 2], [10, 3], [1, 7], [9, 8], [0, 12], [10, 12]]) {
    b.fill(garden + x, garden + x, z, z, OPEN_GROUND + randInt(rng, 3, 4), Block.Leaf);
  }
  houses(b, rng, [17, 24, 24, 28], { kinds: SHOPS, wide: [2, 3], high: [4, 8] });
  houses(b, rng, [39, 46, 24, 28], { kinds: SHOPS, wide: [2, 3], high: [4, 8] });

  b.land(0, MAP_W - 1, 30, 35, OPEN_GROUND + 1, Block.Stone);
  b.land(0, MAP_W - 1, 31, 34, OPEN_GROUND + 2, Block.Stone);
  b.land(0, MAP_W - 1, 32, 33, OPEN_GROUND + 2, Block.Rail);
  houses(b, rng, [18, 45, 37, 38], { kinds: [Block.Brick], wide: [3, 4], high: [4, 5], gap: 0.6 });

  // Christmas trees: at two corners of the crossing, on every stretch of pavement, and near both starts.
  const [north, south] = rng() < 0.5 ? [26, 37] : [37, 26];
  christmasTree(b, north, 14);
  christmasTree(b, south, 25);
  for (const z of [16, 23]) for (const x0 of [18, 39]) christmasTree(b, randInt(rng, x0, x0 + 6), z);
  for (const x0 of [2, 49]) strew(b, rng, 1, [x0, x0 + 12, 3, 11], 1, 1, (x, z) => christmasTree(b, x, z));
  return b;
}
