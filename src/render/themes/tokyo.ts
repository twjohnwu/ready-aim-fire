import { Block, MAP_D } from '../../contract';
import { CHRISTMAS } from '../looks';
import { G, type Kit, ringRoad, STEEL, town, townhouses } from '../outskirts';
import { skin } from '../skins';
import { clearOf, lattice, slab, solid, steps, type Theme } from './parts';

const LATTICE = { x: 45, z: -23 };
const MAST = { x: 12, z: MAP_D + 25 };
const RED = skin(0xe0502c, 0);
const WHITE = skin(0xf0ece4, 0);
const PALE = skin(0xc4d2dc, 0);
const WALLS = [0xd8d4cc, 0xb8b4b0, 0xc4b49c, 0x9aa4ac];

function redAndWhite(kit: Kit): void {
  const { x, z } = LATTICE;
  const y = kit.ground(x, z);
  lattice(kit, x, z, y, y + 14, 5.5, 2, 0.4375, 6, [RED, RED, WHITE], 1.5);
  solid(kit, x, z, y + 14, y + 16, 2.75, 2.75, WHITE, RED, true); // the lower deck
  lattice(kit, x, z, y + 16, y + 27, 1.875, 0.875, 0.25, 6, [RED, WHITE], 1.2);
  solid(kit, x, z, y + 27, y + 28.25, 1.375, 1.375, WHITE, RED, true);
  steps(kit, x, z, y + 28.25, [[3, 0.5], [6, 0.375], [10, 0.1875]], RED);
}

/** The tall broadcasting mast: a slim trunk with two round decks near its top. */
function mast(kit: Kit): void {
  const { x, z } = MAST;
  const y = kit.ground(x, z);
  lattice(kit, x, z, y, y + 24, 3, 1.5, 0.375, 10, [PALE], 1.4);
  slab(kit, x, z, y, y + 26, 0.875, 0.875, STEEL);
  steps(kit, x, z, y + 26, [[1, 2.25], [2.5, 2.75], [6, 1.25], [7.5, 2.125], [13, 0.625], [18, 0.25]], PALE);
}

const free = clearOf([LATTICE.x - 8, LATTICE.x + 8, LATTICE.z - 7, 0], [MAST.x - 6, MAST.x + 6, MAP_D, MAST.z + 6], [-300, 400, 29, 37]);
const streets = town((x) => x >= 29 && x < 35);

export const tokyo: Theme = {
  mood: [0xa9b6c8, 0xf0f0fa, 1.6, 0x7c8290],
  weather: 'snow',
  landmarks: [{ ...LATTICE, top: G + 38.25 }, { ...MAST, top: G + 44 }],
  look: {
    weathering: 'snow', lights: CHRISTMAS,
    walls: { [Block.Brick]: WALLS, [Block.Concrete]: [0xdcd8d0, 0xc0c4c8, 0xb0a89c], [Block.Metal]: [0x6f98b0, 0x7a8a9c] },
    roofs: [0x5c6470, 0x7a7c80, 0x48505c], plain: true,
    signs: [0xf0384a, 0x2f8fe0, 0xf6c22e, 0xe85aa8],
    low: { [Block.Brick]: { body: 0xc83c28, band: 0xf0e8d8, top: [0x3a4048, 0x2e3440] } },
  },
  land(x, z, d, edge, noise) {
    // The railway runs on both ways, above the streets.
    if ((x < 0 || x >= 64) && z >= 30 && z < 36) return edge;
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    redAndWhite(kit);
    mast(kit);
    townhouses(kit, 4, 13, [0, 1, 2], { walls: WALLS, free });
    ringRoad(kit, { free: clearOf([-300, 400, 28, 38]) });
    // A commuter train waits on the line to the east.
    for (let n = 0; n < (kit.fine ? 5 : 3); n++) {
      const x = 64 + 26 + n * 7;
      slab(kit, x, 33, G + 2.25, G + 3, 3.25, 0.875, STEEL, STEEL, true);
      solid(kit, x, 33, G + 3, G + 5, 3.375, 1, skin(0xdfe4e6, 0), STEEL, true);
      slab(kit, x, 33, G + 3.25, G + 3.625, 3.4375, 1.0625, skin(0x5fae4a, 0));
    }
  },
};
