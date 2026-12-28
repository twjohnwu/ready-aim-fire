// Looks of the faces of the surroundings, and the fixed noise that picks them. The colours and the
// noise of the ground are those of sculpt.ts, so its patches run on across the border.
import { Block } from '../contract';
import { OPEN_GROUND } from '../sim/terrain';
import type { Weathering } from './looks';
import { FACE_GLINT, Tile } from './textures';

/** Equal skins are the same object, so faces can be merged by comparing them. `look` as in aFace. */
export interface Skin { rgba: number; tile: Tile; look: number }

const made = new Map<string, Skin>();

/** `look` is how far the shades of neighbouring voxels differ, 0 to 3, with FACE_GLINT for water. */
export function skin(color: number, look = 1, tile: Tile = Tile.Plain, opacity = 1): Skin {
  const key = `${color},${look},${tile},${opacity}`;
  let s = made.get(key);
  if (!s) {
    const rgba = ((color >> 16) | (color & 0xff00) | ((color & 255) << 16) | (Math.round(opacity * 255) << 24)) >>> 0;
    made.set(key, (s = { rgba, tile, look }));
  }
  return s;
}

/** The same colour, brighter or darker. */
export function shade(color: number, f: number): number {
  const part = (shift: number) => Math.min(255, Math.round(((color >> shift) & 255) * f)) << shift;
  return part(16) | part(8) | part(0);
}

