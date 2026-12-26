// The two New York maps: streets around them, and the harbour with the Statue of Liberty behind.
import { Block } from '../../contract';
import { CHRISTMAS } from '../looks';
import { G, type Kit, type Outskirts, ringRoad, town, townhouses } from '../outskirts';
import { skin } from '../skins';
import { clearOf, slab, solid, steps, type Theme } from './parts';

const STATUE = { x: 45, z: -31 };
/** The harbour lies between these. */
const [FAR_SHORE, QUAY] = [-60, -20];
const COPPER = skin(0x6fb39c, 0);
const SHADOW = skin(0x4f9080, 0);
const LIGHT = skin(0x8ecab4, 0);
const GOLD = skin(0xffc83c, 0);
const STONE = skin(0xc9bb9c, 1);
const GRANITE = skin(0xa89c84, 1);

/** A robed figure on a pedestal over a star-shaped fort, facing the map with the torch in the right hand. */
function liberty(kit: Kit): void {
  const { x, z } = STATUE;
  // The points of the star: long and short boxes laid across each other.
  for (const [w, d] of [[6.5, 3], [3, 6.5], [5, 5]]) solid(kit, x, z, G, G + 2.5, w, d, GRANITE, STONE);
  steps(kit, x, z, G + 2.5, [[1, 3.5], [2, 3], [7.5, 2.375], [8.5, 2.875]], STONE);
  if (kit.fine) {
    for (const s of [-1, 1]) {
      slab(kit, x, z + s * 2.375, G + 5.5, G + 9, 1.25, 0.125, GRANITE, STONE);
      slab(kit, x + s * 2.375, z, G + 5.5, G + 9, 0.125, 1.25, GRANITE, STONE);
    }
  }
  const foot = G + 11;
  // The robe narrows to the waist, and folds of it hang down in front and behind.
  steps(kit, x, z, foot, [[3, 2], [6, 1.75], [8.5, 1.5]], COPPER);
  slab(kit, x, z, foot + 8.5, foot + 10.5, 1.75, 1.125, COPPER, LIGHT, true);
  if (kit.fine) {
    for (let n = -3; n <= 3; n++) {
      const top = foot + 7.5 + (n & 1);
      slab(kit, x + n * 0.5, z + 1.875, foot, top - 3, 0.125, 0.25, n & 1 ? LIGHT : SHADOW);
      slab(kit, x + n * 0.4375, z + 1.625, top - 3, top, 0.125, 0.125, n & 1 ? LIGHT : SHADOW);
      slab(kit, x + n * 0.5, z - 1.875, foot, top - 2, 0.125, 0.25, n & 1 ? SHADOW : LIGHT);
    }
    // The sash from the left shoulder down to the right hip.
    for (let k = 0; k < 6; k++) slab(kit, x + 1.25 - k * 0.5, z + 1.25, foot + 9.5 - k * 0.5, foot + 10.25 - k * 0.5, 0.3125, 0.375, LIGHT, LIGHT, true);
  }
  // The left arm holds the tablet against her side.
  slab(kit, x + 2, z + 0.5, foot + 7, foot + 10, 0.5, 0.75, COPPER, LIGHT, true);
  slab(kit, x + 2.25, z + 1.5, foot + 6.5, foot + 10, 0.875, 0.25, LIGHT, LIGHT, true);
  // Neck, head and hair.
  slab(kit, x, z, foot + 10.5, foot + 11.25, 0.4375, 0.4375, COPPER);
  slab(kit, x, z, foot + 11.25, foot + 13.25, 0.8125, 0.8125, COPPER, LIGHT, true);
  if (kit.fine) {
    slab(kit, x, z - 0.375, foot + 11, foot + 13, 0.9375, 0.625, SHADOW, SHADOW, true);
    for (const s of [-1, 1]) slab(kit, x + s * 0.375, z + 0.8125, foot + 12.25, foot + 12.5, 0.1875, 0.0625, SHADOW);
    slab(kit, x, z + 0.875, foot + 11.875, foot + 12.375, 0.125, 0.125, LIGHT, LIGHT, true);
    slab(kit, x, z + 0.8125, foot + 11.5, foot + 11.625, 0.25, 0.0625, SHADOW);
  }
  // The crown: a band, and rays fanned out over it.
  slab(kit, x, z, foot + 13, foot + 13.5, 1.0625, 1.0625, LIGHT, SHADOW, true);
  const rays = kit.fine ? 7 : 3;
  for (let n = 0; n < rays; n++) {
    const a = Math.PI * (0.1 + (0.8 * n) / (rays - 1));
    for (let k = 0; k < (kit.fine ? 5 : 2); k++) {
      const out = (kit.fine ? 1 : 1.25) + k * (kit.fine ? 0.3125 : 0.75);
      const half = kit.fine ? 0.1875 : 0.375;
      const [rx, ry] = [x + Math.cos(a) * out, foot + 13.25 + Math.sin(a) * out];
      slab(kit, rx, z, ry - half, ry + half, kit.fine ? 0.125 : 0.25, 0.125, LIGHT, LIGHT, true);
    }
  }
  // The right arm goes up in steps to the torch.
  const joints = kit.fine ? 8 : 4;
  for (let k = 0; k < joints; k++) {
    const f = k / joints;
    solid(kit, x - 1.625 - f * 1.25, z, foot + 9 + f * 6.5, foot + 9 + (f + 1 / joints) * 6.5, 0.5625 - f * 0.1875, 0.5625 - f * 0.1875, COPPER, LIGHT, true);
  }
  const hand = x - 2.875;
  slab(kit, hand, z, foot + 15, foot + 16.5, 0.25, 0.25, SHADOW, SHADOW, true);
  solid(kit, hand, z, foot + 16.5, foot + 17, 0.8125, 0.8125, LIGHT, SHADOW, true);
  steps(kit, hand, z, foot + 17, [[1, 0.5625], [1.75, 0.4375], [2.5, 0.1875]], GOLD);
}

