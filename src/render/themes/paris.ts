import { Block, MAP_D } from '../../contract';
import { G, type Kit, ringRoad, town, townhouses, tree } from '../outskirts';
import { outBy } from '../beyond';
import { CHRISTMAS } from '../looks';
import { skin } from '../skins';
import { clearOf, lattice, slab, solid, steps, type Theme } from './parts';

const TOWER = { x: 45, z: -25 };
const DOME = { x: 16, z: MAP_D + 25 };
const IRON = skin(0x7a5c40, 0);
const DARK = skin(0x5f4630, 0);
const CREAM = skin(0xe6dcc4, 1);
const WHITE = skin(0xf0ece2, 1);
const WALLS = [0xe2d6ba, 0xdccfb0, 0xe8dfc8];

/** Four curved legs with arches between them, two decks and a slim top. */
function ironTower(kit: Kit): void {
  const { x, z } = TOWER;
  const y = kit.ground(x, z);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) slab(kit, x + sx * 6.5, z + sz * 6.5, y, y + 1, 1.5, 1.5, CREAM);
  lattice(kit, x, z, y + 1, y + 9, 6.75, 4.25, 0.875, 4, [IRON], 1.2);
  // The arches under the first deck, in steps.
  for (const s of [-1, 1]) {
    for (const [out, low] of [[3.5, 5.5], [2.25, 6.75], [0, 7.5]]) {
      for (const side of out === 0 ? [0] : [-1, 1]) {
        const w = out === 0 ? 1.75 : 0.75;
        slab(kit, x + side * out, z + s * 5, y + low, y + 9, w, 0.1875, DARK, DARK, true);
        slab(kit, x + s * 5, z + side * out, y + low, y + 9, 0.1875, w, DARK, DARK, true);
      }
    }
  }
  solid(kit, x, z, y + 9, y + 10, 5.25, 5.25, DARK, IRON, true);
  lattice(kit, x, z, y + 10, y + 18, 3.5, 2.25, 0.5, 4, [IRON], 1.2);
  solid(kit, x, z, y + 18, y + 19, 2.75, 2.75, DARK, IRON, true);
  lattice(kit, x, z, y + 19, y + 36, 1.75, 0.5, 0.25, 10, [IRON], 1.5);
  solid(kit, x, z, y + 36, y + 37.25, 1, 1, DARK, IRON, true);
  slab(kit, x, z, y + 37.25, y + 41, 0.1875, 0.1875, IRON);
}

/** A white church with a tall middle dome between small ones, on a green rise of its own. */
function whiteDome(kit: Kit): void {
  const { x, z } = DOME;
  steps(kit, x, z, G, [[2, 7]], skin(0x6fae4a, 2));
  solid(kit, x, z, G + 2, G + 8, 4.5, 4, WHITE);
  steps(kit, x, z, G + 8, [[3, 2.25], [5, 2], [6.5, 1.5], [7.5, 0.875], [9, 0.3125]], WHITE);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) steps(kit, x + sx * 3.25, z + sz * 2.75, G + 8, [[1.5, 1], [2.5, 0.75], [3.25, 0.375]], WHITE);
}

/** The park at the foot of the tower. */
const PARK = [TOWER.x - 12, TOWER.x + 12, TOWER.z - 11, -16] as const;
const free = clearOf([PARK[0], PARK[1], PARK[2], 0], [DOME.x - 8, DOME.x + 8, MAP_D, DOME.z + 8]);
const streets = town((x) => x >= 29 && x < 35);

export const paris: Theme = {
  mood: [0xb4bfcc, 0xfff0dc, 1.7, 0x80807e],
  weather: 'snow',
  landmarks: [{ ...TOWER, top: G + 41 }, { ...DOME, top: G + 17 }],
  look: {
    weathering: 'snow', lights: CHRISTMAS,
    walls: { [Block.Concrete]: WALLS }, roofs: [0x6a7682, 0x74808c], mansard: 0x66727e, plain: true,
  },
  land(x, z, d, edge, noise) {
    if (x >= PARK[0] && x < PARK[1] && z >= PARK[2] && z < PARK[3]) return { kind: Block.Grass, h: G };
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    ironTower(kit);
    whiteDome(kit);
    townhouses(kit, 6, 7, [1], { walls: WALLS, free });
    ringRoad(kit);
    for (const x of [PARK[0] + 1.5, PARK[1] - 1.5]) {
      for (let z = PARK[2] + 2; z < -17; z += 4) tree(kit, x, z, outBy(x, z), 0.5);
    }
  },
};
