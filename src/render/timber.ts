// Trees that an explosion or a shot has felled: each tips over away from it, lies there for a moment
// and sinks into the ground. Drawing only; in the rules the tree is gone at once, and nothing waits.
import * as THREE from 'three';
import { Block, MAP_W, type SimEvent, type Terrain, type Vec3 } from '../contract';
import { inMap, OPEN_GROUND } from '../sim/terrain';
import { hash } from './buildings';
import type { Effects } from './effects';
import type { Look } from './looks';
import type { Quality } from './quality';
import { COLORS, type TerrainView } from './terrain';

/** Seconds a tree falls, from the lowest hedge to the tallest tree; how long it then lies and sinks. */
const FALL: Record<Quality, [number, number]> = { high: [0.8, 1.2], low: [0.5, 0.8] };
const LIE: Record<Quality, number> = { high: 2, low: 0.8 };
const SINK = 0.7;
const TALLEST = 7;
/** Seconds between the trees of one explosion, the nearest first, and at most until the last. */
const APART = 0.09;
const LAST_START = 0.6;
/** A trunk hardly moves at first. */
const GATHER = 2.6;
/** It springs back by this angle once. */
const BOUNCE = 0.08;
const BOUNCE_SECONDS = 0.3;
/** Half the width of a crown, which keeps the top of the trunk off the ground. */
const CROWN = 0.8;
const DUST = [0xb8aea0, 0x9c9388];
const SNOW = [0xffffff, 0xe6edf4];

type Change = Extract<SimEvent, { type: 'terrainChanged' }>;
export type TimberFx = Pick<Effects, 'haze' | 'spray'>;

interface Tree {
  model: THREE.Object3D;
  /** Where its foot stood, and the ground there now. */
  foot: number;
  floor: number;
  length: number;
  /** The way it falls, across which it turns, and how far. */
  x: number;
  z: number;
  axis: THREE.Vector3;
  rest: number;
  /** Seconds since it began to fall; negative before. */
  age: number;
  fall: number;
  down: boolean;
}

export class Timber {
  readonly root = new THREE.Group();
  /** The terrain as the events so far have left it. */
  readonly shown: Terrain = { height: new Uint8Array(0), kind: new Uint8Array(0), crater: new Uint8Array(0) };
  private trees: Tree[] = [];
  private puff = DUST;
  private leaves: number[] = [];

  constructor(
    private fx: TimberFx, private view: Pick<TerrainView, 'tree'>, private box: THREE.BufferGeometry, private quality: Quality,
  ) {
    this.root.name = 'timber';
  }

  /** Trees in the picture. */
  get live(): number {
    return this.trees.length;
  }

  load(t: Terrain, look?: Look): void {
    this.cancel();
    for (const layer of ['height', 'kind', 'crater'] as const) this.shown[layer] = t[layer].slice();
    const snow = look?.weathering === 'snow';
    this.puff = snow ? SNOW : DUST;
    this.leaves = [...(look?.leaves ?? [COLORS[Block.Leaf], 0x4f9440]), ...(snow ? SNOW : [])];
  }

  cancel(): void {
    for (const tree of this.trees) this.remove(tree);
    this.trees.length = 0;
  }

