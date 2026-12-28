import { Block, MAP_D, MAP_W } from '../../contract';
import { outBy } from '../beyond';
import { G, type Kit, OUTSKIRTS } from '../outskirts';
import { skin } from '../skins';
import { slab, solid, type Theme } from './parts';

/** The works that were shelled: what is left of its walls, and its chimney. */
const WORKS = { x: 20, z: -30 };
const WORKS_TOP = 18;
const BRICK = skin(0x7a4a3c, 1);
const SOOT = skin(0x2e2927, 2);

const SMOKE = [0x3c3a39, 0x4a4846, 0x5b5957, 0x6e6c6a].map((c) => skin(c, 2));
/** Where something burns far off: all around, well past the strip that is kept open. */
const FIRES: readonly (readonly [number, number])[] = [
  [-48, -30], [12, -52], [52, -38], [MAP_W + 46, -8], [MAP_W + 56, 44], [40, MAP_D + 50], [-6, MAP_D + 40], [-54, 30],
];

function works(kit: Kit): void {
  const { x, z } = WORKS;
  const y = kit.ground(x, z);
  solid(kit, x, z, y, y + WORKS_TOP, 1.25, 1.25, BRICK, SOOT);
  for (const [dx, dz, w, d, high] of [[-5, -2, 0.5, 3, 9], [-3, -4.5, 2, 0.5, 6], [4, -3, 0.5, 2, 7], [3.5, 3.5, 2, 0.5, 4]] as const) {
    solid(kit, x + dx, z + dz, y, y + high, w, d, BRICK, SOOT);
  }
}

/** Puffs that widen, pale and lean with the wind as they rise. Shots go through them. */
function smoke(kit: Kit): void {
  const puffs = kit.fine ? 8 : 4;
  FIRES.forEach(([x, z], n) => {
    if (outBy(x, z) < 30) return;
    let y = kit.ground(x, z);
    for (let i = 0; i < puffs; i++) {
      const share = i / puffs;
      const half = 0.75 + share * 3 + kit.chance(n, i, 41);
      const high = (kit.fine ? 2.5 : 5) + share;
      slab(kit, x + share * share * 14, z + share * 5 + kit.chance(n, i, 42) * 2, y, y + high, half, half, SMOKE[Math.floor(share * 4)], SMOKE[Math.floor(share * 4)], true);
      y += high * 0.8;
    }
  });
}

export const battlefield: Theme = {
  ...OUTSKIRTS.battlefield,
  mood: [0x989a98, 0xd6d4cc, 1.5, 0x57524a],
  weather: 'dust',
  sky: 'overcast',
  landmarks: [{ ...WORKS, top: G + WORKS_TOP }],
  war: { tracers: [[-55, MAP_D * 0.3], [MAP_W + 55, MAP_D * 0.7], [MAP_W * 0.6, -55]] },
  look: {
    walls: { [Block.Brick]: [0x8a5a4a, 0x76503f, 0x9a7260], [Block.Concrete]: [0x9c978c, 0x857f76] },
    roofs: [0x3a3430, 0x4a423c], plain: true,
    // The containers strewn about, and what a bite leaves of a wreck to one who never saw it whole: burnt paint and rust.
    low: { [Block.Metal]: { body: 0x4a4440, band: 0x24201e, top: [0x6a4432, 0x35302c] } },
  },
  land(x, z, d, edge, noise) {
    // Level ground under the works, which stand as high as is listed.
    if (Math.hypot(x - WORKS.x, z - WORKS.z) < 8) return { kind: Block.Dirt, h: G };
    return OUTSKIRTS.battlefield.land(x, z, d, edge, noise);
  },
  dress(kit) {
    OUTSKIRTS.battlefield.dress(kit);
    works(kit);
    smoke(kit);
  },
};
