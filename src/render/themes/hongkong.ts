// The street at night after rain: neon on the house fronts, the Peak and tower blocks behind the flats, and the harbour with
// a junk and a ferry along the bottom. What stands on the field here is picture only: the legs of the stalls and scaffolds.
import { Block, MAP_D, MAP_W } from '../../contract';
import { QUAY, SCAFFOLD_BOTTOM, SCAFFOLDS, STALL_TOP, STALLS, STREET, TRAM_LANES } from '../../sim/maps/hongkong';
import { placed, stall, STALLS as KIT_STALLS } from '../kit';
import { CLEAR, FAR, G, type Kit, ringRoad, town, townhouses, trees } from '../outskirts';
import { skin, waves } from '../skins';
import { Tile } from '../textures';
import { clearOf, MIDDLE, type Shell, skyline, slab, solid, steps, type Theme } from './parts';

/** The two towers stand past the ends of the street, a little to the top of it: from under the tall flats no other way shows them. */
const TALL = { x: MAP_W + 32, z: 12 };
const PRISM = { x: -32, z: 12 };
/** On the ridge of the Peak. */
const LOOKOUT = { x: 31, z: -66 };
const GLASS = skin(0x6c8ca8, 0);
const EDGE = skin(0xd8e2e8, 0);
const SILVER = skin(0x8ca0b0, 0);
const LIT = skin(0xffe2a0, 0);
const RED = skin(0xd8432f, 0);
const DARK = skin(0x2a2c34, 0);
const WOOD = skin(0x7a4a30, 2);
const BAMBOO = skin(0xb89a52, 2);
const RAIL = skin(0xaab4c0, 0);
const TOWERS = [skin(0x9ab0c8, 0, Tile.Glass), skin(0x7c90a8, 0, Tile.Glass), skin(0xb8a888, 0, Tile.Deco)];
const WALLS = [0xd8c8b8, 0xc4d0c8, 0xe0c0b0, 0xc8c8c0];
/**
 * The airliner that passes low now and then (kit/sky.ts), picture only. It flies the way of the street, over the back row
 * of the tall flats, so that from above it never hides the street: its height (the lowest of it just under 18, over the tallest roof at 15), its row,
 * how far past the ends of the field it comes and goes (a house out there stands 17 high), blocks a second, and seconds from one pass to the next.
 */
export const FLIGHT = { y: G + 16, z: 1, past: 110, speed: 28, every: [30, 60] } as const;

/** Rows of lit windows as bands around a tower. */
function lit(kit: Kit, x: number, z: number, y0: number, y1: number, half: number, step: number): void {
  for (let y = y0; kit.fine && y < y1; y += step) slab(kit, x, z, y, y + 0.25, half + 0.0625, half + 0.0625, LIT, LIT, true);
}

