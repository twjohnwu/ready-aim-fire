// What the landmarks are put together from: stacks of boxes, lattices, balls and wheels.
import { Block, MAP_D, MAP_W } from '../../contract';
import { outBy } from '../beyond';
import type { Part } from '../kit/model';
import type { Look } from '../looks';
import type { Kit, Outskirts } from '../outskirts';
import type { Skin } from '../skins';
import type { SkyKind } from '../sky';
import type { Weather } from '../weather';

/** A famous thing outside the border: the middle of its foot, and its top. */
export interface Landmark { x: number; z: number; top: number }

/** A war going on around the field, picture only (war.ts): wrecks on the cover of metal, fires, tracers. */
export interface War {
  /** Where the tracers rise, x and z, well outside the field. */
  tracers: readonly (readonly [number, number])[];
  /** So many ruins burn at least, in place of one or two. */
  alight?: number;
}

/** What the slabs of an area are drawn as, in place of plates (overhead.ts). Each slab shows what lies within its own cells. */
export interface Shell {
  /** Its cells, x0, x1, z0, z1: every slab that lies wholly in them is a part of it. */
  area: readonly [number, number, number, number];
  /** Where on the map, from the ground to the top of the slabs. What is under the lowest slab goes with that. */
  parts(fine: boolean): Part[];
  /** Its picture goes on above the slabs, where shots pass through: each slab has all that stands over it in its cells. */
  rises?: true;
  /** How it shows damage beside being darker: lines across the top of the slabs, or up their walls. */
  cracks?: 'top' | 'walls';
}

/** A piece of a building as it lies once it has fallen, in place of the plain columns that the rules raise there. */
export interface Toppled {
  /** Its cells, x0, x1, z0, z1. */
  area: readonly [number, number, number, number];
  /** The block of its columns in the rules: a cell that holds another, as the rubble of one destroyed, is none of it. */
  kind: Block;
  /** The colour of what is seen of a cell where the model itself does not reach as high as the column. */
  core: number;
  /** Where on the map, up from open ground, as high as the columns are. */
  parts(fine: boolean): Part[];
}

/** An aircraft of the airport, told by the shape of its columns (dressing.ts). */
export interface Craft {
  model: 'fighterJet' | 'helicopter';
  kind: Block;
  /** From its tail to its nose: the first and last column, the row, and the height over open ground. */
  shape: readonly (readonly [x0: number, x1: number, row: number, rise: number])[];
  wreck?: true;
}

/** All that the picture knows about a map. */
export interface Theme extends Outskirts {
  /** Sky (also fog), sun colour, sun strength, ground bounce. */
  mood: readonly [number, number, number, number];
  weather: Weather;
  /** The sky that goes with the weather when left out. */
  sky?: SkyKind;
  look?: Look;
  landmarks?: readonly Landmark[];
  war?: War;
  /** The buildings without a name of these kinds are stood as these models of the kit, in place of their columns (dressing.ts). */
  stands?: Partial<Record<Block, 'barn' | 'mill' | 'bus' | 'cab' | 'supercar' | 'stall' | 'garbage'>>;
  craft?: readonly Craft[];
  shells?: readonly Shell[];
  toppled?: readonly Toppled[];
  /** In low quality the sun and the sky light are so many times as strong: without textures a night map runs together. */
  lowLight?: number;
  /** The colour of the light from the sky, white when left out: on a night map it is what darkens the ground. */
  skylight?: number;
  /** This map tolls as each turn begins, from a tower outside the field (game.ts). */
  tolls?: 'clock';
}

const fit = (v: number) => Math.round(v * 16) / 16;

/** A box around a point, `w` and `d` being half its sides. */
export function slab(
  kit: Kit, x: number, z: number, y0: number, y1: number, w: number, d: number, side: Skin, roof = side, bottom = false,
): void {
  kit.box(fit(x - w), fit(x + w), fit(y0), fit(y1), fit(z - d), fit(z + d), side, roof, bottom);
}

/** The same, and shots come down on it. */
export function solid(
  kit: Kit, x: number, z: number, y0: number, y1: number, w: number, d: number, side: Skin, roof = side, bottom = false,
): void {
  slab(kit, x, z, y0, y1, w, d, side, roof, bottom);
  kit.stops(x - w, x + w, z - d, z + d, y1, Block.Concrete);
}

/** A tower of steps: the height at which each ends, and half its side. */
export function steps(kit: Kit, x: number, z: number, y: number, list: readonly (readonly [number, number])[], side: Skin, roof = side): void {
  let from = y;
  for (const [to, half] of list) {
    // A step wider than the one under it shows its underside.
    solid(kit, x, z, from, y + to, half, half, side, roof, from > y);
    from = y + to;
  }
}

