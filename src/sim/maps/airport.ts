import { Block, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND, strew } from './builder';

/** A parked aircraft, 8 cells across the wings and 9 long; `nose` is 1 when it points along +z. */
function plane(b: Builder, x: number, z: number, nose: number): void {
  const craft = b.newFootprint();
  const part = (x0: number, x1: number, a0: number, a1: number, rise: number) => {
    const [z0, z1] = nose > 0 ? [z + a0, z + a1] : [z + 8 - a1, z + 8 - a0];
    b.fill(x + x0, x + x1, z0, z1, OPEN_GROUND + rise, Block.Metal, craft);
  };
  part(-3, 4, 4, 5, 1);
  part(-1, 2, 0, 0, 1);
  part(0, 1, 0, 8, 2);
  part(0, 0, 0, 1, 3);
}

/** From north to south: runway, taxiway, apron with parked aircraft, terminal between hangars. */
export function airport(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  b.land(0, MAP_W - 1, 0, 16, OPEN_GROUND, Block.Grass);
  b.land(0, MAP_W - 1, 1, 7, OPEN_GROUND, Block.Road);
  b.land(0, MAP_W - 1, 12, 16, OPEN_GROUND, Block.Road);
  for (const x of [13, 48]) b.land(x, x + 2, 8, 11, OPEN_GROUND, Block.Road);

  for (const x of [22, 32, 42]) plane(b, x + randInt(rng, 0, 1), randInt(rng, 19, 21), rng() < 0.5 ? 1 : -1);

  const wing = randInt(rng, 4, 5);
  b.fill(20, 27, 34, 38, OPEN_GROUND + wing, Block.Concrete);
  b.fill(28, 37, 33, 38, OPEN_GROUND + 6, Block.Concrete);
  b.fill(38, 45, 34, 38, OPEN_GROUND + wing, Block.Concrete);
  for (const x of [1, 55]) b.fill(x, x + 7, 31, 37, OPEN_GROUND + randInt(rng, 6, 7), Block.Metal);
  for (const x of [11, 15, 47, 51]) b.fill(x, x + 2, 34, 36, OPEN_GROUND + randInt(rng, 4, 5), Block.Metal); // fuel tanks

  // Trains of baggage carts.
  strew(b, rng, 3, [17, 46, 30, 32], 5, 1, (x, z) => {
    for (const dx of [0, 2, 4]) b.fill(x + dx, x + dx, z, z, OPEN_GROUND + 1, Block.Metal);
  });
  return b;
}
