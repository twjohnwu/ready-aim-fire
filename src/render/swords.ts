// The flying sword once it is no shot: those left standing, all in one instanced mesh that is written
// only when the rules' list changes, the shards of one that breaks, and the flash as one splits.
import * as THREE from 'three';
import { MAP_D, MAP_W, type MatchState, type SimEvent, type Terrain, type Vec3 } from '../contract';
import type { Effects } from './effects';
import type { Glow } from './glow';
import { voxelGeometry } from './projectiles';
import type { Quality } from './quality';
import type { Res } from './res';
import { ammoFrames } from './voxmodels/ammo';
import { hash } from './voxmodels/kit';

/** The effects the swords borrow. */
export type SwordFx = Pick<Effects, 'spray'> & { glow: Pick<Glow, 'sprite'> };

/** A standing sword is the shot's model at this size: 2 blocks of it above the ground, the point below. */
const SCALE = 1.17;
const BURIED = 0.25;
/** From the model's middle to either end. */
const HALF_LENGTH = 0.96;
/** Radians it leans at most, each way. */
const LEAN = 0.24;
/** How many breaking swords of one frame throw shards, and how many shards each. */
export const SHATTERS: Record<Quality, number> = { high: 8, low: 4 };
const SHARDS: Record<Quality, number> = { high: 10, low: 5 };
const SHARD = [0xf4f8ff, 0xd5dde7, 0x9fe8dc, 0x2fa06f];

const STREAKS = 5;
export const FLASH_SECONDS = 0.35;
/** Seconds in which a streak reaches its end, and how far that is from the split. */
const OUT = 0.2;
const REACH = 4;
const WIDTH = 0.16;
const CYAN = 0x7fe8d8;
const AHEAD = new THREE.Vector3(0, 0, 1);
/** Point down, for a model that points along +z. */
const DOWN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
/** The events after which the standing swords, or the ground under them, may be other than they were. */
const CHANGES: ReadonlySet<SimEvent['type']> = new Set(['swordLanded', 'swordBroken', 'terrainChanged', 'collapse']);

export class Swords {
  readonly root = new THREE.Group();
  private standing: THREE.InstancedMesh;
  private streaks: THREE.InstancedMesh;
  /** What each instance of `standing` was last written for. */
  private cells = new Int32Array(MAP_W * MAP_D).fill(-1);
  private heights = new Uint8Array(MAP_W * MAP_D);
  /** The rules' list is to be looked over at the next stand(). */
  private dirty = true;
  /** Where each streak of the flash goes: down the middle, and to the arms of the cross. */
  private ways = Array.from({ length: STREAKS }, () => new THREE.Vector3());
  private origin = new THREE.Vector3();
  private age = Infinity;
  private arms = STREAKS;
  private shattered = 0;
  private m = new THREE.Matrix4();
  private at = new THREE.Vector3();
  private lean = new THREE.Quaternion();
  private turn = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private size = new THREE.Vector3();

