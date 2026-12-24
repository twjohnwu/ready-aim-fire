// Pooled effects: debris particles, flashes, damage numbers, beam, pillar, roosters,
// shield soldiers, machine-gun tracers and camera shake. Nothing is allocated per frame.
import * as THREE from 'three';
import type { Vec3, VehicleId } from '../contract';
import { buildRooster, buildSoldier, type Soldier } from './models';
import type { Res } from './res';

const MAX_PARTICLES = 900;
const FIRE = [0xfff2a0, 0xffc23c, 0xff7a1e, 0xe0401a];
const SMOKE = [0x3a3634, 0x57514d, 0x77706a];
const DEBRIS = [0x8c6440, 0x5d4630, 0x8b8f94];

/** Damage number height as a share of the screen height: 28 px on a 400 px screen. */
const NUMBER_HEIGHT = 28 / 400;

/** 3x5 digit font, one row per three bits, top row first. */
const DIGITS = [
  '111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001',
  '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111',
];
const MAX_DIGITS = 6;

interface Timed { obj: THREE.Object3D; age: number; life: number }
interface Flash extends Timed { mat: THREE.MeshBasicMaterial; size: number }
interface DamageNumber extends Timed {
  obj: THREE.Group; face: THREE.InstancedMesh; back: THREE.InstancedMesh; base: THREE.Vector3; big: number;
  /** Offset on screen, in font pixels. */
  dx: number; dy: number;
}
interface Beam extends Timed { core: THREE.MeshBasicMaterial; halo: THREE.MeshBasicMaterial }
interface Bird extends Timed { angle: number; reach: number; delay: number; base: THREE.Vector3 }
interface Guard extends Timed { soldier: Soldier; baseY: number }
interface Burst { delay: number; x: number; y: number; z: number; radius: number }

export class Effects {
  readonly root = new THREE.Group();
  /** Current shake amplitude in blocks. */
  shake = 0;

  private particles: THREE.InstancedMesh;
  private count = 0;
  private p = new Float32Array(MAX_PARTICLES * 3);
  private v = new Float32Array(MAX_PARTICLES * 3);
  private age = new Float32Array(MAX_PARTICLES);
  private life = new Float32Array(MAX_PARTICLES);
  private size = new Float32Array(MAX_PARTICLES);
  private gravity = new Float32Array(MAX_PARTICLES);
  private tint = new Uint32Array(MAX_PARTICLES);

  private light = new THREE.PointLight(0xffa040, 0, 18, 1.4);
  private flashes: Flash[] = [];
  private numbers: DamageNumber[] = [];
  private beams: Beam[] = [];
  private pillar: Timed & { mat: THREE.MeshBasicMaterial };
  private birds: Bird[] = [];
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

