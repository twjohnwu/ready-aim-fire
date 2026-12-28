// A model of the kit is a list of boxes around the middle of its cell, on the ground, facing +x.
// Sizes are in blocks, multiples of 1/16 as in outskirts.ts. place.ts draws one.
import type { Block, Vec3 } from '../../contract';
import { type Skin, skin } from '../skins';

export interface Part {
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
  side: Skin;
  roof: Skin;
  /** Names the parts that a caller or a test may want to tell apart. */
  tag?: string;
}

/** Sails turn about the x axis through `hub`; their parts are measured from it. */
export interface Sails { hub: Vec3; parts: Part[] }

export interface Model {
  parts: Part[];
  /** Set for what is tall enough to take a shot. */
  stops?: Block;
  sails?: Sails;
}

/** To the nearest sixteenth, the same on both sides of 0, so that mirrored parts stay mirrored. */
const fit = (v: number) => (Math.sign(v) * Math.round(Math.abs(v) * 16)) / 16;

export type Paint = number | Skin;

/** Collects the parts of one model. */
export class Parts {
  readonly list: Part[] = [];

  /** A colour, or a skin that the scenery has already. */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: Paint, roof = color, tag?: string): void {
    const look = (c: Paint) => (typeof c === 'number' ? skin(c, 1) : c);
    this.list.push({
      x0: fit(x0), x1: fit(x1), y0: fit(y0), y1: fit(y1), z0: fit(z0), z1: fit(z1), side: look(color), roof: look(roof), tag,
    });
  }

  /** A box around a point, `w` and `d` being half its sides, as `slab` of the themes. */
  slab(x: number, z: number, y0: number, y1: number, w: number, d: number, color: Paint, roof = color, tag?: string): void {
    this.box(x - w, x + w, y0, y1, z - d, z + d, color, roof, tag);
  }

  /** The same box on both sides of the middle line, `z0` to `z1` out from it. */
  pair(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: Paint, tag?: string): void {
    this.box(x0, x1, y0, y1, z0, z1, color, color, tag);
    this.box(x0, x1, y0, y1, -z1, -z0, color, color, tag);
  }
}

/** All parts of a model where they stand, the sails included. */
export function allParts({ parts, sails }: Model): Part[] {
  if (!sails) return parts;
  const { x, y, z } = sails.hub;
  return parts.concat(sails.parts.map((p) => (
    { ...p, x0: p.x0 + x, x1: p.x1 + x, y0: p.y0 + y, y1: p.y1 + y, z0: p.z0 + z, z1: p.z1 + z }
  )));
}

export function bounds(model: Model): { min: Vec3; max: Vec3 } {
  const list = allParts(model);
  const low = (pick: (p: Part) => number) => Math.min(...list.map(pick));
  const high = (pick: (p: Part) => number) => Math.max(...list.map(pick));
  return {
    min: { x: low((p) => p.x0), y: low((p) => p.y0), z: low((p) => p.z0) },
    max: { x: high((p) => p.x1), y: high((p) => p.y1), z: high((p) => p.z1) },
  };
}