/** Water and the statue's island between the streets and the far shore. */
function harbour(land: Outskirts['land']): Outskirts['land'] {
  return (x, z, d, edge, noise) => {
    if (z < FAR_SHORE || z >= QUAY) return land(x, z, d, edge, noise);
    const [dx, dz] = [Math.abs(x - STATUE.x), Math.abs(z - STATUE.z)];
    if (dx < 9 && dz < 9 && dx + dz < 14) return { kind: dx + dz < 11 ? Block.Grass : Block.Stone, h: G };
    return { kind: Block.Water, h: G - 1 };
  };
}

const free = clearOf([-400, 500, FAR_SHORE - 1, QUAY + 1]);
const landmarks = [{ ...STATUE, top: G + 30.5 }];

const CITY_STREETS = new Set([16, 17, 22, 23, 28, 29, 34, 35, 40, 41, 46, 47]);
export const city: Theme = {
  mood: [0x9cc4ec, 0xfff2da, 2.0, 0x6a6a70],
  weather: 'clear',
  landmarks,
  look: { lights: CHRISTMAS },
  land: harbour(town((x) => CITY_STREETS.has(Math.floor(x)))),
  dress(kit) {
    liberty(kit);
    townhouses(kit, 4, 9, [0, 0, 1], { free });
    ringRoad(kit);
  },
};

const DOWNTOWN_STREETS = new Set([16, 25, 26, 27, 36, 37, 38, 47]);
export const downtown: Theme = {
  mood: [0xb3bac4, 0xe4e9f4, 1.7, 0x70707c],
  weather: 'snow',
  landmarks,
  look: { weathering: 'snow', lights: CHRISTMAS },
  land: harbour(town((x) => DOWNTOWN_STREETS.has(Math.floor(x)))),
  dress(kit) {
    liberty(kit);
    townhouses(kit, 8, 20, [1, 2], { free });
    ringRoad(kit);
  },
};
