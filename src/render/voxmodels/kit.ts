// The fine-voxel kit: a grid per attach group, shapes to fill it, and the mesher.
// Coordinates are those of data.ts (hull-local, pitch 0); render-only, no rule reads any of it.
import type { PartBox, VehicleDef } from '../../contract';

/** Edge of one voxel, in world units. */
export const VOXEL = 0.125;
/** How far the drawn shape may leave the hit boxes of its group. */
export const SLACK = 0.14;
/**
 * false: every group stays within SLACK of its hit boxes. true: bow arms, A-frame legs, sling,
 * antennas and the like are drawn at their full size, outside the boxes a shot can hit.
 */
export const FULL_REACH: boolean = true;

export type V3 = [number, number, number];
export type Axis = 'x' | 'y' | 'z';
/** A colour, or a colour per voxel from the voxel's centre. */
export type Paint = number | ((x: number, y: number, z: number) => number);
/** x0, x1, y0, y1, z0, z1; each pair may be given either way round. */
export type Span = [number, number, number, number, number, number];
export type GroupKey = 'hull' | 'turret' | 'barrel' | number;

const OFFSET = 128;
const cellKey = (i: number, j: number, k: number) => ((i + OFFSET) << 16) | ((j + OFFSET) << 8) | (k + OFFSET);