  constructor(res: Res, private fx: SwordFx, private quality: Quality) {
    const make = (shape: THREE.BufferGeometry, material: THREE.Material, max: number) => {
      const mesh = res.own(new THREE.InstancedMesh(shape, material, max));
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.count = 0;
      this.root.add(mesh);
      return mesh;
    };
    this.standing = make(res.own(voxelGeometry(ammoFrames('sword')[0])), res.voxel(), MAP_W * MAP_D);
    // Not additive: against a bright sky the cyan would be lost.
    this.streaks = make(
      res.box, res.own(new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.85, depthWrite: false })),
      STREAKS,
    );
  }

  clear(): void {
    this.standing.count = this.streaks.count = 0;
    this.age = Infinity;
    this.shattered = 0;
    this.dirty = true;
  }

  /** To be told of everything that happens in the match, also of what is not shown yet. */
  hear(events: readonly SimEvent[]): void {
    if (events.some((e) => CHANGES.has(e.type))) this.dirty = true;
  }

  /** Draws the rules' list, if there is reason to think it has changed; only what differs is written. */
  stand(state: Pick<MatchState, 'obstacles' | 'terrain'>): void {
    if (!this.dirty) return;
    this.dirty = false;
    const { terrain } = state;
    const obstacles = state.obstacles.filter(({ kind }) => kind === 'sword'); // animals with horns are drawn as scenery
    let changed = obstacles.length !== this.standing.count;
    for (let i = 0; i < obstacles.length; i++) {
      const { cell } = obstacles[i];
      const height = terrain.height[cell];
      if (this.cells[i] === cell && this.heights[i] === height) continue;
      this.cells[i] = cell;
      this.heights[i] = height;
      this.plant(i, cell, height);
      changed = true;
    }
    if (!changed) return;
    this.standing.count = obstacles.length;
    this.standing.instanceMatrix.needsUpdate = true;
  }

  /** Point down in the middle of its cell, leaning and turned as the cell has it, the same every time. */
  private plant(i: number, cell: number, height: number): void {
    const x = cell % MAP_W;
    const z = Math.floor(cell / MAP_W);
    this.lean.setFromEuler(this.euler.set(
      (hash(x, z, 1) - 0.5) * 2 * LEAN, (hash(x, z, 2) - 0.5) * 2, (hash(x, z, 3) - 0.5) * 2 * LEAN,
    ));
    this.at.set(0, HALF_LENGTH * SCALE - BURIED, 0).applyQuaternion(this.lean);
    this.at.x += x + 0.5;
    this.at.y += height;
    this.at.z += z + 0.5;
    this.turn.multiplyQuaternions(this.lean, DOWN);
    this.standing.setMatrixAt(i, this.m.compose(this.at, this.turn, this.size.setScalar(SCALE)));
  }

  /** Shards where the sword of this cell stood. */
  shatter(cell: number, terrain: Terrain): void {
    if (this.shattered >= SHATTERS[this.quality]) return;
    this.shattered++;
    const pos = { x: (cell % MAP_W) + 0.5, y: terrain.height[cell] + 1, z: Math.floor(cell / MAP_W) + 0.5 };
    this.fx.spray(pos, SHARDS[this.quality], 4, 0.14, SHARD, 0.6, 12);
  }

  /** One sword has split at `pos`, flying towards `heading`; `across` when only to the left and right. */
  split(pos: Vec3, heading: number, across = false): void {
    this.origin.set(pos.x, pos.y, pos.z);
    this.age = 0;
    this.ways[0].set(0, -1, 0);
    this.arms = across ? 3 : STREAKS;
    for (let i = 1; i < this.arms; i++) {
      const quarters = across ? 2 * i - 1 : i - 1;
      const a = heading + (quarters * Math.PI) / 2;
      this.ways[i].set(Math.sin(a), -0.45, Math.cos(a)).normalize();
    }
  }

  /** Once a frame, between the glow's begin() and end(). */
  update(dt: number): void {
    this.shattered = 0;
    this.age += dt;
    if (this.age >= FLASH_SECONDS) {
      this.streaks.count = 0;
      return;
    }
    const left = 1 - this.age / FLASH_SECONDS;
    const head = REACH * Math.min(1, this.age / OUT);
    const tail = REACH * Math.max(0, this.age / FLASH_SECONDS - 0.2);
    const length = Math.max(0.01, head - tail);
    for (let i = 0; i < this.arms; i++) {
      this.at.copy(this.origin).addScaledVector(this.ways[i], (head + tail) / 2);
      this.turn.setFromUnitVectors(AHEAD, this.ways[i]);
      this.size.set(WIDTH * left, WIDTH * left, length);
      this.streaks.setMatrixAt(i, this.m.compose(this.at, this.turn, this.size));
    }
    this.streaks.count = this.arms;
    this.streaks.instanceMatrix.needsUpdate = true;
    const { x, y, z } = this.origin;
    this.fx.glow.sprite(x, y, z, 2 + 4 * (1 - left), CYAN, left);
  }
}
