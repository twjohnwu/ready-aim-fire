// What stands about on a quay, one cell each: a forklift, its forks along +x, and a bollard with a rope around it.
import { GLASS, TYRE } from '../outskirts';
import { type Model, Parts } from './model';

export interface ForkliftParams {
  body: number;
  mast: number;
  /** The colour of the crate on its forks. */
  crate: number;
}

export interface BollardParams {
  iron: number;
  rope: number;
}

const PIXEL = 1 / 16;

export function forklift({ body, mast, crate }: ForkliftParams, fine = true): Model {
  const parts = new Parts();
  for (const x of [-0.25, 0.0625]) {
    if (fine) parts.pair(x - 0.125, x + 0.125, 0, 0.25, 0.1875, 0.3125, TYRE);
    else parts.box(x - 0.125, x + 0.125, 0, 0.25, -0.3125, 0.3125, TYRE);
  }
  parts.box(-0.4375, 0.125, 0.1875, 0.5, -0.25, 0.25, body);
  // The cage over the seat, open to all sides.
  if (fine) {
    for (const x of [-0.375, 0]) parts.pair(x, x + PIXEL, 0.5, 1.1875, 0.125, 0.1875, mast);
    parts.box(-0.25, -0.125, 0.5, 0.75, -0.125, 0.125, mast);
  } else parts.box(-0.3125, 0, 0.5, 1.1875, -0.1875, 0.1875, GLASS);
  parts.box(-0.4375, 0.125, 1.1875, 1.25, -0.25, 0.25, body);
  parts.pair(0.1875, 0.25, 0.0625, 1.375, 0.0625, 0.1875, mast);
  parts.box(0.25, 0.5, 0.1875, 0.25, -0.1875, 0.1875, mast);
  parts.box(0.25 + PIXEL, 0.5, 0.25, 0.625, -0.25, 0.25, crate);
  return { parts: parts.list };
}

export function bollard({ iron, rope }: BollardParams, fine = true): Model {
  const parts = new Parts();
  parts.slab(0, 0, 0, 0.125, 0.3125, 0.3125, iron);
  parts.slab(0, 0, 0.125, 0.5, 0.1875, 0.1875, iron);
  parts.slab(0, 0, 0.5, 0.6875, 0.3125, 0.25, iron);
  if (fine) parts.slab(0, 0, 0.1875, 0.3125, 0.25, 0.25, rope);
  return { parts: parts.list };
}

export const PORT = {
  forklift: { body: 0xe8a61c, mast: 0x2f3338, crate: 0xa9794a },
  bollard: { iron: 0x2f3338, rope: 0xcbb98a },
} satisfies { forklift: ForkliftParams; bollard: BollardParams };
