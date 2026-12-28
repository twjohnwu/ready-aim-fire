// Landmarks to dress a building of the rules: `width` along x, `depth` along z and `height` are its
// footprint and height, and the origin is the middle of the footprint. The door is at +x.
import { Block } from '../../contract';
import { shade } from '../skins';
import { type Model, Parts } from './model';

export interface Footprint {
  width: number;
  depth: number;
  height: number;
}

export interface BellTowerParams extends Footprint {
  stone: number;
  roof: number;
}

export interface WindmillParams extends Footprint {
  shape: 'round' | 'square';
  wall: number;
  cap: number;
  /** From the hub to the end of a sail; the tips may pass the top and the sides of the tower. */
  sail: number;
}

export interface BarnParams extends Footprint {
  wall: number;
  roof: number;
}

const BELL = 0xd8a830;
const BEAM = 0x5a3a20;
const DOOR = 0x6a4628;
const SLIT = 0x2a2c30;
const BAND = 0xd8d0bc;
const CLOTH = 0xf0ead8;
const SPAR = 0x6a5038;
const WHITE = 0xf4efe2;
/** The ridge and the eaves of a barn: light lines that draw its roof from above. */
const TRIM = 0xe8dcc0;
const PIXEL = 1 / 16;

export function bellTower({ width, depth, height, stone, roof }: BellTowerParams, fine = true): Model {
  const parts = new Parts();
  const w = width / 2;
  const d = depth / 2;
  const floor = Math.round(height * 0.56);
  const eaves = height - 2;

  parts.slab(0, 0, 0, floor, w - 0.125, d - 0.125, stone);
  parts.slab(0, 0, floor, floor + 0.25, w, d, BAND);
  // The belfry is open: four pillars, and the bell between them.
  const pillar = Math.min(w, d) * 0.3;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    parts.slab(sx * (w - 0.125 - pillar / 2), sz * (d - 0.125 - pillar / 2), floor + 0.25, eaves, pillar / 2, pillar / 2, stone);
  }
  parts.box(-0.125, 0.125, eaves - 0.25, eaves, -d + 0.25, d - 0.25, BEAM);
  parts.slab(0, 0, eaves - 1.25, eaves - 0.25, 0.375, 0.375, BELL, BELL, 'bell');
  parts.slab(0, 0, eaves - 1.4375, eaves - 1.25, 0.5, 0.5, BELL, BELL, 'bell');
  parts.slab(0, 0, eaves, eaves + 0.25, w, d, BAND);
  const tiers = fine ? 4 : 2;
  for (let n = 0; n < tiers; n++) {
    const half = 1 - (n + 0.5) / (tiers + 0.5);
    parts.slab(0, 0, eaves + 0.25 + (n * 1.75) / tiers, eaves + 0.25 + ((n + 1) * 1.75) / tiers, w * half, d * half, roof);
  }
  if (fine) {
    parts.slab(0, 0, eaves - 1.5 - PIXEL, eaves - 1.4375, PIXEL, PIXEL, SLIT);
    parts.box(w - 0.1875, w, 0, 1.5, -0.375, 0.375, DOOR);
    for (const y of [2.25, 3.75]) {
      if (y + 0.75 >= floor) break;
      parts.box(w - 0.1875, w, y, y + 0.75, -0.125, 0.125, SLIT);
      for (const s of [-1, 1]) parts.box(-0.125, 0.125, y, y + 0.75, s < 0 ? -d : d - 0.1875, s < 0 ? -d + 0.1875 : d, SLIT);
    }
    for (const y of [0, floor - 1]) parts.slab(0, 0, y, y + 0.25, w - PIXEL, d - PIXEL, BAND);
  }
  return { parts: parts.list, stops: Block.Stone };
}

