// A steel beam in the slings of a building crane: an I in section, along x, the slings going up from it to one hook over its
// middle. The crane itself is scenery of its map.
import { Block } from '../../contract';
import { type Model, Parts } from './model';

export interface SteelBeamParams {
  length: number;
  steel: number;
  sling: number;
}

export function steelBeam({ length, steel, sling }: SteelBeamParams, fine = true): Model {
  const parts = new Parts();
  const half = length / 2;
  for (const y of [0, 0.75]) parts.box(-half, half, y, y + 0.25, -0.5, 0.5, steel);
  parts.box(-half, half, 0.25, 0.75, -0.125, 0.125, steel);
  if (fine) for (let x = -half + 1; x < half; x += 1.5) parts.box(x, x + 0.125, 0.25, 0.75, -0.375, 0.375, steel);
  // Each sling in steps, from near an end of the beam up to the hook.
  const steps = fine ? 8 : 3;
  const out = half - 1;
  for (const side of [-1, 1]) {
    for (let n = 0; n < steps; n++) {
      const [from, to] = [out * (1 - n / steps), out * (1 - (n + 1) / steps)];
      const [a, b] = [Math.min(side * from, side * to), Math.max(side * from, side * to)];
      parts.box(a, b, 1 + n / steps, 1 + (n + 1) / steps, -0.0625, 0.0625, sling, sling, 'sling');
    }
  }
  return { parts: parts.list, stops: Block.Metal };
}

export const CRANE = {
  steelBeam: { length: 8, steel: 0xb5432f, sling: 0x2f3338 },
} satisfies Record<string, SteelBeamParams>;