/** Noise in [0, 1) per whole position; `salt` gives independent sets. */
export function rnd(x: number, z: number, salt: number): number {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(z + 1, 668265263) ^ Math.imul(salt + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Noise that changes smoothly over `size`. */
export function waves(x: number, z: number, size: number, salt: number): number {
  const x0 = Math.floor(x / size);
  const z0 = Math.floor(z / size);
  const ease = (k: number) => k * k * (3 - 2 * k);
  const fx = ease(x / size - x0);
  const fz = ease(z / size - z0);
  const a = rnd(x0, z0, salt) * (1 - fx) + rnd(x0 + 1, z0, salt) * fx;
  const b = rnd(x0, z0 + 1, salt) * (1 - fx) + rnd(x0 + 1, z0 + 1, salt) * fx;
  return a * (1 - fz) + b * fz;
}

/** Bump of natural ground (-1, 0, 1) at a voxel column. */
export function bump(gx: number, gz: number): number {
  const n = waves(gx, gz, 6, 60) * 0.8 + rnd(gx, gz, 61) * 0.2;
  return n > 0.71 ? 1 : n < 0.3 ? -1 : 0;
}

/** Patch of the ground's colour (0..3) at a voxel column. */
function patch(gx: number, gz: number): number {
  const n = Math.floor((waves(gx, gz, 14, 62) * 0.75 + waves(gx, gz, 5, 63) * 0.25) * 6 - 1);
  return n < 0 ? 0 : Math.min(3, n);
}

const GROUND: Partial<Record<Block, number[]>> = {
  [Block.Grass]: [0x5f9a3e, 0x6fae4a, 0x7ab652, 0x93b355],
  [Block.Dirt]: [0x7d5937, 0x8c6440, 0x94704b, 0xa07c52],
  [Block.Sand]: [0xd2b87e, 0xdcc58c, 0xe2cd97, 0xead8a8],
  [Block.Stone]: [0x7f8388, 0x8b8f94, 0x94989d, 0x9a968c],
  [Block.Scorched]: [0x29201b, 0x3b332d, 0x4a3a2c, 0x4a3a2c],
};
const TILES: Partial<Record<Block, [Tile, Tile]>> = {
  [Block.Grass]: [Tile.GrassTop, Tile.Dirt],
  [Block.Dirt]: [Tile.Dirt, Tile.Dirt],
  [Block.Sand]: [Tile.Sand, Tile.Sand],
  [Block.Stone]: [Tile.Stone, Tile.Stone],
  [Block.Road]: [Tile.Road, Tile.Stone],
  [Block.Rail]: [Tile.RailTop, Tile.Gravel],
  [Block.Wood]: [Tile.Planks, Tile.Planks],
  [Block.Water]: [Tile.Sand, Tile.Sand],
  [Block.Scorched]: [Tile.Scorched, Tile.Scorched],
};

const SNOW = [0xdde5ee, 0xe6edf4, 0xeef3f8, 0xf6f9fc].map((c) => skin(c));
/** What lies on roofs and crowns in the snow. */
export const SNOW_CAP = SNOW[2];
const PAVING = skin(0xffffff, 1, Tile.Concrete);
const WET_PAVING = skin(0xd0d2d8, 1 | FACE_GLINT, Tile.Concrete);
const WET_ASPHALT = [skin(0x34373f, 1 | FACE_GLINT), skin(0x3a3d46, 1 | FACE_GLINT)];
const ASPHALT = [skin(0x474a52), skin(0x4d5058)];
const GRAVEL = skin(0x6f675f, 3);
const EARTH = skin(0x7a5636, 3);
const DEEP = skin(0x5d5a58, 2);
const BED = skin(0xb79f6c, 2);

/** Kinds that snow covers whole. */
const SNOWED: Partial<Record<Block, true>> = {
  [Block.Grass]: true, [Block.Dirt]: true, [Block.Stone]: true, [Block.Concrete]: true,
};

export const natural = (kind: Block) => (
  kind === Block.Grass || kind === Block.Dirt || kind === Block.Sand || kind === Block.Stone
);

/**
 * Top and side of the ground at a point, `h` blocks high; `fine` for the look of the voxel terrain.
 * Its patches of colour are as large as on the map when `near` the border, and larger farther out.
 */
export function groundSkins(
  kind: Block, x: number, z: number, h: number, fine: boolean, near: boolean, weathering?: Weathering,
): [Skin, Skin] {
  const p = near ? patch(Math.floor(x * 4), Math.floor(z * 4)) : fine ? patch(Math.floor(x / 2), Math.floor(z / 2)) : 3;
  if (!fine) {
    const [top, side] = TILES[kind] ?? [Tile.Concrete, Tile.Concrete];
    const dim = kind === Block.Water ? 0.79 : p < 2 ? 0.97 : 1;
    const grey = shade(0xffffff, weathering === 'wet' && kind === Block.Road ? dim * 0.8 : dim);
    if (weathering === 'snow' && (kind in SNOWED)) return [skin(shade(0xf4f7fb, dim), 0), skin(grey, 0, side)];
    return [skin(grey, 0, top), skin(grey, 0, side)];
  }
  // Traffic keeps parts of the roads clear.
  const snowed = weathering === 'snow' && (kind in SNOWED || (kind === Block.Road && (p === 0 || p === 3)));
  if (snowed) return [SNOW[p], kind === Block.Road ? DEEP : kind === Block.Concrete ? PAVING : EARTH];
  if (weathering === 'wet' && kind === Block.Road) return [WET_ASPHALT[p & 1], DEEP];
  if (weathering === 'wet' && kind === Block.Concrete) return [WET_PAVING, PAVING];
  const shades = GROUND[kind];
  if (shades) {
    // Higher ground is lighter, as on the map.
    const light = kind === Block.Scorched ? 1 : 1 + Math.max(-3, Math.min(Math.round(h) - OPEN_GROUND, 8)) * 0.06;
    const top = skin(shade(shades[p], light), kind === Block.Sand ? 1 : 2);
    return [top, kind === Block.Sand || kind === Block.Stone ? skin(shades[0], 2) : EARTH];
  }
  if (kind === Block.Road) return [ASPHALT[p & 1], DEEP];
  if (kind === Block.Rail) return [GRAVEL, GRAVEL];
  if (kind === Block.Water) return [BED, BED];
  if (kind === Block.Wood) return [skin(0x9c6b3c, 2), skin(0x5f4329, 3)];
  return [PAVING, PAVING];
}

const water = (color: number, opacity: number) => skin(color, 2 | FACE_GLINT, Tile.Plain, opacity);
const BLUES = [water(0x3d86cc, 0.66), water(0x4a9be0, 0.62), water(0x58abe8, 0.6)];
const SHALLOW = water(0x7cc4e8, 0.62);
const FLAT_WATER = skin(0xffffff, 0, Tile.Water, 0.6);

/** Deep water, in which a vehicle drowns, is told from the rest by its colour: darker, and hardly to be seen through. */
export const DEEP_WATER = 0x14406c;
export const DEEP_OPACITY = 0.88;
/** The three shades of its waves. */
export const deepShades = (color = DEEP_WATER): number[] => [0.82, 1, 1.2].map((f) => shade(color, f));

/** `deep`: the colour of deep water, where it is that. */
export function waterSkin(x: number, z: number, bank: boolean, fine: boolean, deep?: number): Skin {
  if (!fine) return deep === undefined ? FLAT_WATER : skin(deep, FACE_GLINT, Tile.Plain, DEEP_OPACITY);
  if (bank && deep === undefined) return SHALLOW;
  const wave = waves(Math.floor(x * 4), Math.floor(z * 4), 9, 33);
  const shades = deep === undefined ? BLUES : deepShades(deep).map((color) => water(color, DEEP_OPACITY));
  return shades[wave < 0.38 ? 0 : wave < 0.64 ? 1 : 2];
}
