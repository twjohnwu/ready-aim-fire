// Famous buildings that stand on a map's slabs (overhead.ts): the arch of Paris and the pearl tower of Shanghai. Both are built
// from the ground up to the top of their slabs, and as wide as the cells of those, so that a shot strikes about what it sees.
import { Block } from '../../contract';
import { type Model, Parts } from './model';

export interface ArchParams {
  /** Of its walls, of the plinth, cornice and caps, and of the sunk reliefs. */
  stone: number;
  trim: number;
  relief: number;
}

export interface PearlParams {
  concrete: number;
  /** Of its spheres, and the band of windows around the great one. */
  pearl: number;
  band: number;
}

const PIXEL = 1 / 16;

/**
 * Six along x, the way through it, and twelve across. From y 0, a block under the lawn, up to 10: the way between the piers is
 * open to 5 at its sides and 6 in its middle.
 */
export function arcDeTriomphe({ stone, trim, relief }: ArchParams, fine = true): Model {
  const parts = new Parts();
  for (const s of [-1, 1]) {
    /** A box of one pier, `from` to `to` out from the middle of the way. */
    const pier = (half: number, y0: number, y1: number, from: number, to: number, color: number) => (
      parts.box(-half, half, y0, y1, Math.min(s * from, s * to), Math.max(s * from, s * to), color)
    );
    pier(3, 0, 1.5, 3, 6, trim);
    pier(2.875, 1.5, 5, 3, 5.875, stone);
    pier(3, 5, 5.5, 3, 6, trim);
    pier(2.875, 5.5, 8, 3, 5.875, stone);
    pier(2.875, 5, 8, 2, 3, stone); // the haunch of the vault
    if (!fine) continue;
    for (const face of [-1, 1]) {
      const [a, b] = [Math.min(face * 2.875, face * (2.875 + PIXEL)), Math.max(face * 2.875, face * (2.875 + PIXEL))];
      parts.box(a, b, 2, 4.5, s * 4.5 - 0.75, s * 4.5 + 0.75, relief);
      parts.box(a, b, 6, 7.25, s * 4.25 - 1, s * 4.25 + 1, relief);
    }
  }
  parts.box(-2.875, 2.875, 6, 8, -2, 2, stone);
  parts.box(-3, 3, 8, 8.5, -6, 6, trim);
  parts.box(-2.75, 2.75, 8.5, 9.75, -5.75, 5.75, stone);
  parts.box(-2.875, 2.875, 9.75, 10, -5.875, 5.875, trim);
  if (fine) {
    for (const face of [-1, 1]) {
      const at = (from: number, to: number) => [Math.min(face * from, face * to), Math.max(face * from, face * to)] as const;
      parts.box(...at(2.875, 3), 6, 6.75, -0.25, 0.25, trim); // the keystone
      for (let z = -4.5; z <= 4.5; z += 1.5) parts.box(...at(2.75, 2.75 + PIXEL), 8.75, 9.5, z - 0.5, z + 0.5, relief);
    }
  }
  return { parts: parts.list, stops: Block.Sand };
}

/** Four wide and 16 high: slanting legs, the great sphere, three shafts to a smaller one, and a mast with a third. */
export function pearlTower({ concrete, pearl, band }: PearlParams, fine = true): Model {
  const parts = new Parts();
  // The legs lean in, in steps.
  const steps = fine ? [[0, 1.75, 1.8125], [1.75, 3.5, 1.4375], [3.5, 5, 1.0625]] : [[0, 2.5, 1.625], [2.5, 5, 1.125]];
  for (const [y0, y1, out] of steps) {
    for (const x of [-out, out]) for (const z of [-out, out]) parts.slab(x, z, y0, y1, 0.1875, 0.1875, concrete);
  }
  /** Layers of two crossed boxes, round from above too. */
  const sphere = (layers: readonly (readonly [number, number, number])[]) => {
    for (const [y0, y1, half] of layers) {
      if (!fine) parts.slab(0, 0, y0, y1, half * 0.875, half * 0.875, pearl);
      else {
        parts.slab(0, 0, y0, y1, half, half * 0.625, pearl);
        parts.slab(0, 0, y0, y1, half * 0.625, half, pearl);
      }
    }
  };
  sphere([[4.75, 5.5, 1.25], [5.5, 6.25, 1.75], [6.25, 7.25, 2], [7.25, 8, 1.75], [8, 8.5, 1.25]]);
  if (fine) parts.slab(0, 0, 6.625, 6.875, 1.3125, 1.3125, band);
  for (const [x, z] of fine ? [[-0.5, -0.375], [0.5, -0.375], [0, 0.5]] : [[0, 0]]) {
    parts.slab(x, z, 8.5, 11, fine ? 0.1875 : 0.5, fine ? 0.1875 : 0.5, concrete);
  }
  sphere([[11, 11.5, 0.875], [11.5, 12.625, 1.375], [12.625, 13.125, 0.875]]);
  parts.slab(0, 0, 13.125, 14.25, 0.1875, 0.1875, concrete);
  sphere([[14.25, 14.875, 0.5]]);
  parts.slab(0, 0, 14.875, 16, PIXEL, PIXEL, concrete);
  return { parts: parts.list, stops: Block.Concrete };
}

export const LANDMARKS = {
  arcDeTriomphe: { stone: 0xdccfb0, trim: 0xc4b494, relief: 0xa8987a },
  pearlTower: { concrete: 0xd4d8dc, pearl: 0xc8507a, band: 0xffd9e4 },
} satisfies { arcDeTriomphe: ArchParams; pearlTower: PearlParams };
