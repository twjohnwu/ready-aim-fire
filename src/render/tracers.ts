// Bursts of tracer rounds fired into the sky far outside the field: picture only. Their clock and their chance are their
// own, so the match's random generator is not drawn from. Every dash climbs away from the field, so that none can be
// taken for a shell on its way in. One pooled instanced mesh, one burst at a time; nothing is allocated per frame.
import * as THREE from 'three';
import { MAP_D, MAP_W } from '../contract';
import { mulberry32, type Rng } from '../sim/rng';
import type { Res } from './res';

const [FEWEST, MOST] = [4, 7];
/** Seconds from the start of one burst to the next: at least, and at most so many more. */
const [PAUSE, PAUSE_MORE] = [4, 6];
/** Seconds between two dashes of a burst, and how long each is seen; a burst is over well before the next. */
const STAGGER = 0.12;
const LIFE = 1.8;
/** Blocks a second, and the share of it that leads away from the field against the share that leads up. */
const SPEED = 20;
const OUTWARD = 0.3;
/** How much the dashes of one burst, and the bursts, lean to either side. */
const LEAN = 0.35;
const SPREAD = 0.06;
/** Below the ground of the field: they come up from behind the country around. */
const FROM_Y = -1;
const THICK = 0.45;
const LONG = 2.6;
const COLORS = [0xffb44a, 0xff6a3a, 0xc8ff7a];
const FORWARD = new THREE.Vector3(0, 0, 1);

export class Tracers {
  readonly mesh: THREE.InstancedMesh;
  /** The place of the burst in the air, as given to load(). */
  from: readonly [number, number] = [0, 0];
  private places: readonly (readonly [number, number])[] = [];
  private rng: Rng = mulberry32(0);
  /** Seconds until the next burst, and since this one began. */
  private wait = 0;
  private age = 0;
  private count = 0;
  private color = 0;
  private ways = Array.from({ length: MOST }, () => new THREE.Vector3());
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private at = new THREE.Vector3();
  private size = new THREE.Vector3(THICK, THICK, LONG);
  private paint = new THREE.Color();

  constructor(res: Res) {
    const material = res.own(new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    this.mesh = res.own(new THREE.InstancedMesh(res.box, material, MOST));
    this.mesh.name = 'tracers';
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, this.paint); // allocates the colours now rather than in play
    this.mesh.count = 0;
  }

  /** A new match; without places there are none. */
  load(places: readonly (readonly [number, number])[], seed: number): void {
    this.places = places;
    this.rng = mulberry32(seed);
    this.wait = 1 + this.rng() * PAUSE;
    this.count = this.mesh.count = 0;
  }

  update(dt: number): void {
    if (this.places.length === 0) return;
    this.age += dt;
    this.wait -= dt;
    if (this.wait <= 0) this.fire();
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      const t = this.age - i * STAGGER;
      if (t < 0 || t >= LIFE) continue;
      const way = this.ways[i];
      this.q.setFromUnitVectors(FORWARD, way);
      this.at.set(this.from[0], FROM_Y, this.from[1]).addScaledVector(way, SPEED * t);
      this.mesh.setMatrixAt(n, this.m.compose(this.at, this.q, this.size));
      // Added light: a darker colour is a fainter dash.
      this.mesh.setColorAt(n++, this.paint.setHex(COLORS[this.color]).multiplyScalar(Math.min(1, 1.6 * (1 - t / LIFE))));
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }

  private fire(): void {
    const { rng } = this;
    this.wait += PAUSE + rng() * PAUSE_MORE;
    this.age = 0;
    this.from = this.places[Math.floor(rng() * this.places.length)];
    this.color = Math.floor(rng() * COLORS.length);
    this.count = FEWEST + Math.floor(rng() * (MOST - FEWEST + 1));
    const [x, z] = this.from;
    const outX = x < 0 ? -1 : x > MAP_W ? 1 : 0;
    const outZ = z < 0 ? -1 : z > MAP_D ? 1 : 0;
    const out = OUTWARD / Math.hypot(outX, outZ);
    const lean = (rng() - 0.5) * 2 * LEAN;
    for (let i = 0; i < this.count; i++) {
      const side = lean + (rng() - 0.5) * 2 * SPREAD;
      // Along the edge to one side, away from the field, and up.
      this.ways[i].set(outX * out - outZ * side, 1, outZ * out + outX * side).normalize();
    }
  }
}
