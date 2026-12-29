// Paris at night: the Louvre behind the left side of the field, the Seine behind the bottom one, and beyond it the iron tower.
import { Block, MAP_D, MAP_W } from '../../contract';
import { ARC } from '../../sim/maps/paris';
import { outBy } from '../beyond';
import { KIT, placed } from '../kit';
import { G, type Kit, ringRoad, town, townhouses, tree } from '../outskirts';
import { skin } from '../skins';
import { clearOf, lattice, slab, solid, steps, type Theme } from './parts';

/** The river runs along the bottom of the field, between its two stone banks. */
export const SEINE = { z0: MAP_D + 7, z1: MAP_D + 19 } as const;
const EMBANKMENT = 2;
/** Beyond the river, to the bottom right. */
export const TOWER = { x: 50, z: MAP_D + 34 } as const;
/** The fireworks that go up from its top deck. */
export const ROCKETS = { from: { x: TOWER.x, y: G + 36, z: TOWER.z }, colours: [0xffc040, 0xff4a5a, 0x5aa0ff, 0xffffff] };
/** Behind the field on the left: the middle of the front of the long palace, and of the glass pyramid before it. */
export const LOUVRE = { x: -22, z: MAP_D / 2 } as const;
export const PYRAMID = { x: -11, z: MAP_D / 2 } as const;
const DOME = { x: 16, z: -36 };

const IRON = skin(0x9a7a50, 0);
const DARK = skin(0x6e5338, 0);
const CREAM = skin(0xd8ccb0, 1);
const WHITE = skin(0xe8e4da, 1);
const SLATE = skin(0x46505e, 1);
const PANE = skin(0xffd98a, 0);
const GLASS = skin(0x8fc4d8, 0);
const LAMP = skin(0xffe2a0, 0);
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

/** A wing of the palace along z, its front to the field: a row of lit windows on each of two floors, and a slate roof. */
function wing(kit: Kit, z: number, half: number): void {
  const { x } = LOUVRE;
  const y = kit.ground(x, z);
  solid(kit, x - 4, z, y - 1, y + 7, 4, half, CREAM, SLATE);
  solid(kit, x - 4, z, y + 7, y + 8.5, 3, half - 0.5, SLATE);
  for (let at = z - half + 1.5; kit.fine && at < z + half - 0.5; at += 2.5) {
    for (const up of [1.5, 4.5]) slab(kit, x, at, y + up, y + up + 1.5, 0.0625, 0.5, PANE);
  }
}

/** A square pavilion with a tall roof, taller than the wings. */
function pavilion(kit: Kit, z: number): void {
  const { x } = LOUVRE;
  const y = kit.ground(x, z);
  solid(kit, x - 3, z, y - 1, y + 10, 4, 3.5, CREAM);
  steps(kit, x - 3, z, y + 10, [[1.5, 3], [3, 2.25], [4.5, 1.25]], SLATE);
  for (let n = -1; kit.fine && n <= 1; n++) slab(kit, x + 1, z + n * 2, y + 6, y + 8, 0.0625, 0.5, PANE);
}

function palace(kit: Kit): void {
  const { z } = LOUVRE;
  for (const s of [-1, 0, 1]) pavilion(kit, z + s * 21);
  for (const s of [-1, 1]) wing(kit, z + s * 10.5, 7);
  // The wings that run towards the field at both ends, short of the open strip behind the guns.
  for (const s of [-1, 1]) solid(kit, LOUVRE.x + 3, z + s * 22, kit.ground(LOUVRE.x, z) - 1, kit.ground(LOUVRE.x, z) + 6, 3, 2.5, CREAM, SLATE);
}

/** Glass in steps up to a point, in a frame of light. */
function pyramid(kit: Kit): void {
  const { x, z } = PYRAMID;
  const y = kit.ground(x, z);
  slab(kit, x, z, y, y + 0.25, 3.75, 3.75, LAMP, CREAM);
  steps(kit, x, z, y + 0.25, [[0.5, 3.25], [1, 2.625], [1.5, 2], [2, 1.375], [2.5, 0.75], [2.75, 0.25]], GLASS);
}

