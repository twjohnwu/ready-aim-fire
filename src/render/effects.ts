// Pooled effects: explosions (bloom, embers, fireball, smoke, shockwave, debris), damage numbers, beam,
// pillar, roosters, shield soldiers, machine-gun tracers and camera shake. Nothing is allocated
// per frame.
import * as THREE from 'three';
import type { ShellId, Vec3, VehicleId } from '../contract';
import { FadeMesh } from './fade';
import { Glow } from './glow';
import type { GroundMarks } from './ground';
import { armorColor, buildRooster, buildSoldier, type Soldier } from './models';
import { voxelGeometry } from './projectiles';
import { pickQuality } from './quality';
import type { Res } from './res';
import { ammoFrames } from './voxmodels/ammo';

const MAX_PARTICLES = 900;
const FIRE = [0xfff2a0, 0xffc23c, 0xff7a1e, 0xe0401a];
const SMOKE = [0x3a3634, 0x57514d, 0x77706a];
const DEBRIS: readonly number[] = [0x8c6440, 0x5d4630, 0x8b8f94];
/** Colours a fireball cube goes through before it turns to smoke. */
const RAMP = [0xffffff, 0xffe24a, 0xff8a1e, 0x8a1c10].map((c) => new THREE.Color(c));
export const MAX_PUFFS = 384; // explosions, dust, shot trails and damaged vehicles
/** Places behind those for what each of the two vehicles blows out: it takes none from the others, and can go alone. */
export const MAX_WAFTS = 24;
const ALL_PUFFS = MAX_PUFFS + 2 * MAX_WAFTS;
const EMBER = [0xffc23c, 0xff8a1e, 0xffe27a, 0xff5a12];
const SPLASH = [0x4a9be0, 0x9fd0f5, 0xffffff];
const FEATHERS = [0xffffff, 0xf4efe2, 0xd9822b];
const MAX_RINGS = 8;
const RING_LIFE = 0.45;
/** Particle behaviour. */
const SPARK = 0;
const BALL = 1;
const CHUNK = 2;
const BOUNCED = 3;
/** How much a blow shakes the camera, as so many times ORDINARY. A small one goes by its own amount, as all do with motion reduced. */
export const BLOWS = { small: 1, shell: 2, heavy: 3, huge: 4 } as const;
export type Blow = keyof typeof BLOWS;
/** Blocks per axis. */
const ORDINARY = 0.06;
/** Camera shake per axis; both axes together stay within 0.5 blocks. */
const SHAKE_MAX = 0.5 * Math.SQRT1_2;
/** A blow is at its strongest for so many seconds, and over after so many. */
const SHAKE_HOLD = 0.15;
const SHAKE_SECONDS = 0.5;
/** Of small blows, and with motion reduced of all: both axes together stay within 0.15 blocks. */
const CALM_MAX = 0.105;
/** With motion reduced it dies down from the first moment. */
const CALM_SECONDS = 0.25;
/** In full up to so many blocks from what the camera looks at, and down to a share of it from so many on. */
const NEAR = 6;
const FAR = 25;
const FAR_SHARE = 1 / 3;

/** Damage number height as a share of the screen height: 28 px on a 400 px screen. */
const NUMBER_HEIGHT = 28 / 400;
/** How far above its middle the outline of a number reaches, in font pixels. */
const NUMBER_REACH = 2.65;
/** How high the upper edge of a number may reach on screen (-1 the lower edge, 1 the upper): above are the HUD's words. */
const NUMBER_TOP = 0.44;
/** As much on an upright screen, where those take a smaller share of the height. */
const NUMBER_TOP_UPRIGHT = 0.61;

/** 3x5 digit font, one row per three bits, top row first. */
const DIGITS = [
  '111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001',
  '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111',
];
const MAX_DIGITS = 6;

/** Random offset within `width` blocks, centred on zero. */
const jitter = (width: number) => (Math.random() - 0.5) * width;

interface Timed { obj: THREE.Object3D; age: number; life: number }
interface DamageNumber extends Timed {
  obj: THREE.Group; face: THREE.InstancedMesh; back: THREE.InstancedMesh; base: THREE.Vector3; big: number;
  /** Offset on screen, in font pixels. */
  dx: number; dy: number;
}
interface Beam extends Timed { core: THREE.MeshBasicMaterial; halo: THREE.MeshBasicMaterial }
interface Bird extends Timed {
  angle: number; reach: number; delay: number; base: THREE.Vector3;
  /** The voxel rooster's mesh, when there is one; its geometry is swapped to flap the wings. */
  body: THREE.Mesh | undefined;
}
interface Guard extends Timed { soldier: Soldier; baseY: number }
interface Burst { delay: number; x: number; y: number; z: number; radius: number; debris: readonly number[]; blow: Blow }
interface Puff {
  x: number; y: number; z: number; vx: number; vy: number; vz: number; age: number; life: number; size: number;
  strength: number;
  /** Seconds in which it starts small and comes slowly to `strength`; 0 for one that is there at once. */
  thicken: number;
}
/** What the camera is shaken by from one blow on: how far at first, and for how many seconds by now. */
interface Swing { peak: number; age: number }
interface Ring { x: number; y: number; z: number; age: number; life: number; reach: number }

