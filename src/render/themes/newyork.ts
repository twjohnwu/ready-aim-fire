// The two New York maps: streets around them, and the harbour with the Statue of Liberty behind.
import { Block, MAP_D, MAP_W } from '../../contract';
import { BEAM, BEAM_BOTTOM, CART_SPOTS, CROSS_STREETS, HYDRANTS } from '../../sim/maps/downtown';
import { Parts } from '../kit/model';
import { CHRISTMAS } from '../looks';
import { CLEAR, G, type Kit, type Outskirts, ringRoad, town, townhouses } from '../outskirts';
import { skin } from '../skins';
import { clearOf, lattice, type Shell, slab, solid, steps, type Theme } from './parts';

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

/** Behind the field on the left. */
export const EMPIRE = { x: 12, z: -34 };
/** The river along the bottom, from and to, and the column of the bridge over it, with the rows of its two towers. */
export const RIVER = [MAP_D + 12, MAP_D + 34] as const;
export const BRIDGE = { x: 16, towers: [MAP_D + 18, MAP_D + 28] } as const;
/** The building crane behind the field: the foot of its mast, and how high its jib is, over the towers of the avenue. */
export const MAST = { x: (BEAM[0] + BEAM[1] + 1) / 2, z: -18 };
export const JIB = G + 26;
/** The harbour of this map lies east of here, so that the tower of EMPIRE stands on land. */
const HARBOUR_WEST = 26;
/** Grates that steam, on the avenue. */
const GRATES = [[20, 18], [31, 22], [44, 18]] as const;

const BRICK = skin(0xb08860, 1);
const YELLOW = skin(0xe0a81c, 0);
const DARK = skin(0x2a2c30, 0);
const LIMESTONE = skin(0xd4c8ac, 2);
const SPIRE = skin(0x9aa4ac, 0);
const HYDRANT = skin(0xc8342a, 0);
const STEAM = skin(0xe8ecee, 0);
const CABLE = skin(0x3a3e44, 0);
const THIN = 1 / 32;
const [CART_WOOD, CART_TRIM, CART_WHEEL] = [0x8a6238, 0x5a4024, 0x2a2c30];

/** Set back twice and once more, with a mast on top. */
function empire(kit: Kit): void {
  const { x, z } = EMPIRE;
  steps(kit, x, z, G, [[7, 5.5], [13, 4.5], [42, 3.5], [50, 2.75], [55, 2], [58, 1.25]], LIMESTONE);
  solid(kit, x, z, G + 58, G + 63, 0.5, 0.5, SPIRE, SPIRE, true);
  slab(kit, x, z, G + 63, G + 70, 0.125, 0.125, SPIRE);
  // The piers of stone up its faces.
  for (let n = -2; kit.fine && n <= 2; n++) {
    for (const s of [-1, 1]) {
      slab(kit, x + n * 1.25, z + s * 3.5, G + 13, G + 42, 0.1875, 0.0625, SPIRE);
      slab(kit, x + s * 3.5, z + n * 1.25, G + 13, G + 42, 0.0625, 0.1875, SPIRE);
    }
  }
}

