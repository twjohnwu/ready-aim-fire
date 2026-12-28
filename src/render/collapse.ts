// Broken columns coming down: tumbling pieces of what a large crater took away and of a building
// that collapsed. Drawing only; the rules already have the new heights, and so has the terrain.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Block, MAP_D, MAP_W, type Slab, type Terrain } from '../contract';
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
/** Ground in a crater goes down by this much, which is not a fall. */
const DUG = 2;
const MAX_CLOUDS = 28;
const DUST = [0xb8aea0, 0x9c9388, 0x857b70];
const SHAKE = 0.08;

export type FallFx = Pick<Effects, 'haze' | 'jolt'>;

/** The part of one column that came down, and how high the ground is that it falls to. */
interface Column { cell: number; from: number; to: number; floor: number; kind: number }

interface Piece {
  x: number; y: number; z: number; vx: number; vz: number;
  floor: number; size: number; axis: THREE.Vector3; spin: number; angle: number; down: boolean;
}

export class Falling {
  readonly root = new THREE.Group();
  private mesh: THREE.InstancedMesh;
  private cap: number;
  /** The columns as they were last shown. */
  private height = new Uint8Array(CELLS);
  private kind = new Uint8Array(CELLS);
  /** Columns broken since the last frame. */
  private broken: Column[] = [];
  /** Blocks of collapsed buildings among them. */
  private blocks = 0;
  private pieces: Piece[] = [];
  private large = false;
  private age = 0;
  private fall = 0;
  private gravity = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private at = new THREE.Vector3();
  private scale = new THREE.Vector3();
  private color = new THREE.Color();

