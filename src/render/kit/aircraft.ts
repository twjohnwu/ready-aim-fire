// The aircraft of an airport, plain and without markings: a fighter jet and a helicopter, both facing +x.
import { GLASS, TYRE } from '../outskirts';
import { type Model, Parts } from './model';

export interface FighterParams {
  body: number;
  /** Of its nozzle and the legs of its wheels. */
  dark: number;
}

export interface HelicopterParams {
  body: number;
  /** Of its rotors and skids. */
  dark: number;
}

const PIXEL = 1 / 16;

export function fighterJet({ body, dark }: FighterParams, fine = true): Model {
  const parts = new Parts();
  for (const [x, z] of [[1.5, 0], [-1, -0.375], [-1, 0.375]]) parts.slab(x, z, 0, 0.5, 0.0625, 0.0625, TYRE);
  parts.box(-2.5, 2, 0.5, 1.125, -0.5, 0.5, body);
  parts.box(2, 3, 0.625, 1, -0.25, 0.25, body);
  // Swept wings, in two steps, and the tail planes.
  parts.pair(-1.25, 0.25, 0.75, 0.875, 0.5, 1.5, body);
  parts.pair(-1.25, -0.5, 0.75, 0.875, 1.5, 2.25, body);
  parts.pair(-2.75, -2, 0.75, 0.875, 0.5, 1.25, body);
  parts.pair(-2.5, -1.75, 1.125, 2, 0.25, 0.25 + PIXEL * 2, body);
  parts.box(-3, -2.5, 0.625, 1, -0.25, 0.25, dark);
  if (fine) {
    parts.box(0.75, 1.75, 1.125, 1.375, -0.25, 0.25, GLASS);
    parts.box(3, 3 + PIXEL * 2, 0.75, 0.875, -PIXEL, PIXEL, dark);
  }
  return { parts: parts.list };
}

export function helicopter({ body, dark }: HelicopterParams, fine = true): Model {
  const parts = new Parts();
  parts.pair(-1, 1.5, 0, 0.125, 0.625, 0.75, dark);
  if (fine) for (const x of [-0.5, 1]) parts.pair(x, x + 0.125, 0.125, 0.5, 0.625, 0.75, dark);
  else parts.box(-0.25, 0.25, 0.125, 0.5, -0.25, 0.25, dark);
  parts.box(-0.75, 1.5, 0.5, 1.5, -0.75, 0.75, body);
  parts.box(1.5, 2.25, 0.625, 1.25, -0.5, 0.5, GLASS);
  // The boom with its fin and small rotor, and the great rotor on its mast.
  parts.box(-3, -0.75, 1, 1.25, -0.125, 0.125, body);
  parts.box(-3, -2.625, 1.25, 2, -PIXEL, PIXEL, body);
  parts.box(0.125, 0.375, 1.5, 1.75, -0.125, 0.125, dark);
  parts.box(-2.25, 2.75, 1.75, 1.8125, -0.125, 0.125, dark);
  parts.box(0.125, 0.375, 1.75, 1.8125, -2.5, 2.5, dark);
  if (fine) parts.box(-2.875, -2.75, 0.875, 1.75, 0.125, 0.1875, dark);
  return { parts: parts.list };
}

export const AIRCRAFT = {
  fighterJet: { body: 0x848c94, dark: 0x3a3f45 },
  helicopter: { body: 0x6c7a5c, dark: 0x2f3338 },
} satisfies { fighterJet: FighterParams; helicopter: HelicopterParams };