/** A tall slim tower with a crown of claws. */
function clawed(kit: Kit): void {
  const { x, z } = TALL;
  steps(kit, x, z, G, [[3, 4.5], [20, 3], [28, 2.75], [34, 2.375]], SILVER, EDGE);
  lit(kit, x, z, G + 6, G + 20, 3, 4);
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

/** The building on the Peak that is wider at the top than under it, its windows lit. */
function lookout(kit: Kit): void {
  const { x, z } = LOOKOUT;
  const y = kit.ground(x, z);
  solid(kit, x, z, y - 3, y + 6, 1.5, 1.5, SILVER);
  solid(kit, x, z, y + 6, y + 7, 3.5, 2, LIT, EDGE, true);
  solid(kit, x, z, y + 7, y + 8.5, 4.5, 2.5, EDGE, DARK, true);
  for (const s of [-1, 1]) slab(kit, x + s * 4.5, z, y + 8.5, y + 9.5, 0.5, 2.5, EDGE, DARK);
}

/** The double-ended ferry: a green hull, a white deck with lit windows, and a red funnel. */
function ferry(kit: Kit, x: number, z: number): void {
  const y = G - 1;
  solid(kit, x, z, y - 0.25, y + 1, 4, 1.25, skin(0x2f6f4a, 0), EDGE);
  slab(kit, x, z, y + 1, y + 1.375, 3.25, 1, EDGE);
  slab(kit, x, z, y + 1.375, y + 1.75, 3.125, 0.9375, LIT, LIT, true);
  slab(kit, x, z, y + 1.75, y + 2, 3.25, 1, EDGE, skin(0x2f6f4a, 0), true);
  slab(kit, x, z, y + 2, y + 3, 0.375, 0.375, RED, DARK);
}

/** A junk with a high stern and three red battened sails. */
function junk(kit: Kit, x: number, z: number): void {
  const y = G - 1;
  solid(kit, x, z, y - 0.25, y + 0.75, 3, 1, WOOD);
  slab(kit, x - 2.5, z, y + 0.75, y + 1.75, 0.875, 0.875, WOOD);
  slab(kit, x + 3.25, z, y + 0.25, y + 1, 0.375, 0.5, WOOD);
  for (const [at, tall, half] of [[-1.5, 5, 0.875], [0.5, 7, 1.125], [2.5, 4, 0.75]]) {
    slab(kit, x + at, z, y + 0.75, y + tall + 0.5, 0.0625, 0.0625, DARK);
    for (let n = 1.5; n + 0.75 <= tall; n += 0.875) {
      const w = half * (1 - (n / tall) * 0.4);
      slab(kit, x + at, z, y + n, y + n + 0.75, w, 0.125, RED, RED, true);
    }
  }
}

/** The food stalls of the kit on the cover that the rules have there, their counters towards the middle of the street. */
const FOOD_STALLS = STALLS.map((area): Shell => ({
  area,
  parts(fine) {
    const [x0, x1, z0, z1] = area;
    const { parts } = stall({ ...KIT_STALLS.foodStall, depth: z1 - z0 + 1, width: x1 - x0 + 1, height: STALL_TOP - G }, fine);
    return placed(parts, (x0 + x1 + 1) / 2, G, (z0 + z1 + 1) / 2, z0 > (STREET[0] + STREET[1]) / 2 ? 1 : 3);
  },
}));

/** Four bamboo legs under each thing that hangs low over its area. */
function legs(kit: Kit): void {
  for (const [x0, x1, z0, z1] of SCAFFOLDS) {
    for (const x of [x0 + 0.125, x1 + 0.875]) {
      for (const z of [z0 + 0.125, z1 + 0.875]) slab(kit, x, z, G, SCAFFOLD_BOTTOM, 0.0625, 0.0625, BAMBOO);
    }
  }
}

/** The track runs on past both ends of the map, under rails like those on it. */
function linesOutside(kit: Kit): void {
  const middle = (TRAM_LANES[0] + TRAM_LANES[1] + 1) / 2;
  for (const [from, to] of [[-300, 0], [MAP_W, MAP_W + 300]]) {
    for (const z of [middle - 0.625, middle + 0.5]) kit.box(from, to, G, G + 0.125, z, z + 0.125, RAIL);
  }
}

/** The street, the promenade and the harbour run on past the ends of the field. */
const ALONG = [-300, 400, STREET[0] - 1, STREET[1] + 2] as const;
const HARBOUR = [-300, 400, QUAY - 3, 400] as const;
const TOWN_FREE = clearOf(ALONG, HARBOUR, ...[TALL, PRISM].map(({ x, z }) => [x - 6, x + 6, z - 6, z + 6] as const));
const streets = town((x) => x >= 29 && x < 35);

export const hongkong: Theme = {
  mood: [0x27305a, 0xbcc8f4, 1.5, 0x574a70],
  weather: 'clear',
  sky: 'overcast',
  shells: FOOD_STALLS,
  landmarks: [{ ...TALL, top: G + 36.5 }, { ...PRISM, top: G + 39 }],
  look: {
    weathering: 'wet',
    walls: { [Block.Concrete]: WALLS, [Block.Brick]: [0xc8a898, 0xa8b8b8, 0xd8c890] },
    roofs: [0x6a6c70, 0x58605c], plain: true,
    signs: [0xff3a5c, 0x2fd0c8, 0xffc83a, 0xc85aff, 0x4aff7a],
    low: { [Block.Metal]: { body: 0x2b2634, band: 0xff3a5c, top: [0x2fd0c8, 0xffc83a] } }, // a sign that lies in the street
  },
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    if (z >= QUAY) return { kind: Block.Water, h: G - 1 };
    if (z >= STREET[0] && z <= STREET[1]) return { kind: z >= TRAM_LANES[0] && z <= TRAM_LANES[1] ? Block.Rail : Block.Road, h: G };
    if (z >= QUAY - 1) return { kind: Block.Stone, h: G };
    if (z < -CLEAR - 24) {
      // The Peak, highest behind the middle of the field.
      const up = Math.min(1, (-CLEAR - 24 - z) / 30);
      const peak = Math.max(0, 1 - Math.abs(x - MIDDLE.x) / 110);
      const h = d > 150 ? 0 : up * peak * (16 + waves(x, z, 20, 170 + noise.seed) * 14);
      return { kind: Block.Grass, h: G + Math.round(h) };
    }
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    clawed(kit);
    prism(kit);
    lookout(kit);
    skyline(kit, -34, -CLEAR - 8, 15, 9, 10, 22, TOWERS, 172);
    if (kit.fine) skyline(kit, -30, -CLEAR - 18, 15, 9, 14, 26, TOWERS, 173);
    townhouses(kit, 7, 14, [1, 0], { walls: WALLS, free: (x0, x1, z0, z1) => z1 < QUAY && TOWN_FREE(x0, x1, z0, z1) });
    ringRoad(kit, { free: clearOf(ALONG, HARBOUR) });
    trees(kit, 7, 0.45, 175, (_x, z) => z < -CLEAR - 26 && z > -FAR);
    linesOutside(kit);
    legs(kit);
    ferry(kit, 40, MAP_D + 9);
    junk(kit, 15, MAP_D + 20);
  },
};
