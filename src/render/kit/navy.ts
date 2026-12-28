// A battleship for the sea outside a field, a gun on the coast, a river boat, and a freighter in the slings of a crane. All look
// along +x. The origin of the ship and of the boat is at the waterline, that of the freighter under its keel.
import { Block } from '../../contract';
import { type Model, Parts } from './model';

export interface BattleshipParams {
  length: number;
  hull: number;
  deck: number;
}

export interface CoastalGunParams {
  concrete: number;
  gun: number;
}

export interface RiverBoatParams {
  length: number;
  hull: number;
  deck: number;
  cabin: number;
}

export interface HangingShipParams {
  length: number;
  hull: number;
  deck: number;
  house: number;
  /** The crates on its deck, by turns. */
  cargo: readonly [number, number];
}

const BOOT = 0x8a2a24;
const STEEL = 0x6a7078;
const DARK = 0x3a3e44;
const PORT = 0x1f2226;
const WHITE = 0xece6d8;
const PIXEL = 1 / 16;

export function battleship({ length, hull, deck }: BattleshipParams, fine = true): Model {
  const parts = new Parts();
  const bow = length / 2;
  const stern = -bow;
  // Lengthwise pieces of the hull and half their width: the bow comes to a point in steps.
  const pieces = fine
    ? [[stern, stern + 1, 1], [stern + 1, bow - 4, 1.5], [bow - 4, bow - 2.5, 1.25], [bow - 2.5, bow - 1.25, 0.875], [bow - 1.25, bow, 0.375]]
    : [[stern, bow - 3, 1.5], [bow - 3, bow, 0.75]];
  for (const [x0, x1, half] of pieces) {
    parts.box(x0, x1, 0, 0.25, -half, half, BOOT);
    parts.box(x0, x1, 0.25, 1.25, -half, half, hull, deck);
  }
  // Superstructure, funnel and mast, between the turrets.
  parts.box(-2, 1.5, 1.25, 2.25, -0.875, 0.875, hull, deck);
  parts.box(0, 1.25, 2.25, 3.25, -0.625, 0.625, hull);
  parts.box(-1.5, -0.5, 2.25, 3.75, -0.4375, 0.4375, STEEL, DARK);
  parts.box(0.5, 0.75, 3.25, 5, -0.125, 0.125, STEEL);
  if (fine) {
    parts.box(0.5, 0.75, 4.25, 4.375, -0.75, 0.75, STEEL);
    parts.box(1.25 - PIXEL, 1.25 + PIXEL, 2.75, 3, -0.5, 0.5, PORT);
    parts.box(-1.5 - PIXEL, -0.5 + PIXEL, 3.5, 3.75 - PIXEL, -0.5, 0.5, DARK);
    for (let x = stern + 1.5; x < bow - 4.5; x += 1) parts.box(x, x + 0.25, 0.75, 1, -1.5 - PIXEL, 1.5 + PIXEL, PORT);
  }
  // Two turrets: one forward, one aft, each pointing its barrels to its own end.
  for (const [x, way] of [[bow - 4.5, 1], [stern + 3.5, -1]]) {
    parts.slab(x, 0, 1.25, 2, 0.875, 0.75, STEEL, STEEL, 'turret');
    if (fine) parts.slab(x - way * 0.25, 0, 2, 2.25, 0.5, 0.5, STEEL, STEEL, 'turret');
    const [x0, x1] = [x + way * 0.875, x + way * 2.375].sort((a, b) => a - b);
    if (fine) parts.pair(x0, x1, 1.5, 1.75, 0.1875, 0.4375, DARK, 'barrel');
    else parts.box(x0, x1, 1.5, 1.75, -0.375, 0.375, DARK, DARK, 'barrel');
  }
  return { parts: parts.list, stops: Block.Metal };
}

export function coastalGun({ concrete, gun }: CoastalGunParams, fine = true): Model {
  const parts = new Parts();
  // A bunker open towards the sea: floor wall, two cheeks and a roof.
  parts.box(-1.5, 0.5, 0, 0.75, -1.5, 1.5, concrete);
  parts.pair(-1.5, 0.5, 0.75, 1.375, 0.5, 1.5, concrete);
  parts.box(-1.5, -0.75, 0.75, 1.375, -0.5, 0.5, PORT);
  parts.box(-1.5, 0.625, 1.375, 1.75, -1.5, 1.5, concrete);
  parts.box(-0.625, 1.5, 0.9375, 1.1875, -0.125, 0.125, gun, gun, 'barrel');
  if (fine) {
    parts.box(1.25, 1.5 - PIXEL, 0.875, 1.25, -0.1875, 0.1875, DARK);
    parts.box(-0.75, 0.25, 0.75, 1.25, -0.375, 0.375, DARK);
    parts.box(-1.25, 0.25, 1.75, 2, -1.25, 1.25, concrete);
    for (const s of [-1, 1]) parts.box(0.5, 1.25, 0, 0.375, s * 1 - 0.375, s * 1 + 0.375, 0xa6905f);
  }
  return { parts: parts.list, stops: Block.Concrete };
}