  constructor(res: Res, private fx: FallFx, quality: Quality) {
    this.cap = PIECE_CAP[quality];
    const high = quality === 'high';
    this.mesh = res.own(new THREE.InstancedMesh(
      high ? res.own(chunk()) : res.box,
      high ? res.voxel() : res.own(new THREE.MeshLambertMaterial({ color: 0xffffff })), this.cap,
    ));
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, this.color); // allocates the colours now rather than in play
    this.mesh.count = 0;
    this.root.add(this.mesh);
  }

  /** True while a large collapse plays; the rules have to wait for it. */
  get collapsing(): boolean {
    return this.large;
  }

  /** Pieces in the picture. */
  get live(): number {
    return this.mesh.count;
  }

  load(t: Terrain): void {
    this.cancel();
    this.height.set(t.height);
    this.kind.set(t.kind);
  }

  cancel(): void {
    this.broken.length = this.pieces.length = this.blocks = 0;
    this.mesh.count = 0;
    this.large = false;
  }

  /** A crater was dug: what stood in it comes down. Trees fall whole (timber.ts). */
  dug(t: Terrain, cells: number[]): void {
    for (const i of cells) if (this.kind[i] === Block.Leaf) this.lower(t, i, Infinity);
    for (const i of cells) if (t.crater[i] === 1) this.lower(t, i, DUG);
  }

  /** A building lost a part of itself, which nothing waits for. */
  bite(t: Terrain, cells: number[]): void {
    for (const i of cells) this.lower(t, i, 0);
  }

  /** The rest of a building came down. */
  collapse(t: Terrain, cells: number[]): void {
    for (const i of cells) this.blocks += this.lower(t, i, 0);
    if (this.blocks > LARGE_COLLAPSE) this.large = true;
  }

  /** A slab over the ground came down: all of it, onto what is there now. */
  drop(t: Terrain, { cells, bottom, top, kind }: Slab): void {
    for (const cell of cells) {
      this.height[cell] = t.height[cell];
      this.kind[cell] = t.kind[cell];
      this.broken.push({ cell, from: top, to: bottom, floor: Math.min(bottom, t.height[cell]), kind });
      this.blocks += top - bottom;
    }
    if (this.blocks > LARGE_COLLAPSE) this.large = true;
  }

  /** Something stands there from now on that did not. */
  rose(t: Terrain, cells: readonly number[]): void {
    for (const i of cells) if (t.height[i] > this.height[i]) this.lower(t, i, Infinity);
  }

  /** Takes over the new height of a column; blocks that fell, if they were more than `least`. */
  private lower(t: Terrain, cell: number, least: number): number {
    const from = this.height[cell];
    const to = t.height[cell];
    const kind = this.kind[cell];
    this.height[cell] = to;
    this.kind[cell] = t.kind[cell];
    if (from - to <= least) return 0;
    this.broken.push({ cell, from, to, floor: to, kind });
    return from - to;
  }

  update(dt: number): void {
    if (this.broken.length > 0) this.launch();
    if (this.pieces.length === 0) return;
    const before = this.age;
    this.age += dt;
    const left = this.fall + LIE - this.age;
    if (left <= 0) {
      this.cancel();
      return;
    }
    if (this.large && this.age < this.fall && Math.floor(this.age * 6) !== Math.floor(before * 6)) this.fx.jolt(SHAKE);
    const drop = (this.gravity * this.age * this.age) / 2;
    const shrink = Math.min(1, left / SINK);
    this.pieces.forEach((p, i) => {
      if (!p.down) {
        const rest = p.floor + p.size * 0.35;
        p.x += p.vx * dt;
        p.z += p.vz * dt;
        p.angle += p.spin * dt;
        p.down = p.y - drop <= rest;
        if (p.down) {
          p.y = rest;
          if (i % 4 === 0) this.cloud(p.x, p.floor + 0.2, p.z, p.size);
        }
      }
      this.at.set(p.x, p.down ? p.y : p.y - drop, p.z);
      this.q.setFromAxisAngle(p.axis, p.angle);
      this.mesh.setMatrixAt(i, this.m.compose(this.at, this.q, this.scale.setScalar(p.size * shrink)));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Shares the broken columns out over the pieces, evenly by volume. */
  private launch(): void {
    const { broken, pieces, mesh, color } = this;
    const total = broken.reduce((sum, c) => sum + c.from - c.to, 0);
    const n = Math.min(this.cap, total);
    const size = Math.cbrt(total / n);
    const tallest = broken.reduce((most, c) => Math.max(most, c.from - c.floor), 0);
    this.age = 0;
    this.fall = Math.min(LONGEST_FALL, SHORTEST_FALL + (tallest - 1) * FALL_PER_BLOCK);
    this.gravity = (2 * tallest) / (this.fall * this.fall);
    pieces.length = 0;
    let column = 0;
    let passed = 0;
    for (let i = 0; i < n; i++) {
      const block = Math.floor(((i + 0.5) * total) / n);
      while (block >= passed + broken[column].from - broken[column].to) {
        passed += broken[column].from - broken[column].to;
        column++;
      }
      const { cell, to, floor, kind } = broken[column];
      const axis = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      if (axis.lengthSq() < 1e-4) axis.set(1, 0, 0);
      pieces.push({
        x: (cell % MAP_W) + 0.5, y: to + block - passed + 0.5, z: Math.floor(cell / MAP_W) + 0.5,
        vx: (Math.random() - 0.5) * 0.9, vz: (Math.random() - 0.5) * 0.9,
        floor, size: size * (0.75 + Math.random() * 0.35),
        axis: axis.normalize(), spin: 1.5 + Math.random() * 4, angle: 0, down: false,
      });
      color.setHex(COLORS[kind as Block] ?? COLORS[Block.Stone]).multiplyScalar(0.75 + Math.random() * 0.35);
      mesh.setColorAt(i, color);
    }
    mesh.count = n;
    mesh.instanceColor!.needsUpdate = true;
    // Dust along the break.
    const stride = Math.ceil(broken.length / MAX_CLOUDS);
    for (let i = 0; i < broken.length; i += stride) {
      const { cell, to } = broken[i];
      this.cloud((cell % MAP_W) + 0.5, to + 0.5, Math.floor(cell / MAP_W) + 0.5, 1);
    }
    broken.length = this.blocks = 0;
  }

  private cloud(x: number, y: number, z: number, size: number): void {
    this.fx.haze(x, y, z, 0.5 + size * 0.3, DUST[(Math.random() * DUST.length) | 0], 1 + Math.random() * 0.5, 0.6, 0.9);
  }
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
