import { Block, MAP_D } from '../../contract';
import { CLEAR, G, hills, type Kit, ringRoad, town, townhouses, trees } from '../outskirts';
import { skin } from '../skins';
import { clearOf, slab, solid, steps, type Theme } from './parts';

const TOWER = { x: 45, z: -24 };
const JADE = skin(0x4f9a8c, 1);
const DARK = skin(0x2f6f68, 1);
const PALE = skin(0xb8d0c4, 1);
const TIP = skin(0xd8dcd8, 0);
const SEGMENTS = 8;

/** A tapering foot, eight segments that each open upwards like a cup, and a spire. */
function stacked(kit: Kit): void {
  const { x, z } = TOWER;
  const y = kit.ground(x, z);
  steps(kit, x, z, y, [[3, 6]], PALE);
  steps(kit, x, z, y + 3, [[2.5, 4.5], [5, 4.125], [7.5, 3.75]], JADE);
  let at = y + 10.5;
  for (let n = 0; n < SEGMENTS; n++) {
    const tiers = kit.fine ? 3 : 1;
    for (let k = 0; k < tiers; k++) {
      const half = 3 + (kit.fine ? k * 0.375 : 0.5);
      solid(kit, x, z, at + (k * 2.75) / tiers, at + ((k + 1) * 2.75) / tiers, half, half, k % 2 ? DARK : JADE, DARK, true);
    }
    slab(kit, x, z, at + 2.75, at + 3, 4, 4, PALE, PALE, true);
    // A round ornament in the middle of each face, low on the tower.
    if (n === 0 && kit.fine) for (const s of [-1, 1]) slab(kit, x, z + s * 3.875, at, at + 1.5, 0.75, 0.125, TIP, TIP, true);
    at += 3;
  }
  steps(kit, x, z, at, [[2, 2.25], [4, 1.375], [6, 0.75], [12, 0.25]], PALE);
}

const free = clearOf([TOWER.x - 9, TOWER.x + 9, TOWER.z - 9, 0]);
const streets = town((x) => x >= 29 && x < 35);

export const taipei: Theme = {
  mood: [0xa6cbe2, 0xfff0d4, 1.9, 0x66706a],
  weather: 'clear',
  landmarks: [{ ...TOWER, top: G + 46.5 }],
  look: {
    walls: {
      [Block.Brick]: [0xc9c2b4, 0xb9a48e, 0xa8b8b0, 0xd0b8a8], [Block.Concrete]: [0xc4c4bc, 0xb0b8b8, 0xc8b49c],
    },
    roofs: [0x8a9a8c, 0x9a9a94, 0x7a5a4c], plain: true, arcade: true,
    signs: [0xe8482e, 0xf2b431, 0x2fae6a, 0x2f7fd0],
    low: {
      [Block.Wood]: { body: 0x8a5a34, band: 0xffd98a, top: [0xd8423a, 0xf4efe2] },
      [Block.Metal]: { body: 0x2f9aa0, band: 0x24272c, top: [0x24272c, 0x2f9aa0] },
    },
  },
  land(x, z, d, edge, noise) {
    // Green hills close the town off to the north.
    if (z < -56) return { kind: Block.Grass, h: G + Math.round(Math.min(1, (-56 - z) / 24) * 12 + hills(x, z, d, noise, 5)) };
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    stacked(kit);
    townhouses(kit, 5, 10, [0, 0, 1], {
      walls: [0xc9c2b4, 0xb9a48e, 0xa8b8b0], free: (x0, x1, z0, z1) => z0 > -55 && free(x0, x1, z0, z1),
    });
    ringRoad(kit);
    trees(kit, 9, 0.6, 121, (_x, z) => z < -60);
    // A lower tower on the other side of the town.
    solid(kit, 14, MAP_D + CLEAR + 7, G, G + 17, 2.5, 2.5, JADE, DARK);
  },
};
