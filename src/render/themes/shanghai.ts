import { Block, MAP_W } from '../../contract';
import { outBy } from '../beyond';
import { CLEAR, G, type Kit, ringRoad, town, townhouses } from '../outskirts';
import { skin } from '../skins';
import { Tile } from '../textures';
import { ball, clearOf, skyline, slab, solid, steps, type Theme } from './parts';

/** The far bank of the river. */
const BANK = -18;
const PEARL = { x: 44, z: -28 };
const TWIST = { x: 20, z: -32 };
const ROSE = skin(0xb84a6a, 0);
const PALE = skin(0xd4d8dc, 1);
const GLASS = skin(0x9ab8c8, 0);
const DEEP = skin(0x7a9cb0, 0);
const TOWERS = [skin(0xffffff, 0, Tile.Glass), skin(0xd0e0ec, 0, Tile.Glass), skin(0xe0dcd0, 0, Tile.Deco)];
const WALLS = [0xc8b898, 0xa86a50, 0xb8b0a0];

/** Slanting legs, a large ball, three shafts up to a smaller one, and a mast with a third. */
function pearl(kit: Kit): void {
  const { x, z } = PEARL;
  for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    for (let k = 0; k < 3; k++) slab(kit, x + sx * (5 - k), z + sz * (5 - k), G + k * 2, G + k * 2 + 2, 0.5, 0.5, PALE);
    slab(kit, x + sx * 1.25, z + sz * 1.25, G, G + 26, 0.4375, 0.4375, PALE);
  }
  ball(kit, x, z, G + 9, 4.5, ROSE);
  for (let k = 0; kit.fine && k < 4; k++) slab(kit, x, z, G + 15 + k * 2.25, G + 15.75 + k * 2.25, 1.9375, 1.9375, ROSE, ROSE, true);
  ball(kit, x, z, G + 27, 3, ROSE);
  steps(kit, x, z, G + 29.5, [[4, 0.625]], PALE);
  ball(kit, x, z, G + 34, 1.125, ROSE);
  steps(kit, x, z, G + 35, [[4, 0.3125], [8, 0.125]], PALE);
}

/** A supertall tower that turns as it climbs: every step leans a little further round, and is slimmer. */
function twist(kit: Kit): void {
  const { x, z } = TWIST;
  const n = kit.fine ? 14 : 7;
  for (let i = 0; i < n; i++) {
    const f = i / n;
    const half = 4 - f * 1.75;
    const turn = f * Math.PI * 0.9;
    const [y0, y1] = [G + (44 * i) / n, G + (44 * (i + 1)) / n];
    solid(kit, x, z, y0, y1, half, half * 0.8, GLASS, DEEP, true);
    // Its rounded corner travels around the core.
    slab(kit, x + Math.cos(turn) * half * 0.55, z + Math.sin(turn) * half * 0.55, y0, y1, half * 0.6, half * 0.6, DEEP, GLASS, true);
  }
  slab(kit, x + 0.75, z, G + 44, G + 46, 1.25, 1.75, GLASS, DEEP);
}

const land = town((x) => x >= 16 && x < 48 && Math.floor(x) % 10 === 0);
const free = clearOf([-300, 400, -300, 6]);

export const shanghai: Theme = {
  mood: [0xc6ccd2, 0xffe6cc, 1.8, 0x6c6864],
  weather: 'clear',
  sky: 'haze',
  landmarks: [{ ...PEARL, top: G + 43 }, { ...TWIST, top: G + 46 }],
  look: {
    walls: { [Block.Concrete]: [0xc8b898, 0xbcae94, 0xd0c4a8], [Block.Brick]: [0x8f5a48, 0x7c6a60] },
    roofs: [0x6c7a74, 0x7a5a4a], plain: true, signs: [0xe8382e, 0xf2b431],
  },
  land(x, z, d, edge, noise) {
    if (z < BANK) return { kind: z >= BANK - 2 ? Block.Stone : z < -90 ? Block.Grass : Block.Concrete, h: G };
    if (z < 5) return { kind: Block.Water, h: G - 1 };
    if ((x < 0 || x >= MAP_W) && z < 17 && d < 160) return edge; // promenade and road run on
    return land(x, z, d, edge, noise);
  },
  dress(kit) {
    pearl(kit);
    twist(kit);
    skyline(kit, -30, BANK - 22, 14, 9, 10, 24, TOWERS, 160);
    if (kit.fine) skyline(kit, -26, BANK - 40, 14, 9, 14, 30, TOWERS, 161);
    // Barges on the river.
    for (let n = 0; n < (kit.fine ? 4 : 2); n++) {
      const x = -34 + n * 34 + Math.floor(kit.chance(n, 0, 162) * 10);
      if (outBy(x, -8) < 6) continue;
      const y = kit.ground(x, -8);
      slab(kit, x, -8, y - 0.25, y + 0.75, 4, 1, skin(0x5a4038, 1));
      slab(kit, x + 2.75, -8, y + 0.75, y + 2, 0.75, 0.75, PALE);
      kit.stops(x - 4, x + 4, -9, -7, y + 0.75, Block.Wood);
    }
    townhouses(kit, 4, 9, [0, 1, 1], { walls: WALLS, free: (x0, x1, z0, z1) => free(x0, x1, z0, z1) && (z0 > 17 || z1 < 4) });
    ringRoad(kit, { free: clearOf([-300, 400, -300, CLEAR + 2]) });
  },
};