export class Effects {
  readonly root = new THREE.Group();
  /** The strongest blow of the last frame; null for none. */
  blow: Blow | null = null;
  private nextBlow: Blow | null = null;
  /** Of the blows that are not small, which add to what is left of those before, and of the small ones, which add to nothing. */
  private strong: Swing = { peak: 0, age: 0 };
  private slight: Swing = { peak: 0, age: 0 };
  /** The strongest of each that have come since the last frame, 0 for none. */
  private newStrong = 0;
  private newSlight = 0;
  private looksAt = new THREE.Vector3();
  private isLooking = false;

  private smokePuffs: FadeMesh;
  private puffs: Puff[] = [];
  private nextPuff = 0;
  private nextWaft = [0, 0];
  private shockwaves: FadeMesh;
  private rings: Ring[] = [];
  private nextRing = 0;
  private mode = new Uint8Array(MAX_PARTICLES);

  private particles: THREE.InstancedMesh;
  private count = 0;
  private p = new Float32Array(MAX_PARTICLES * 3);
  private v = new Float32Array(MAX_PARTICLES * 3);
  private age = new Float32Array(MAX_PARTICLES);
  private life = new Float32Array(MAX_PARTICLES);
  private size = new Float32Array(MAX_PARTICLES);
  private gravity = new Float32Array(MAX_PARTICLES);
  private tint = new Uint32Array(MAX_PARTICLES);

  /** Additive light; the renderer brackets each frame with begin() and end(). */
  readonly glow: Glow;
  private light = new THREE.PointLight(0xffa040, 0, 18, 1.4);
  private numbers: DamageNumber[] = [];
  private beams: Beam[] = [];
  private pillar: Timed & { mat: THREE.MeshBasicMaterial };
  private birds: Bird[] = [];
  private birdFrames: THREE.BufferGeometry[] = [];
  private guards: Guard[] = [];
  private tracers: Timed[] = [];
  private bursts: Burst[] = [];
  private next = 0;
  private hits = 1;

  private m = new THREE.Matrix4();
  private color = new THREE.Color();
  private up = new THREE.Vector3();
  private right = new THREE.Vector3();
  private forward = new THREE.Vector3();
  private tmp = new THREE.Vector3();

