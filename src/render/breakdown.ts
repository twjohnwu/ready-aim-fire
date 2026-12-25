// A Tiger II that has broken down: a burst of sparks, arcs and black smoke when it happens, then
// arcs that crackle around the hull and a black column off the engine deck for as long as the rules
// say it cannot move. Smoke, sparks and glow come from the effects' pools; only the arcs are here.
import * as THREE from 'three';
import type { Side, VehicleId, VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { Effects } from './effects';
import type { Glow } from './glow';
import type { Quality } from './quality';
import type { Res } from './res';

/** The effects a breakdown borrows. */
export type BreakdownFx = Pick<Effects, 'haze'> & { glow: Pick<Glow, 'ember' | 'sprite'> };

/** Arcs around one vehicle: while it stands still, and in the burst; and the straight pieces of each. */
const ARCS: Record<Quality, { steady: number; burst: number; pieces: number }> = {
  high: { steady: 5, burst: 9, pieces: 8 },
  low: { steady: 2, burst: 4, pieces: 5 },
};
/** Most pieces of arc in the picture at once, on both vehicles. */
export const ARC_CAP: Record<Quality, number> = {
  high: 2 * ARCS.high.burst * ARCS.high.pieces, low: 2 * ARCS.low.burst * ARCS.low.pieces,
};
const SPARKS: Record<Quality, number> = { high: 26, low: 9 };
const PUFFS: Record<Quality, number> = { high: 9, low: 4 };
/** Seconds between the puffs of the column, and how long each lasts. */
const SMOKE_EVERY: Record<Quality, number> = { high: 0.05, low: 0.1 };
const SMOKE_LIFE = 1;
export const BURST_SECONDS = 1;
/** After the breakdown the column gets thinner for this long; its last puffs live no longer than that. */
const THIN = 0.5;
/** Seconds after which nothing of it is left. */
export const CLEARED_AFTER = 2 * THIN;

/** Darker than the grey smoke of a badly damaged vehicle. */
const SOOT_BLACK = 0x0e0d0d;
const SPARK = [0xffffff, 0x9fd8ff, 0x5aa8ff, 0xffd27a];
const GLOW = 0x3d86ff;
const CORE = 0xeaf8ff;
const HALO = 0x3f8dff;
const CORE_WIDTH = 0.07;
const HALO_WIDTH = 0.2;
/** How far outside the hull the arcs run. */
const OFF_HULL = 0.12;
const LURCH = 0.22;

interface Arc { left: number; wait: number; points: THREE.Vector3[] }
interface Patient {
  stuck: boolean;
  /** Seconds since the breakdown began, and since it ended. */
  burst: number;
  over: number;
  smokeIn: number;
  heading: number;
  arcs: Arc[];
}

/** Half width, half length and height of a vehicle's hull with its tracks. */
function hullOf(id: VehicleId): { x: number; z: number; top: number } {
  const boxes = VEHICLES[id].parts.filter((p) => p.attach === 'hull' && p.role !== 'deco');
  const far = (axis: number) => Math.max(...boxes.map((p) => Math.abs(p.center[axis]) + p.size[axis] / 2));
  return { x: far(0), z: far(2), top: far(1) };
}

const jitter = (width: number) => (Math.random() - 0.5) * width;
const AHEAD = new THREE.Vector3(0, 0, 1);

export class Breakdown {
  readonly root = new THREE.Group();
  private core: THREE.InstancedMesh;
  private halo: THREE.InstancedMesh;
  private patients: Record<Side, Patient>;
  private hulls = new Map<VehicleId, ReturnType<typeof hullOf>>();
  private from = new THREE.Vector3();
  private to = new THREE.Vector3();
  private middle = new THREE.Vector3();
  private turn = new THREE.Quaternion();
  private size = new THREE.Vector3();
  private m = new THREE.Matrix4();

  constructor(res: Res, private fx: BreakdownFx, private quality: Quality) {
    const { burst, pieces } = ARCS[quality];
    const make = (material: THREE.Material) => {
      const mesh = res.own(new THREE.InstancedMesh(res.box, material, ARC_CAP[quality]));
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.count = 0;
      this.root.add(mesh);
      return mesh;
    };
    // Not additive: in daylight the blue would be lost.
    this.halo = make(res.own(new THREE.MeshBasicMaterial({ color: HALO, transparent: true, opacity: 0.5, depthWrite: false })));
    this.core = make(res.flat(CORE));
    const patient = (): Patient => ({
      stuck: false, burst: Infinity, over: Infinity, smokeIn: 0, heading: 0,
      arcs: Array.from({ length: burst }, () => ({
        left: 0, wait: 0, points: Array.from({ length: pieces + 1 }, () => new THREE.Vector3()),
      })),
    });
    this.patients = { player: patient(), computer: patient() };
  }

  /** Pieces of arc in the picture. */
  get live(): number {
    return this.core.count;
  }

  /** True while anything new is still drawn for this side. */
  shows(side: Side): boolean {
    const { stuck, over } = this.patients[side];
    return stuck || over < THIN;
  }

  clear(): void {
    for (const p of Object.values(this.patients)) {
      p.stuck = false;
      p.burst = p.over = Infinity;
      for (const arc of p.arcs) arc.left = arc.wait = 0;
    }
    this.core.count = this.halo.count = 0;
  }

  /** `v` has just broken down: sparks and a black cloud off the engine deck. */
  strike(v: VehicleState): void {
    this.patients[v.side].burst = 0;
    const { x, y, z } = this.deck(v, this.to);
    for (let i = 0; i < SPARKS[this.quality]; i++) {
      const a = Math.random() * Math.PI * 2;
      const speed = 1 + Math.random() * 3;
      this.fx.glow.ember(
        x + jitter(0.9), y, z + jitter(0.9), Math.cos(a) * speed, 2.5 + Math.random() * 4, Math.sin(a) * speed,
        0.4 + Math.random() * 0.5, 0.14, SPARK[i % SPARK.length], 11, this.quality === 'high',
      );
    }
    for (let i = 0; i < PUFFS[this.quality]; i++) {
      this.fx.haze(x + jitter(1.2), y + 0.2, z + jitter(1), 0.6 + Math.random() * 0.3, SOOT_BLACK, 1 + Math.random() * 0.3, 0.9, 1.4);
    }
  }

  /** Adds to `out` how far the vehicle of this side lurches from where it stands. */
  lurch(side: Side, out: THREE.Vector3): void {
    const { burst: t, heading } = this.patients[side];
    if (t >= BURST_SECONDS) return;
    const along = LURCH * Math.exp(-5 * t) * Math.sin(16 * t) * (1 - t / BURST_SECONDS);
    out.x += Math.sin(heading) * along;
    out.y -= Math.abs(along) * 0.35;
    out.z += Math.cos(heading) * along;
  }

  /**
   * Once a frame, between the glow's begin() and end(). `ended` is true once the end of the match has
   * been seen; `zoom` widens the arcs for the view from high above.
   */
  update(player: VehicleState, computer: VehicleState, ended: boolean, dt: number, zoom: number): void {
    this.core.count = this.halo.count = 0;
    this.tend(player, player.brokenDown && !ended, dt, zoom);
    this.tend(computer, computer.brokenDown && !ended, dt, zoom);
    this.core.instanceMatrix.needsUpdate = this.halo.instanceMatrix.needsUpdate = true;
  }

  private tend(v: VehicleState, stuck: boolean, dt: number, zoom: number): void {
    const p = this.patients[v.side];
    p.burst += dt;
    p.over = stuck ? 0 : p.stuck ? dt : p.over + dt;
    p.stuck = stuck;
    p.heading = v.heading;
    if (p.over < THIN) this.smoke(p, v, dt);
    if (!stuck) return;
    const { steady, burst } = ARCS[this.quality];
    const wild = p.burst < BURST_SECONDS;
    const { y } = v;
    this.fx.glow.sprite(v.x, y + 1.3, v.z, 5, GLOW, (wild ? 0.45 : 0.22) + Math.random() * 0.14);
    for (let i = 0; i < (wild ? burst : steady); i++) {
      const arc = p.arcs[i];
      arc.left -= dt;
      if (arc.left <= 0) {
        arc.wait -= dt;
        // The first one never pauses, so that there is something to see at every moment.
        if (i > 0 && arc.wait > 0) continue;
        this.jump(arc, v.id);
        arc.left = 0.07 + Math.random() * 0.13;
        arc.wait = Math.random() * (wild ? 0.05 : 0.35);
      }
      this.draw(arc, v, zoom);
    }
  }

  /** The column off the engine deck. */
  private smoke(p: Patient, v: VehicleState, dt: number): void {
    p.smokeIn -= dt;
    if (p.smokeIn > 0) return;
    const left = 1 - p.over / THIN;
    p.smokeIn = SMOKE_EVERY[this.quality] * (2 - left);
    const { x, y, z } = this.deck(v, this.to);
    this.fx.haze(
      x + jitter(0.5), y, z + jitter(0.4), (0.45 + Math.random() * 0.25) * (0.5 + 0.5 * left), SOOT_BLACK,
      p.stuck ? SMOKE_LIFE : THIN, 0.9 * left, 2.4,
    );
  }

  /** The middle of the engine deck, at the rear of the hull. */
  private deck(v: VehicleState, out: THREE.Vector3): THREE.Vector3 {
    const { z, top } = this.hull(v.id);
    return out.set(v.x - Math.sin(v.heading) * (z - 0.25), v.y + top + 0.1, v.z - Math.cos(v.heading) * (z - 0.25));
  }

  private hull(id: VehicleId): ReturnType<typeof hullOf> {
    let hull = this.hulls.get(id);
    if (!hull) this.hulls.set(id, (hull = hullOf(id)));
    return hull;
  }

  /** A new way for an arc, in hull-local space: along the outside of the hull, or over the top of it. */
  private jump({ points }: Arc, id: VehicleId): void {
    const hull = this.hull(id);
    const x = hull.x + OFF_HULL;
    const z = hull.z + OFF_HULL;
    const last = points.length - 1;
    if (Math.random() < 0.4) {
      const over = VEHICLES[id].pivot[1] + 0.75 - hull.top;
      const [z0, z1] = [jitter(z * 1.6), jitter(z * 1.6)];
      const side = Math.random() < 0.5 ? -1 : 1;
      points.forEach((point, i) => {
        const k = i / last;
        point.set(side * x * (1 - 2 * k), hull.top + Math.sin(k * Math.PI) ** 0.5 * over, z0 + (z1 - z0) * k);
      });
      return;
    }
    // Round the edge of the hull seen from above, and up or down its side.
    const around = 4 * (x + z);
    const start = Math.random() * around;
    const way = (Math.random() < 0.5 ? -1 : 1) * (1.4 + Math.random() * 1.8);
    const [low, high] = [0.4 + Math.random() * 0.5, hull.top + 0.15];
    points.forEach((point, i) => {
      const k = i / last;
      let d = (start + way * k + around) % around;
      const y = way > 0 ? low + (high - low) * k : high + (low - high) * k;
      if (d < 2 * x) return void point.set(d - x, y, z);
      if ((d -= 2 * x) < 2 * z) return void point.set(x, y, z - d);
      if ((d -= 2 * z) < 2 * x) return void point.set(x - d, y, -z);
      point.set(-x, y, d - 2 * x - z);
    });
  }

  private draw({ points }: Arc, v: VehicleState, zoom: number): void {
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    const { from, to } = this;
    points.forEach((p, i) => {
      // The ends hold; what lies between them trembles.
      const shiver = i === 0 || i === points.length - 1 ? 0 : 0.26;
      const x = p.x + jitter(shiver);
      const z = p.z + jitter(shiver);
      to.set(v.x + x * cos + z * sin, v.y + p.y + jitter(shiver), v.z - x * sin + z * cos);
      if (i > 0) this.piece(from, to, zoom);
      from.copy(to);
    });
    if (this.quality === 'high') this.fx.glow.sprite(to.x, to.y, to.z, 0.7 * zoom, GLOW, 0.8);
  }

  private piece(a: THREE.Vector3, b: THREE.Vector3, zoom: number): void {
    const i = this.core.count;
    if (i === ARC_CAP[this.quality]) return;
    this.core.count = this.halo.count = i + 1;
    const length = this.middle.copy(b).sub(a).length();
    this.turn.setFromUnitVectors(AHEAD, this.middle.divideScalar(Math.max(length, 1e-6)));
    this.middle.copy(a).add(b).multiplyScalar(0.5);
    for (const [mesh, width] of [[this.core, CORE_WIDTH], [this.halo, HALO_WIDTH]] as const) {
      this.size.set(width * zoom, width * zoom, length + width * 0.5);
      mesh.setMatrixAt(i, this.m.compose(this.middle, this.turn, this.size));
    }
  }
}
