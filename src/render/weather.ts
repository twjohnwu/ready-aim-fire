// Weather of each map: one pooled mesh of flakes, drops, motes or leaves in a box around the view.
// A particle's place comes from its number and the time alone, wrapped into the box, so nothing is
// kept or allocated per frame and the particles do not ride along with the camera.
import * as THREE from 'three';
import { MAP_D, MAP_W } from '../contract';
import type { Quality } from './quality';
import type { Res } from './res';

export type Weather = 'clear' | 'snow' | 'dust' | 'leaves' | 'rain' | 'sandstorm';

export const MAX_WEATHER = 300;
/** Share of the particles that is drawn. */
const SHARE: Record<Quality, number> = { high: 1, low: 0.5 };

interface Kind {
  count: number;
  size: [number, number, number];
  /** Blocks per second. */
  fall: number;
  drift: [number, number];
  /** Side to side movement, in blocks, and how fast the pieces tumble. */
  wobble: number;
  spin: number;
  opacity: number;
  colors: number[];
  /** From high above, so much longer again, and turned the way they drift: streaks. */
  streak?: number;
}

const KINDS: Record<Exclude<Weather, 'clear'>, Kind> = {
  snow: {
    count: 240, size: [0.09, 0.09, 0.09], fall: 1.1, drift: [0.35, 0.2], wobble: 0.3, spin: 1, opacity: 0.9,
    colors: [0xffffff, 0xeef4ff],
  },
  rain: {
    count: 280, size: [0.025, 0.55, 0.025], fall: 13, drift: [1.2, 0.5], wobble: 0, spin: 0, opacity: 0.45,
    colors: [0xc4d6ee, 0xa9bedc],
  },
  dust: {
    count: 180, size: [0.08, 0.06, 0.08], fall: 0.08, drift: [2.4, 0.9], wobble: 0.25, spin: 2, opacity: 0.5,
    colors: [0xd9bd8e, 0xb89a70, 0xe8d3a8],
  },
  leaves: {
    count: 90, size: [0.2, 0.03, 0.14], fall: 0.7, drift: [0.9, 0.6], wobble: 0.55, spin: 3, opacity: 0.95,
    colors: [0xd9822b, 0xc2491d, 0xe6b83a, 0x7fae3c],
  },
  sandstorm: { // that of a match, see sandstorm.ts
    count: 300, size: [0.5, 0.05, 0.12], fall: 0.4, drift: [17, 5], wobble: 0.5, spin: 0, opacity: 0.75,
    colors: [0xd8a868, 0xc08a4c, 0xe6c08a], streak: 3,
  },
};

/** Box around the barrel camera, and how far ahead of it its middle is. */
const BOX: [number, number, number] = [30, 14, 30];
const AHEAD = 11;
/** Flakes are drawn larger from high above. */
const TOP_SIZE = 1.8;
const UP = new THREE.Vector3(0, 1, 0);

/** Fixed noise in [0, 1) per particle and axis. Mixed twice: with one product alone the axes follow each other, and all particles lie on lines. */
function seed(i: number, axis: number): number {
  let h = Math.imul(i * 3 + axis + 1, 2654435761);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 20) / 4096;
}

const wrap = (value: number, size: number) => ((value % size) + size) % size;

export class WeatherView {
  readonly mesh: THREE.InstancedMesh;
  private material: THREE.MeshBasicMaterial;
  private kind: Kind | null = null;
  /** Particles of the weather that is set. */
  private count = 0;
  private forward = new THREE.Vector3();
  private at = new THREE.Vector3();
  private size = new THREE.Vector3();
  private turn = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private m = new THREE.Matrix4();
  private color = new THREE.Color();

  constructor(res: Res, private quality: Quality = 'high') {
    this.material = res.own(new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }));
    this.mesh = res.own(new THREE.InstancedMesh(res.box, this.material, MAX_WEATHER));
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, this.color); // allocates the colours now rather than in play
    this.mesh.count = 0;
  }

  set(weather: Weather): void {
    this.kind = weather === 'clear' ? null : KINDS[weather];
    this.mesh.count = 0;
    if (!this.kind) return;
    const { colors, count, opacity } = this.kind;
    this.count = Math.round(count * SHARE[this.quality]);
    this.material.opacity = opacity;
    for (let i = 0; i < this.count; i++) this.mesh.setColorAt(i, this.color.setHex(colors[i % colors.length]));
    this.mesh.instanceColor!.needsUpdate = true;
  }

  /** So much of it is seen, from 0 to 1. */
  strength(share: number): void {
    if (this.kind) this.material.opacity = this.kind.opacity * share;
  }

  update(camera: THREE.Camera, time: number): void {
    const kind = this.kind;
    if (!kind) return;
    const top = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    // Straight down, the box is the whole map; otherwise it sits ahead of the camera.
    const wide = top ? MAP_W : BOX[0];
    const high = BOX[1];
    const deep = top ? MAP_D : BOX[2];
    let x0 = 0;
    let y0 = 0;
    let z0 = 0;
    if (!top) {
      this.forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
      x0 = camera.position.x + this.forward.x * AHEAD - wide / 2;
      y0 = camera.position.y - high * 0.6;
      z0 = camera.position.z + this.forward.z * AHEAD - deep / 2;
    }
    const grow = top ? TOP_SIZE : 1;
    const streak = top ? kind.streak : undefined;
    this.size.set(kind.size[0] * grow * (streak ?? 1), kind.size[1] * grow, kind.size[2] * grow);
    for (let i = 0; i < this.count; i++) {
      const phase = seed(i, 0) * Math.PI * 2 + time * 1.7;
      const x = seed(i, 0) * wide + kind.drift[0] * time + Math.sin(phase) * kind.wobble;
      const y = seed(i, 1) * high - kind.fall * (0.8 + seed(i, 2) * 0.4) * time;
      const z = seed(i, 2) * deep + kind.drift[1] * time + Math.cos(phase * 0.8) * kind.wobble;
      this.at.set(x0 + wrap(x - x0, wide), y0 + wrap(y - y0, high), z0 + wrap(z - z0, deep));
      const spin = kind.spin * (time + seed(i, 1) * 9);
      this.turn.setFromEuler(this.euler.set(Math.sin(spin) * 0.9, spin * 0.6, Math.cos(spin) * 0.7));
      if (kind.spin === 0) this.turn.identity();
      if (streak) this.turn.setFromAxisAngle(UP, -Math.atan2(kind.drift[1], kind.drift[0]));
      this.m.compose(this.at, this.turn, this.size);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