/** Fixed noise in [0, 1). */
export function hash(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Distance from a point to a box of the part data. */
export function outside(p: V3, box: PartBox): number {
  let sum = 0;
  for (let a = 0; a < 3; a++) {
    const d = Math.max(0, Math.abs(p[a] - box.center[a]) - box.size[a] / 2);
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/** The hit boxes one group is drawn over, in the order of the part data. */
export function hitBoxesOf(def: VehicleDef, key: GroupKey): PartBox[] {
  return def.parts.filter((p) => {
    if (p.role === 'deco') return false;
    if (typeof key === 'number') return p.role === 'wheel' && p.wheel === key;
    return p.role !== 'wheel' && p.attach === key;
  });
}

/** A piece of a group that can move by itself: where it turns, and the piece it is fixed to. */
export interface Joint { pivot: V3; parent?: string }

interface Cell { i: number; j: number; k: number; color: number; part?: string }

export class Grid {
  readonly cells = new Map<number, Cell>();
  readonly joints = new Map<string, Joint>();
  private unbounded = false;
  private piece: string | undefined;

  /** `voxel` is the edge of one cell; only the ammunition uses a finer one than the vehicles. */
  constructor(readonly anchor: V3, private bounds: PartBox[], readonly voxel = VOXEL) {}

  /** Shapes drawn inside are not trimmed to the hit boxes. */
  free(draw: () => void): void {
    this.unbounded = true;
    draw();
    this.unbounded = false;
  }

  /** Shapes drawn inside belong to the movable piece `name`; pieces may be nested. */
  part(name: string, pivot: V3, draw: () => void): void {
    const parent = this.piece;
    this.joints.set(name, { pivot, parent });
    this.piece = name;
    draw();
    this.piece = parent;
  }

  private centre(i: number, axis: number): number {
    return this.anchor[axis] + (i + 0.5) * this.voxel;
  }

  /** First and last cell whose centre is inside [a, b]; a thinner slab gets the one cell at its middle. */
  private range(a: number, b: number, axis: number): [number, number] {
    const lo = (Math.min(a, b) - this.anchor[axis]) / this.voxel - 0.5;
    const hi = (Math.max(a, b) - this.anchor[axis]) / this.voxel - 0.5;
    const first = Math.ceil(lo - 1e-6);
    const last = Math.floor(hi + 1e-6);
    if (last >= first) return [first, last];
    const mid = Math.round((lo + hi) / 2);
    return [mid, mid];
  }

  private allowed(i: number, j: number, k: number): boolean {
    for (let c = 0; c < 8; c++) {
      const p: V3 = [
        this.anchor[0] + (i + (c & 1)) * this.voxel,
        this.anchor[1] + (j + ((c >> 1) & 1)) * this.voxel,
        this.anchor[2] + (k + ((c >> 2) & 1)) * this.voxel,
      ];
      if (!this.bounds.some((b) => outside(p, b) <= SLACK)) return false;
    }
    return true;
  }

  private each(span: Span, visit: (i: number, j: number, k: number, x: number, y: number, z: number) => void): void {
    const [i0, i1] = this.range(span[0], span[1], 0);
    const [j0, j1] = this.range(span[2], span[3], 1);
    const [k0, k1] = this.range(span[4], span[5], 2);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        for (let k = k0; k <= k1; k++) visit(i, j, k, this.centre(i, 0), this.centre(j, 1), this.centre(k, 2));
      }
    }
  }

  /** Fills the cells of `span` that pass `keep`. */
  where(span: Span, paint: Paint, keep?: (x: number, y: number, z: number) => boolean): void {
    this.each(span, (i, j, k, x, y, z) => {
      if (keep && !keep(x, y, z)) return;
      if (!this.unbounded && !this.allowed(i, j, k)) return;
      const color = typeof paint === 'number' ? paint : paint(x, y, z);
      this.cells.set(cellKey(i, j, k), { i, j, k, color, part: this.piece });
    });
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, paint: Paint): void {
    this.where([x0, x1, y0, y1, z0, z1], paint);
  }

  /** Recolours what is already filled. */
  tint(span: Span, paint: Paint, keep?: (x: number, y: number, z: number) => boolean): void {
    this.each(span, (i, j, k, x, y, z) => {
      const cell = this.cells.get(cellKey(i, j, k));
      if (cell && (!keep || keep(x, y, z))) cell.color = typeof paint === 'number' ? paint : paint(x, y, z);
    });
  }

  carve(span: Span, keep?: (x: number, y: number, z: number) => boolean): void {
    this.each(span, (i, j, k, x, y, z) => {
      if (!keep || keep(x, y, z)) this.cells.delete(cellKey(i, j, k));
    });
  }

  /**
   * A round bar along `axis` from a0 to a1, centred at (u, v) on the other two axes in x, y, z
   * order, with a hole of radius `hole`.
   */
  cyl(axis: Axis, a0: number, a1: number, u: number, v: number, r: number, paint: Paint, hole = 0): void {
    const span: Span = axis === 'x' ? [a0, a1, u - r, u + r, v - r, v + r]
      : axis === 'y' ? [u - r, u + r, a0, a1, v - r, v + r]
        : [u - r, u + r, v - r, v + r, a0, a1];
    this.where(span, paint, (x, y, z) => {
      const d = axis === 'x' ? Math.hypot(y - u, z - v) : axis === 'y' ? Math.hypot(x - u, z - v) : Math.hypot(x - u, y - v);
      return d <= r && d >= hole;
    });
  }

  /** A straight member of square section `t` from one point to another. */
  beam(from: V3, to: V3, t: number, paint: Paint): void {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const n = Math.max(1, Math.ceil(length / (this.voxel * 0.6)));
    const h = t / 2;
    for (let s = 0; s <= n; s++) {
      const [x, y, z] = [0, 1, 2].map((a) => from[a] + ((to[a] - from[a]) * s) / n);
      this.box(x - h, x + h, y - h, y + h, z - h, z + h, paint);
    }
  }

  /** A one-voxel rope of two twisted shades. */
  rope(from: V3, to: V3, light = 0xdcc68e, dark = 0xa98f58): void {
    this.beam(from, to, 0.05, twist(light, dark));
  }

  /** Small raised heads every `step` along a line. */
  rivets(from: V3, to: V3, step: number, color: number): void {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const n = Math.max(1, Math.round(length / step));
    for (let s = 0; s <= n; s++) {
      const [x, y, z] = [0, 1, 2].map((a) => from[a] + ((to[a] - from[a]) * s) / n);
      this.box(x, x, y, y, z, z, color);
    }
  }
}

/** Alternating voxels of two shades: the lay of a rope. */
export function twist(light = 0xdcc68e, dark = 0xa98f58): Paint {
  return (x, y, z) => ((Math.floor(x / VOXEL) + Math.floor(y / VOXEL) + Math.floor(z / VOXEL)) & 1 ? dark : light);
}

/** Wood: streaks of close shades running along `axis`. */
export function timber(axis: Axis, shades: number[]): Paint {
  return (x, y, z) => {
    const [along, a, b] = axis === 'x' ? [x, y, z] : axis === 'y' ? [y, x, z] : [z, x, y];
    const i = Math.floor(a / VOXEL);
    const j = Math.floor(b / VOXEL);
    const piece = Math.floor(along / 0.6 + hash(i, j, 5));
    return shades[Math.floor(hash(i, j, piece) * shades.length)];
  };
}

/** Random speckle of a few close shades. */
export function speckle(shades: number[]): Paint {
  return (x, y, z) => shades[Math.floor(hash(Math.floor(x / VOXEL), Math.floor(y / VOXEL), Math.floor(z / VOXEL)) * shades.length)];
}

/** Camouflage: blotches of three shades, the same on every build. */
export function camo([base, second, third]: [number, number, number], seed: number): Paint {
  const noise = (x: number, y: number, z: number, s: number) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const k = Math.floor(z);
    const ease = (t: number) => t * t * (3 - 2 * t);
    const [u, v, w] = [ease(x - i), ease(y - j), ease(z - k)];
    let sum = 0;
    for (let c = 0; c < 8; c++) {
      const [a, b, d] = [c & 1, (c >> 1) & 1, (c >> 2) & 1];
      sum += hash(i + a + s, j + b, k + d) * (a ? u : 1 - u) * (b ? v : 1 - v) * (d ? w : 1 - w);
    }
    return sum;
  };
  return (x, y, z) => {
    if (noise(x * 1.7, y * 2.4, z * 1.5, seed) > 0.6) return second;
    return noise(x * 2.1, y * 2.8, z * 1.9, seed + 97) > 0.63 ? third : base;
  };
}

