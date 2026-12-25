// Marks on the ground: ruts behind moving vehicles and scorch patches under explosions.
// Both are thin quads in one pooled mesh. On voxel terrain a scorch patch is one quad per voxel,
// so it follows the bumps. Nothing is allocated per frame.
import * as THREE from 'three';
import { type Terrain, type VehicleId, type VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import { type Beyond, offMap } from './beyond';
import type { Effects } from './effects';
import { FadeMesh } from './fade';
import { terrainTop } from './projectiles';
import type { Res } from './res';
import type { TerrainView } from './terrain';

const MAX_RUTS = 400;
/** Scorch quads: one per cell, or one per voxel on voxel terrain. */
const MAX_SCORCH = 160;
const MAX_FINE_SCORCH = 2400;
const RUT_LIFE = 40;
const SCORCH_LIFE = 20;
/** Distance driven between two pieces of rut. */
const STEP = 0.35;
/** A longer move in one frame is a jump, not driving. */
const JUMP = 2;
const LIFT = 0.02;
const DUST_EVERY = 0.09;
const TRACKED: VehicleId[] = ['tiger2', 'abrams', 'quarryback'];

/** Distance of the ruts from the centre line, and their width, from the wheel boxes. */
function gaugeOf(id: VehicleId): { half: number; width: number } {
  let half = 0;
  let wheel = 0.3;
  for (const p of VEHICLES[id].parts) {
    if (p.role !== 'wheel' || Math.abs(p.center[0]) < half) continue;
    half = Math.abs(p.center[0]);
    wheel = p.size[0];
  }
  return { half, width: TRACKED.includes(id) ? Math.max(0.34, wheel * 0.85) : 0.14 };
}

interface Tracked { x: number; z: number; known: boolean; dust: number }

export class GroundMarks {
  private decals: FadeMesh;
  /** Size of a scorch quad in blocks, and how many there are. */
  private grain: number;
  private maxScorch: number;
  private max: number;
  private x: Float32Array;
  private z: Float32Array;
  private h: Float32Array;
  private w: Float32Array;
  private l: Float32Array;
  private yaw: Float32Array;
  private age: Float32Array;
  private life: Float32Array;
  private strength: Float32Array;
  private nextRut = 0;
  private nextScorch = 0;
  private terrain: Terrain | null = null;
  private vehicles: Tracked[] = [0, 1].map(() => ({ x: 0, z: 0, known: false, dust: 0 }));
  private gauges = new Map((Object.keys(VEHICLES) as VehicleId[]).map((id) => [id, gaugeOf(id)]));
  private m = new THREE.Matrix4();
  private size = new THREE.Vector3();
  private color = new THREE.Color();

  constructor(res: Res, private view: TerrainView, private beyond: Beyond | null = null) {
    this.grain = view.fine ? 0.25 : 1;
    this.maxScorch = view.fine ? MAX_FINE_SCORCH : MAX_SCORCH;
    this.max = MAX_RUTS + this.maxScorch;
    const list = () => new Float32Array(this.max);
    [this.x, this.z, this.h, this.w, this.l] = [list(), list(), list(), list(), list()];
    [this.yaw, this.age, this.life, this.strength] = [list(), list(), list(), list()];
    this.decals = new FadeMesh(res, new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.max, {
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.decals.mesh.renderOrder = -1; // under smoke, ghosts and glows
  }

  get mesh(): THREE.InstancedMesh {
    return this.decals.mesh;
  }

  /** A new match: forgets all marks. */
  load(t: Terrain): void {
    this.terrain = t;
    this.life.fill(0);
    for (let i = 0; i < this.max; i++) this.decals.hide(i);
    this.decals.commit(0);
    this.nextRut = this.nextScorch = 0;
    for (const v of this.vehicles) v.known = false;
  }

  /** Height of the column under a point; off the map that of the surroundings, or -1 without any. */
  floor(x: number, z: number): number {
    if (!this.terrain) return -1;
    if (offMap(x, z)) return this.beyond ? this.beyond.top(x, z) : -1;
    return terrainTop(this.terrain, x, z);
  }

  private wet(x: number, z: number): boolean {
    return this.beyond && offMap(x, z) ? this.beyond.wet(x, z) : this.view.wet(x, z);
  }

  /** Height of the drawn surface at a point; -1 where none can carry a mark. */
  private surface(x: number, z: number): number {
    return this.beyond && offMap(x, z) ? this.beyond.top(x, z) : this.view.surface(this.terrain!, x, z);
  }

  /** Darkens the ground around a blast that reaches it. */
  scorch(x: number, y: number, z: number, radius: number): void {
    const { grain } = this;
    const reach = Math.max(0.6, radius * 0.8);
    for (let cz = Math.floor((z - reach) / grain); cz <= Math.floor((z + reach) / grain); cz++) {
      for (let cx = Math.floor((x - reach) / grain); cx <= Math.floor((x + reach) / grain); cx++) {
        const px = (cx + 0.5) * grain;
        const pz = (cz + 0.5) * grain;
        const d = Math.hypot(px - x, pz - z);
        const own = cx === Math.floor(x / grain) && cz === Math.floor(z / grain);
        if (!own && d > reach) continue;
        const h = this.floor(px, pz);
        if (h < 0 || Math.abs(h - y) > radius + 1 || this.wet(px, pz)) continue;
        const i = MAX_RUTS + (this.nextScorch++ % this.maxScorch);
        const strength = 0.65 * (1 - Math.min(1, d / (reach + 0.6)) * 0.6);
        this.add(i, px, pz, 0.98 * grain, 0.98 * grain, 0, SCORCH_LIFE, strength, 0x14100c);
      }
    }
  }

  /** Follows one vehicle (slot 0 or 1): lays ruts and kicks up dust while it moves. */
  drive(slot: number, v: VehicleState, dt: number, fx: Effects): void {
    const last = this.vehicles[slot];
    const dx = v.x - last.x;
    const dz = v.z - last.z;
    const moved = Math.hypot(dx, dz);
    if (!last.known || moved > JUMP) {
      last.x = v.x;
      last.z = v.z;
      last.known = true;
      return;
    }
    if (moved < STEP) return void (last.dust = Math.max(0, last.dust - dt));
    last.x = v.x;
    last.z = v.z;
    const { half, width } = this.gauges.get(v.id)!;
    const yaw = Math.atan2(dx, dz);
    const sideX = Math.cos(v.heading);
    const sideZ = -Math.sin(v.heading);
    const lines = half < 0.1 ? 1 : 2;
    for (let n = 0; n < lines; n++) {
      const off = lines === 1 ? 0 : (n === 0 ? -half : half);
      const x = v.x - dx / 2 + sideX * off;
      const z = v.z - dz / 2 + sideZ * off;
      const h = this.floor(x, z);
      // Not on water, up a wall, or out over a drop.
      if (h < 0 || h > v.y + 0.5 || h < v.y - 1.2 || this.wet(x, z)) continue;
      this.add(this.nextRut++ % MAX_RUTS, x, z, width, moved + 0.08, yaw, RUT_LIFE, 0.6, 0x1c150e);
    }
    last.dust -= dt;
    if (last.dust > 0 || this.view.wet(v.x, v.z)) return;
    last.dust = DUST_EVERY;
    const back = VEHICLES[v.id].radius * 0.8;
    fx.dust(v.x - Math.sin(yaw) * back, v.y + 0.15, v.z - Math.cos(yaw) * back, Math.max(half, 0.2));
  }

  update(dt: number): void {
    if (!this.terrain) return;
    let alive = 0;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] === 0) continue;
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        this.life[i] = 0;
        this.decals.hide(i);
        continue;
      }
      alive++;
      const x = this.x[i];
      const z = this.z[i];
      const real = this.surface(x, z);
      if (real !== this.h[i]) {
        // A crater was dug under the mark, or its voxels were drawn anew.
        this.h[i] = real;
        this.write(i);
      }
      const left = 1 - this.age[i] / this.life[i];
      // Hidden while its column is drawn cut down.
      const shown = real >= 0 && (offMap(x, z) || !this.view.isCut(x, z));
      this.decals.opacity(i, shown ? this.strength[i] * Math.min(1, left * 1.7) : 0);
    }
    this.decals.commit(alive > 0 ? this.max : 0);
  }

  private add(
    i: number, x: number, z: number, w: number, l: number, yaw: number,
    life: number, strength: number, color: number,
  ): void {
    this.x[i] = x;
    this.h[i] = this.surface(x, z);
    this.z[i] = z;
    this.w[i] = w;
    this.l[i] = l;
    this.yaw[i] = yaw;
    this.age[i] = 0;
    this.life[i] = life;
    this.strength[i] = strength;
    this.write(i);
    this.decals.tint(i, this.color.setHex(color));
  }

  private write(i: number): void {
    this.m.makeRotationY(this.yaw[i]).scale(this.size.set(this.w[i], 1, this.l[i]));
    this.m.setPosition(this.x[i], this.h[i] + LIFT, this.z[i]);
    this.decals.place(i, this.m);
  }
}