/** Two stone towers with two pointed arches each, the deck through them, and the cables hung from their tops. */
function bridge(kit: Kit): void {
  const { x, towers } = BRIDGE;
  const [near, far] = [RIVER[0] - 3, RIVER[1] + 3];
  const deck = G + 3;
  slab(kit, x, (near + far) / 2, deck, deck + 0.5, 4.5, (far - near) / 2, DARK, SPIRE, true);
  for (const z of towers) {
    for (const s of [-4, 0, 4]) solid(kit, x + s, z, G - 1, G + 12, 0.75, 1.25, BRICK);
    // Each arch closes in steps to its point.
    for (const middle of [-2, 2]) {
      for (const [up, half] of [[9, 0.375], [10, 0.75], [11, 1.125]]) {
        for (const s of [-1, 1]) slab(kit, x + middle + s * (1.25 - half / 2), z, G + up, G + up + 1, half / 2, 1.25, BRICK, BRICK, true);
      }
    }
    solid(kit, x, z, G + 12, G + 16, 4.75, 1.25, BRICK, BRICK, true);
    slab(kit, x, z, G + 16, G + 16.5, 5, 1.5, LIMESTONE, LIMESTONE, true);
  }
  const top = G + 16;
  const spans = [[near, towers[0], deck, top], [towers[0], towers[1], top, top], [towers[1], far, top, deck]] as const;
  const count = kit.fine ? 12 : 4;
  for (const [from, to, y0, y1] of spans) {
    for (let n = 0; n < count; n++) {
      const t = (n + 0.5) / count;
      // It sags in the middle of the long span and runs straight to the deck at both ends.
      const y = y0 + (y1 - y0) * t - (y0 === y1 ? 10 * 4 * t * (1 - t) : 0);
      const [z, half] = [from + (to - from) * t, (to - from) / count / 2];
      for (const s of [-4.25, 4.25]) {
        slab(kit, x + s, z, y - 0.25, y + 0.25, 0.125, half, DARK, DARK, true);
        if (kit.fine) slab(kit, x + s, z, deck + 0.5, y, 0.03125, 0.03125, SPIRE);
      }
    }
  }
}

/**
 * The building crane: its mast behind the field, its jib out over the towers to above the beam, and the cable down to the hook
 * that the slings of the beam go up to. What is over the field is picture only; the cable and the hook stay when the beam is gone.
 */
function crane(kit: Kit): void {
  const { x, z } = MAST;
  const end = (BEAM[2] + BEAM[3] + 1) / 2;
  lattice(kit, x, z, kit.ground(x, z), JIB, 1.25, 1.25, 0.25, 9, [YELLOW]);
  solid(kit, x, z, JIB, JIB + 5, 0.625, 0.625, YELLOW, YELLOW, true);
  // Over the field the jib is thin and dark, so that from above it hides nothing and marks nothing.
  for (const s of [-0.5, 0.5]) {
    kit.box(x + s - 0.125, x + s + 0.125, JIB, JIB + 0.25, z - 9, 0, YELLOW, YELLOW, true);
    kit.box(x + s - THIN, x + s + THIN, JIB, JIB + 0.125, 0, end + 1.5, CABLE, CABLE, true);
    for (let at = z + 2; kit.fine && at < end; at += 3) {
      const over = at > 0;
      slab(kit, x + s, at, JIB + (over ? 0.125 : 0.25), JIB + 1.25, over ? THIN : 0.0625, over ? THIN : 0.125, over ? CABLE : YELLOW);
    }
  }
  kit.box(x - 0.125, x + 0.125, JIB + 1.25, JIB + 1.5, z, 0, YELLOW, YELLOW, true);
  kit.box(x - THIN, x + THIN, JIB + 1.25, JIB + 1.3125, 0, end + 1.5, CABLE, CABLE, true);
  slab(kit, x, z - 8, JIB - 1.5, JIB, 1, 1, DARK, DARK, true); // the counterweight
  slab(kit, x, end, JIB - 0.25, JIB, 0.125, 0.125, CABLE, CABLE, true); // the trolley
  const hook = BEAM_BOTTOM + 2;
  slab(kit, x, end, hook + 0.5, JIB - 0.25, THIN, THIN, CABLE);
  slab(kit, x, end, hook, hook + 0.5, 0.125, 0.125, CABLE, CABLE, true);
}

// What stands on the field here is picture only: shots and vehicles pass through it.