/** One attach group, or one movable piece of it, meshed. Positions are local to `origin`. */
export interface VoxelMesh {
  key: GroupKey;
  /** Set for a movable piece, whose origin is its pivot. */
  part?: { name: string; parent?: string };
  origin: V3;
  positions: Float32Array;
  normals: Float32Array;
  /** sRGB 0..1 before conversion, shaded. */
  colors: Float32Array;
  index: Uint32Array;
  /** Per vertex: which of the group's hit boxes it belongs to, for soot. */
  owner: Uint8Array;
}

/** The faces of a voxel: normal, then the two in-plane axes so that u x v = normal. */
const FACES: [V3, V3, V3][] = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
];
const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];
/**
 * Groups overlap where parts meet, and faces in one plane would flicker. Each kind of group is
 * therefore shifted by its own hair's breadth, and so is each movable piece.
 */
const NUDGE = 0.0015;
/** Brightness of a corner by the number of voxels crowding it. */
const OCCLUSION = [1, 0.86, 0.74, 0.64];

/** Meshes what a group draws outside its movable pieces, or the piece `part`. */
export function mesh(grid: Grid, key: GroupKey, origin: V3, boxes: PartBox[], part?: string): VoxelMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  const owner: number[] = [];
  const nudge = NUDGE * (part === undefined
    ? (key === 'hull' ? 0 : key === 'turret' ? 1 : key === 'barrel' ? 2 : 3)
    : 2.5 + 0.5 * [...grid.joints.keys()].indexOf(part));
  const full = (i: number, j: number, k: number) => grid.cells.has(cellKey(i, j, k));
  for (const { i, j, k, color, part: own } of grid.cells.values()) {
    if (own !== part) continue;
    const cell = [i, j, k];
    const middle = cell.map((c, a) => grid.anchor[a] + (c + 0.5) * grid.voxel) as V3;
    let box = 0;
    for (let b = 1; b < boxes.length; b++) if (outside(middle, boxes[b]) < outside(middle, boxes[box])) box = b;
    const shade = 0.965 + 0.07 * hash(i + 31, j + 57, k + 11);
    for (const [n, u, v] of FACES) {
      const out = [i + n[0], j + n[1], k + n[2]];
      // A face against another piece shows once one of them moves.
      const next = grid.cells.get(cellKey(out[0], out[1], out[2]));
      if (next && next.part === part) continue;
      const first = positions.length / 3;
      const light: number[] = [];
      for (const [cu, cv] of CORNERS) {
        const du = cu * 2 - 1;
        const dv = cv * 2 - 1;
        const s1 = full(out[0] + du * u[0], out[1] + du * u[1], out[2] + du * u[2]);
        const s2 = full(out[0] + dv * v[0], out[1] + dv * v[1], out[2] + dv * v[2]);
        const diagonal = full(
          out[0] + du * u[0] + dv * v[0], out[1] + du * u[1] + dv * v[1], out[2] + du * u[2] + dv * v[2],
        );
        const lit = OCCLUSION[s1 && s2 ? 3 : Number(s1) + Number(s2) + Number(diagonal)] * shade;
        light.push(lit);
        for (let a = 0; a < 3; a++) {
          positions.push(grid.anchor[a] + (cell[a] + Math.max(0, n[a]) + cu * u[a] + cv * v[a]) * grid.voxel - origin[a] + nudge);
        }
        normals.push(...n);
        for (const shift of [16, 8, 0]) colors.push(Math.min(1, (((color >> shift) & 255) / 255) * lit));
        owner.push(box);
      }
      // Split the quad along the diagonal that keeps the corner shading even.
      const turn = light[0] + light[2] < light[1] + light[3] ? 1 : 0;
      for (const c of [0, 1, 2, 0, 2, 3]) index.push(first + ((c + turn) % 4));
    }
  }
  return {
    key,
    part: part === undefined ? undefined : { name: part, parent: grid.joints.get(part)?.parent },
    origin,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    index: new Uint32Array(index),
    owner: new Uint8Array(owner),
  };
}