/** A steamer two blocks wide. */
export function riverBoat({ length, hull, deck, cabin }: RiverBoatParams, fine = true): Model {
  const parts = new Parts();
  const bow = length / 2;
  const stern = -bow;
  const pieces = fine
    ? [[stern, stern + 0.5, 0.75], [stern + 0.5, bow - 1.25, 1], [bow - 1.25, bow - 0.5, 0.75], [bow - 0.5, bow, 0.375]]
    : [[stern, bow - 1, 1], [bow - 1, bow, 0.5]];
  for (const [x0, x1, half] of pieces) {
    parts.box(x0, x1, 0, 0.25, -half, half, BOOT);
    parts.box(x0, x1, 0.25, 0.875, -half, half, hull, deck);
  }
  parts.box(stern + 1, bow - 2.25, 0.875, 1.625, -0.6875, 0.6875, cabin, WHITE);
  parts.box(bow - 3, bow - 2.25, 1.625, 2.25, -0.5, 0.5, cabin, WHITE);
  parts.box(stern + 1.5, stern + 2, 1.625, 2.75, -0.25, 0.25, hull, DARK);
  if (fine) {
    for (let x = stern + 1.375; x < bow - 2.5; x += 0.625) parts.box(x, x + 0.3125, 1.125, 1.4375, -0.75, 0.75, PORT);
    parts.box(bow - 2.25, bow - 2.1875, 1.8125, 2.0625, -0.375, 0.375, PORT);
    parts.box(stern + 1.4375, stern + 2.0625, 2.375, 2.5625, -0.3125, 0.3125, WHITE);
    parts.box(stern + 0.125, stern + 0.1875, 0.875, 1.75, -0.0625, 0.0625, DARK);
  }
  return { parts: parts.list, stops: Block.Metal };
}

/**
 * A freighter five blocks wide, its hold and its house four high, in two slings that go up out of it. What a stage takes away is
 * tagged: 'cargo' on the deck, and a 'hanger' for each sling, 'aft' and 'fore'.
 */
export function hangingShip({ length, hull, deck, house, cargo }: HangingShipParams, fine = true): Model {
  const parts = new Parts();
  const bow = length / 2;
  const stern = -bow;
  const pieces = fine
    ? [[stern, stern + 1, 2], [stern + 1, bow - 3, 2.5], [bow - 3, bow - 1.5, 2], [bow - 1.5, bow - 0.5, 1.25], [bow - 0.5, bow, 0.5]]
    : [[stern, bow - 2, 2.5], [bow - 2, bow, 1.25]];
  for (const [x0, x1, half] of pieces) {
    parts.box(x0, x1, 0, 1, -half, half, BOOT);
    parts.box(x0, x1, 1, 3.25, -half, half, hull, deck);
  }
  parts.box(stern + 1.25, stern + 3.25, 3.25, 4, -1.75, 1.75, house, WHITE);
  // Four stacks of crates along the hold, in two rows.
  for (const [n, x] of [stern + 4.5, stern + 6.25, stern + 8, stern + 9.75].entries()) {
    if (!fine && n % 2) continue;
    parts.box(x, x + (fine ? 1.5 : 3), 3.25, 3.9375, -1.75, -0.125, cargo[n % 2], undefined, 'cargo');
    parts.box(x, x + (fine ? 1.5 : 3), 3.25, 3.9375, 0.125, 1.75, cargo[(n + 1) % 2], undefined, 'cargo');
  }
  for (const [tag, x] of [['hanger aft', stern + 3.75], ['hanger fore', bow - 3.5]] as const) {
    const half = 2.5 + PIXEL;
    parts.box(x, x + 0.25, 0.5, 4, half, half + 0.125, DARK, DARK, tag);
    parts.box(x, x + 0.25, 0.5, 4, -half - 0.125, -half, DARK, DARK, tag);
    parts.box(x, x + 0.25, 4, 4.25, -half - 0.125, half + 0.125, DARK, DARK, tag);
    parts.box(x + 0.0625, x + 0.1875, 4.25, 10, -0.0625, 0.0625, DARK, DARK, tag);
    if (fine) parts.box(x - 0.0625, x + 0.3125, 4.25, 4.625, -0.1875, 0.1875, DARK, DARK, tag);
  }
  if (fine) {
    for (let z = -1.25; z < 1.5; z += 1) parts.box(stern + 3.25, stern + 3.25 + PIXEL, 3.5, 3.8125, z - 0.25, z + 0.25, PORT);
    for (let x = stern + 1.75; x < bow - 4; x += 1.5) parts.box(x, x + 0.375, 2.25, 2.625, -2.5 - PIXEL, 2.5 + PIXEL, PORT);
  }
  return { parts: parts.list, stops: Block.Metal };
}

export const NAVY = {
  battleship: { length: 16, hull: 0x8a9098, deck: 0x6f747a },
  coastalGun: { concrete: 0xa8a69c, gun: 0x4a4f56 },
  riverBoat: { length: 6, hull: 0x9c2f27, deck: 0xa9825a, cabin: 0xd9c9a4 },
  hangingShip: { length: 14, hull: 0x2f5d7c, deck: 0x8c6f4e, house: 0xd9d4c4, cargo: [0xb4552d, 0x4c7d4a] },
} satisfies { battleship: BattleshipParams; coastalGun: CoastalGunParams; riverBoat: RiverBoatParams; hangingShip: HangingShipParams };
