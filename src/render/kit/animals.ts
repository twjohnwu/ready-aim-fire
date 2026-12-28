// Four-legged animals. Each stays inside one cell and faces +x.
import { type Model, Parts } from './model';

export interface AnimalParams {
  /** The trunk, along x, up and across. */
  length: number;
  height: number;
  width: number;
  /** Height of the legs. */
  legs: number;
  body: number;
  head: number;
  horns?: 'none' | 'curled' | 'antlers';
  hump?: boolean;
  longEars?: boolean;
  longNeck?: boolean;
  wool?: boolean;
  spots?: boolean;
  /** A pale patch over the rump, to be seen from above. */
  rump?: number;
}

const HORN = 0xc9a86a;
const ANTLER = 0x8a6a44;
const SPOT = 0x2a2624;
const HOOF = 0x3a322c;
const MUZZLE = 0xe0a8a0;
const EYE = 0x17181a;
const PIXEL = 1 / 16;

export function animal(params: AnimalParams, fine = true): Model {
  const { length, height, width, legs, body, head, horns = 'none' } = params;
  const parts = new Parts();
  // The trunk sits back in the cell to leave room for the head.
  const back = -0.4375;
  const front = back + length;
  const top = legs + height;
  const half = width / 2;

  const leg = length > 0.5 ? 0.125 : 0.0625;
  const legColor = params.wool ? head : body;
  // Hooves lie under the legs, a toe longer.
  const hoof = fine && legs >= 0.25 ? PIXEL : 0;
  for (const x of [back + PIXEL, front - PIXEL - leg]) {
    if (fine) parts.pair(x, x + leg, hoof, legs, half - leg - PIXEL, half - PIXEL, legColor);
    else parts.box(x, x + leg, 0, legs, -half + PIXEL, half - PIXEL, legColor);
  }
  parts.box(back, front, legs, top, -half, half, body);
  if (params.wool && fine) {
    // Two crossed tufts make the fleece blocky all round.
    parts.box(back + PIXEL, front - PIXEL, legs + PIXEL, top - PIXEL, -half - PIXEL, half + PIXEL, body);
    parts.box(back + 2 * PIXEL, front - 2 * PIXEL, legs - PIXEL, top + PIXEL, -half + 2 * PIXEL, half - 2 * PIXEL, body);
    parts.box(back - PIXEL, back + PIXEL, top - 0.1875, top - PIXEL, -0.0625, 0.0625, body);
  }
  if (params.rump !== undefined) parts.box(back - PIXEL, back + 0.1875, top - PIXEL, top + PIXEL, -half - PIXEL, half + PIXEL, params.rump);
  if (params.hump) {
    const middle = back + length / 2;
    parts.box(middle - 0.1875, middle + 0.125, top, top + 0.1875, -half + PIXEL, half - PIXEL, body);
    if (fine) parts.box(middle - 0.125, middle + PIXEL, top + 0.1875, top + 0.3125, -half + 0.125, half - 0.125, body);
  }

  // Head: a box in front of the trunk, or on top of a neck.
  const long = Math.min(0.3125, 0.5 - front + 0.125);
  const wide = Math.min(Math.floor(half * 12) / 16, 0.125);
  const tall = Math.min(height * 0.75, 0.25);
  const x0 = front - 0.125;
  const x1 = x0 + long;
  let y0 = top - tall / 2;
  if (params.longNeck) {
    y0 = top + 0.4375;
    parts.box(x0 + PIXEL, x0 + 0.125, legs + height / 2, y0 + PIXEL, -0.0625, 0.0625, body);
  }
  const y1 = y0 + tall;
  parts.box(x0, x1, y0, y1, -wide, wide, head);
  if (params.wool && fine) parts.box(x0 - PIXEL, x0 + 0.125, y1 - PIXEL, y1 + PIXEL, -wide + PIXEL, wide - PIXEL, body);

  const ear = params.longEars ? 0.3125 : 0.0625;
  parts.pair(x0 + PIXEL, x0 + 0.125, y1, y1 + ear, wide - 0.0625, wide, params.wool ? head : body);

  if (horns === 'curled') {
    // Small on purpose: a merino must pass for a sheep at a glance.
    parts.pair(x0 + 2 * PIXEL, x0 + 0.1875, y1 - 0.125, y1 - PIXEL, wide, wide + PIXEL, HORN, 'horn');
    if (fine) parts.pair(x0 + 3 * PIXEL, x0 + 0.25, y1 - 0.1875, y1 - 0.125, wide, wide + PIXEL, HORN, 'horn');
  } else if (horns === 'antlers') {
    const at = x0 + 0.125;
    parts.pair(at, at + PIXEL, y1, y1 + 0.3125, wide, wide + PIXEL, ANTLER, 'horn');
    parts.pair(at, at + PIXEL, y1 + 0.1875, y1 + 0.25, wide + PIXEL, wide + 0.1875, ANTLER, 'horn');
    if (fine) {
      parts.pair(at, at + PIXEL, y1 + 0.25, y1 + 0.375, wide + 0.125, wide + 0.1875, ANTLER, 'horn');
      parts.pair(at + PIXEL, at + 0.1875, y1 + 0.125, y1 + 0.1875, wide, wide + PIXEL, ANTLER, 'horn');
    }
  }

  if (fine) {
    parts.pair(x1 - 0.125, x1 - PIXEL, y1 - 0.125, y1 - PIXEL, wide - PIXEL, wide + PIXEL / 2, EYE);
    if (params.spots) {
      const h = height;
      parts.box(back + 0.0625, back + 0.25, legs + h * 0.4, top - PIXEL, half - PIXEL, half + PIXEL, SPOT);
      parts.box(front - 0.25, front - 0.0625, legs + PIXEL, legs + h * 0.6, half - PIXEL, half + PIXEL, SPOT);
      parts.box(back + 0.1875, back + 0.4375, legs + PIXEL, legs + h * 0.55, -half - PIXEL, -half + PIXEL, SPOT);
      parts.box(back + 0.125, back + 0.3125, top - PIXEL, top + PIXEL, -half + 0.0625, 0.0625, SPOT);
      parts.box(x1 - PIXEL, x1 + PIXEL, y0 + PIXEL, y0 + 0.125, -wide + PIXEL, wide - PIXEL, MUZZLE);
    }
    if (hoof) for (const x of [back + PIXEL, front - PIXEL - leg]) {
      parts.pair(x, x + leg + PIXEL, 0, hoof, half - leg - PIXEL, half - PIXEL, HOOF);
    }
  }
  return { parts: parts.list };
}

const SHEEP: AnimalParams = {
  length: 0.625, height: 0.375, width: 0.5, legs: 0.25, body: 0xece8dc, head: 0x4a423c, wool: true,
};

export const ANIMALS = {
  sheep: SHEEP,
  merino: { ...SHEEP, horns: 'curled' },
  cow: { length: 0.6875, height: 0.4375, width: 0.5, legs: 0.375, body: 0xf2efe8, head: 0xe4ded4, spots: true },
  // Deer and rabbits are warmer and paler than the grass they stand on, and broad enough to be seen from above.
  deer: {
    length: 0.625, height: 0.25, width: 0.5, legs: 0.5, body: 0xc9702e, head: 0xd98a48, horns: 'antlers', rump: 0xfff4dc,
  },
  rabbit: { length: 0.4375, height: 0.25, width: 0.375, legs: 0.0625, body: 0xe8ded0, head: 0xf6f0e6, longEars: true },
  camel: { length: 0.625, height: 0.375, width: 0.375, legs: 0.6875, body: 0xc29a62, head: 0xcaa670, hump: true, longNeck: true },
} satisfies Record<string, AnimalParams>;
