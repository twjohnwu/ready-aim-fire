// Dubai of an evening: desert to the west, lit towers to the east and north, the tallest of them behind the field, and the
// sea with the hotel like a sail to the south.
import { Block, MAP_D, MAP_W } from '../../contract';
import { BOULEVARD, LAKE } from '../../sim/maps/dubai';
import { KIT } from '../kit';
import { stamp } from '../kit/place';
import { CLEAR, FAR, G, type Kit, palm, ramp, scatter } from '../outskirts';
import { skin, waves } from '../skins';
import { Tile } from '../textures';
import { MIDDLE, slab, solid, steps, type Theme } from './parts';

const SPIRE = { x: 44, z: -25 };
const SAIL = { x: 16, z: MAP_D + 24 };
/** The sea begins so far south of the field. */
const SHORE = MAP_D + 12;
const SILVER = skin(0xa8bcc8, 0);
const BANDS = skin(0x6f8a9c, 0);
const CLOTH = skin(0xf2f4f2, 0);
const BLUE = skin(0x2f78a8, 0);
const LIT = skin(0xffe6a8, 0);
const PIPE = skin(0x3a4046, 0);
const TOWERS = [skin(0xffffff, 0, Tile.Glass), skin(0xd8e8f0, 0, Tile.Glass), skin(0xe8d8bc, 0, Tile.Deco)];
/** Where the camels stand, west of the field: x, z and quarter turns. */
const CAMELS = [[-19, 6, 0], [-22, 9, 0], [-27, 8, 1], [-21, 27, 2], [-25, 31, 3], [-32, 18, 0]] as const;

/** Three wings around a core, each ending in steps at heights that climb around the tower. */
function spire(kit: Kit): void {
  const { x, z } = SPIRE;
  const y = kit.ground(x, z);
  solid(kit, x, z, y, y + 1, 8, 8, skin(0xd8d0bc, 1));
  const tiers = kit.fine ? 5 : 3;
  [[-1, 0], [1, 0], [0, 1]].forEach(([dx, dz], wing) => {
    for (let k = 0; k < tiers; k++) {
      // The inner parts of a wing reach higher.
      const out = 6.5 - (k * 5) / tiers;
      const top = y + 6 + k * (30 / tiers) + wing * 2.25;
      const [w, d] = dx === 0 ? [1.25 - k * 0.0625, out / 2] : [out / 2, 1.25 - k * 0.0625];
      solid(kit, x + (dx * out) / 2, z + (dz * out) / 2, y + 1, top, w, d, SILVER, BANDS);
    }
  });
  steps(kit, x, z, y + 1, [[37, 1.5], [41, 1.125], [45, 0.75], [49, 0.4375], [54, 0.1875]], SILVER);
  for (const up of [12, 22, 32]) slab(kit, x, z, y + up, y + up + 0.75, 1.5625, 1.5625, LIT, BANDS, true);
}

/** A hotel like a sail in the wind, on an island of its own. */
function sail(kit: Kit): void {
  const { x, z } = SAIL;
  const n = kit.fine ? 12 : 6;
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n;
    const deep = 5.5 * Math.sqrt(1 - f * f * 0.94);
    const [y0, y1] = [G + (22 * i) / n, G + (22 * (i + 1)) / n];
    solid(kit, x - 3 + deep / 2, z, y0, y1, deep / 2, 2.5, i % 2 ? CLOTH : BLUE, CLOTH);
  }
  solid(kit, x - 3, z, G, G + 25, 0.375, 2.625, CLOTH);
  slab(kit, x - 3, z, G + 25, G + 29, 0.1875, 0.1875, SILVER);
  slab(kit, x - 4.5, z, G + 19, G + 19.5, 1.5, 1.5, CLOTH, CLOTH, true); // the round deck
}

