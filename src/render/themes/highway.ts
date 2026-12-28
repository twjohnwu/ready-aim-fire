// The highway on a clear day: two raised carriageways that run from hill to hill and on to the horizon, with a road along
// each side of them on the ground. What stands on the field is traffic, drawn as such (cover.ts, overhead.ts).
import { MAP_W } from '../../contract';
import { G, type Kit, OUTSKIRTS, STEEL } from '../outskirts';
import { skin } from '../skins';
import { slab, solid, type Theme } from './parts';

/** The mast of a cable bridge, far down the road on the computer's side, between the two carriageways. */
const PYLON = { x: MAP_W + 44, z: 20 };
const TALL = 30;
const WHITE = skin(0xe8ecee, 1);
const RED = skin(0xc4382e, 0);

/** Two legs, two beams between them, and cables that come down in steps along the road to both sides. */
function pylon(kit: Kit): void {
  const { x, z } = PYLON;
  const y = kit.ground(x, z);
  for (const side of [-3.5, 3.5]) {
    solid(kit, x, z + side, y, G + TALL - 1, 0.75, 0.75, WHITE);
    solid(kit, x, z + side, G + TALL - 1, G + TALL, 0.75, 0.75, RED, RED, true);
    for (let n = 1; kit.fine && n <= 8; n++) {
      for (const way of [-1, 1]) slab(kit, x + way * n * 2, z + side, G + TALL - 2 - n * 2.5, G + TALL - 1.75 - n * 2.5, 1, 0.0625, STEEL);
    }
  }
  for (const up of [12, TALL - 6]) slab(kit, x, z, G + up, G + up + 1.5, 0.5, 2.75, WHITE, WHITE, true);
}

export const highway: Theme = {
  ...OUTSKIRTS.highway,
  mood: [0xa6cdf0, 0xffdcae, 2.1, 0x70604c],
  weather: 'clear',
  look: { traffic: true },
  landmarks: [{ ...PYLON, top: G + TALL }],
  dress(kit) {
    OUTSKIRTS.highway.dress(kit);
    pylon(kit);
  },
};
