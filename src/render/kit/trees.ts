// Trees: a trunk with one of four crowns, and for Christmas lights and a star.
import { Block } from '../../contract';
import { type Model, Parts } from './model';

export interface TreeParams {
  trunk: number;
  crown: 'round' | 'cone' | 'palm' | 'flat';
  /** Width of the crown, and height of the whole tree without a star. */
  width: number;
  height: number;
  bark: number;
  leaves: readonly [number, number];
  decoration?: 'none' | 'christmas';
}

const BULBS = [0xff4038, 0xffd23c, 0x48a8ff, 0xfff6e0];
const STAR = 0xffe14a;
const NUT = 0x6a4a24;
const PIXEL = 1 / 16;

/** Height (from, to) and width as shares of the crown. */
const TIERS = {
  round: { fine: [[0, 0.25, 0.7], [0.25, 0.75, 1], [0.75, 1, 0.6]], low: [[0, 0.7, 1], [0.7, 1, 0.6]] },
  cone: {
    fine: [[0, 0.18, 1], [0.18, 0.34, 0.8], [0.34, 0.5, 0.76], [0.5, 0.66, 0.54], [0.66, 0.83, 0.42], [0.83, 1, 0.2]],
    low: [[0, 0.34, 1], [0.34, 0.66, 0.66], [0.66, 1, 0.33]],
  },
  flat: { fine: [[0, 0.3, 0.75], [0.3, 0.75, 1], [0.75, 1, 0.8]], low: [[0, 1, 1]] },
} as const;

export function tree(params: TreeParams, fine = true): Model {
  const { trunk, crown, width, height, bark, leaves: [dark, light] } = params;
  const parts = new Parts();
  const half = width / 2;
  const stem = width >= 3 && crown === 'cone' ? 0.3125 : 0.1875;

  if (crown === 'palm') {
    // The trunk bends a little, in steps.
    const n = fine ? 4 : 2;
    for (let i = 0; i < n; i++) {
      parts.slab((i * 0.25) / n - 0.125, 0, (trunk * i) / n, (trunk * (i + 1)) / n, stem, stem, bark);
    }
    const top = trunk;
    parts.slab(0.0625, 0, top, top + 0.375, 0.25, 0.25, light);
    // Fronds rise from the middle and hang at their ends.
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const reach = (from: number, to: number, y0: number, y1: number) => {
        const [x0, x1] = dx === 0 ? [-0.1875, 0.1875] : [dx * from, dx * to].sort((a, b) => a - b);
        const [z0, z1] = dz === 0 ? [-0.1875, 0.1875] : [dz * from, dz * to].sort((a, b) => a - b);
        parts.box(x0, x1, y0, y1, z0, z1, dark, light);
      };
      reach(0.25, half - 0.5, top + 0.25, top + 0.5);
      reach(half - 0.5, half, top, top + 0.3125);
      if (fine) reach(half - 0.25, half, top - 0.375, top);
    }
    if (fine) {
      for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) parts.slab(dx * 0.4375, dz * 0.4375, top + 0.1875, top + 0.4375, 0.25, 0.25, light);
      for (const [x, z] of [[0.3125, 0.125], [-0.1875, -0.25]]) parts.slab(x, z, top - 0.25, top - PIXEL, 0.125, 0.125, NUT);
    }
    return { parts: parts.list, stops: Block.Leaf };
  }

  const tall = height - trunk;
  parts.slab(0, 0, 0, trunk + (crown === 'flat' ? 0 : PIXEL), stem, stem, bark);
  if (crown === 'flat' && fine) {
    for (const s of [-1, 1]) {
      parts.slab(s * 0.3125, 0, trunk - 0.625, trunk - 0.375, 0.125, 0.125, bark);
      parts.slab(s * 0.4375, 0, trunk - 0.375, trunk, 0.0625, 0.0625, bark);
    }
  }
  const tiers = TIERS[crown][fine ? 'fine' : 'low'];
  // A lit tree keeps a pixel inside its width for the bulbs.
  const lit = params.decoration === 'christmas';
  const outer = lit ? half - PIXEL : half;
  tiers.forEach(([from, to, w], n) => {
    const r = Math.max(0.1875, outer * w);
    parts.slab(0, 0, trunk + tall * from, trunk + tall * to, r, r, n % 2 ? light : dark, light);
  });

  if (lit) {
    tiers.forEach(([from, , w], n) => {
      const r = Math.max(0.1875, outer * w);
      const y = trunk + tall * from + 0.25;
      const count = fine ? 8 : 2;
      for (let k = 0; k < count; k++) {
        const face = fine ? k % 4 : (n + k * 2) % 4;
        const along = fine ? (k < 4 ? -0.5 : 0.5) * r : 0;
        const [a, b] = [face % 2 ? along : (face === 0 ? r : -r), face % 2 ? (face === 1 ? r : -r) : along];
        parts.slab(a, b, y + (k % 3) * PIXEL * 2, y + (k % 3) * PIXEL * 2 + 0.125, PIXEL, PIXEL, BULBS[(n + k) % BULBS.length], undefined, 'light');
      }
    });
    parts.box(-0.0625, 0.0625, height, height + 0.5, -0.1875, 0.1875, STAR, STAR, 'star');
    if (fine) parts.box(-0.0625, 0.0625, height + 0.125, height + 0.3125, -0.3125, 0.3125, STAR, STAR, 'star');
  }
  return { parts: parts.list, stops: Block.Leaf };
}

export const TREES = {
  christmasTree: { trunk: 1, crown: 'cone', width: 3, height: 7.5, bark: 0x5a3a20, leaves: [0x1f5c34, 0x2c7442], decoration: 'christmas' },
  palm: { trunk: 4, crown: 'palm', width: 3, height: 4.5, bark: 0x9a7448, leaves: [0x2f8a3c, 0x48a84a] },
  planeTree: { trunk: 2.5, crown: 'flat', width: 3, height: 4.5, bark: 0xb0a084, leaves: [0x5a8f34, 0x73a844] },
} satisfies Record<string, TreeParams>;
