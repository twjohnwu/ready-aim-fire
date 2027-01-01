// The port under a grey sky: the sea to the east and the south, halls and stacks of containers inland, and the floating crane
// that holds the ship over the field.
import { Block, MAP_D, MAP_W } from '../../contract';
import { CONTAINER, SHIP, TUNNEL, TUNNEL_BOTTOM } from '../../sim/maps/warehouse';
import { outBy } from '../beyond';
import { KIT } from '../kit';
import { type Part, Parts } from '../kit/model';
import { stamp } from '../kit/place';
import { CLEAR, G, type Kit, mod, ringRoad, shed, SHEET, STEEL } from '../outskirts';
import { skin } from '../skins';
import { Tile } from '../textures';
import { clearOf, lattice, slab, solid, steps, type Theme } from './parts';

/** The quay goes on so far past the edge of the field; from there on it is sea. */
const QUAY = 2;
export const isSea = (x: number, z: number) => x >= MAP_W + QUAY || z >= MAP_D + QUAY;
const SEA = [[MAP_W, 400, -300, 400], [-300, 400, MAP_D, 400]] as const;

/** The foot of the crane, on its barge beside the ship, and how high its jib goes over that. */
const CRANE = { x: MAP_W + 21, z: (SHIP[2] + SHIP[3] + 1) / 2 };
export const JIB = G + 14;
/** Where the slings of the kit's ship go up. */
export const SLINGS = [SHIP[0] + 3.875, SHIP[1] + 1 - 3.375];
/** Cranes that unload ships, on the quay north of the field, and the light at the end of the breakwater. */
const GANTRIES = [{ x: MAP_W - 7, z: -25 }, { x: MAP_W - 7, z: -52 }] as const;
const LIGHT = { x: 18, z: MAP_D + 27 };
/** Freighters on their way, far out. */
const SHIPS = [{ x: 44, z: MAP_D + 38, yaw: 0 }, { x: MAP_W + 44, z: 40, yaw: Math.PI / 2 }] as const;

const YELLOW = skin(0xd8a52a, 0);
const RED = skin(0xb8432f, 0);
const WHITE = skin(0xe6e4dc, 1);
const DARK = skin(0x2f3338, 0);
const HULL = skin(0x4a5058, 1);
const LAMP = skin(0xffe9a8, 0);
const RUST = skin(0x8a5a40, 1);
const SHEET_TILE = skin(0xffffff, 0, Tile.Metal);
/** What hangs over the field: thin and dark, so that from above it hides nothing and marks nothing. */
const CABLE = skin(0x3a3e44, 0);
const THIN = 1 / 32;
/** As the containers on the field have them. */
const PAINT = [0xb8432f, 0x2f6fa8, 0x3f8a55, 0xd98a2b, 0xc9ccca, 0x2f8f94].map((c) => skin(c, 1));

/** A tower on a barge, its jib out over the ship; what is over the field is picture only, as are the slings. */
function crane(kit: Kit): void {
  const { x, z } = CRANE;
  const y = kit.ground(x, z);
  solid(kit, x + 1, z, y - 0.5, y + 1.25, 6, 5, HULL, STEEL);
  lattice(kit, x, z, y + 1.25, JIB, 2.5, 1.25, 0.3125, 5, [YELLOW]);
  solid(kit, x + 4.5, z, y + 1.25, y + 4, 1.75, 2.5, WHITE, DARK);
  solid(kit, x, z, JIB, JIB + 7, 0.75, 0.75, YELLOW, YELLOW, true);
  const end = SLINGS[0] - 1.5;
  for (const side of [-0.625, 0.625]) {
    kit.box(MAP_W, x + 5, JIB, JIB + 0.25, z + side - 0.125, z + side + 0.125, YELLOW, YELLOW, true);
    kit.box(end, MAP_W, JIB, JIB + 0.125, z + side - THIN, z + side + THIN, CABLE, CABLE, true);
    for (let at = end; kit.fine && at < x - 1; at += 3) {
      const over = at < MAP_W;
      slab(kit, at + 0.125, z + side, JIB + (over ? 0.125 : 0.25), JIB + 1.25, over ? THIN : 0.125, over ? THIN : 0.0625, over ? CABLE : YELLOW);
    }
  }
  kit.box(MAP_W, x, JIB + 1.25, JIB + 1.5, z - 0.125, z + 0.125, YELLOW, YELLOW, true);
  kit.box(end, MAP_W, JIB + 1.25, JIB + 1.3125, z - THIN, z + THIN, CABLE, CABLE, true);
  slab(kit, x + 4, z, JIB - 1.5, JIB, 1, 1, DARK, DARK, true); // the counterweight
  for (const at of SLINGS) slab(kit, at, z, JIB - 0.25, JIB + 0.25, 0.0625, 0.625, CABLE, CABLE, true);
  // The stay from the top of the tower down to the jib, in steps.
  for (let n = 0; kit.fine && n < 10; n++) {
    slab(kit, x - 1.5 - n * 2.5, z, JIB + 6.5 - n * 0.5, JIB + 6.625 - n * 0.5, 1.25, 0.0625, DARK, DARK, true);
  }
}