export function windmill({ width, depth, height, shape, wall, cap, sail }: WindmillParams, fine = true): Model {
  const parts = new Parts();
  const w = width / 2 - 0.25;
  const d = depth / 2 - 0.25;
  const top = height - 1;
  const tiers = fine ? 4 : 2;
  for (let n = 0; n < tiers; n++) {
    const taper = 1 - (0.3 * n) / tiers;
    const [y0, y1] = [(top * n) / tiers, (top * (n + 1)) / tiers];
    if (shape === 'square') parts.slab(0, 0, y0, y1, w * taper, d * taper, wall);
    else {
      // Two crossed boxes to a tier, as the balls of the themes.
      parts.slab(0, 0, y0, y1, w * taper, d * taper * 0.65, wall);
      parts.slab(0, 0, y0, y1, w * taper * 0.65, d * taper, wall);
    }
  }
  parts.slab(0, 0, top, top + 0.5, w * 0.85, d * 0.85, cap);
  parts.slab(0, 0, top + 0.5, height, w * 0.5, d * 0.5, cap);
  const hub = { x: width / 2 - 0.1875, y: height - 1.5, z: 0 };
  // The axle that carries the sails.
  parts.box(0, hub.x, hub.y - 0.125, hub.y + 0.125, -0.125, 0.125, BEAM);
  if (fine) {
    parts.box(w - 0.25, w + PIXEL, 0, 1.1875, -0.3125, 0.3125, DOOR);
    parts.box(-0.25, 0.25, top * 0.5 + PIXEL, top * 0.5 + 0.5, -d * 0.9 - PIXEL, d * 0.9 + PIXEL, SLIT);
  }

  const sails = new Parts();
  sails.box(-PIXEL, 3 * PIXEL, -0.25, 0.25, -0.25, 0.25, BEAM);
  // Four arms, each with its cloth on the side that follows.
  for (const [dy, dz] of [[1, 0], [0, -1], [-1, 0], [0, 1]]) {
    const arm = (a0: number, a1: number, c0: number, c1: number, color: number, x0: number, x1: number) => {
      const [y0, y1] = [dy * a0 - dz * c0, dy * a1 - dz * c1].sort((a, b) => a - b);
      const [z0, z1] = [dz * a0 + dy * c0, dz * a1 + dy * c1].sort((a, b) => a - b);
      sails.box(x0, x1, y0, y1, z0, z1, color, color, 'sail');
    };
    arm(0.25, sail, -0.0625, 0.0625, SPAR, 0, 0.125);
    arm(0.625, sail, 0.0625, 0.5625, CLOTH, 0, PIXEL);
    if (fine) for (let a = 0.625; a < sail; a += 0.5) arm(a, a + PIXEL, 0.0625, 0.5625, SPAR, PIXEL, 2 * PIXEL);
  }
  return { parts: parts.list, stops: Block.Stone, sails: { hub, parts: sails.list } };
}

export function barn({ width, depth, height, wall, roof }: BarnParams, fine = true): Model {
  const parts = new Parts();
  const x = width / 2;
  const z = depth / 2;
  const eaves = height * 0.5;
  const rise = height - eaves;
  parts.slab(0, 0, 0, eaves, x - 0.125, z - 0.125, wall);
  // A gambrel: steep below, flat above. Each step is gable wall between two strips of roof.
  const steps = fine
    ? [[0, 0.25, 1], [0.25, 0.5, 0.86], [0.5, 0.65, 0.72], [0.65, 0.8, 0.52], [0.8, 0.9, 0.3]]
    : [[0, 0.5, 0.9], [0.5, 0.9, 0.55]];
  // One slope is in the light and the other in shade, so that the two sides are told apart from above.
  const shaded = shade(roof, 0.7);
  steps.forEach(([from, to, share], n) => {
    const [y0, y1, out] = [eaves + rise * from, eaves + rise * to, z * share];
    parts.slab(0, 0, y0, y1, x - 0.125, out - 0.25, wall, shaded);
    parts.box(-x, x, y0, y1, out - 0.25, out, n === 0 ? TRIM : roof);
    parts.box(-x, x, y0, y1, -out, 0.25 - out, n === 0 ? TRIM : shaded);
  });
  parts.slab(0, 0, eaves + rise * 0.9, height, x, z * 0.18, TRIM);
  const door = Math.min(z - 0.5, 1);
  const tall = eaves * 0.8;
  parts.box(x - 0.1875, x - PIXEL, 0, tall, -door, door, WHITE);
  if (fine) {
    for (const s of [-1, 1]) parts.box(x - PIXEL, x, 0.125, tall - 0.125, s < 0 ? -door + 0.125 : 0.0625, s < 0 ? -0.0625 : door - 0.125, wall);
    parts.box(x - 0.1875, x - PIXEL, eaves + rise * 0.25, eaves + rise * 0.55, -0.3125, 0.3125, WHITE);
    for (const sx of [-1, 1]) parts.pair(sx * (x - 0.125) - PIXEL, sx * (x - 0.125) + PIXEL, 0, eaves - PIXEL, z - 0.25, z - PIXEL, WHITE);
  }
  return { parts: parts.list, stops: Block.Brick };
}

export const BUILDING_PRESETS = {
  bellTower: { width: 3, depth: 3, height: 9, stone: 0xb4ab98, roof: 0x8a4a3a },
  windmill: { width: 3, depth: 3, height: 6, shape: 'round', wall: 0xe4dccc, cap: 0x7a4a34, sail: 3 },
  barn: { width: 6, depth: 4, height: 5, wall: 0xb23a30, roof: 0xa05030 },
} satisfies { bellTower: BellTowerParams; windmill: WindmillParams; barn: BarnParams };