/** Four legs that lean together from half width `w0` to `w1`, tied by a ring at every step; the colours take turns. */
export function lattice(
  kit: Kit, x: number, z: number, y0: number, y1: number, w0: number, w1: number, leg: number, count: number,
  colors: readonly Skin[], bend = 1,
): void {
  const n = kit.fine ? count : Math.ceil(count / 2);
  for (let i = 0; i < n; i++) {
    const half = w1 + (w0 - w1) * (1 - (i + 0.5) / n) ** bend;
    const [from, to] = [y0 + ((y1 - y0) * i) / n, y0 + ((y1 - y0) * (i + 1)) / n];
    const look = colors[i % colors.length];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) slab(kit, x + sx * half, z + sz * half, from, to, leg, leg, look);
    for (const s of [-1, 1]) {
      slab(kit, x, z + s * half, to - leg, to, half, leg / 2, look, look, true);
      slab(kit, x + s * half, z, to - leg, to, leg / 2, half, look, look, true);
    }
    kit.stops(x - half - leg, x + half + leg, z - half - leg, z + half + leg, to, Block.Metal);
  }
}

export function ball(kit: Kit, x: number, z: number, y: number, r: number, look: Skin): void {
  const n = kit.fine ? 8 : 4;
  for (let i = 0; i < n; i++) {
    const [low, high] = [-r + (2 * r * i) / n, -r + (2 * r * (i + 1)) / n];
    const middle = (low + high) / 2;
    const half = Math.sqrt(r * r - middle * middle);
    // Two crossed boxes to a layer make it round from above too.
    slab(kit, x, z, y + low, y + high, half, half * 0.6, look, look, i < n / 2);
    slab(kit, x, z, y + low, y + high, half * 0.6, half, look, look, i < n / 2);
  }
  kit.stops(x - r * 0.8, x + r * 0.8, z - r * 0.8, z + r * 0.8, y + r, Block.Concrete);
}

/** An upright wheel facing along z, on two legs, with cabins around it. */
export function wheel(kit: Kit, x: number, z: number, y: number, r: number, rim: Skin, cabin: Skin): void {
  const n = kit.fine ? 40 : 20;
  const hub = y + r + 1.5;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const long = (Math.PI * r) / n;
    const [w, h] = [Math.abs(Math.sin(a)) * long + 0.15, Math.abs(Math.cos(a)) * long + 0.15];
    slab(kit, x + Math.cos(a) * r, z, hub + Math.sin(a) * r - h, hub + Math.sin(a) * r + h, w, 0.2, rim, rim, true);
    if (i % 2 === 0) {
      const [cx, cy] = [x + Math.cos(a) * (r + 0.8), hub + Math.sin(a) * (r + 0.8)];
      slab(kit, cx, z, cy - 0.35, cy + 0.35, 0.35, 0.5, cabin, cabin, true);
    }
  }
  // Spokes in steps, and the legs.
  for (let i = 0; kit.fine && i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    for (let k = 1; k < 10; k++) {
      const [cx, cy] = [x + Math.cos(a) * r * k * 0.1, hub + Math.sin(a) * r * k * 0.1];
      slab(kit, cx, z, cy - 0.1, cy + 0.1, 0.1, 0.1, rim);
    }
  }
  for (const s of [-1, 1]) {
    for (let k = 0; k < 6; k++) {
      slab(kit, x + s * (5 - k * 0.85), z + 1, y + (k * (hub - y)) / 6, y + ((k + 1) * (hub - y)) / 6, 0.45, 0.3, rim);
    }
  }
  slab(kit, x, z + 0.6, hub - 0.6, hub + 0.6, 0.6, 0.9, rim, rim, true);
  kit.stops(x - r, x + r, z - 0.5, z + 0.5, hub + r, Block.Metal);
}

/** Tests areas of a town: nothing may be built on the given ones (x0, x1, z0, z1). */
export function clearOf(...areas: readonly (readonly [number, number, number, number])[]) {
  return (x0: number, x1: number, z0: number, z1: number) => (
    areas.every(([ax0, ax1, az0, az1]) => x1 < ax0 || x0 > ax1 || z1 < az0 || z0 > az1)
  );
}

/** A far row of towers of many heights, `count` of them along x from `x0`; those before FAR take shots. */
export function skyline(
  kit: Kit, x0: number, z0: number, count: number, step: number, low: number, high: number, looks: readonly Skin[], salt: number,
): void {
  for (let n = 0; n < count; n++) {
    const r = kit.chance(n, salt, 90);
    const q = kit.chance(n, salt, 91);
    const x = x0 + n * step + Math.floor(r * 3);
    const z = z0 + Math.floor(q * 6);
    if (outBy(x, z) < 18) continue;
    const y = kit.ground(x, z);
    const half = 1.5 + Math.floor(r * 3) / 2;
    const tall = Math.floor(low + q * (high - low));
    solid(kit, x, z, y - 1, y + tall, half, half, looks[Math.floor(r * 7) % looks.length]);
    if (kit.fine && r > 0.5) slab(kit, x, z, y + tall, y + tall + 2, half - 1, half - 1, looks[0]);
  }
}

/** Middle of the map along both axes. */
export const MIDDLE = { x: MAP_W / 2, z: MAP_D / 2 };
