// How a map's buildings and small things look where they differ from New York's. Drawing only.
import type { Block } from '../contract';

/** A thing up to three blocks high that is no building: a bus, a stall, a parked aircraft. */
export interface LowLook {
  body: number;
  /** A strip of windows or shade around it, one voxel high. */
  band: number;
  /** The colours of its top, in stripes two voxels wide. */
  top: readonly [number, number];
}

/** What the weather leaves lying on the ground, and as snow on roofs and trees. */
export type Weathering = 'snow' | 'wet';

export interface Look {
  weathering?: Weathering;
  /** Colours of the light strings along houses and across streets; the tallest trees are decorated too (CHRISTMAS_TREE). */
  lights?: readonly number[];
  /** Wall colours by the kind of the column; one is picked per building. */
  walls?: Partial<Record<Block, readonly number[]>>;
  roofs?: readonly number[];
  /** The two set-back upper levels are a roof of this colour. */
  mansard?: number;
  /** Without the fire escapes, stoops, water tanks and spires. */
  plain?: boolean;
  /** Metal buildings are of sheet steel, not glass. */
  sheds?: boolean;
  /** The ground floors of brick houses are open behind their pillars. */
  arcade?: boolean;
  /** Colours of the glowing signs that hang over the pavement. */
  signs?: readonly number[];
  low?: Partial<Record<Block, LowLook>>;
  /** Outer leaves in two shades and the inside of the crown. */
  leaves?: readonly [number, number, number];
  /** Metal things two cells wide are cars, vans and trucks. */
  traffic?: boolean;
  /** Trees are palms. */
  palms?: boolean;
  /** Colour of deep water, on the map and beyond its border; DEEP_WATER of skins.ts without it. */
  deepWater?: number;
  /** Dirt has no puddles: a dry country road. */
  dry?: boolean;
}

/** The bulbs of a Christmas street: red, gold, green and blue. */
export const CHRISTMAS = [0xff3b30, 0xffc94a, 0x4ae06a, 0x4aa8ff];

export const NEW_YORK: Look = {};
