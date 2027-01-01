// Broken columns coming down: tumbling pieces of what a large crater took away and of a building
// that collapsed. Drawing only; the rules already have the new heights, and so has the terrain.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Block, MAP_D, MAP_W, type MapObject, type Slab, type Terrain, type Vec3 } from '../contract';
import { LARGE_CRATER_DEPTH } from '../sim/terrain';
import { hash } from './buildings';
import type { Effects } from './effects';
import type { Quality } from './quality';
import type { Res } from './res';
import { COLORS } from './terrain';

const CELLS = MAP_W * MAP_D;
/** Pieces in the air at once; a taller heap of blocks gets larger pieces, not more. */
export const PIECE_CAP: Record<Quality, number> = { high: 120, low: 40 };
/** A collapse of more blocks than this shakes the camera and holds the match. */
export const LARGE_COLLAPSE = 20;
/** Seconds the highest piece falls: from one block, and more with the height. */
const SHORTEST_FALL = 0.6;
const LONGEST_FALL = 1.6;
const FALL_PER_BLOCK = 0.075;
/** Seconds the pieces lie on the heap; in the last of them they sink into it. */
const LIE = 0.3;
const SINK = 0.2;
/** A longer frame moves the pieces in steps of at most this, so that none jumps past a column or an edge. */
const STEP = 1 / 30;
const MAX_CLOUDS = 28;
const DUST = [0xb8aea0, 0x9c9388, 0x857b70];
const SHAKE = 0.08;

export type FallFx = Pick<Effects, 'haze' | 'jolt'>;

/** The part of one column that came down, and how high the ground is that it falls to: lower than `to` where a crater is dug under it. */
interface Column { cell: number; from: number; to: number; floor: number; kind: number }

interface Piece {
  /** `y` is where it lies, or where its fall began; `since` is the age of its set then. */
  x: number; y: number; z: number; vx: number; vz: number; since: number;
  /** What it lies on, once it is down, and the age of its set at which it is gone. */
  floor: number; end: number; size: number; axis: THREE.Vector3; spin: number; angle: number; down: boolean;
  color: THREE.Color;
  /** Raises dust where it lands. */
  dusty: boolean;
}

/** What broke in one frame, falling by its own clock. It may have lost pieces, or all of them, to a later one,
 *  and may outlast its time where a later one dug the ground out. */
interface Fall { pieces: Piece[]; age: number; time: number; gravity: number; large: boolean; middle: Vec3 }

export class Falling {
  readonly root = new THREE.Group();
  private mesh: THREE.InstancedMesh;
  private cap: number;
  /** The columns as they were last shown. */
  private height = new Uint8Array(CELLS);
  private kind = new Uint8Array(CELLS);
  /** The ground under what the map has laid out, as it was; 0 where there is nothing of that. */
  private foot = new Uint8Array(CELLS);
  /** The terrain of the last break, while there is one: what bears a piece is its height now, where the piece is now. */
  private ground: Terrain | null = null;
  /** Columns broken since the last frame. */
  private broken: Column[] = [];
  /** Blocks of collapsed buildings among them. */
  private blocks = 0;
  /** In the air or on the heap, the oldest first. */
  private falls: Fall[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private at = new THREE.Vector3();
  private scale = new THREE.Vector3();

  constructor(res: Res, private fx: FallFx, quality: Quality) {
    this.cap = PIECE_CAP[quality];
    const high = quality === 'high';
    this.mesh = res.own(new THREE.InstancedMesh(
      high ? res.own(chunk()) : res.box,
      high ? res.voxel() : res.own(new THREE.MeshLambertMaterial({ color: 0xffffff })), this.cap,
    ));
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, new THREE.Color()); // allocates the colours now rather than in play
    this.mesh.count = 0;
    this.root.add(this.mesh);
  }

  /** True while a large collapse plays; the rules have to wait for it. */
  get collapsing(): boolean {
    return this.blocks > LARGE_COLLAPSE || this.falls.some((f) => f.large && f.age < f.time + LIE);
  }

  /** Pieces in the picture. */
  get live(): number {
    return this.mesh.count;
  }

  load(t: Terrain, objects: readonly MapObject[] = []): void {
    this.cancel();
    this.height.set(t.height);
    this.kind.set(t.kind);
    this.foot.fill(0);
    for (const { cells, ground } of objects) cells.forEach((cell, n) => (this.foot[cell] = ground[n]));
  }

  cancel(): void {
    this.broken.length = this.falls.length = this.blocks = 0;
    this.ground = null;
    this.mesh.count = 0;
  }