/** Four legs over the quay, a long arm out over the water, and a peak from which it hangs. */
function gantry(kit: Kit, { x, z }: { x: number; z: number }): void {
  const y = kit.ground(x, z);
  for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) slab(kit, x + sx * 3, z + sz * 3.5, y, y + 14, 0.375, 0.375, RED);
  for (const side of [-1, 1]) slab(kit, x, z + side * 3.5, y + 6, y + 6.5, 3, 0.25, RED, RED, true);
  slab(kit, x + 8, z, y + 14, y + 15, 16, 0.75, RED, RED, true);
  slab(kit, x, z, y + 14, y + 14.75, 3.375, 3.875, RED, RED, true);
  solid(kit, x + 3, z, y + 15, y + 21, 0.375, 2, RED, RED, true);
  slab(kit, x - 4, z, y + 15, y + 17, 2, 1.5, WHITE, DARK);
  for (let n = 0; kit.fine && n < 8; n++) slab(kit, x + 4.5 + n * 2.25, z, y + 20.5 - n * 0.625, y + 20.625 - n * 0.625, 1.125, 0.0625, DARK, DARK, true);
}

/** The breakwater with its light, red and white. */
function light(kit: Kit): void {
  const { x, z } = LIGHT;
  const y = kit.ground(x, z);
  solid(kit, x - 9, z, y - 0.5, y + 1.5, 12, 2, STEEL);
  for (let n = 0; n < 5; n++) solid(kit, x, z, y + 1.5 + n * 3, y + 4.5 + n * 3, 1.5 - n * 0.125, 1.5 - n * 0.125, n % 2 ? WHITE : RED, WHITE);
  steps(kit, x, z, y + 16.5, [[0.5, 1.5], [2, 0.75]], LAMP);
  solid(kit, x, z, y + 18.5, y + 19.5, 1, 1, RED, RED, true);
}

/** Containers of the size of those on the field, on top of each other. */
function stack(kit: Kit, x: number, z: number, layers: number, r: number): void {
  const y = kit.ground(x, z);
  const { high } = CONTAINER;
  const [long, wide] = [CONTAINER.long / 2, CONTAINER.wide / 2];
  for (let n = 0; n < layers; n++) slab(kit, x, z, y + n * high, y + (n + 1) * high - 0.0625, long, wide, PAINT[Math.floor(r * 6 + n * 2.5) % PAINT.length]);
  kit.stops(x - long, x + long, z - wide, z + wide, y + layers * high, Block.Metal);
}

/** Inland, a hall or an array of stacks to every yard. */
function yards(kit: Kit): void {
  const [wide, deep] = [22, 18];
  const reach = kit.fine ? 80 : 44;
  const free = clearOf(...SEA, ...GANTRIES.map(({ x, z }) => [x - 7, x + 7, z - 6, z + 6] as const));
  for (let z0 = -CLEAR - deep * 4; z0 < MAP_D; z0 += deep) {
    for (let x0 = -CLEAR - wide * 4; x0 < MAP_W; x0 += wide) {
      const isInside = x0 + wide > -CLEAR && z0 + deep > -CLEAR;
      if (isInside || outBy(x0 + wide / 2, z0 + deep / 2) > reach || !free(x0, x0 + wide - 2, z0, z0 + deep - 2)) continue;
      const r = kit.chance(x0, z0, 170);
      if (r < 0.45) {
        shed(kit, x0 + 1, x0 + 19, z0 + 2, z0 + 14, 4 + Math.floor(r * 100) % 3, kit.fine ? SHEET : SHEET_TILE, r < 0.2 ? RUST : STEEL);
        continue;
      }
      for (let n = 0; n < (kit.fine ? 9 : 3); n++) {
        const q = kit.chance(x0 + n, z0, 171);
        if (q < 0.8) stack(kit, x0 + 4 + (n % 3) * 6, z0 + 4 + Math.floor(n / 3) * 5, 1 + Math.floor(q * 5), q);
      }
    }
  }
}

