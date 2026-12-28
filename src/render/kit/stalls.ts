// Street stalls and carts. The customer's side is +x, so the counter runs along z.
import { Block } from '../../contract';
import { type Model, Parts } from './model';

export interface StallParams {
  /** Along x and along z, and to the top of the sign. */
  depth: number;
  width: number;
  height: number;
  /** The two colours of the awning's stripes. */
  awning: readonly [number, number];
  sign: number;
  counter: number;
  wheels?: boolean;
  lanterns?: boolean;
}

const POST = 0x5a4a3a;
const BOARD = 0xc9a46a;
const INK = 0x3a2a20;
const RUBBER = 0x1f2226;
const LANTERN = 0xe8382a;
const CAP = 0xf2c84a;
const GOODS = [0xd98a2b, 0x6fae4a, 0xc8342a, 0xf2e2b0];
const PIXEL = 1 / 16;

export function stall(params: StallParams, fine = true): Model {
  const { depth, width, height, sign, counter, awning } = params;
  const parts = new Parts();
  const x = depth / 2;
  const z = width / 2;
  const roof = height - 0.375;
  const foot = params.wheels ? 0.1875 : 0;
  const table = 0.75;

  parts.box(-x + 0.125, x - 0.125, foot, table, -z + 0.125, z - 0.125, counter);
  parts.box(-x + 0.0625, x - 0.0625, table, table + 0.0625, -z + 0.0625, z - 0.0625, BOARD);
  if (params.wheels) {
    for (const s of [-1, 1]) {
      const at = s * (z - 0.125);
      parts.box(-0.1875, 0.1875, 0, 0.375, at - PIXEL, at + PIXEL, RUBBER);
      if (fine) parts.box(-0.0625, 0.0625, 0.125, 0.25, at - 2 * PIXEL, at + 2 * PIXEL, POST);
    }
  }
  // Four posts, or two behind the counter in low quality.
  for (const px of fine ? [-x + 0.125, x - 0.1875] : [-x + 0.125]) {
    parts.pair(px, px + 0.0625, table + 0.0625, roof, z - 0.1875, z - PIXEL, POST);
  }
  const stripes = fine ? Math.max(4, Math.round(width * 4)) : 2;
  for (let n = 0; n < stripes; n++) {
    parts.box(-x, x - PIXEL, roof, roof + 0.125, -z + (n * width) / stripes, -z + ((n + 1) * width) / stripes, awning[n % 2]);
  }
  parts.box(x - 0.125, x, roof + 0.0625, height, -z + 0.1875, z - 0.1875, sign, sign, 'sign');

  if (params.lanterns) {
    const count = fine ? Math.round(width * 3) : 2;
    for (let n = 0; n < count; n++) {
      const at = -z + ((n + 0.5) * width) / count;
      parts.box(x - 0.25, x - 0.0625, roof - 0.1875, roof - PIXEL, at - 0.0625, at + 0.0625, LANTERN, LANTERN, 'lantern');
      if (fine) parts.box(x - 0.15625, x - 0.09375, roof - PIXEL, roof, at - PIXEL, at + PIXEL, CAP);
    }
  }
  if (fine) {
    for (let n = 0; n < 4; n++) {
      const at = -z + 0.25 + (n * (width - 0.5)) / 4;
      parts.box(-0.0625, x - 0.25, table + 0.0625, table + 0.1875, at, at + (width - 0.5) / 6, GOODS[n]);
    }
    // Strokes on the sign.
    for (let n = 0; n < 3; n++) {
      const at = -z + 0.3125 + (n * (width - 0.625)) / 3;
      parts.box(x - PIXEL, x + PIXEL, height - 0.1875, height - 0.0625, at, at + 0.125, INK);
    }
  }
  return { parts: parts.list, stops: Block.Wood };
}

export const STALLS = {
  nightMarketStall: { depth: 1, width: 2, height: 2.25, awning: [0xd8423a, 0xf4efe2], sign: 0xf2b431, counter: 0x8a5a34, lanterns: true },
  hotDogCart: { depth: 1, width: 1, height: 2, awning: [0xf2c21c, 0x2f7fd0], sign: 0xc8342a, counter: 0xc9ccd0, wheels: true },
  foodStall: { depth: 2, width: 2, height: 2.25, awning: [0x2f9a5a, 0xf4efe2], sign: 0xf4efe2, counter: 0x9c6b3c },
} satisfies Record<string, StallParams>;
