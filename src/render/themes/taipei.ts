import { Block, MAP_D, MAP_W } from '../../contract';
import type { Part } from '../kit/model';
import { CROSSING_TANK, MAIN_ROAD, SIDE_ROAD, STALL, STALL_COLUMNS, STALL_ROWS, STATIONS } from '../../sim/maps/taipei';
import { building, CLEAR, G, hills, type Kit, mod, ringRoad, STEEL, town, townhouses, trees, TYRE } from '../outskirts';
import { type Skin, skin } from '../skins';
import { clearOf, slab, solid, steps, type Theme, wheel } from './parts';

const TOWER = { x: 52, z: -28 };
const HOTEL = { x: 8, z: -58 };
const WHEEL = { x: MAP_W + 30, z: 10, r: 11 };
/** The river along the bottom, from and to; the side road goes over it. */
export const RIVER = [MAP_D + CLEAR + 2, MAP_D + CLEAR + 18] as const;
const BRIDGE = [SIDE_ROAD[0], SIDE_ROAD[1] + 1] as const;
/** The row of houses with neon signs behind the north of the field: x from and to, and the z of their fronts. */
const SIGNED = { from: -14, to: 38, front: -18 };

const JADE = skin(0x4f9a8c, 1);
const DARK = skin(0x2f6f68, 1);
const PALE = skin(0xb8d0c4, 1);
const TIP = skin(0xd8dcd8, 0);
const RED = skin(0xc0392b, 1);
const GOLD = skin(0xe8b84a, 1);
const RIM = skin(0xe8ecf4, 0);
const CABINS = [skin(0xff5a5a, 0), skin(0x5ad0ff, 0), skin(0xffe066, 0)];
const WIRE = skin(0x2b2b2e, 0);
const LANTERN = skin(0xff4030, 0);
const LAMP = skin(0xffe2a0, 0);
const NEON_COLOURS = [0xff3b6b, 0x3bd8ff, 0xffd23b, 0x5aff8a];
const NEON = NEON_COLOURS.map((c) => skin(c, 0));
/** For whoever wins: from where on the tower the fireworks go up, and in the colours of the signs, lanterns and lamps (kit/sky.ts). */
export const FIREWORKS = { from: { x: TOWER.x, y: G + 34.5, z: TOWER.z }, colours: [...NEON_COLOURS, 0xff4030, 0xffe2a0] };
const SCOOTERS = [0xd8423a, 0x2f7fd0, 0xf4efe2, 0x2f9aa0].map((c) => skin(c, 0));
const WALLS = [0xc9c2b4, 0xb9a48e, 0xa8b8b0];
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

/** The palace hotel on its hill: a red hall of pillars under two golden roofs. */
function hotel(kit: Kit): void {
  const { x, z } = HOTEL;
  const y = kit.ground(x, z);
  solid(kit, x, z, y - 5, y + 1, 11, 5, PALE);
  solid(kit, x, z, y + 1, y + 8, 9, 3.5, RED);
  for (let n = -4; kit.fine && n <= 4; n++) slab(kit, x + n * 2, z + 3.75, y + 1, y + 8, 0.25, 0.25, GOLD);
  solid(kit, x, z, y + 8, y + 9, 11, 5, GOLD, GOLD, true);
  solid(kit, x, z, y + 9, y + 11, 6, 3, RED, GOLD);
  solid(kit, x, z, y + 11, y + 12, 8, 4, GOLD, GOLD, true);
  solid(kit, x, z, y + 12, y + 13, 5, 2, GOLD);
}

/**
 * The big wheel with coloured cabins, turned to face the field: the shared one with x and z swapped. Each of its boxes is
 * handed to `take`, which is told whether it is of the legs, a cabin or else of what goes round.
 */
function layWheel(kit: Kit, take: (piece: 'leg' | 'cabin' | 'round', ...box: Parameters<Kit['box']>) => void): void {
  const { x, z, r } = WHEEL;
  const turned: Kit = {
    ...kit,
    box: (x0, x1, y0, y1, z0, z1, side, roof, bottom) => {
      // Only the legs stand wholly beside the wheel, and only the cabins are of their colour and that deep.
      const piece = z0 > z + 0.5 ? 'leg' : side === CABINS[1] && z1 - z0 > 0.5 ? 'cabin' : 'round';
      take(piece, x + z0 - z, x + z1 - z, y0, y1, z + x0 - x, z + x1 - x, side, roof, bottom);
    },
    stops: (x0, x1, z0, z1, top, kind) => kit.stops(x + z0 - z, x + z1 - z, z + x0 - x, z + x1 - x, top, kind),
  };
  const y = kit.ground(x, z);
  wheel(turned, x, z, y, r, RIM, CABINS[1]);
  // Lights around it in other colours, over the cabins that the shared wheel hangs.
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    slab(turned, x + Math.cos(a) * (r - 0.75), z - 0.375, y + r + 1.5 + Math.sin(a) * (r - 0.75), y + r + 1.875 + Math.sin(a) * (r - 0.75), 0.25, 0.125, CABINS[i % 3]);
  }
}