function streetThings(kit: Kit): void {
  for (const [x, z] of HYDRANTS) {
    slab(kit, x + 0.5, z + 0.5, G, G + 0.5, 0.1875, 0.1875, HYDRANT);
    slab(kit, x + 0.5, z + 0.5, G + 0.25, G + 0.375, 0.3125, 0.125, HYDRANT, HYDRANT, true);
    slab(kit, x + 0.5, z + 0.5, G + 0.5, G + 0.625, 0.125, 0.125, SPIRE);
  }
  for (const [x, z] of GRATES) {
    kit.flat(x, x + 1, G + 0.0625, z, z + 1, DARK);
    for (let n = 0; kit.fine && n < 4; n++) {
      const half = 0.0625 + n * 0.03125;
      slab(kit, x + 0.5 + (n % 2 ? 0.1875 : -0.125), z + 0.5, G + 0.375 + n * 0.5, G + 0.5 + n * 0.5 + half, half, half, STEAM, STEAM, true);
    }
  }
}

/** What a hot dog cart is drawn as in place of the plates of its slab: its box on two wheels, so that they are gone with it. */
const CARTS = CART_SPOTS.map(([x, z]): Shell => ({
  area: [x, x, z, z],
  parts() {
    const parts = new Parts();
    parts.box(x, x + 1, G + 1, G + 1.75, z, z + 1, CART_WOOD);
    parts.box(x, x + 1, G + 1.75, G + 2, z, z + 1, CART_TRIM, CART_WOOD);
    for (const dx of [0.125, 0.875]) parts.box(x + dx - 0.0625, x + dx + 0.0625, G, G + 1, z + 0.4375, z + 0.5625, CART_WHEEL);
    return parts.list;
  },
}));

const IN_RIVER = [-300, 400, RIVER[0] - 1, RIVER[1] + 1] as const;
const DOWNTOWN_FREE = clearOf(
  [HARBOUR_WEST - 1, 500, FAR_SHORE - 1, QUAY + 1], IN_RIVER,
  [EMPIRE.x - 7, EMPIRE.x + 7, EMPIRE.z - 7, EMPIRE.z + 7],
  [BRIDGE.x - 6, BRIDGE.x + 6, MAP_D + CLEAR, 400],
  [MAST.x - 3, MAST.x + 3, MAST.z - 10, MAST.z + 3],
);
const streets = town((x) => CROSS_STREETS.some(([x0, x1]) => x >= x0 && x <= x1));
const bay = harbour(streets);

export const downtown: Theme = {
  mood: [0x8fbce8, 0xffd9a0, 2.1, 0x70604c],
  weather: 'clear',
  stands: { [Block.Sand]: 'cab', [Block.Stone]: 'bus' },
  shells: CARTS,
  landmarks: [...landmarks, { ...EMPIRE, top: G + 70 }, { x: BRIDGE.x, z: BRIDGE.towers[0], top: G + 16.5 }],
  look: {
    walls: { [Block.Concrete]: [0xd4c8ac, 0xc0b8a8, 0xb8a084, 0xa8765a] },
    low: {
      [Block.Sand]: { body: 0xf2c21c, band: 0x26303a, top: [0xf2c21c, 0xe0ac14] }, // the cabs
      [Block.Stone]: { body: 0xe8e8e2, band: 0x2c5a94, top: [0xe8e8e2, 0xc9ccca] }, // the bus
      [Block.Metal]: { body: 0xb5432f, band: 0x7a2c20, top: [0xb5432f, 0x9a3826] }, // the beam that lies in the avenue
    },
  },
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    if (z >= RIVER[0] && z < RIVER[1]) return { kind: Block.Water, h: G - 1 };
    return x < HARBOUR_WEST ? streets(x, z, d, edge, noise) : bay(x, z, d, edge, noise);
  },
  dress(kit) {
    liberty(kit);
    empire(kit);
    crane(kit);
    townhouses(kit, 8, 20, [1, 2], { free: DOWNTOWN_FREE });
    ringRoad(kit, { free: clearOf(IN_RIVER) });
    bridge(kit);
    streetThings(kit);
  },
};
