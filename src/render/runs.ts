// The tram and the scooters that cross a map as a train does (mapscene.ts), of the blocks that the kit's models are made of.
// The front of each is at the origin and the rest behind it, along -z.
import * as THREE from 'three';
import type { RunKind } from '../contract';
import { object, placed } from './kit';
import { type Part, Parts } from './kit/model';
import type { Res } from './res';

type Crosser = Exclude<RunKind, 'train'>;

const [GREEN, CREAM, DARK, GLASS, LAMP] = [0x1f6b46, 0xece0bc, 0x23262a, 0xffe9a0, 0xfff4c8];
const TRAM_LENGTH = 7;
/** The two decks, narrower than the two lanes; the signs over the street hang 5 blocks up. */
const TRAM_WIDTH = 1.75;
export const TRAM_HEIGHT = 4.25;

/** Rows of scooters one behind another, blocks from one to the next, and where across the road one can be. */
const ROWS = 9;
const ROW = 1.75;
const ACROSS = [-2.375, -1.375, -0.375, 0.625, 1.625, 2.375];
const PAINTS = [0xd8423a, 0x2f7fd0, 0xf4efe2, 0x2f9aa0, 0xe8b23a];
const [TYRE, JACKET, TAIL] = [0x1c1d20, 0x3f4650, 0xff3a2c];

/** How long each is, from its front to its end, in blocks. */
export const RUN_LENGTH: Record<Crosser, number> = { tram: TRAM_LENGTH, scooters: ROWS * ROW };

/** A double-deck tram that looks along +x, its middle at the origin. */
function tram(): Part[] {
  const parts = new Parts();
  const [end, half] = [TRAM_LENGTH / 2, TRAM_WIDTH / 2];
  for (const x of [-1.75, 1.75]) parts.pair(x - 0.75, x + 0.75, 0, 0.5, half - 0.375, half - 0.125, DARK);
  parts.box(-end, end, 0.375, 1.25, -half, half, GREEN);
  parts.box(-end + 0.125, end - 0.125, 1.25, 2, -half + 0.0625, half - 0.0625, GLASS);
  parts.box(-end, end, 2, 2.75, -half, half, CREAM, GREEN);
  parts.box(-end + 0.125, end - 0.125, 2.75, 3.5, -half + 0.0625, half - 0.0625, GLASS);
  parts.box(-end, end, 3.5, 3.75, -half, half, GREEN);
  for (let x = -end; x < end; x += 1.125) {
    for (const y of [1.25, 2.75]) parts.pair(x, x + 0.25, y, y + 0.75, half - 0.125, half, y < 2 ? GREEN : CREAM);
  }
  for (const x of [-end, end - 0.125]) parts.box(x, x + 0.125, 1.25, 3.5, -0.0625, 0.0625, CREAM);
  parts.box(end, end + 0.0625, 0.75, 1, -0.125, 0.125, LAMP);
  parts.box(-0.5, 0.75, 3.75, TRAM_HEIGHT, -0.125, 0.125, DARK); // the pole, folded down under the signs
  return parts.list;
}

/** A scooter with its rider that looks along +x. */
function scooter(paint: number, helmet: number): Part[] {
  const parts = new Parts();
  for (const x of [-0.4375, 0.4375]) parts.slab(x, 0, 0, 0.375, 0.1875, 0.0625, TYRE);
  parts.slab(0, 0, 0.25, 0.625, 0.5, 0.1875, paint);
  parts.slab(0.4375, 0, 0.625, 0.9375, 0.0625, 0.25, paint);
  parts.slab(-0.125, 0, 0.625, 1.1875, 0.1875, 0.1875, JACKET);
  parts.slab(-0.0625, 0, 1.1875, 1.5625, 0.1875, 0.1875, helmet);
  parts.slab(0.53125, 0, 0.6875, 0.8125, 0.0625, 0.0625, LAMP);
  parts.slab(-0.53125, 0, 0.4375, 0.5625, 0.0625, 0.125, TAIL);
  return parts.list;
}

/** Four abreast or so, no two rows alike, with the middle of all of them at the origin. */
function swarm(): Part[] {
  const parts: Part[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let n = 0; n < ACROSS.length; n++) {
      const dice = (row * 7 + n * 5 + row * n * 3) % 11;
      if (dice % 3 === 2 || (n > 0 && dice === 0)) continue; // a gap
      const x = (ROWS / 2 - row - 0.5) * ROW + ((dice % 5) - 2) * 0.1;
      const one = scooter(PAINTS[(row + n) % PAINTS.length], PAINTS[(row * 2 + n * 3) % PAINTS.length]);
      parts.push(...placed(one, x, 0, ACROSS[n]));
    }
  }
  return parts;
}

const MODELS: Record<Crosser, () => Part[]> = { tram, scooters: swarm };

export function buildRun(res: Res, kind: Crosser): THREE.Group {
  const model = object(res, { parts: MODELS[kind]() });
  model.rotation.y = -Math.PI / 2; // from +x to +z
  model.position.z = -RUN_LENGTH[kind] / 2;
  return new THREE.Group().add(model);
}
