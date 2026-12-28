// Small things, one cell each: beach umbrella, bush, fence, café table and parasol.
import { type Model, Parts } from './model';

export interface UmbrellaParams {
  stripes: readonly [number, number];
  height: number;
}

export interface BushParams {
  leaves: readonly [number, number];
  height: number;
}

export interface FenceParams {
  wood: number;
  /** The top of the upper rail, lighter than the wood, so that the line reads from straight above. */
  cap: number;
  /** A corner runs from the middle of the cell to +x and to +z; a straight piece along x. */
  corner?: boolean;
}

export interface CafeTableParams {
  top: number;
  chairs: number;
  /** Left out for a table without one. */
  parasol?: UmbrellaParams;
}

const POLE = 0xd8d8d2;
const IRON = 0x3a3d42;
const FLOWER = 0xf2e0e8;
const CUP = 0xf4efe2;
const PIXEL = 1 / 16;

/** Pole and striped canopy; the stripes are strips side by side. */
function canopy(parts: Parts, { stripes, height }: UmbrellaParams, fine: boolean): void {
  parts.slab(0, 0, 0, height - 0.25, PIXEL, PIXEL, POLE);
  const n = fine ? 6 : 2;
  const edge = [0.3125, 0.4375, 0.5, 0.5, 0.4375, 0.3125];
  for (let i = 0; i < n; i++) {
    const [z0, z1] = [-0.5 + i / n, -0.5 + (i + 1) / n];
    const x = fine ? edge[i] : 0.4375;
    parts.box(-x, x, height - 0.3125, height - 0.1875, z0, z1, stripes[i % 2]);
    if (fine && i > 0 && i < n - 1) parts.box(-x + 0.1875, x - 0.1875, height - 0.1875, height - 0.0625, z0, z1, stripes[i % 2]);
  }
  parts.slab(0, 0, height - (fine ? 0.0625 : 0.1875), height, 0.0625, 0.0625, POLE);
}

export function umbrella(params: UmbrellaParams, fine = true): Model {
  const parts = new Parts();
  canopy(parts, params, fine);
  return { parts: parts.list };
}

export function bush({ leaves: [dark, light], height }: BushParams, fine = true): Model {
  const parts = new Parts();
  parts.slab(0, 0, 0, height * 0.75, 0.375, 0.375, dark, light);
  if (fine) {
    parts.slab(0.0625, -0.0625, height * 0.375, height, 0.25, 0.25, light);
    parts.slab(-0.25, 0.1875, 0, height * 0.5, 0.25, 0.25, light);
    parts.slab(0.25, 0.25, 0, height * 0.375, 0.1875, 0.1875, dark, light);
    for (const [x, z] of [[0.125, -0.125], [0, 0.0625]]) parts.slab(x, z, height - PIXEL, height + PIXEL, PIXEL, PIXEL, FLOWER);
  }
  return { parts: parts.list };
}

export function fence({ wood, cap, corner = false }: FenceParams, fine = true): Model {
  const parts = new Parts();
  /** A run of rails and posts from `from` to `to` along x, or along z. */
  const run = (from: number, to: number, alongX: boolean) => {
    const piece = (a0: number, a1: number, y0: number, y1: number, half: number) => (
      alongX ? parts.box(a0, a1, y0, y1, -half, half, wood) : parts.box(-half, half, y0, y1, a0, a1, wood)
    );
    if (fine) piece(from, to, 0.25, 0.375, PIXEL);
    // The upper rail lies over the posts, twice as wide as they are. In a corner, the two stop short of its post.
    const [a0, a1] = [corner ? 0.125 : from, to];
    if (alongX) parts.box(a0, a1, 0.6875, 0.8125, -0.125, 0.125, wood, cap);
    else parts.box(-0.125, 0.125, 0.6875, 0.8125, a0, a1, wood, cap);
    piece(to - 0.125, to, 0, 0.75, 0.0625);
    if (!corner) piece(from, from + 0.125, 0, 0.75, 0.0625);
    if (fine) piece((from + to) / 2 - PIXEL, (from + to) / 2 + PIXEL, 0, 0.6875, 2 * PIXEL);
  };
  if (corner) {
    run(0, 0.5, true);
    run(0, 0.5, false);
    parts.slab(0, 0, 0, 0.875, 0.125, 0.125, wood, cap);
  } else run(-0.5, 0.5, true);
  return { parts: parts.list };
}

export function cafeTable({ top, chairs, parasol }: CafeTableParams, fine = true): Model {
  const parts = new Parts();
  if (parasol) canopy(parts, parasol, fine);
  else parts.slab(0, 0, 0, 0.5, PIXEL, PIXEL, IRON);
  parts.slab(0, 0, 0.5, 0.5625, 0.1875, 0.1875, top);
  for (const s of [-1, 1]) {
    const x = s * 0.3125;
    parts.slab(x, 0, 0.3125, 0.375, 0.125, 0.125, chairs);
    parts.slab(s * 0.40625, 0, 0.375, 0.75, 0.03125, 0.125, chairs);
    if (fine) {
      for (const [dx, dz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) parts.slab(x + dx * PIXEL, dz * PIXEL * 1.5, 0, 0.3125, PIXEL / 2, PIXEL / 2, IRON);
    } else parts.slab(x, 0, 0, 0.3125, PIXEL, PIXEL, IRON);
  }
  if (fine) {
    parts.slab(0, 0, 0, PIXEL, 0.125, 0.125, IRON);
    parts.slab(0.125, 0.0625, 0.5625, 0.625, PIXEL / 2, PIXEL / 2, CUP);
  }
  return { parts: parts.list };
}

const BEACH: UmbrellaParams = { stripes: [0xe8482e, 0xf4efe2], height: 1.75 };
const SHADE: UmbrellaParams = { stripes: [0x2f6f52, 0xf4efe2], height: 1.75 };

export const PROPS = {
  umbrella: BEACH,
  parasol: SHADE,
  bush: { leaves: [0x3c7c34, 0x4f9440], height: 0.75 },
  fence: { wood: 0x9c7a50, cap: 0xe6cf9a },
  fenceCorner: { wood: 0x9c7a50, cap: 0xe6cf9a, corner: true },
  cafeTable: { top: 0xf4efe2, chairs: 0x2f6f52, parasol: SHADE },
} satisfies {
  umbrella: UmbrellaParams; parasol: UmbrellaParams; bush: BushParams; fence: FenceParams; fenceCorner: FenceParams;
  cafeTable: CafeTableParams;
};
