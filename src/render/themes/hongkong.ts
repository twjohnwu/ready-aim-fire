import { Block, MAP_D, MAP_W } from '../../contract';
import { CLEAR, FAR, G, type Kit, ringRoad, town, townhouses, trees } from '../outskirts';
import { skin, waves } from '../skins';
import { Tile } from '../textures';
import { clearOf, MIDDLE, skyline, slab, solid, steps, type Theme } from './parts';

/** The far shore of the harbour. */
const SHORE = MAP_D + 18;
const TALL = { x: 44, z: SHORE + 9 };
const PRISM = { x: 18, z: SHORE + 9 };
const GLASS = skin(0x86a8bc, 0);
const EDGE = skin(0xd8e2e8, 0);
const SILVER = skin(0xb8c8d0, 0);
const TOWERS = [skin(0xffffff, 0, Tile.Glass), skin(0xc4d4e0, 0, Tile.Glass), skin(0xe8dcc8, 0, Tile.Deco)];
const WALLS = [0xd8c8b8, 0xc4d0c8, 0xe0c0b0, 0xc8c8c0];

/** A tall slim tower with a crown of claws. */
function clawed(kit: Kit): void {
  const { x, z } = TALL;
  steps(kit, x, z, G, [[3, 4.5], [20, 3], [28, 2.75], [34, 2.375]], SILVER, EDGE);
  for (let up = 6; kit.fine && up < 34; up += 4) slab(kit, x, z, G + up, G + up + 0.375, 3.0625, 3.0625, EDGE, EDGE, true);
  for (const s of [-1.75, -0.5, 0.75, 1.75]) {
    for (const e of [-1, 1]) {
      slab(kit, x + s, z + e * 2.125, G + 34, G + 36.5, 0.25, 0.25, EDGE);
      slab(kit, x + e * 2.125, z + s, G + 34, G + 36.5, 0.25, 0.25, EDGE);
    }
  }
}

/** Four prisms of different heights side by side, crossed by pale beams, with two masts. */
function prism(kit: Kit): void {
  const { x, z } = PRISM;
  const heights = [14, 20, 26, 32];
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sz], n) => {
    const top = G + heights[n];
    solid(kit, x + sx * 1.5, z + sz * 1.5, G, top, 1.5, 1.5, GLASS, EDGE);
    slab(kit, x + sx * 1.5, z + sz * 1.5, top, top + 1, 0.875, 0.875, GLASS, EDGE);
    // The beams climb across the outer faces in steps.
    for (let y = 0; kit.fine && y + 3 <= heights[n]; y += 3) {
      const at = x + sx * 1.5 + ((y / 3) % 2 ? -0.75 : 0.75);
      slab(kit, at, z + sz * 3, G + y, G + y + 3, 0.1875, 0.0625, EDGE);
    }
  });
  for (const s of [-1, 1]) slab(kit, x - 1.5 + s * 0.5, z + 1.5, G + 33, G + 39, 0.125, 0.125, EDGE);
}

const streets = town((x) => x >= 29 && x < 35);
const free = clearOf([-300, 400, -300, 14], [-300, 400, 30, 400]);

export const hongkong: Theme = {
  mood: [0xaac4d4, 0xffe4c8, 1.8, 0x607068],
  weather: 'clear',
  sky: 'overcast',
  landmarks: [{ ...TALL, top: G + 36.5 }, { ...PRISM, top: G + 39 }],
  look: {
    walls: { [Block.Concrete]: WALLS, [Block.Brick]: [0xc8a898, 0xa8b8b8, 0xd8c890] },
    roofs: [0x9a9c98, 0x7c8480], plain: true,
    signs: [0xff3a5c, 0x2fd0c8, 0xffc83a, 0xc85aff, 0x4aff7a],
    low: { [Block.Metal]: { body: 0x2f7a4a, band: 0xf4e8c0, top: [0x2f7a4a, 0x28683e] } },
  },
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    if (z >= SHORE) {
      // Flat ground for the towers, then the hills behind them.
      const back = Math.min(1, Math.max(0, (z - SHORE - 24) / 30));
      const peak = Math.max(0, 1 - Math.abs(x - MIDDLE.x) / 90);
      const h = d > 150 ? 0 : back * peak * (14 + waves(x, z, 20, 170 + noise.seed) * 16);
      return { kind: z < SHORE + 2 ? Block.Stone : back > 0 ? Block.Grass : Block.Concrete, h: G + Math.round(h) };
    }
    if (z >= 35) return { kind: Block.Water, h: G - 1 };
    if (z < 14) {
      // The slope goes on up behind the terraces.
      const climb = z < -CLEAR && d < 150 ? Math.min(22, Math.floor((-CLEAR - z) / 2)) : 0;
      const bumps = climb > 0 ? Math.round(waves(x, z, 14, 171 + noise.seed) * 4) : 0;
      return { kind: Block.Grass, h: edge.h + climb + bumps };
    }
    if ((x < 0 || x >= MAP_W) && z < 24) return edge; // the tram road
    return z >= 32 ? { kind: Block.Stone, h: G } : streets(x, z, d, edge, noise);
  },
  dress(kit) {
    clawed(kit);
    prism(kit);
    skyline(kit, -34, SHORE + 5, 15, 9, 8, 22, TOWERS, 172);
    if (kit.fine) skyline(kit, -30, SHORE + 15, 15, 9, 14, 26, TOWERS, 173);
    // Blocks of flats on the slope.
    const reach = kit.fine ? 12 : 6;
    for (let n = 0; n < reach * 2; n++) {
      const x = -28 + (n % reach) * (120 / reach) + Math.floor(kit.chance(n, 0, 174) * 5);
      const z = -CLEAR - 4 - Math.floor(n / reach) * 12;
      const y = kit.ground(x, z);
      const wall = skin(WALLS[n % 4], 0, Tile.Deco);
      solid(kit, x, z, y - 3, y + 8 + Math.floor(kit.chance(n, 1, 174) * 8), 1.5, 1.5, wall, EDGE);
    }
    townhouses(kit, 7, 14, [1, 0], { walls: WALLS, free: (x0, x1, z0, z1) => free(x0, x1, z0, z1) && (z0 >= 24 || z1 < 16) });
    ringRoad(kit, { free: clearOf([-300, 400, -300, 25], [-300, 400, 30, 400]) });
    trees(kit, 7, 0.45, 175, (_x, z) => z < 12 && z > -FAR);
    // A ferry on the harbour.
    const y = G - 1;
    slab(kit, 32, MAP_D + 9, y - 0.25, y + 1, 3, 1.125, skin(0x2f6f4a, 0));
    slab(kit, 32, MAP_D + 9, y + 1, y + 1.75, 2.25, 0.875, EDGE);
    kit.stops(29, 35, MAP_D + 7.875, MAP_D + 10.125, y + 1, Block.Wood);
  },
};