/** Of the wheel the scenery has the legs alone: the rest turns, and is drawn by kit/sky.ts. */
function ferrisWheel(kit: Kit): void {
  layWheel(kit, (piece, ...box) => {
    if (piece === 'leg') kit.box(...box);
  });
}

/** What turns of the wheel, measured from its hub, the cabins apart so that they can be kept upright. */
export function turningWheel(fine: boolean): { hub: { x: number; y: number; z: number }; parts: Part[]; cabins: Part[] } {
  const hub = { x: WHEEL.x, y: G + WHEEL.r + 1.5, z: WHEEL.z };
  const parts: Part[] = [];
  const cabins: Part[] = [];
  const kit: Kit = {
    fine, seed: 0, snow: false, chance: () => 0, ground: () => G, box: () => {}, flat: () => {}, stops: () => {},
  };
  layWheel(kit, (piece, x0, x1, y0, y1, z0, z1, side: Skin, roof = side) => {
    if (piece === 'leg') return;
    (piece === 'cabin' ? cabins : parts).push({
      x0: x0 - hub.x, x1: x1 - hub.x, y0: y0 - hub.y, y1: y1 - hub.y, z0: z0 - hub.z, z1: z1 - hub.z, side, roof,
    });
  });
  return { hub, parts, cabins };
}

/** A scooter with its rider, along the bridge. */
function scooter(kit: Kit, x: number, z: number, y: number, r: number): void {
  for (const at of [-0.375, 0.375]) slab(kit, x, z + at, y, y + 0.375, 0.125, 0.1875, TYRE);
  slab(kit, x, z, y + 0.25, y + 0.625, 0.1875, 0.4375, SCOOTERS[Math.floor(r * SCOOTERS.length)]);
  if (!kit.fine) return;
  slab(kit, x, z, y + 0.625, y + 1.125, 0.1875, 0.1875, WIRE);
  slab(kit, x, z, y + 1.125, y + 1.5, 0.1875, 0.1875, SCOOTERS[Math.floor(r * 17) % SCOOTERS.length]);
  slab(kit, x, z - 0.5, y + 0.5, y + 0.6875, 0.125, 0.0625, LAMP);
}

/** The bridge over the river, its deck thick with scooters coming up to the side road. */
function bridge(kit: Kit): void {
  const [x0, x1] = BRIDGE;
  const [z0, z1] = [RIVER[0] - 2, RIVER[1] + 2];
  for (const x of [x0, x1 - 0.25]) {
    kit.box(x, x + 0.25, G + 0.5, G + 0.75, z0, z1, STEEL, STEEL, true);
    for (let z = z0; z <= z1; z += 4) kit.box(x, x + 0.25, G - 1, G + 0.5, z, z + 0.25, STEEL);
  }
  const [lane, gap] = kit.fine ? [1.5, 2] : [3, 4];
  for (let n = 0, x = x0 + 0.75; x < x1 - 0.5; n++, x += lane) {
    for (let z = z0 + 1 + (n % 2); z < z1 - 1; z += gap) scooter(kit, x, z, G, kit.chance(Math.floor(x), Math.floor(z), 130));
  }
}

/** Houses that show their signs to the field. */
function signedRow(kit: Kit): void {
  const { from, to, front } = SIGNED;
  for (let n = 0, x = from; x < to; n++, x += 9) {
    const r = kit.chance(n, 0, 131);
    const storeys = 5 + Math.floor(r * 4);
    building(kit, x, x + 8, front - 8, front, storeys, 0, r, WALLS);
    for (const [at, k] of [[x + 1.5, 0], [x + 5.5, 2]]) {
      slab(kit, at, front + 0.1875, G + 1.5, G + storeys - 0.5, 0.5, 0.1875, NEON[(n + k) % NEON.length]);
    }
    slab(kit, x + 4, front + 0.125, G + 1, G + 1.5, 2.5, 0.125, NEON[(n + 1) % NEON.length]);
  }
}

// What stands on the field here is picture only: shots and vehicles pass through it.

/** A wire between two posts with red lanterns under it. */
function lanterns(kit: Kit, x0: number, x1: number, z: number): void {
  const top = G + 3.5;
  for (const x of [x0, x1]) slab(kit, x, z, G, top, 0.0625, 0.0625, WIRE);
  kit.box(x0, x1, top - 0.0625, top, z - 0.0625, z, WIRE, WIRE, true);
  for (let x = x0 + 1; x < x1; x += kit.fine ? 1.5 : 3) slab(kit, x, z, top - 0.5, top - 0.125, 0.1875, 0.1875, LANTERN, LANTERN, true);
}

/** Over the lanes of the two night markets: the north-western one and, turned, the south-eastern one. */
function marketLanterns(kit: Kit): void {
  // A post one cell beyond the stalls at each end.
  const [from, to] = [STALL_COLUMNS[0] - 1, STALL_COLUMNS[3] + STALL.long + 1];
  for (const z of STALL_ROWS.map((row) => row + 3.5)) {
    lanterns(kit, from, to, z);
    lanterns(kit, MAP_W - to, MAP_W - from, MAP_D - z);
  }
}