/** How deep a freighter lies in the water. */
const DRAUGHT = 0.75;

/** The ship of the kit as it swims: without the slings, its keel under water. */
function freighter(kit: Kit, { x, z, yaw }: (typeof SHIPS)[number]): void {
  const { parts, ...ship } = KIT.hangingShip.build(kit.fine);
  const afloat = parts.filter(({ tag }) => !tag?.startsWith('hanger')).map((part) => ({ ...part, y0: part.y0 - DRAUGHT, y1: part.y1 - DRAUGHT }));
  stamp(kit, { ...ship, parts: afloat }, x, z, yaw);
}

/**
 * The roof of the cargo tunnel as containers, like its walls: two end to end in each of two rows, ribbed, with darker rails
 * between them.
 */
function tunnelRoof(): Part[] {
  const [x0, x1, z0, z1] = TUNNEL;
  const [long, wide] = [(x1 + 1 - x0) / 2, (z1 + 1 - z0) / 2];
  const [bottom, top] = [TUNNEL_BOTTOM, TUNNEL_BOTTOM + CONTAINER.high];
  const parts = new Parts();
  for (let n = 0; n < 4; n++) {
    const [x, z] = [x0 + (n % 2) * long, z0 + Math.floor(n / 2) * wide];
    const paint = PAINT[[0, 1, 2, 3][n]];
    parts.box(x + 0.0625, x + long - 0.0625, bottom, top - 0.0625, z + 0.0625, z + wide - 0.0625, paint, paint, 'container');
    for (let at = x + 0.25; at < x + long - 0.25; at += 0.5) parts.box(at, at + 0.25, bottom, top, z + 0.0625, z + wide - 0.0625, paint);
    for (const at of [x, x + long - 0.125]) parts.box(at, at + 0.125, bottom, top + 0.0625, z, z + wide, DARK, DARK, 'frame');
  }
  return parts.list;
}

export const warehouse: Theme = {
  shells: [{ area: TUNNEL, cracks: 'top', parts: tunnelRoof }],
  mood: [0xa8b4c0, 0xe4e8f0, 1.7, 0x54585c],
  weather: 'clear',
  sky: 'overcast',
  landmarks: [{ ...CRANE, top: JIB + 7 }, ...GANTRIES.slice(0, 1).map((at) => ({ ...at, top: G + 21 })), { ...LIGHT, top: G + 18.5 }],
  look: {
    walls: { [Block.Concrete]: [0xc8c4b8, 0xb4b8bc, 0xd0c8b4], [Block.Brick]: [0x9a5a44] },
    roofs: [0x6a7076, 0x7a6a5c], plain: true, sheds: true,
  },
  land(x, z, d, edge) {
    if (d < 1) return edge;
    if (isSea(x, z)) return { kind: Block.Water, h: G - 1 };
    if (x >= MAP_W - QUAY || z >= MAP_D - 1) return { kind: Block.Stone, h: G };
    return { kind: d >= CLEAR - 4 && d < CLEAR ? Block.Road : Block.Concrete, h: G };
  },
  dress(kit) {
    crane(kit);
    for (const at of GANTRIES) gantry(kit, at);
    light(kit);
    yards(kit);
    for (const ship of SHIPS) freighter(kit, ship);
    stamp(kit, KIT.riverBoat.build(kit.fine), -14, MAP_D + 8);
    ringRoad(kit, { free: clearOf(...SEA) });
    // Along the edge of the quay, and what stands about on the open strip inland.
    const bollard = KIT.bollard.build(kit.fine);
    for (let z = -14; z < MAP_D; z += 4) stamp(kit, bollard, MAP_W + 1.25, z);
    for (let x = -14; x < MAP_W; x += 4) stamp(kit, bollard, x, MAP_D + 1.25);
    for (const [x, z, yaw] of [[14, -5, 0], [37, -8, 1], [-6, 12, 3], [-7, 30, 0]]) stamp(kit, KIT.forklift.build(kit.fine), x, z, (yaw * Math.PI) / 2);
    for (let n = 0; kit.fine && n < 9; n++) {
      const x = 4 + n * 6 + mod(n * 7, 5);
      const side = 0.375 + mod(n * 3, 4) / 16;
      slab(kit, x, -3.5 - mod(n * 5, 4), G, G + side * 2, side, side, skin(0xa9794a, 2));
    }
  },
};