/** A white church with a tall middle dome between small ones, on a green rise of its own. */
function whiteDome(kit: Kit): void {
  const { x, z } = DOME;
  steps(kit, x, z, G, [[2, 7]], skin(0x4f7a40, 2));
  solid(kit, x, z, G + 2, G + 8, 4.5, 4, WHITE);
  steps(kit, x, z, G + 8, [[3, 2.25], [5, 2], [6.5, 1.5], [7.5, 0.875], [9, 0.3125]], WHITE);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) steps(kit, x + sx * 3.25, z + sz * 2.75, G + 8, [[1.5, 1], [2.5, 0.75], [3.25, 0.375]], WHITE);
}

const RIVER = [-300, 400, SEINE.z0 - EMBANKMENT, SEINE.z1 + EMBANKMENT] as const;
const PALACE = [LOUVRE.x - 11, PYRAMID.x + 5, LOUVRE.z - 27, LOUVRE.z + 27] as const;
/** The park at the foot of the tower. */
const PARK = [TOWER.x - 12, TOWER.x + 12, SEINE.z1 + EMBANKMENT, TOWER.z + 12] as const;
const free = clearOf(RIVER, PALACE, PARK, [DOME.x - 8, DOME.x + 8, DOME.z - 8, DOME.z + 8]);
const streets = town((x) => x >= 29 && x < 35);

export const paris: Theme = {
  // The arch of the kit on the slabs of the rules, from the floor of its piers, a block under the lawn.
  shells: [{
    area: ARC, cracks: 'walls',
    parts: (fine) => placed(KIT.arcDeTriomphe.build(fine).parts, (ARC[0] + ARC[1] + 1) / 2, G - 1, (ARC[2] + ARC[3] + 1) / 2),
  }],
  mood: [0x1c2444, 0xb0c0ff, 1.2, 0x454a68],
  weather: 'clear',
  sky: 'haze',
  landmarks: [{ ...TOWER, top: G + 41 }, { ...LOUVRE, top: G + 14.5 }, { ...DOME, top: G + 17 }],
  look: {
    lights: [0xffd27a, 0xffe9b0, 0xffc04a, 0xfff2cc],
    walls: { [Block.Concrete]: WALLS }, roofs: [0x6a7682, 0x74808c], mansard: 0x66727e, plain: true,
  },
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    if (z >= SEINE.z0 && z < SEINE.z1) return { kind: Block.Water, h: G - 1 };
    if (z >= RIVER[2] && z < RIVER[3]) return { kind: Block.Stone, h: G };
    if (x >= PALACE[0] && x < PALACE[1] && z >= PALACE[2] && z < PALACE[3]) return { kind: Block.Stone, h: G };
    if (x >= PARK[0] && x < PARK[1] && z >= PARK[2] && z < PARK[3]) return { kind: Block.Grass, h: G };
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    palace(kit);
    pyramid(kit);
    ironTower(kit);
    whiteDome(kit);
    townhouses(kit, 6, 7, [1], { walls: WALLS, free });
    ringRoad(kit, { free: clearOf(RIVER, PALACE) });
    // Lamps along both banks, and trees at the foot of the tower.
    for (let x = -10; x < MAP_W + 10; x += 6) {
      for (const z of [SEINE.z0 - 1, SEINE.z1 + 1]) {
        slab(kit, x, z, G, G + 2, 0.0625, 0.0625, DARK);
        slab(kit, x, z, G + 2, G + 2.5, 0.1875, 0.1875, LAMP, LAMP, true);
      }
    }
    for (const x of [PARK[0] + 1.5, PARK[1] - 1.5]) {
      for (let z = PARK[2] + 2; z < PARK[3]; z += 4) tree(kit, x, z, outBy(x, z), 0.5);
    }
  },
};