  /**
   * These cells changed: the trees among them fall, away from the blast at `from`. `course` is the
   * way of the shot that ended in a cell, for a tree it struck itself.
   */
  felled(change: Change, from: Vec3 | null, course: (cell: number) => { x: number; z: number } | null): void {
    const { shown } = this;
    const { cells, height, kind } = change;
    const trees = cells.filter((i, n) => shown.kind[i] === Block.Leaf && kind[n] !== Block.Leaf && shown.height[i] > height[n])
      .map((cell) => {
        const x = (cell % MAP_W) + 0.5;
        const z = Math.floor(cell / MAP_W) + 0.5;
        return { cell, x, z, top: shown.height[cell], far: from ? Math.hypot(x - from.x, z - from.z) : 0 };
      })
      .sort((a, b) => a.far - b.far || a.cell - b.cell);
    cells.forEach((i, n) => {
      for (const layer of ['height', 'kind', 'crater'] as const) shown[layer][i] = change[layer][n];
    });
    trees.forEach(({ cell, x, z, top }, n) => {
      const way = new THREE.Vector3();
      const struck = course(cell);
      if (struck) way.set(struck.x, 0, struck.z);
      if (from && way.lengthSq() < 1e-4) way.set(x - from.x, 0, z - from.z);
      const angle = hash(cell) % 360;
      if (way.lengthSq() < 1e-4) way.set(Math.sin(angle), 0, Math.cos(angle)); // struck from right above
      way.normalize();
      const foot = Math.min(OPEN_GROUND, top - 1);
      const length = top - foot;
      const [short, long] = FALL[this.quality];
      const model = this.view.tree(cell, top);
      model.position.set(x, foot, z);
      this.root.add(model);
      this.trees.push({
        model, foot, floor: shown.height[cell], length, x: way.x, z: way.z, axis: new THREE.Vector3(way.z, 0, -way.x),
        rest: this.restAt(x, z, shown.height[cell], length, way),
        age: -Math.min(LAST_START, n * APART), fall: short + (long - short) * Math.min(1, length / TALLEST), down: false,
      });
    });
  }

  update(dt: number): void {
    if (this.trees.length === 0) return;
    const lie = LIE[this.quality];
    this.trees = this.trees.filter((tree) => {
      tree.age += dt;
      const { model, foot, floor, length, axis, rest, age, fall } = tree;
      const sunk = (age - fall - lie) / SINK;
      if (sunk >= 1) {
        this.remove(tree);
        return false;
      }
      const share = THREE.MathUtils.clamp(age / fall, 0, 1);
      const back = THREE.MathUtils.clamp((age - fall) / BOUNCE_SECONDS, 0, 1);
      const angle = rest * share ** GATHER - BOUNCE * Math.sin(Math.PI * back);
      model.quaternion.setFromAxisAngle(axis, angle);
      // Deep enough for its highest point to go under.
      const depth = Math.max(0, Math.cos(rest)) * length + 2 * CROWN;
      model.position.y = foot + (floor - foot) * share ** 2 - Math.max(0, sunk) * depth;
      if (share === 1 && !tree.down) {
        tree.down = true;
        if (this.quality === 'high') this.land(tree);
      }
      return true;
    });
  }

  /** How far a tree can tip: until it lies on its crown, or on whatever stands in its way. */
  private restAt(x: number, z: number, floor: number, length: number, way: THREE.Vector3): number {
    let slope = -0.3;
    for (let d = 1; d <= length; d += 0.5) {
      const [px, pz] = [x + way.x * d, z + way.z * d];
      const top = inMap(px, pz) ? this.shown.height[Math.floor(pz) * MAP_W + Math.floor(px)] : OPEN_GROUND;
      slope = Math.max(slope, Math.atan2(top - floor, d));
    }
    return Math.max(0.3, Math.PI / 2 - slope - Math.min(0.5, Math.atan2(CROWN, length * 0.65)));
  }

  /** Dust along the trunk, and leaves or snow off the crown. */
  private land({ model, length, x, z, rest }: Tree): void {
    const { fx, puff } = this;
    const at = (share: number) => {
      const out = Math.sin(rest) * length * share;
      return { x: model.position.x + x * out, y: model.position.y + Math.cos(rest) * length * share + 0.2, z: model.position.z + z * out };
    };
    for (let k = 1; k <= 4; k++) {
      const p = at(k / 4);
      fx.haze(p.x, p.y, p.z, 0.6, puff[k % puff.length], 1, 0.6, 0.7);
    }
    fx.spray(at(0.7), 8 + 2 * length, 2.5, 0.16, this.leaves, 0.9, 5);
  }

  private remove({ model }: Tree): void {
    this.root.remove(model);
    model.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry !== this.box) o.geometry.dispose();
    });
  }
}