/** Towers well apart behind the city, their floors lit; the west is left to the desert. */
function skyscrapers(kit: Kit): void {
  for (let n = 0; n < (kit.fine ? 22 : 10); n++) {
    const x = 18 + (n % 11) * 9 + Math.floor(kit.chance(n, 0, 151) * 4);
    const z = n < 11 ? -24 : -44;
    if (Math.abs(x - SPIRE.x) < 13 && z > -40) continue;
    const r = kit.chance(n, 1, 151);
    const top = G + 8 + Math.floor(r * 18);
    solid(kit, x, z, G, top, 2.5, 2.5, TOWERS[n % 3]);
    for (let y = G + 3; kit.fine && y < top - 1; y += 3) slab(kit, x, z, y, y + 0.25, 2.5625, 2.5625, LIT);
    if (kit.fine && r > 0.4) slab(kit, x, z, top, top + 2, 1.5, 1.5, TOWERS[n % 3]);
  }
  // And a few beside the road that leads out to the east.
  [[MAP_W + 22, 4, 20], [MAP_W + 28, 36, 15], [MAP_W + 40, 8, 24]].forEach(([x, z, tall], n) => {
    solid(kit, x, z, G, G + tall, 3, 3, TOWERS[n]);
    for (let y = G + 3; kit.fine && y < G + tall - 1; y += 3) slab(kit, x, z, y, y + 0.25, 3.0625, 3.0625, LIT);
  });
}

/** The pipes of the fountain, in two rows down the middle of the lake: picture only, flat on the water. */
function nozzles(kit: Kit): void {
  const [x0, x1, z0, z1] = LAKE;
  const middle = (x0 + x1 + 1) / 2;
  for (const x of [middle - 0.5, middle + 0.5]) {
    for (let z = z0 + 1; z <= z1; z += kit.fine ? 1.5 : 3) slab(kit, x, z, G - 1, G - 0.875, 0.1875, 0.1875, PIPE);
  }
}

const isle = (x: number, z: number) => Math.max(Math.abs(x - SAIL.x), Math.abs(z - SAIL.z)) < 7;

export const dubai: Theme = {
  mood: [0x9a6a80, 0xffb878, 1.5, 0x6a4c50],
  weather: 'dust',
  stands: { [Block.Stone]: 'supercar' },
  landmarks: [{ ...SPIRE, top: G + 55 }, { ...SAIL, top: G + 29 }],
  look: {
    walls: { [Block.Metal]: [0x6fa6bc, 0x86b0b8, 0x5f8fb0], [Block.Concrete]: [0xf0e6d0, 0xe4d4b4], [Block.Brick]: [0xd9a63a, 0xc8922c] },
    roofs: [0xe4dac4, 0xd0c4a8], plain: true, palms: true, arcade: true,
    signs: [0xffd23b, 0xf0b428],
    low: { [Block.Stone]: { body: 0xff3a1e, band: 0x222a36, top: [0xff3a1e, 0xe02c14] } }, // the supercars
  },
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    if (isle(x, z)) return { kind: Block.Sand, h: G };
    if (z >= SHORE) return { kind: Block.Water, h: G - 1 };
    if (x >= MAP_W && z >= BOULEVARD[0] && z < BOULEVARD[1] + 1) return { kind: Block.Road, h: G };
    if (x >= MAP_W && z < MAP_D) return { kind: Block.Concrete, h: G };
    if (d >= CLEAR && d < 70 && z < -CLEAR && x > MIDDLE.x - 16 && x < MIDDLE.x + 90) return { kind: Block.Concrete, h: G };
    // Dunes outside the town.
    const dune = d < CLEAR || d > 160 || x > MIDDLE.x ? 0 : ramp(d, CLEAR, 40);
    return { kind: Block.Sand, h: G + Math.round(dune * waves(x, z, 15, 150 + noise.seed) * 10) / 2 };
  },
  dress(kit) {
    spire(kit);
    sail(kit);
    skyscrapers(kit);
    nozzles(kit);
    const camel = KIT.camel.build(kit.fine);
    for (const [x, z, turn] of CAMELS) stamp(kit, camel, x, z, (turn * Math.PI) / 2);
    scatter(kit, 8, 3, FAR, 152, (x, z, d, r) => {
      if (r < 0.35 && x < 8 && z < SHORE - 2 && d > CLEAR + 1) palm(kit, x, z, r * 2);
    });
  },
};