  constructor(private res: Res) {
    this.particles = res.own(new THREE.InstancedMesh(
      res.box, res.own(new THREE.MeshBasicMaterial({ color: 0xffffff })), MAX_PARTICLES,
    ));
    this.particles.frustumCulled = false;
    this.particles.setColorAt(0, this.color);
    this.particles.count = 0;
    this.root.add(this.particles, this.light);

    const additive = (color: number) => res.own(new THREE.MeshBasicMaterial({
      color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const hidden = <T extends THREE.Object3D>(o: T) => {
      o.visible = false;
      this.root.add(o);
      return o;
    };

    for (let i = 0; i < 6; i++) {
      const mat = additive(0xffd070);
      const obj = hidden(new THREE.Mesh(res.box, mat));
      this.flashes.push({ obj, mat, age: 0, life: 0, size: 1 });
    }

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

    for (let i = 0; i < 12; i++) {
      const obj = hidden(buildRooster(res));
      this.birds.push({ obj, age: 0, life: 0, angle: 0, reach: 0, delay: 0, base: new THREE.Vector3() });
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

    for (let i = 0; i < 16; i++) this.bursts.push({ delay: 0, x: 0, y: 0, z: 0, radius: 0 });
  }

  clear(): void {
    this.count = 0;
    this.particles.count = 0;
    this.shake = 0;
    this.light.intensity = 0;
    for (const list of [this.flashes, this.numbers, this.beams, this.birds, this.guards, this.tracers, [this.pillar]]) {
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
    life: number, size: number, color: number, gravity: number,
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

  smoke(x: number, y: number, z: number): void {
    const j = () => (Math.random() - 0.5) * 0.6;
    this.spawn(x + j(), y, z + j(), j(), 1.2, j(), 1.1, 0.3, SMOKE[(Math.random() * 3) | 0], -0.3);
  }

  private flash(x: number, y: number, z: number, size: number): void {
    const f = this.flashes.find((e) => e.life === 0) ?? this.flashes[0];
    f.age = 0;
    f.life = 0.22;
    f.size = size;
    f.obj.visible = true;
    f.obj.position.set(x, y, z);
    f.obj.rotation.set(Math.random(), Math.random(), Math.random());
    f.obj.scale.setScalar(size * 0.3);
    this.light.position.set(x, y + 1.5, z);
    this.light.intensity = 14 * size;
  }

  explode(pos: Vec3, radius: number): void {
    const r = Math.max(0.6, Math.min(radius, 6));
    this.spray(pos, Math.round(24 + r * 18), 3 + r * 1.6, 0.34, FIRE, 0.5, 2);
    this.spray(pos, Math.round(10 + r * 8), 3 + r * 1.2, 0.3, DEBRIS, 1.1, 12);
    this.spray(pos, Math.round(8 + r * 5), 1 + r * 0.6, 0.5, SMOKE, 1.3, -0.8);
    this.flash(pos.x, pos.y, pos.z, 1 + r);
    this.shake = Math.min(1.2, this.shake + 0.12 * r + 0.08);
  }

  /** Queue an explosion for later. */
  later(delay: number, x: number, y: number, z: number, radius: number): void {
    const b = this.bursts.find((e) => e.radius === 0);
    if (!b) return;
    b.delay = delay;
    b.x = x;
    b.y = y;
    b.z = z;
    b.radius = radius;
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
    this.shake = Math.min(1.2, this.shake + 0.5);
  }

  meteor(pos: Vec3): void {
    // A column of fire falling onto the target, then a ring of secondary blasts.
    for (let i = 0; i < 60; i++) {
      const t = Math.random();
      this.spawn(
        pos.x + t * 5, pos.y + t * 12, pos.z - t * 3, -9, -22, 5,
        0.25 + t * 0.35, 0.3 + (1 - t) * 0.9, FIRE[(Math.random() * FIRE.length) | 0], 0,
      );
    }
    this.explode(pos, 5);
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
    // Leather, rattan, iron.
    const color = vehicle === 'ballista' ? 0x8a5530 : vehicle === 'mangonel' ? 0xb7a04a : 0xb9c2cc;
    for (const mesh of g.soldier.armor) mesh.material = this.res.solid(color);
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
    this.flash(at.x, at.y, at.z, 1.2);
  }

  // ---------- per frame ----------

  update(dt: number, camera: THREE.Camera): void {
    this.shake *= Math.exp(-dt * 6);
    if (this.shake < 0.01) this.shake = 0;
    this.light.intensity *= Math.exp(-dt * 12);

    this.updateParticles(dt);

    for (const b of this.bursts) {
      if (b.radius === 0) continue;
      b.delay -= dt;
      if (b.delay > 0) continue;
      this.explode(b, b.radius);
      b.radius = 0;
    }

    for (const f of this.flashes) {
      if (!this.advance(f, dt)) continue;
      const k = f.age / f.life;
      f.obj.scale.setScalar(f.size * (0.4 + k * 0.9));
      f.mat.opacity = 0.9 * (1 - k);
    }

    this.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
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
      n.obj.scale.setScalar(px * n.big * pop * shrink);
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
    const { p, v, age, life, size, gravity, tint } = this;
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
        continue;
      }
      v[i * 3 + 1] -= gravity[i] * dt;
      p[i * 3] += v[i * 3] * dt;
      p[i * 3 + 1] += v[i * 3 + 1] * dt;
      p[i * 3 + 2] += v[i * 3 + 2] * dt;
      const s = size[i] * (1 - age[i] / life[i]);
      this.m.makeScale(s, s, s).setPosition(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
      this.particles.setMatrixAt(i, this.m);
      this.particles.setColorAt(i, this.color.setHex(tint[i]));
      i++;
    }
    this.particles.count = this.count;
    this.particles.instanceMatrix.needsUpdate = true;
    if (this.particles.instanceColor) this.particles.instanceColor.needsUpdate = true;
  }
}