  /** `still`: motion is to be reduced, so the shake is slight. */
  constructor(private res: Res, private ground: GroundMarks, private still: () => boolean = () => false) {
    this.particles = res.own(new THREE.InstancedMesh(
      res.box, res.own(new THREE.MeshBasicMaterial({ color: 0xffffff })), MAX_PARTICLES,
    ));
    this.particles.frustumCulled = false;
    this.particles.setColorAt(0, this.color);
    this.particles.count = 0;
    this.glow = new Glow(res);
    this.root.add(this.particles, this.light, this.glow.root);

    this.smokePuffs = new FadeMesh(res, res.box.clone(), ALL_PUFFS);
    for (let i = 0; i < ALL_PUFFS; i++) {
      this.puffs.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 0, size: 0, strength: 0, thicken: 0 });
    }
    this.shockwaves = new FadeMesh(res, new THREE.RingGeometry(0.78, 1, 28).rotateX(-Math.PI / 2), MAX_RINGS, {
      blending: THREE.AdditiveBlending,
    });
    for (let i = 0; i < MAX_RINGS; i++) {
      this.shockwaves.tint(i, this.color.setHex(0xffd9a0));
      this.rings.push({ x: 0, y: 0, z: 0, age: 0, life: 0, reach: 0 });
    }
    this.root.add(this.smokePuffs.mesh, this.shockwaves.mesh);

    const additive = (color: number) => res.own(new THREE.MeshBasicMaterial({
      color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const hidden = <T extends THREE.Object3D>(o: T) => {
      o.visible = false;
      this.root.add(o);
      return o;
    };

    const overlay = (color: number) => res.own(new THREE.MeshBasicMaterial({
      color, transparent: true, depthTest: false, depthWrite: false, fog: false,
    }));
    const faceMat = overlay(0xff2d20);
    const backMat = overlay(0x2a0503);
    for (let i = 0; i < 8; i++) {
      const obj = hidden(new THREE.Group());
      const make = (mat: THREE.Material, order: number) => {
        const mesh = res.own(new THREE.InstancedMesh(res.box, mat, MAX_DIGITS * 15));
        mesh.frustumCulled = false;
        mesh.renderOrder = order;
        obj.add(mesh);
        return mesh;
      };
      const back = make(backMat, 10);
      const face = make(faceMat, 11);
      this.numbers.push({ obj, face, back, base: new THREE.Vector3(), big: 1, dx: 0, dy: 0, age: 0, life: 0 });
    }

    for (let i = 0; i < 2; i++) {
      const obj = hidden(new THREE.Group());
      const core = additive(0xf0d8ff);
      const halo = additive(0x8b2cf5);
      res.cube(obj, core, 0.22, 0.22, 1);
      res.cube(obj, halo, 0.7, 0.7, 1);
      this.beams.push({ obj, core, halo, age: 0, life: 0 });
    }

    const pillarMat = additive(0xffefa0);
    const pillar = hidden(new THREE.Group());
    res.cube(pillar, pillarMat, 0.8, 24, 0.8, 0, 12, 0);
    res.cube(pillar, pillarMat, 2, 24, 2, 0, 12, 0);
    this.pillar = { obj: pillar, mat: pillarMat, age: 0, life: 0 };

    if (pickQuality() === 'high') this.birdFrames = ammoFrames('rooster').map((m) => res.own(voxelGeometry(m)));
    for (let i = 0; i < 12; i++) {
      const body = this.birdFrames.length > 0 ? new THREE.Mesh(this.birdFrames[0], res.voxel()) : undefined;
      const obj = hidden(body ? new THREE.Group().add(body) : buildRooster(res));
      this.birds.push({ obj, body, age: 0, life: 0, angle: 0, reach: 0, delay: 0, base: new THREE.Vector3() });
    }

    for (let i = 0; i < 2; i++) {
      const soldier = buildSoldier(res);
      hidden(soldier.group);
      this.guards.push({ obj: soldier.group, soldier, baseY: 0, age: 0, life: 0 });
    }

    const tracerMat = res.flat(0xfff3a0);
    for (let i = 0; i < 10; i++) {
      const obj = hidden(new THREE.Mesh(res.box, tracerMat));
      this.tracers.push({ obj, age: 0, life: 0 });
    }

    for (let i = 0; i < 16; i++) this.bursts.push({ delay: 0, x: 0, y: 0, z: 0, radius: 0, debris: DEBRIS, blow: 'small' });
  }

  clear(): void {
    this.count = 0;
    this.particles.count = 0;
    this.stopShake();
    this.isLooking = false;
    for (let i = 0; i < ALL_PUFFS; i++) this.dropPuff(i);
    for (let i = 0; i < MAX_RINGS; i++) {
      this.rings[i].life = 0;
      this.shockwaves.hide(i);
    }
    this.smokePuffs.commit(0);
    this.shockwaves.commit(0);
    this.light.intensity = 0;
    this.glow.clear();
    for (const list of [this.numbers, this.beams, this.birds, this.guards, this.tracers, [this.pillar]]) {
      for (const e of list) {
        e.life = 0;
        e.obj.visible = false;
      }
    }
    for (const b of this.bursts) b.radius = 0;
  }

  // ---------- spawners ----------

  private spawn(
    x: number, y: number, z: number, vx: number, vy: number, vz: number,
    life: number, size: number, color: number, gravity: number, mode = SPARK,
  ): void {
    // When full, overwrite in rotation.
    const i = this.count < MAX_PARTICLES ? this.count++ : this.next++ % MAX_PARTICLES;
    this.p[i * 3] = x;
    this.p[i * 3 + 1] = y;
    this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx;
    this.v[i * 3 + 1] = vy;
    this.v[i * 3 + 2] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.size[i] = size;
    this.gravity[i] = gravity;
    this.tint[i] = color;
    this.mode[i] = mode;
  }

  spray(
    pos: Vec3, n: number, speed: number, size: number, colors: number[], life: number, gravity: number,
  ): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const e = Math.random() * 1.3 - 0.2;
      const s = speed * (0.35 + Math.random() * 0.65);
      this.spawn(
        pos.x, pos.y, pos.z,
        Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s + speed * 0.3, Math.sin(a) * Math.cos(e) * s,
        life * (0.6 + Math.random() * 0.6), size * (0.6 + Math.random() * 0.8),
        colors[(Math.random() * colors.length) | 0], gravity,
      );
    }
  }

  trail(x: number, y: number, z: number, color: number, size: number, life: number): void {
    const j = () => (Math.random() - 0.5) * 0.3;
    this.spawn(x + j(), y + j(), z + j(), j(), j(), j(), life, size, color, 0);
  }

  /** A bloom `size` blocks across, and the one light on the ground and vehicles around it. */
  private flash(x: number, y: number, z: number, size: number): void {
    this.glow.bloom(x, y, z, size);
    // One light for all blasts: a weaker one does not take it over.
    const intensity = 5 * size;
    if (intensity < this.light.intensity) return;
    this.light.intensity = intensity;
    this.light.distance = 8 + size * 1.5;
    this.light.position.set(x, y + 1.5, z);
  }

  /** What the camera looks at from now on. */
  lookAt({ x, y, z }: Vec3): void {
    this.looksAt.set(x, y, z);
    this.isLooking = true;
  }

  /** The share of a blow there that gets to the camera. */
  private reach(at?: Vec3): number {
    if (!at || !this.isLooking) return 1;
    const { x, y, z } = this.looksAt;
    const far = Math.hypot(at.x - x, at.y - y, at.z - z);
    if (!Number.isFinite(far)) return 1; // as without a place
    return THREE.MathUtils.mapLinear(THREE.MathUtils.clamp(far, NEAR, FAR), NEAR, FAR, 1, FAR_SHARE);
  }

  /**
   * Camera shake. `amount` is that of a small blow, and of any with motion reduced, 0 for none then. Those of one frame are the
   * same blow, of which the strongest counts; one that is not small adds to what is left of those before that were not small either.
   */
  jolt(amount: number, blow: Blow = 'small', at?: Vec3): void {
    if (!this.nextBlow || BLOWS[blow] > BLOWS[this.nextBlow]) this.nextBlow = blow;
    const still = this.still();
    const isSlight = still || blow === 'small';
    const size = (isSlight ? Math.min(CALM_MAX, amount) : BLOWS[blow] * ORDINARY) * (still ? 1 : this.reach(at));
    if (!Number.isFinite(size)) return; // the only way in: no other number is ever kept
    if (isSlight) this.newSlight = Math.max(this.newSlight, size);
    else this.newStrong = Math.max(this.newStrong, size);
  }

  /** Current shake amplitude in blocks, per axis; slight from the moment that motion is reduced, whatever came before. */
  get shake(): number {
    const { strong, slight, newStrong, newSlight } = this;
    if (strong.peak + slight.peak + newStrong + newSlight === 0) return 0;
    const still = this.still();
    const shake = Math.max(this.strongest(still), this.left(slight, still), newSlight);
    return still ? Math.min(CALM_MAX, shake) : shake;
  }

  private left({ peak, age }: Swing, still: boolean): number {
    const share = still ? 1 - age / CALM_SECONDS : (SHAKE_SECONDS - age) / (SHAKE_SECONDS - SHAKE_HOLD);
    return peak * THREE.MathUtils.clamp(share, 0, 1);
  }

  /** Of the blows that are not small, with those of this frame. */
  private strongest(still: boolean): number {
    return Math.min(SHAKE_MAX, this.left(this.strong, still) + this.newStrong);
  }

  /**
   * Before each frame: the real seconds since the last one, also in slow motion. What has come since begins with this frame.
   * A time that is none, below 0 or without end, ends it all, with what has come since.
   */
  passTime(real: number): void {
    if (!(real >= 0 && real < Infinity)) return this.stopShake();
    this.grow(this.strong, real);
    this.grow(this.slight, real);
  }

  private grow(swing: Swing, real: number): void {
    swing.age += real;
    if (swing.age >= SHAKE_SECONDS) this.set(swing, 0);
  }

  /** At the end of a frame: what has come in it has been seen, and dies down from now on. */
  private beginShake(): void {
    this.blow = this.nextBlow;
    this.nextBlow = null;
    const { newStrong, newSlight } = this;
    if (newStrong + newSlight === 0) return;
    const still = this.still();
    const strong = this.strongest(still);
    // A small one that is weaker than what is there is not felt, nor later on.
    const isFelt = newSlight > 0 && newSlight >= Math.max(strong, this.left(this.slight, still));
    if (newStrong > 0) this.set(this.strong, strong);
    if (isFelt) this.set(this.slight, newSlight);
    this.newStrong = this.newSlight = 0;
  }

  private set(swing: Swing, peak: number): void {
    swing.peak = peak;
    swing.age = 0;
  }

  /** Ends it at once. */
  stopShake(): void {
    this.set(this.strong, 0);
    this.set(this.slight, 0);
    this.newStrong = this.newSlight = 0;
    this.blow = this.nextBlow = null;
  }

  /** Bloom, embers, fireball, sparks, flying debris, smoke, and on the ground a shockwave and scorch. */
  explode(pos: Vec3, radius: number, debris: readonly number[] = DEBRIS, blow: Blow = 'small'): void {
    const r = Math.max(0.6, Math.min(radius, 6));
    this.fireball(pos, r);
    this.spray(pos, Math.round(8 + r * 6), 3 + r * 1.6, 0.18, FIRE, 0.4, 4);
    this.chunks(pos, Math.round(7 + r * 4), r, debris);
    const smoke = Math.round(5 + r * 1.5);
    for (let i = 0; i < smoke; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.random() * r * 0.5;
      this.puff(
        pos.x + Math.cos(a) * d, pos.y + Math.random() * r * 0.3, pos.z + Math.sin(a) * d,
        Math.cos(a) * 0.5, 0.8 + Math.random() * 0.9, Math.sin(a) * 0.5,
        1.3 + Math.random() * 0.4, 0.3 + r * 0.17, SMOKE[(Math.random() * 3) | 0], 0.25 + Math.random() * 0.25,
      );
    }
    this.flash(pos.x, pos.y, pos.z, 2.5 + r * 3.2);
    this.embers(pos, r);
    const floor = this.ground.floor(pos.x, pos.z);
    if (floor >= 0 && pos.y - floor <= r + 0.5) {
      const ring = this.rings[this.nextRing++ % MAX_RINGS];
      ring.x = pos.x;
      ring.y = floor + 0.08;
      ring.z = pos.z;
      ring.age = 0;
      ring.life = RING_LIFE;
      ring.reach = 1 + r * 1.2;
      this.ground.scorch(pos.x, pos.y, pos.z, r);
    }
    this.jolt(0.04 + 0.025 * r, blow, pos);
  }

  /** Glowing cubes flung out on arcs, each with a short trail. */
  private embers(pos: Vec3, r: number): void {
    const n = Math.round(Math.min(36, 6 + r * 6));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (2 + r * 1.5) * (0.4 + Math.random() * 0.7);
      this.glow.ember(
        pos.x, pos.y + 0.2, pos.z, Math.cos(a) * s, 3 + Math.random() * (3 + r * 1.6), Math.sin(a) * s,
        0.7 + Math.random() * 0.6, 0.14 + r * 0.03, EMBER[i % EMBER.length], 11, true,
      );
    }
  }

  private fireball(pos: Vec3, r: number): void {
    const n = Math.max(8, Math.min(14, Math.round(8 + r * 1.2)));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const e = Math.random() * 1.5 - 0.3;
      const s = (0.6 + r * 0.9) * (0.4 + Math.random() * 0.6);
      this.spawn(
        pos.x, pos.y, pos.z,
        Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s + 0.6, Math.sin(a) * Math.cos(e) * s,
        0.65 + Math.random() * 0.25, 0.3 + r * 0.22, 0xffffff, 0, BALL,
      );
    }
  }

  private chunks(pos: Vec3, n: number, r: number, colors: readonly number[]): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (1.5 + r) * (0.4 + Math.random() * 0.8);
      this.spawn(
        pos.x, pos.y + 0.2, pos.z, Math.cos(a) * s, 3 + Math.random() * (3 + r), Math.sin(a) * s,
        1.2 + Math.random() * 0.5, 0.16 + Math.random() * (0.12 + r * 0.04),
        colors[(Math.random() * colors.length) | 0], 14, CHUNK,
      );
    }
  }

  private puff(
    x: number, y: number, z: number, vx: number, vy: number, vz: number,
    life: number, size: number, color: number, delay: number, strength = 0.75, i = this.nextPuff++ % MAX_PUFFS,
  ): void {
    const p = this.puffs[i];
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.age = -delay;
    p.life = life;
    p.size = size;
    p.strength = strength;
    p.thicken = 0;
    this.smokePuffs.hide(i);
    this.smokePuffs.tint(i, this.color.setHex(color));
  }

  private dropPuff(i: number): void {
    this.puffs[i].life = 0;
    this.smokePuffs.hide(i);
  }

  /** A thin wisp of smoke that drifts up: shot trails and damaged vehicles. */
  haze(
    x: number, y: number, z: number, size: number, color: number, life: number, strength: number, rise: number,
  ): void {
    this.puff(
      x + jitter(0.2), y + jitter(0.2), z + jitter(0.2), jitter(0.2), rise, jitter(0.2),
      life, size, color, 0, strength,
    );
  }

  /**
   * A puff that drifts its own way: what the vehicle of this slot (0 or 1) blows out. With `thicken` it starts small and
   * nearly clear, and takes so many seconds to come to `strength`.
   */
  waft(
    slot: number, x: number, y: number, z: number, vx: number, vy: number, vz: number,
    size: number, color: number, life: number, strength: number, thicken = 0,
  ): void {
    const i = MAX_PUFFS + slot * MAX_WAFTS + (this.nextWaft[slot]++ % MAX_WAFTS);
    this.puff(x, y, z, vx, vy, vz, life, size, color, 0, strength, i);
    this.puffs[i].thicken = thicken;
  }

  /** Takes all at once what that vehicle has blown out. */
  clearWafts(slot: number): void {
    const first = MAX_PUFFS + slot * MAX_WAFTS;
    for (let i = first; i < first + MAX_WAFTS; i++) this.dropPuff(i);
  }

  /** One feather drifting down from a rooster. */
  feather(x: number, y: number, z: number, size: number): void {
    this.spawn(
      x + jitter(0.3), y + jitter(0.3), z + jitter(0.3), jitter(1.6), jitter(0.8), jitter(1.6),
      0.9, size, FEATHERS[(Math.random() * FEATHERS.length) | 0], 1.5,
    );
  }

  /** Dust behind a moving vehicle, spread over `half` blocks to each side. */
  dust(x: number, y: number, z: number, half: number): void {
    const sx = Math.random() * 2 - 1;
    const sz = Math.random() * 2 - 1;
    this.puff(
      x + sx * half, y, z + sz * half, sx * 0.3, 0.5 + Math.random() * 0.4, sz * 0.3,
      0.7, 0.22, 0xbfae90, 0,
    );
  }

  /** A shot comes down off the map: a splash on water, else a dark patch with dirt and dust thrown up. */
  land(pos: Vec3, shell: ShellId, wet: boolean, debris: readonly number[]): void {
    const r = shell === 'boulder' || shell === 'bomb1910' ? 1.6 : 1;
    if (wet) this.spray(pos, Math.round(26 * r), 4.5 * r, 0.16, SPLASH, 0.8, 9);
    else {
      this.chunks(pos, Math.round(12 * r), r, debris);
      this.ground.scorch(pos.x, pos.y, pos.z, r + 0.4);
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      this.puff(
        pos.x + Math.cos(a) * 0.3 * r, pos.y + 0.2, pos.z + Math.sin(a) * 0.3 * r,
        Math.cos(a) * r, 0.7 + Math.random() * 0.6, Math.sin(a) * r,
        1 + Math.random() * 0.4, 0.35 * r, wet ? 0xe4f3fb : 0xbfae90, Math.random() * 0.08,
      );
    }
    if (shell === 'rooster') for (let i = 0; i < 8; i++) this.feather(pos.x, pos.y + 0.4, pos.z, 0.18);
    if (shell === 'molotov' && !wet) this.spray(pos, 24, 4, 0.26, FIRE, 0.8, 7);
  }

  /** Queue an explosion for later. */
  later(
    delay: number, x: number, y: number, z: number, radius: number, debris: readonly number[] = DEBRIS, blow: Blow = 'small',
  ): void {
    const b = this.bursts.find((e) => e.radius === 0);
    if (!b) return;
    b.delay = delay;
    b.x = x;
    b.y = y;
    b.z = z;
    b.radius = radius;
    b.debris = debris;
    b.blow = blow;
  }

  number(pos: Vec3, amount: number, crit: boolean): void {
    const n = this.numbers.find((e) => e.life === 0) ?? this.numbers[0];
    const text = String(Math.min(999999, Math.max(0, Math.round(amount))));
    const width = text.length * 4 - 1;
    let k = 0;
    for (let d = 0; d < text.length; d++) {
      const glyph = DIGITS[Number(text[d])];
      for (let bit = 0; bit < 15; bit++) {
        if (glyph[bit] !== '1') continue;
        const x = d * 4 + (bit % 3) - width / 2 + 0.5;
        const y = 2 - Math.floor(bit / 3);
        this.m.makeScale(1, 1, 0.2).setPosition(x, y, 0);
        n.face.setMatrixAt(k, this.m);
        this.m.makeScale(1.7, 1.7, 0.2).setPosition(x + 0.2, y - 0.2, -0.3);
        n.back.setMatrixAt(k, this.m);
        k++;
      }
    }
    n.face.count = n.back.count = k;
    n.face.instanceMatrix.needsUpdate = true;
    n.back.instanceMatrix.needsUpdate = true;
    // Several hits in one moment (pellets) must not print on top of each other.
    const slot = this.hits++;
    n.base.set(pos.x, pos.y, pos.z);
    n.dx = ((slot % 3) - 1) * 9;
    n.dy = (slot % 4) * 4;
    n.big = crit ? 1.7 : 1;
    n.age = 0;
    n.life = 1.5;
    n.obj.visible = true;
    n.obj.position.copy(n.base);
    n.obj.scale.setScalar(0); // sized on the next update, when the camera is known
  }

  beam(from: Vec3, to: Vec3): void {
    const b = this.beams[0].life <= this.beams[1].life ? this.beams[0] : this.beams[1];
    this.tmp.set(to.x, to.y, to.z);
    b.obj.position.set((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
    const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    b.obj.lookAt(this.tmp);
    b.obj.scale.set(1, 1, Math.max(0.01, length));
    b.obj.visible = true;
    b.age = 0;
    b.life = 0.4;
    this.spray(to, 30, 6, 0.2, [0xe6c4ff, 0xb45cff, 0x7a2ce0], 0.45, 6);
  }

  lightPillar(pos: Vec3): void {
    const e = this.pillar;
    e.age = 0;
    e.life = 1.2;
    e.obj.position.set(pos.x, pos.y - 1, pos.z);
    e.obj.visible = true;
    this.spray(pos, 70, 5, 0.22, [0xffffff, 0xfff1a8, 0xffd23c], 1.2, -1);
    this.jolt(CALM_MAX, 'huge', pos);
  }

  meteor(pos: Vec3): void {
    // A column of fire falling onto the target.
    for (let i = 0; i < 60; i++) {
      const t = Math.random();
      this.spawn(
        pos.x + t * 5, pos.y + t * 12, pos.z - t * 3, -9, -22, 5,
        0.25 + t * 0.35, 0.3 + (1 - t) * 0.9, FIRE[(Math.random() * FIRE.length) | 0], 0,
      );
    }
    this.crash(pos);
  }

  /** The meteor hits the ground: a large blast and a ring of smaller ones. */
  crash(pos: Vec3): void {
    this.explode(pos, 5, DEBRIS, 'huge');
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      this.later(0.12 + i * 0.07, pos.x + Math.cos(a) * 2.2, pos.y, pos.z + Math.sin(a) * 2.2, 2);
    }
  }

  flock(pos: Vec3): void {
    this.birds.forEach((b, i) => {
      b.base.set(pos.x, pos.y, pos.z);
      b.angle = (i / this.birds.length) * Math.PI * 2;
      b.reach = 2 + (i % 3) * 1.1;
      b.delay = (i % 4) * 0.08;
      b.age = 0;
      b.life = 1.8;
      b.obj.visible = false;
    });
    this.spray(pos, 30, 4, 0.16, [0xffffff, 0xf4efe2, 0xd9822b], 1.4, 2);
  }

  /** Shield soldier standing at (x, y, z), facing `facing` (yaw). */
  guard(slot: number, vehicle: VehicleId, x: number, y: number, z: number, facing: number): void {
    const g = this.guards[slot];
    for (const mesh of g.soldier.armor) mesh.material = this.res.solid(armorColor(vehicle));
    g.baseY = y;
    g.age = 0;
    g.life = 1.1;
    g.obj.position.set(x, y, z);
    g.obj.rotation.y = facing;
    g.obj.visible = true;
  }

  /** Machine gun fire from `from` to a point in the air, with a puff there. */
  intercept(from: Vec3, at: Vec3): void {
    this.tracers.forEach((t, i) => {
      const j = () => (Math.random() - 0.5) * 0.9;
      this.tmp.set(at.x + j(), at.y + j(), at.z + j());
      const dx = this.tmp.x - from.x;
      const dy = this.tmp.y - from.y;
      const dz = this.tmp.z - from.z;
      t.obj.position.set(from.x + dx / 2, from.y + dy / 2, from.z + dz / 2);
      t.obj.lookAt(this.tmp);
      t.obj.scale.set(0.07, 0.07, Math.hypot(dx, dy, dz));
      t.age = -i * 0.035; // staggered burst
      t.life = 0.09;
      t.obj.visible = false;
    });
    this.spray(at, 26, 3, 0.25, [0xfff3a0, 0x999999, 0xdddddd], 0.6, 2);
    this.flash(at.x, at.y, at.z, 3);
  }

  // ---------- per frame ----------

  update(dt: number, camera: THREE.Camera): void {
    this.light.intensity *= Math.exp(-dt * 7);

    this.updateParticles(dt);
    this.updatePuffs(dt);
    this.updateRings(dt);

    for (const b of this.bursts) {
      if (b.radius === 0) continue;
      b.delay -= dt;
      if (b.delay > 0) continue;
      this.explode(b, b.radius, b.debris, b.blow);
      b.radius = 0;
    }
    this.beginShake();

    this.glow.update(dt);

    this.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    camera.updateMatrixWorld();
    const lens = camera.projectionMatrix.elements;
    const top = lens[5] < lens[0] ? NUMBER_TOP_UPRIGHT : NUMBER_TOP; // taller than wide
    for (const n of this.numbers) {
      if (!this.advance(n, dt)) continue;
      // World height of the whole screen at the number, so it keeps one size on screen.
      let screen: number;
      if (ortho) {
        const o = camera as THREE.OrthographicCamera;
        screen = o.top - o.bottom;
      } else {
        const fov = THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov);
        const depth = Math.max(0.5, this.tmp.copy(n.base).sub(camera.position).dot(this.forward));
        screen = 2 * depth * Math.tan(fov / 2);
      }
      const px = (screen * NUMBER_HEIGHT) / 5; // one font pixel; digits are 5 tall
      const pop = 1 + Math.max(0, 0.15 - n.age) * 4;
      const shrink = Math.min(1, (n.life - n.age) * 4);
      n.obj.quaternion.copy(camera.quaternion);
      n.obj.position.copy(n.base)
        .addScaledVector(this.right, px * n.dx)
        .addScaledVector(this.up, px * (4 + n.dy + n.age * 7));
      this.tmp.copy(n.obj.position).project(camera);
      // Half of `screen` is one unit of the picture's height; past 1 in depth it is behind the camera.
      const size = n.big * pop * shrink;
      // The middle of it is lower by what is drawn above that, in units of the picture.
      const over = this.tmp.y - (top - NUMBER_REACH * ((2 * NUMBER_HEIGHT) / 5) * size);
      if (this.tmp.z < 1 && over > 0) n.obj.position.addScaledVector(this.up, (-over * screen) / 2);
      n.obj.scale.setScalar(px * size);
    }

    for (const b of this.beams) {
      if (!this.advance(b, dt)) continue;
      const k = 1 - b.age / b.life;
      b.core.opacity = k;
      b.halo.opacity = 0.7 * k;
      b.obj.scale.x = b.obj.scale.y = 0.3 + k;
    }

    const pillar = this.pillar;
    if (this.advance(pillar, dt)) {
      const k = 1 - pillar.age / pillar.life;
      pillar.mat.opacity = 0.65 * k;
      pillar.obj.scale.set(0.4 + k, 1, 0.4 + k);
      pillar.obj.rotation.y += dt * 4;
    }

    for (const b of this.birds) {
      if (b.life === 0) continue;
      if (b.delay > 0) {
        b.delay -= dt;
        continue;
      }
      if (!this.advance(b, dt)) continue;
      const k = b.age / b.life;
      const a = b.angle + k * 3;
      const r = b.reach * Math.sin(k * Math.PI);
      b.obj.visible = true;
      b.obj.position.set(
        b.base.x + Math.sin(a) * r,
        b.base.y + Math.abs(Math.sin(b.age * 11 + b.angle)) * 1.1,
        b.base.z + Math.cos(a) * r,
      );
      b.obj.rotation.set(Math.sin(b.age * 25) * 0.2, a + Math.PI / 2, 0);
      b.obj.scale.setScalar(1.3 * Math.min(1, (1 - k) * 5));
      if (b.body) b.body.geometry = this.birdFrames[Math.floor(b.age * 10) % this.birdFrames.length];
    }

    for (const g of this.guards) {
      if (!this.advance(g, dt)) continue;
      const rise = Math.min(1, g.age / 0.15, (g.life - g.age) / 0.15);
      g.obj.position.y = g.baseY - (1 - rise) * 1.2;
      g.obj.scale.setScalar(1.4 * Math.max(0.01, rise));
      g.soldier.arm.rotation.x = -0.25 - Math.min(1, g.age / 0.25) * 0.3;
    }

    for (const t of this.tracers) {
      if (!this.advance(t, dt)) continue;
      t.obj.visible = t.age >= 0;
    }
  }

  private advance(e: Timed, dt: number): boolean {
    if (e.life === 0) return false;
    e.age += dt;
    if (e.age < e.life) return true;
    e.life = 0;
    e.obj.visible = false;
    return false;
  }

  private updateParticles(dt: number): void {
    const { p, v, age, life, size, gravity, tint, mode, color } = this;
    for (let i = 0; i < this.count; ) {
      age[i] += dt;
      if (age[i] >= life[i]) {
        // Swap the last live particle into this slot.
        const last = --this.count;
        p.copyWithin(i * 3, last * 3, last * 3 + 3);
        v.copyWithin(i * 3, last * 3, last * 3 + 3);
        age[i] = age[last];
        life[i] = life[last];
        size[i] = size[last];
        gravity[i] = gravity[last];
        tint[i] = tint[last];
        mode[i] = mode[last];
        continue;
      }
      v[i * 3 + 1] -= gravity[i] * dt;
      p[i * 3] += v[i * 3] * dt;
      p[i * 3 + 1] += v[i * 3 + 1] * dt;
      p[i * 3 + 2] += v[i * 3 + 2] * dt;
      const k = age[i] / life[i];
      let s = size[i] * (1 - k);
      if (mode[i] === BALL) {
        // Swells, then collapses into the smoke that follows it.
        s = size[i] * (0.5 + k) * Math.min(1, (1 - k) * 2.5);
        const at = k * (RAMP.length - 1);
        const step = Math.min(RAMP.length - 2, at | 0);
        color.lerpColors(RAMP[step], RAMP[step + 1], at - step);
      } else {
        color.setHex(tint[i]);
        if (mode[i] !== SPARK) {
          s = size[i] * Math.min(1, (1 - k) * 3);
          this.bounce(i, s / 2);
        }
      }
      this.m.makeScale(s, s, s).setPosition(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
      this.particles.setMatrixAt(i, this.m);
      this.particles.setColorAt(i, color);
      i++;
    }
    this.particles.count = this.count;
    this.particles.instanceMatrix.needsUpdate = true;
    if (this.particles.instanceColor) this.particles.instanceColor.needsUpdate = true;
  }

  /** Debris bounces once off the ground, then lies where it lands. */
  private bounce(i: number, half: number): void {
    const { p, v } = this;
    const floor = this.ground.floor(p[i * 3], p[i * 3 + 2]);
    if (floor < 0 || p[i * 3 + 1] - half >= floor) return;
    if (floor - p[i * 3 + 1] > 1) {
      // Flew into the side of a wall: back off it.
      p[i * 3] -= v[i * 3] * 0.05;
      p[i * 3 + 2] -= v[i * 3 + 2] * 0.05;
      v[i * 3] *= -0.4;
      v[i * 3 + 2] *= -0.4;
      return;
    }
    p[i * 3 + 1] = floor + half;
    if (this.mode[i] === CHUNK) {
      this.mode[i] = BOUNCED;
      v[i * 3 + 1] = Math.abs(v[i * 3 + 1]) * 0.4;
      v[i * 3] *= 0.6;
      v[i * 3 + 2] *= 0.6;
    } else {
      v[i * 3] = v[i * 3 + 1] = v[i * 3 + 2] = 0;
    }
  }

  private updatePuffs(dt: number): void {
    let alive = 0;
    for (let i = 0; i < ALL_PUFFS; i++) {
      const p = this.puffs[i];
      if (p.life === 0) continue;
      p.age += dt;
      if (p.age >= p.life) {
        this.dropPuff(i);
        continue;
      }
      alive++;
      if (p.age < 0) continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const k = p.age / p.life;
      let s = p.size * (0.6 + k);
      let opacity = p.strength * Math.min(1, p.age * 8) * (1 - k);
      if (p.thicken > 0) {
        s = p.size * (0.35 + 1.65 * k);
        opacity = p.strength * Math.min(1, p.age / p.thicken) ** 2 * Math.min(1, (p.life - p.age) / (p.life - p.thicken));
      }
      this.m.makeScale(s, s, s).setPosition(p.x, p.y, p.z);
      this.smokePuffs.place(i, this.m);
      this.smokePuffs.opacity(i, opacity);
    }
    this.smokePuffs.commit(alive > 0 ? ALL_PUFFS : 0);
  }

  private updateRings(dt: number): void {
    let alive = 0;
    for (let i = 0; i < MAX_RINGS; i++) {
      const r = this.rings[i];
      if (r.life === 0) continue;
      r.age += dt;
      if (r.age >= r.life) {
        r.life = 0;
        this.shockwaves.hide(i);
        continue;
      }
      alive++;
      const k = r.age / r.life;
      const s = r.reach * (0.2 + 0.8 * (1 - (1 - k) * (1 - k)));
      this.m.makeScale(s, 1, s).setPosition(r.x, r.y, r.z);
      this.shockwaves.place(i, this.m);
      this.shockwaves.opacity(i, 0.8 * (1 - k));
    }
    this.shockwaves.commit(alive > 0 ? MAX_RINGS : 0);
  }
}