/** A petrol pump for scooters with its sign, on the cell behind the tank. */
function pump(kit: Kit, x: number, z: number): void {
  slab(kit, x, z, G, G + 1.25, 0.3125, 0.1875, SCOOTERS[0]);
  slab(kit, x, z, G + 0.875, G + 1.0625, 0.1875, 0.25, LAMP, LAMP, true);
  slab(kit, x + 0.4375, z, G, G + 2.25, 0.0625, 0.0625, STEEL);
  slab(kit, x + 0.4375, z, G + 2.25, G + 2.75, 0.375, 0.0625, NEON[2], NEON[2], true);
}

/** The traffic lights at the crossing. */
function trafficLights(kit: Kit): void {
  for (const [x, z] of [[SIDE_ROAD[0] - 0.5, MAIN_ROAD[0] - 0.5], [SIDE_ROAD[1] + 1.5, MAIN_ROAD[1] + 1.5]]) {
    slab(kit, x, z, G, G + 3, 0.0625, 0.0625, STEEL);
    slab(kit, x, z, G + 3, G + 3.75, 0.1875, 0.1875, WIRE, WIRE, true);
    slab(kit, x, z, G + 3.25, G + 3.5, 0.25, 0.25, NEON[3], NEON[3], true);
  }
}

const free = clearOf(
  [TOWER.x - 9, TOWER.x + 9, TOWER.z - 9, TOWER.z + 9],
  [SIGNED.from - 1, SIGNED.to + 8, SIGNED.front - 10, SIGNED.front + 2],
  [HOTEL.x - 14, HOTEL.x + 14, HOTEL.z - 8, HOTEL.z + 8],
  [WHEEL.x - 6, WHEEL.x + 6, WHEEL.z - WHEEL.r - 3, WHEEL.z + WHEEL.r + 3],
  [-300, 400, RIVER[0] - 1, RIVER[1] + 1],
  [BRIDGE[0] - 1, BRIDGE[1] + 1, MAP_D + CLEAR, 400],
);
const streets = town((x) => x >= SIDE_ROAD[0] && x <= SIDE_ROAD[1]);

export const taipei: Theme = {
  mood: [0x26304e, 0xc4ccff, 1.25, 0x4a4260],
  weather: 'rain',
  stands: { [Block.Sand]: 'stall', [Block.Metal]: 'cab', [Block.Stone]: 'garbage' },
  landmarks: [{ ...TOWER, top: G + 46.5 }],
  look: {
    walls: { [Block.Brick]: [0xb5452e], [Block.Concrete]: [0xc4c4bc, 0xb0b8b8, 0xc8b49c, 0xc9c2b4] },
    roofs: [0x8a9a8c, 0x9a9a94, 0x7a5a4c], plain: true, arcade: true,
    signs: [0xe8482e, 0xf2b431, 0x2fae6a, 0x2f7fd0],
    low: {
      [Block.Sand]: { body: 0x8a5a34, band: 0xffd98a, top: [0xd8423a, 0xf4efe2] }, // the stalls
      [Block.Metal]: { body: 0xf2c21c, band: 0x26303a, top: [0xf2c21c, 0xe0ac14] }, // the cars, drawn as cabs
      [Block.Stone]: { body: 0xf2c21c, band: 0x24272c, top: [0xe8b414, 0xf4f4ee] }, // the garbage truck
    },
  },
  land(x, z, d, edge, noise) {
    const onBridge = x >= BRIDGE[0] && x < BRIDGE[1] && z >= MAP_D + CLEAR;
    if (onBridge && z < RIVER[1] + 2) return { kind: Block.Road, h: G };
    if (z >= RIVER[0] && z < RIVER[1]) return { kind: Block.Water, h: G - 1 };
    // Green hills close the town off to the north.
    if (z < -44) return { kind: Block.Grass, h: G + Math.round(Math.min(1, (-44 - z) / 24) * 10 + hills(x, z, d, noise, 5)) };
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    stacked(kit);
    hotel(kit);
    ferrisWheel(kit);
    signedRow(kit);
    townhouses(kit, 5, 10, [0, 0, 1], {
      walls: WALLS, free: (x0, x1, z0, z1) => z0 > -43 && free(x0, x1, z0, z1),
    });
    ringRoad(kit);
    bridge(kit);
    trees(kit, 9, 0.6, 121, (x, z) => z < -48 && (Math.abs(x - HOTEL.x) > 14 || Math.abs(z - HOTEL.z) > 10));
    // Lamps of the far bank, mirrored in the river.
    for (let x = -40; kit.fine && x < MAP_W + 40; x += 7) {
      if (mod(x - BRIDGE[0], 100) < 7) continue;
      slab(kit, x, RIVER[1] + 0.5, G, G + 2.5, 0.0625, 0.0625, STEEL);
      slab(kit, x, RIVER[1] + 0.5, G + 2.5, G + 2.875, 0.25, 0.25, LAMP, LAMP, true);
    }
    marketLanterns(kit);
    for (const [x, z] of [...STATIONS, CROSSING_TANK]) pump(kit, x + 0.5, z - 0.5);
    trafficLights(kit);
  },
};