  /** A crater was dug: what stood in it comes down. Trees fall whole (timber.ts). */
  dug(t: Terrain, cells: number[]): void {
    for (const i of cells) if (this.kind[i] === Block.Leaf) this.lower(t, i, Infinity);
    for (const i of cells) {
      if (t.crater[i] !== 1) continue;
      // The ground itself is dug out and does not fall. Where it is not known how high that was, it goes down by this much at most.
      if (this.foot[i] > 0) this.lower(t, i, 0, this.foot[i]);
      else this.lower(t, i, LARGE_CRATER_DEPTH);
    }
  }

  /** A building lost a part of itself, which nothing waits for. */
  bite(t: Terrain, cells: number[]): void {
    for (const i of cells) this.lower(t, i, 0);
  }

  /** The rest of a building came down. */
  collapse(t: Terrain, cells: number[]): void {
    for (const i of cells) this.blocks += this.lower(t, i, 0);
  }

  /** A slab over the ground came down: all of it, onto what is there now. */
  drop(t: Terrain, { cells, bottom, top, kind }: Slab): void {
    this.ground = t;
    for (const cell of cells) {
      this.height[cell] = t.height[cell];
      this.kind[cell] = t.kind[cell];
      this.broken.push({ cell, from: top, to: bottom, floor: Math.min(bottom, t.height[cell]), kind });
      this.blocks += top - bottom;
    }
  }

  /** Something stands there from now on that did not. */
  rose(t: Terrain, cells: readonly number[]): void {
    for (const i of cells) if (t.height[i] > this.height[i]) this.lower(t, i, Infinity);
  }

  /** Takes over the new height of a column; blocks that fell, if they were more than `least`. Nothing below `foot` did. */
  private lower(t: Terrain, cell: number, least: number, foot = 0): number {
    const from = this.height[cell];
    const floor = t.height[cell];
    const to = Math.max(floor, foot);
    const kind = this.kind[cell];
    this.ground = t;
    this.height[cell] = floor;
    this.kind[cell] = t.kind[cell];
    if (from - to <= least) return 0;
    this.broken.push({ cell, from, to, floor, kind });
    return from - to;
  }

