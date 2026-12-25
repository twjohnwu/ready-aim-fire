import { Block, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, houses, OPEN_GROUND, strew } from './builder';

const FLATS = [Block.Concrete, Block.Concrete, Block.Brick];

/** Terraces climb from the tram road to the north; tall thin blocks and the harbour lie to the south. */
export function hongkong(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  // Five steps of one block, three rows each: steep, and still a slope that any vehicle climbs.
  for (let step = 1; step <= 5; step++) {
    const z1 = 16 - step * 3;
    b.land(0, MAP_W - 1, z1 - 2, z1, OPEN_GROUND + step, Block.Grass);
    if (step === 1 || step === 4) b.land(16, 47, z1 - 2, z1, OPEN_GROUND + step, Block.Stone);
  }
  for (const step of [2, 3]) {
    const z1 = 16 - step * 3;
    houses(b, rng, [18, 45, z1 - 2, z1], {
      kinds: FLATS, wide: [2, 3], high: [6, 9], gap: 0.6, base: OPEN_GROUND + step,
    });
  }

  b.land(16, 47, 14, 34, OPEN_GROUND, Block.Concrete);
  b.land(0, MAP_W - 1, 16, 23, OPEN_GROUND, Block.Road);
  b.land(0, MAP_W - 1, 19, 20, OPEN_GROUND, Block.Rail);
  const [west, east] = [randInt(rng, 24, 26), randInt(rng, 36, 38)];
  for (const x of [west, east]) b.land(x, x + 2, 24, 31, OPEN_GROUND, Block.Road);
  for (const [x0, x1] of [[17, west - 1], [west + 3, east - 1], [east + 3, 46]]) {
    houses(b, rng, [x0, x1, 25, 27], { kinds: FLATS, wide: [2, 3], high: [8, 13] });
    houses(b, rng, [x0, x1, 28, 30], { kinds: FLATS, wide: [2, 3], high: [7, 12] });
  }
  b.land(0, MAP_W - 1, 32, 34, OPEN_GROUND, Block.Stone);
  b.land(0, MAP_W - 1, 35, 39, OPEN_GROUND - 1, Block.Water);
  // Trams wait on their line, one on each half, with the road free on both sides.
  for (const [x0, x1] of [[19, 28], [35, 44]]) {
    strew(b, rng, 1, [x0, x1, 19, 19], 4, 1, (x) => b.fill(x, x + 3, 19, 19, OPEN_GROUND + 2, Block.Metal));
  }
  return b;
}
