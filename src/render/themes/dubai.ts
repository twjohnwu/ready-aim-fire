import { Block, MAP_D, MAP_W } from '../../contract';
import { CLEAR, FAR, G, type Kit, palm, ramp, scatter } from '../outskirts';
import { skin, waves } from '../skins';
import { Tile } from '../textures';
import { MIDDLE, slab, solid, steps, type Theme } from './parts';

const SPIRE = { x: 44, z: -25 };
const SAIL = { x: 16, z: MAP_D + 24 };
const SILVER = skin(0xa8bcc8, 0);
const BANDS = skin(0x6f8a9c, 0);
const CLOTH = skin(0xf2f4f2, 0);
const BLUE = skin(0x2f78a8, 0);
const TOWERS = [skin(0xffffff, 0, Tile.Glass), skin(0xd8e8f0, 0, Tile.Glass), skin(0xe8d8bc, 0, Tile.Deco)];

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
  for (const up of [12, 22, 32]) slab(kit, x, z, y + up, y + up + 0.75, 1.5625, 1.5625, BANDS, BANDS, true);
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

const isle = (x: number, z: number) => Math.max(Math.abs(x - SAIL.x), Math.abs(z - SAIL.z)) < 7;

export const dubai: Theme = {
  mood: [0xe4d2ae, 0xffe2ae, 2.1, 0x9a8258],
  weather: 'dust',
  landmarks: [{ ...SPIRE, top: G + 55 }, { ...SAIL, top: G + 29 }],
  look: {
    walls: { [Block.Metal]: [0x6fa6bc, 0x86b0b8, 0x5f8fb0], [Block.Concrete]: [0xf0e6d0, 0xe4d4b4] },
    roofs: [0xe4dac4, 0xd0c4a8], plain: true, palms: true,
  },
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    if (isle(x, z)) return { kind: Block.Sand, h: G };
    if (z >= 32) return edge; // shore and sea
    if ((x < 0 || x >= MAP_W) && z >= 15 && z < 24) return { kind: Block.Road, h: G };
    if (d >= CLEAR && d < 70 && z < -CLEAR && Math.abs(x - MIDDLE.x) < 60) return { kind: Block.Concrete, h: G };
    // Dunes outside the town.
    const dune = d < CLEAR || d > 160 ? 0 : ramp(d, CLEAR, 40) * ramp(Math.abs(z - 20), 5, 16) * ramp(30 - z, 0, 10);
    return { kind: Block.Sand, h: G + Math.round(dune * waves(x, z, 15, 150 + noise.seed) * 10) / 2 };
  },
  dress(kit) {
    spire(kit);
    sail(kit);
    // Towers stand well apart along the road behind.
    for (let n = 0; n < (kit.fine ? 22 : 10); n++) {
      const x = -30 + (n % 11) * 12 + Math.floor(kit.chance(n, 0, 151) * 4);
      const z = n < 11 ? -24 : -44;
      if (Math.abs(x - SPIRE.x) < 13 && z > -40) continue;
      const r = kit.chance(n, 1, 151);
      const top = G + 8 + Math.floor(r * 18);
      solid(kit, x, z, G, top, 2.5, 2.5, TOWERS[n % 3]);
      if (kit.fine && r > 0.4) slab(kit, x, z, top, top + 2, 1.5, 1.5, TOWERS[n % 3]);
    }
    scatter(kit, 8, 3, FAR, 152, (x, z, d, r) => {
      if (r < 0.35 && z < 30 && z > -20 && (z < 13 || z > 26) && d > CLEAR + 1) palm(kit, x, z, r * 2);
    });
  },
};
