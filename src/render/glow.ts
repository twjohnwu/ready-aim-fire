// Additive light: soft blooms (camera-facing quads) and glowing cubes (embers, flames, shot heads).
// Two pooled instanced meshes, none drawn while empty; neither writes depth. A dimmer colour is a
// fainter light, so no per-instance opacity is needed. Nothing is allocated per frame.
import * as THREE from 'three';
import type { Res } from './res';

export const MAX_CUBES = 1400;
export const MAX_SPRITES = 48;
export const MAX_EMBERS = 260;
export const MAX_BLOOMS = 8;
/** A bloom grows and holds for this long, then shrinks. */
const BLOOM_PEAK = 0.25;
const BLOOM_LIFE = 0.5;
/** Seconds between the cubes of an ember's trail, and how bright each one is. */
const TAIL_STEP = 0.035;
const TAIL = [0.55, 0.32, 0.16];
const TEXTURE_SIZE = 64;

interface Ember {
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  age: number; life: number; size: number; color: number; gravity: number; tail: boolean;
}
interface Bloom { x: number; y: number; z: number; age: number; size: number; strength: number; live: boolean }

/** A round white spot that fades to nothing at its edge. */
function paintSpot(): THREE.DataTexture {
  const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4).fill(255);
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const d = Math.hypot(x + 0.5 - TEXTURE_SIZE / 2, y + 0.5 - TEXTURE_SIZE / 2) / (TEXTURE_SIZE / 2);
      data[(y * TEXTURE_SIZE + x) * 4 + 3] = Math.round(255 * Math.max(0, 1 - d) ** 1.6);
    }
  }
  const tex = new THREE.DataTexture(data, TEXTURE_SIZE, TEXTURE_SIZE);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export class Glow {
  readonly root = new THREE.Group();
  private cubes: THREE.InstancedMesh;
  private sprites: THREE.InstancedMesh;
  private embers: Ember[] = [];
  private nextEmber = 0;
  private blooms: Bloom[] = [];
  private nextBloom = 0;
  private facing = new THREE.Quaternion();
  private turn = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private at = new THREE.Vector3();
  private size = new THREE.Vector3();
  private m = new THREE.Matrix4();
  private color = new THREE.Color();

  constructor(res: Res) {
    const additive = {
      color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    };
    const make = (shape: THREE.BufferGeometry, params: THREE.MeshBasicMaterialParameters, max: number) => {
      const mesh = res.own(new THREE.InstancedMesh(shape, res.own(new THREE.MeshBasicMaterial(params)), max));
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.setColorAt(0, this.color); // allocates the colours now rather than in play
      mesh.count = 0;
      mesh.renderOrder = 4;
      this.root.add(mesh);
      return mesh;
    };
    this.cubes = make(res.box, additive, MAX_CUBES);
    // No depth test: a bloom spills over what stands in front of it and is not sliced by the ground.
    this.sprites = make(
      res.own(new THREE.PlaneGeometry(1, 1)),
      { ...additive, map: res.own(paintSpot()), depthTest: false }, MAX_SPRITES,
    );
    for (let i = 0; i < MAX_EMBERS; i++) {
      this.embers.push({
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 0, size: 0, color: 0, gravity: 0, tail: false,
      });
    }
    for (let i = 0; i < MAX_BLOOMS; i++) {
      this.blooms.push({ x: 0, y: 0, z: 0, age: 0, size: 0, strength: 0, live: false });
    }
  }

  get liveEmbers(): number {
    return this.embers.reduce((n, e) => n + (e.life > 0 ? 1 : 0), 0);
  }

  get liveBlooms(): number {
    return this.blooms.reduce((n, b) => n + (b.live ? 1 : 0), 0);
  }

  clear(): void {
    for (const e of this.embers) e.life = 0;
    for (const b of this.blooms) b.live = false;
    this.cubes.count = this.sprites.count = 0;
  }

  /** A large soft core, `size` blocks across at its widest. */
  bloom(x: number, y: number, z: number, size: number): void {
    // Blasts that pile up are each a little fainter, or the screen stays white.
    const strength = 1 / (1 + 0.35 * this.liveBlooms);
    const b = this.blooms[this.nextBloom++ % MAX_BLOOMS];
    b.x = x;
    b.y = y;
    b.z = z;
    b.age = 0;
    b.size = size;
    b.strength = strength;
    b.live = true;
  }

  ember(
    x: number, y: number, z: number, vx: number, vy: number, vz: number,
    life: number, size: number, color: number, gravity: number, tail: boolean,
  ): void {
    const e = this.embers[this.nextEmber++ % MAX_EMBERS];
    e.x = x;
    e.y = y;
    e.z = z;
    e.vx = vx;
    e.vy = vy;
    e.vz = vz;
    e.age = 0;
    e.life = life;
    e.size = size;
    e.color = color;
    e.gravity = gravity;
    e.tail = tail;
  }

  // ---------- per frame: begin(), then any number of cube() and sprite(), then end() ----------

  begin(camera: THREE.Camera): void {
    this.facing.copy(camera.quaternion);
    this.cubes.count = this.sprites.count = 0;
  }

  /** One glowing cube for this frame only. */
  cube(x: number, y: number, z: number, size: number, color: number, strength: number, spin = 0): void {
    const k = this.cubes.count;
    if (k === MAX_CUBES) return;
    this.cubes.count = k + 1;
    this.turn.setFromEuler(this.euler.set(spin, spin * 1.3, 0));
    this.m.compose(this.at.set(x, y, z), this.turn, this.size.setScalar(size));
    this.cubes.setMatrixAt(k, this.m);
    this.cubes.setColorAt(k, this.color.setHex(color).multiplyScalar(strength));
  }

  /** One soft spot facing the camera, for this frame only. */
  sprite(x: number, y: number, z: number, size: number, color: number, strength: number): void {
    const k = this.sprites.count;
    if (k === MAX_SPRITES) return;
    this.sprites.count = k + 1;
    this.m.compose(this.at.set(x, y, z), this.facing, this.size.setScalar(size));
    this.sprites.setMatrixAt(k, this.m);
    this.sprites.setColorAt(k, this.color.setHex(color).multiplyScalar(strength));
  }

  /** Advances and draws the blooms and embers. */
  update(dt: number): void {
    for (const b of this.blooms) {
      if (!b.live) continue;
      b.age += dt;
      if (b.age >= BLOOM_LIFE) {
        b.live = false;
        continue;
      }
      const grow = Math.min(1, b.age / BLOOM_PEAK);
      const fall = Math.max(0, (b.age - BLOOM_PEAK) / (BLOOM_LIFE - BLOOM_PEAK));
      const size = b.size * (0.45 + 0.55 * Math.sqrt(grow)) * (1 - 0.7 * fall);
      const strength = b.strength * (1 - fall) * (1 - 0.3 * grow);
      this.sprite(b.x, b.y, b.z, size, 0xff8a24, strength * 1.2);
      this.sprite(b.x, b.y, b.z, size * 0.5, 0xfff0c0, strength * 1.3);
    }
    for (const e of this.embers) {
      if (e.life === 0) continue;
      e.age += dt;
      if (e.age >= e.life) {
        e.life = 0;
        continue;
      }
      e.vy -= e.gravity * dt;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      e.z += e.vz * dt;
      const left = 1 - e.age / e.life;
      const size = e.size * (0.4 + 0.6 * left);
      const strength = Math.min(1, left * 2);
      this.cube(e.x, e.y, e.z, size, e.color, strength, e.age * 7);
      if (!e.tail) continue;
      for (let i = 0; i < TAIL.length; i++) {
        // Back along the arc.
        const back = Math.min(e.age, (i + 1) * TAIL_STEP);
        this.cube(
          e.x - e.vx * back, e.y - e.vy * back - 0.5 * e.gravity * back * back, e.z - e.vz * back,
          size * (0.8 - i * 0.18), e.color, strength * TAIL[i],
        );
      }
    }
  }

  end(): void {
    for (const mesh of [this.cubes, this.sprites]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }
}