  update(dt: number): void {
    if (this.falls.length === 0 && this.broken.length === 0) return;
    this.falls = this.falls.filter((f) => this.advance(f, dt));
    if (this.broken.length > 0) { // after that, as what has just ended takes no room
      const f = this.launch();
      if (this.advance(f, dt)) this.falls.push(f);
    }
    const { mesh } = this;
    let n = 0;
    for (const { pieces, age, gravity } of this.falls) {
      for (const p of pieces) {
        const shrink = p.down ? Math.min(1, (p.end - age) / SINK) : 1;
        this.at.set(p.x, p.down ? p.y : p.y - fallen(gravity, age - p.since), p.z);
        this.q.setFromAxisAngle(p.axis, p.angle);
        mesh.setMatrixAt(n, this.m.compose(this.at, this.q, this.scale.setScalar(p.size * shrink)));
        mesh.setColorAt(n++, p.color);
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
  }

  /** Moves the pieces of a set on and takes out those that have lain long enough; false once the set is over. */
  private advance(f: Fall, dt: number): boolean {
    const before = f.age;
    f.age += dt;
    if (f.large && f.age < f.time && Math.floor(f.age * 6) !== Math.floor(before * 6)) this.fx.jolt(SHAKE, 'small', f.middle);
    for (const p of f.pieces) {
      if (p.down && this.under(p.x, p.z) < p.floor) { // dug out: it falls again
        p.down = false;
        p.since = before;
      }
      if (!p.down) this.fall(p, f, before, dt);
    }
    // One that the ground has risen over is gone at once.
    f.pieces = f.pieces.filter((p) => !p.down || (f.age < p.end && this.under(p.x, p.z) <= p.floor));
    return f.pieces.length > 0 || (f.large && f.age < f.time + LIE);
  }

  /** One frame of a piece in the air, down to the ground under it. */
  private fall(p: Piece, { age, time, gravity }: Fall, before: number, dt: number): void {
    const half = p.size * 0.35;
    const steps = Math.max(1, Math.ceil(dt / STEP));
    const step = dt / steps;
    for (let i = 1; i <= steps && !p.down; i++) {
      const now = i === steps ? age : before + i * step;
      const y = p.y - fallen(gravity, now - p.since);
      const x = p.x + p.vx * step;
      const z = p.z + p.vz * step;
      const floor = this.under(x, z);
      // Else a taller column is in its way, and it may stay where it was for the whole of this step.
      if (floor <= this.under(p.x, p.z) || floor + half <= y) {
        p.x = x;
        p.z = z;
      }
      p.angle += p.spin * step;
      p.floor = this.under(p.x, p.z);
      const rest = p.floor + half;
      if (y > rest) continue;
      const landed = Math.max(before + (i - 1) * step, p.since + Math.sqrt(Math.max(0, (2 * (p.y - rest)) / gravity)));
      p.down = true;
      p.y = rest;
      p.end = Math.max(time, landed) + LIE;
      if (p.dusty) this.cloud(p.x, p.floor + 0.2, p.z, p.size);
    }
  }

  /** How high the ground is now at a place, or at the edge of the map nearest to it. */
  private under(x: number, z: number): number {
    const column = THREE.MathUtils.clamp(Math.floor(x), 0, MAP_W - 1);
    return this.ground!.height[THREE.MathUtils.clamp(Math.floor(z), 0, MAP_D - 1) * MAP_W + column];
  }

  /** Shares the broken columns out over new pieces, evenly by volume; the oldest pieces make room for them. */
  private launch(): Fall {
    const { broken, falls } = this;
    const total = broken.reduce((sum, c) => sum + c.from - c.to, 0);
    const n = Math.min(this.cap, total);
    const size = Math.cbrt(total / n);
    const tallest = broken.reduce((most, c) => Math.max(most, c.from - c.floor), 0);
    const time = Math.min(LONGEST_FALL, SHORTEST_FALL + (tallest - 1) * FALL_PER_BLOCK);
    let over = falls.reduce((sum, f) => sum + f.pieces.length, n) - this.cap;
    for (const f of falls) if (over > 0) over -= f.pieces.splice(0, over).length;
    this.falls = falls.filter((f) => f.pieces.length > 0 || f.large); // a large one still holds the match
    const pieces: Piece[] = [];
    let column = 0;
    let passed = 0;
    for (let i = 0; i < n; i++) {
      const block = Math.floor(((i + 0.5) * total) / n);
      while (block >= passed + broken[column].from - broken[column].to) {
        passed += broken[column].from - broken[column].to;
        column++;
      }
      const { cell, to, kind } = broken[column];
      const axis = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      if (axis.lengthSq() < 1e-4) axis.set(1, 0, 0);
      pieces.push({
        x: (cell % MAP_W) + 0.5, y: to + block - passed + 0.5, z: Math.floor(cell / MAP_W) + 0.5,
        vx: (Math.random() - 0.5) * 0.9, vz: (Math.random() - 0.5) * 0.9, since: 0,
        floor: 0, end: 0, size: size * (0.75 + Math.random() * 0.35),
        axis: axis.normalize(), spin: 1.5 + Math.random() * 4, angle: 0, down: false,
        color: new THREE.Color(COLORS[kind as Block] ?? COLORS[Block.Stone]).multiplyScalar(0.75 + Math.random() * 0.35),
        dusty: i % 4 === 0,
      });
    }
    const large = this.blocks > LARGE_COLLAPSE;
    const middle = { x: 0, y: 0, z: 0 };
    for (const { cell, to } of broken) {
      middle.x += ((cell % MAP_W) + 0.5) / broken.length;
      middle.y += to / broken.length;
      middle.z += (Math.floor(cell / MAP_W) + 0.5) / broken.length;
    }
    if (large) this.fx.jolt(0, 'huge', middle);
    // Dust along the break.
    const stride = Math.ceil(broken.length / MAX_CLOUDS);
    for (let i = 0; i < broken.length; i += stride) {
      const { cell, to } = broken[i];
      this.cloud((cell % MAP_W) + 0.5, to + 0.5, Math.floor(cell / MAP_W) + 0.5, 1);
    }
    broken.length = this.blocks = 0;
    return { pieces, age: 0, time, gravity: (2 * tallest) / (time * time), large, middle };
  }

  private cloud(x: number, y: number, z: number, size: number): void {
    this.fx.haze(x, y, z, 0.5 + size * 0.3, DUST[(Math.random() * DUST.length) | 0], 1 + Math.random() * 0.5, 0.6, 0.9);
  }
}

/** How far something has come down after so many seconds. */
function fallen(gravity: number, seconds: number): number {
  return (gravity * seconds * seconds) / 2;
}

/** A lump of 3 by 3 by 3 voxels, one block wide, with some of its outer ones broken off. */
function chunk(): THREE.BufferGeometry {
  const voxels: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 27; i++) {
    const [x, y, z] = [(i % 3) - 1, (Math.floor(i / 3) % 3) - 1, Math.floor(i / 9) - 1];
    const outer = Math.abs(x) + Math.abs(y) + Math.abs(z);
    if (outer === 0 || (outer === 3 && hash(i) % 5 < 3) || (outer === 2 && hash(i) % 5 === 0)) continue;
    const voxel = new THREE.BoxGeometry(1 / 3, 1 / 3, 1 / 3).translate(x / 3, y / 3, z / 3);
    const shade = 0.72 + (hash(i + 27) % 100) / 350;
    voxel.setAttribute('color', new THREE.BufferAttribute(new Float32Array(voxel.attributes.position.count * 3).fill(shade), 3));
    voxels.push(voxel);
  }
  const merged = mergeGeometries(voxels);
  for (const voxel of voxels) voxel.dispose();
  return merged;
}
