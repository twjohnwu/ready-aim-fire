// The three slow-motion scenes of an instant kill: the lance in a shaft of light, the boulder as a
// meteor, and the flock that the rooster calls. Each begins with the last stretch of the shot's own
// flight. What the hit does to the vehicle is shown by the renderer at the 'killed' cue.
import * as THREE from 'three';
import type { ProjectileState, VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { StageView } from './camera';
import { buildRooster, buildShot } from './models';
import { voxelGeometry } from './projectiles';
import type { Quality } from './quality';
import type { Res } from './res';
import {
  between, flownFor, groundBy, onArc, roof, share, view, type Cues, type Floor, type Scene, type SceneFx,
} from './scene';
import { ammoFrames } from './voxmodels/ammo';

/** Slowed seconds each of the three lasts: just under 3 s of real time. */
const LENGTH = 1.3;
/** Slowed seconds from the cue until the vehicle goes up, so that the strike itself is seen first. */
export const DESTROY_AFTER = 0.1;
/** A shot that flew for less than this was fired point-blank: too short to be shown coming. */
const MIN_FLIGHT = 0.15;
/** Turn of the camera off the shot's heading, and its height (radians) above what it looks at. */
const VIEW_TURN = 1.2;
const VIEW_RAISE = 0.3;
/** Distance of the camera, in radii, that keeps a ball inside the 62 degree picture with a little room. */
const VIEW_DISTANCE = 2.05;

/** An unlit see-through material of a scene's own, as each fades by itself. */
const glass = (res: Res, color: number, blending: THREE.Blending = THREE.AdditiveBlending) => (
  res.own(new THREE.MeshBasicMaterial({
    color, transparent: true, depthWrite: false, blending, side: THREE.DoubleSide,
  }))
);

export abstract class KillScene implements Scene {
  readonly group = new THREE.Group();
  readonly views: [StageView, StageView] = [view(), view()];
  readonly length = LENGTH;
  readonly cues: Cues;
  /** The shot where it struck, and its velocity there. */
  protected stop = new THREE.Vector3();
  protected vel = new THREE.Vector3();
  /** The ground under the vehicle. */
  protected base = new THREE.Vector3();
  protected at = new THREE.Vector3();
  protected size = new THREE.Vector3();
  protected turn = new THREE.Quaternion();
  protected euler = new THREE.Euler();
  protected m = new THREE.Matrix4();
  /** Seconds of the flight that are shown. */
  private lead = 0;
  private drawn = 0;

  /** The shot strikes at `hitAt` and the kill takes effect at `killAt`; `reach` is the least the picture shows. */
  constructor(protected hitAt: number, protected killAt: number, private reach: number) {
    this.cues = [[killAt, 'killed']];
  }

  /** Sets the scene up from the shot as the rules left it; false when it was fired point-blank. */
  set(shot: ProjectileState, defender: VehicleState, shooter: VehicleState, floor: Floor): boolean {
    this.lead = Math.min(this.hitAt, flownFor(shot, shooter));
    if (this.lead < MIN_FLIGHT) return false;
    this.stop.set(shot.pos.x, shot.pos.y, shot.pos.z);
    this.vel.set(shot.vel.x, shot.vel.y, shot.vel.z);
    this.base.set(defender.x, defender.y, defender.z);
    this.drawn = 0;
    this.frame(defender);
    this.prepare(defender, floor);
    return true;
  }

  /** The picture holds a ball around the vehicle and the first point of the flight that is shown. */
  private frame(defender: VehicleState): void {
    const { radius, pivot } = VEHICLES[defender.id];
    const own = Math.max(radius, pivot[1]) + 0.5;
    const middle = new THREE.Vector3(defender.x, defender.y + pivot[1] / 2 + 0.4, defender.z);
    const far = onArc(this.stop, this.vel, -this.lead, this.at).distanceTo(middle) + 0.8;
    const ball = Math.max(this.reach, (far + own) / 2);
    middle.addScaledVector(this.at.sub(middle).normalize(), Math.max(0, (far - own) / 2));
    const heading = Math.atan2(this.vel.x, this.vel.z);
    this.views.forEach((v, i) => {
      v.at.copy(middle);
      v.yaw = heading + (i === 0 ? VIEW_TURN : -VIEW_TURN);
      v.back = ball * VIEW_DISTANCE * Math.cos(VIEW_RAISE);
      v.lift = ball * VIEW_DISTANCE * Math.sin(VIEW_RAISE);
    });
  }

  /** Places what depends on the vehicle and the ground. */
  protected abstract prepare(defender: VehicleState, floor: Floor): void;
  protected abstract show(t: number): void;

  draw(t: number): void {
    this.show(t);
    this.drawn = t;
  }

  /** True for the one frame in which the scene passes `moment`. */
  protected passes(t: number, moment: number): boolean {
    return this.drawn < moment && t >= moment;
  }

  /** How many of something that comes `rate` times a slowed second are due in this frame. */
  protected due(t: number, rate: number): number {
    return Math.floor(t * rate) - Math.floor(this.drawn * rate);
  }

  /** Puts `obj` on the shot's arc, nose first; it rests where it struck. */
  protected fly(obj: THREE.Object3D, t: number): void {
    const s = -this.lead * (1 - share(t, 0, this.hitAt));
    onArc(this.stop, this.vel, s, obj.position);
    this.at.copy(this.vel);
    this.at.y = onArc(this.stop, this.vel, s + 0.01, this.at).y - obj.position.y;
    obj.rotation.set(
      -Math.atan2(this.at.y / 0.01, Math.hypot(this.vel.x, this.vel.z)), Math.atan2(this.vel.x, this.vel.z), 0,
    );
  }
}

/** The voxel model of a shell, or the plain one on low quality. */
function model(res: Res, kind: 'lance' | 'boulder', quality: Quality): THREE.Group {
  const obj = quality === 'high'
    ? new THREE.Group().add(new THREE.Mesh(res.own(voxelGeometry(ammoFrames(kind)[0])), res.voxel()))
    : buildShot(res, kind);
  obj.rotation.order = 'YXZ';
  return obj;
}

// ---------- the lance strikes in a shaft of light; times in slowed seconds ----------

const LANCE_HIT = 0.36;
const SHAFT_AT = 0.04;
const SHAFT_DOWN = 0.24;
const SHAFT_HEIGHT = 18;
const SHAFT_WIDTH = 1.7;
const GOLD = [0xffffff, 0xfff1a8, 0xffd23c];
export const MOTE_COUNT: Record<Quality, number> = { high: 48, low: 16 };

interface Mote { angle: number; reach: number; phase: number; size: number }

export class LanceScene extends KillScene {
  private lance: THREE.Group;
  private shaft = new THREE.Group();
  /** The parts of the shaft, each with its brightness. */
  private lights: { mat: THREE.MeshBasicMaterial; strength: number }[] = [];
  private rings: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }[] = [];
  private motes: Mote[] = [];
  private swarm: THREE.InstancedMesh;

  constructor(res: Res, private fx: SceneFx, private quality: Quality) {
    super(LANCE_HIT, LANCE_HIT, 4.6);
    const high = quality === 'high';
    this.lance = model(res, 'lance', quality);
    this.lance.scale.setScalar(1.7);
    res.cube(this.lance, res.add(0xfff1a8), 0.5, 0.5, 2.5, 0, 0, 0.15);

    const round = high ? 32 : 12;
    const column = (width: number, color: number, strength: number, blending?: THREE.Blending) => {
      const mat = glass(res, color, blending);
      const tube = new THREE.CylinderGeometry(width, width, SHAFT_HEIGHT, round, 1, true).translate(0, SHAFT_HEIGHT / 2, 0);
      this.shaft.add(new THREE.Mesh(res.own(tube), mat));
      this.lights.push({ mat, strength });
    };
    // The outer one is not additive: against a bright sky its gold would be lost.
    column(SHAFT_WIDTH, 0xffc93c, 0.3, THREE.NormalBlending);
    column(SHAFT_WIDTH * 0.55, 0xffe58a, 0.35);
    if (high) column(SHAFT_WIDTH * 0.22, 0xffffff, 0.5);

    const flat = res.own(new THREE.RingGeometry(0.8, 1, round).rotateX(-Math.PI / 2));
    for (let i = 0; i < (high ? 2 : 1); i++) {
      const mat = glass(res, 0xffe9a0);
      const mesh = new THREE.Mesh(flat, mat);
      this.rings.push({ mesh, mat });
      this.group.add(mesh);
    }

    this.swarm = res.own(new THREE.InstancedMesh(res.box, glass(res, 0xffe27a), MOTE_COUNT[quality]));
    this.swarm.frustumCulled = false; // instances change after the bounds are cached
    for (let i = 0; i < MOTE_COUNT[quality]; i++) this.motes.push({ angle: 0, reach: 0, phase: 0, size: 0 });
    this.group.add(this.lance, this.shaft, this.swarm);
  }

  protected prepare(): void {
    for (const mote of this.motes) {
      mote.angle = Math.random() * Math.PI * 2;
      mote.reach = 0.5 + Math.random() * 2.4;
      mote.phase = Math.random();
      mote.size = 0.1 + Math.random() * 0.12;
    }
    for (const { mesh } of this.rings) mesh.position.copy(this.base);
  }

  protected show(t: number): void {
    const hit = t < LANCE_HIT ? 0 : Math.exp((LANCE_HIT - t) * 8);
    const left = 1 - between(t, 0.75, LENGTH - 0.05);

    // The lance stays in the vehicle until that goes up.
    this.lance.visible = t < LANCE_HIT + DESTROY_AFTER;
    this.fly(this.lance, t);

    this.shaft.visible = t > SHAFT_AT;
    this.shaft.position.copy(this.base);
    this.shaft.position.y += SHAFT_HEIGHT * (1 - between(t, SHAFT_AT, SHAFT_DOWN));
    this.shaft.scale.set(1 + hit * 0.35, 1, 1 + hit * 0.35);
    for (const { mat, strength } of this.lights) mat.opacity = Math.min(1, strength * (1 + hit)) * left;

    this.rings.forEach(({ mesh, mat }, i) => {
      const k = share(t, LANCE_HIT + i * 0.07, LANCE_HIT + i * 0.07 + 0.35);
      mesh.visible = k > 0 && k < 1;
      const reach = 0.6 + 5.6 * (1 - (1 - k) * (1 - k));
      mesh.scale.set(reach, 1, reach);
      mesh.position.y = this.base.y + 0.15 + i * 0.35;
      mat.opacity = 1 - k;
    });
    this.rise(t, left);

    if (!this.passes(t, LANCE_HIT)) return;
    const high = this.quality === 'high';
    this.fx.glow.bloom(this.stop.x, this.stop.y, this.stop.z, 5);
    this.fx.spray(this.stop, high ? 60 : 24, 5, 0.2, GOLD, 0.6, -1);
  }

  /** The motes climb in the light, a few before the strike and all after it. */
  private rise(t: number, left: number): void {
    const lit = (0.35 * between(t, SHAFT_AT, SHAFT_DOWN) + 0.65 * between(t, LANCE_HIT, LANCE_HIT + 0.08)) * left;
    this.motes.forEach((mote, i) => {
      const k = (mote.phase + t * 1.1) % 1;
      const a = mote.angle + t * 2;
      this.at.copy(this.base);
      this.at.x += Math.sin(a) * mote.reach;
      this.at.y += k * 5.5;
      this.at.z += Math.cos(a) * mote.reach;
      this.turn.setFromEuler(this.euler.set(a, a * 1.3, 0));
      this.size.setScalar(mote.size * Math.sin(Math.PI * k) * lit);
      this.swarm.setMatrixAt(i, this.m.compose(this.at, this.turn, this.size));
    });
    this.swarm.instanceMatrix.needsUpdate = true;
  }
}

// ---------- the boulder comes down as a meteor ----------

const BOULDER_HIT = 0.36;
const FLAME = [0xfff2a0, 0xffc23c, 0xff8a1e, 0xff5a12, 0xe0401a];
const SOOT = 0x3a3634;
const CLOD_COLORS = [0x5d4630, 0x3a2c20, 0x4a4440, 0xff6a1e];
export const CLOD_COUNT: Record<Quality, number> = { high: 32, low: 12 };
/** Flames trailing the rock: how many, and how many embers a slowed second. */
const TONGUES: Record<Quality, number> = { high: 9, low: 5 };
const EMBERS: Record<Quality, number> = { high: 320, low: 110 };

interface Clod { to: THREE.Vector3; size: number; hop: number }

export class BoulderScene extends KillScene {
  private rock: THREE.Group;
  private tongues: THREE.Mesh[] = [];
  private ring: THREE.Mesh;
  private ringMat: THREE.MeshBasicMaterial;
  /** Lumps of earth thrown into a rim, which makes the scorched ground look like a crater. */
  private clods: Clod[] = [];
  private rim: THREE.InstancedMesh;
  private back = new THREE.Vector3();

  constructor(res: Res, private fx: SceneFx, private quality: Quality) {
    super(BOULDER_HIT, BOULDER_HIT, 4.6);
    this.rock = model(res, 'boulder', quality);
    this.rock.scale.setScalar(2);
    res.cube(this.rock, res.add(0xff7a1e), 0.95, 0.95, 0.95);
    this.group.add(this.rock);
    for (let i = 0; i < TONGUES[quality]; i++) {
      this.tongues.push(res.cube(this.group, res.flat(FLAME[i % FLAME.length]), 1, 1, 1));
    }

    const round = quality === 'high' ? 40 : 16;
    this.ringMat = glass(res, 0xffa040);
    this.ring = new THREE.Mesh(res.own(new THREE.RingGeometry(0.72, 1, round).rotateX(-Math.PI / 2)), this.ringMat);

    const count = CLOD_COUNT[quality];
    this.rim = res.own(new THREE.InstancedMesh(
      res.box, res.own(new THREE.MeshLambertMaterial({ color: 0xffffff })), count,
    ));
    this.rim.frustumCulled = false; // instances change after the bounds are cached
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      this.rim.setColorAt(i, color.setHex(CLOD_COLORS[i % CLOD_COLORS.length]));
      this.clods.push({ to: new THREE.Vector3(), size: 0, hop: 0 });
    }
    this.group.add(this.ring, this.rim);
  }

  protected prepare(defender: VehicleState, floor: Floor): void {
    this.back.copy(this.vel).normalize().negate();
    this.ring.position.set(this.base.x, this.base.y + 0.2, this.base.z);
    this.clods.forEach((clod, i) => {
      const a = ((i + Math.random() * 0.6) / this.clods.length) * Math.PI * 2;
      const r = VEHICLES[defender.id].radius + 1 + Math.random() * 0.7;
      const x = defender.x + Math.sin(a) * r;
      const z = defender.z + Math.cos(a) * r;
      clod.size = 0.3 + Math.random() * 0.35;
      clod.hop = 1 + Math.random() * 1.6;
      clod.to.set(x, groundBy(defender, floor, x, z) + clod.size * 0.25, z);
    });
  }

  protected show(t: number): void {
    const flying = t < BOULDER_HIT;
    this.rock.visible = flying;
    this.fly(this.rock, t);
    this.rock.rotation.x = t * 24;
    this.burn(t, flying);

    const k = share(t, BOULDER_HIT, BOULDER_HIT + 0.32);
    this.ring.visible = k > 0 && k < 1;
    const reach = 0.8 + 6 * (1 - (1 - k) * (1 - k));
    this.ring.scale.set(reach, 1, reach);
    this.ringMat.opacity = 1 - k;

    this.heap(t);
    // Fireball, debris, smoke and scorched ground, with smaller blasts around.
    if (this.passes(t, BOULDER_HIT)) this.fx.crash(this.stop);
  }

  /** Flames that lick back along the path, with embers and black smoke behind them. */
  private burn(t: number, flying: boolean): void {
    const { x, y, z } = this.rock.position;
    this.tongues.forEach((mesh, i) => {
      mesh.visible = flying;
      const k = (i + 1) / this.tongues.length;
      const flicker = 0.8 + 0.3 * Math.sin(t * 90 + i * 2.1);
      mesh.position.copy(this.rock.position).addScaledVector(this.back, 0.35 + k * 2.2);
      mesh.position.x += Math.sin(t * 70 + i * 2.4) * 0.16;
      mesh.position.y += Math.cos(t * 60 + i * 1.7) * 0.16;
      mesh.scale.setScalar((1.15 - 0.9 * k) * flicker);
      mesh.rotation.set(t * 30 + i, t * 22 + i * 2, 0);
    });
    if (!flying) return;
    const jitter = (width: number) => (Math.random() - 0.5) * width;
    for (let i = this.due(t, EMBERS[this.quality]); i > 0; i--) {
      const speed = 3 + Math.random() * 5;
      this.fx.glow.ember(
        x + jitter(0.9), y + jitter(0.9), z + jitter(0.9),
        this.back.x * speed + jitter(2), this.back.y * speed + jitter(2) + 0.5, this.back.z * speed + jitter(2),
        0.15 + Math.random() * 0.2, 0.2 + Math.random() * 0.25, FLAME[(Math.random() * FLAME.length) | 0], -1, false,
      );
    }
    for (let i = this.due(t, this.quality === 'high' ? 90 : 35); i > 0; i--) {
      this.fx.haze(
        x + this.back.x * 2.4 + jitter(0.5), y + this.back.y * 2.4 + jitter(0.5), z + this.back.z * 2.4 + jitter(0.5),
        0.45 + Math.random() * 0.35, SOOT, 0.45, 0.7, 0.8,
      );
    }
  }

  /** The rim is thrown up from the middle and sinks away at the end. */
  private heap(t: number): void {
    this.rim.visible = t >= BOULDER_HIT;
    if (!this.rim.visible) return;
    const k = share(t, BOULDER_HIT, BOULDER_HIT + 0.3);
    const left = 1 - between(t, LENGTH - 0.25, LENGTH - 0.02);
    this.clods.forEach(({ to, size, hop }, i) => {
      this.at.copy(this.base).lerp(to, Math.sqrt(k));
      this.at.y += 4 * k * (1 - k) * hop;
      this.turn.setFromEuler(this.euler.set(i + k * 5, i * 2.4, k * 3));
      this.size.setScalar(size * left);
      this.rim.setMatrixAt(i, this.m.compose(this.at, this.turn, this.size));
    });
    this.rim.instanceMatrix.needsUpdate = true;
  }
}

// ---------- the rooster calls its flock ----------

const ROOSTER_HIT = 0.2;
const MOB_FROM = 0.1;
const MOBBED = 0.36;
const FLOCK_KILL = 0.52;
const BIRD_SCALE = 1.4;
/** From a bird's middle down to its feet. */
const BIRD_FEET = 0.36 * BIRD_SCALE;
const PLUMAGE = [0xffffff, 0xf4efe2, 0xd9822b];
/** The birds that come to the one that was fired. */
export const FLOCK_COUNT: Record<Quality, number> = { high: 14, low: 6 };

interface Bird {
  obj: THREE.Object3D;
  /** The voxel model's mesh, when there is one; its geometry is swapped to flap the wings. */
  body: THREE.Mesh | undefined;
  from: THREE.Vector3;
  perch: THREE.Vector3;
  /** Yaw to the vehicle and yaw of its flight away. */
  facing: number;
  away: number;
  late: number;
  phase: number;
}

export class FlockScene extends KillScene {
  private frames: THREE.BufferGeometry[] = [];
  /** The first is the shot itself. */
  private birds: Bird[] = [];
  private top = 0;

  constructor(res: Res, private fx: SceneFx, private quality: Quality) {
    super(ROOSTER_HIT, FLOCK_KILL, 5);
    if (quality === 'high') this.frames = ammoFrames('rooster').map((m) => res.own(voxelGeometry(m)));
    for (let i = 0; i <= FLOCK_COUNT[quality]; i++) {
      const body = this.frames.length > 0 ? new THREE.Mesh(this.frames[0], res.voxel()) : undefined;
      const obj = body ? new THREE.Group().add(body) : buildRooster(res);
      obj.rotation.order = 'YXZ';
      this.group.add(obj);
      this.birds.push({
        obj, body, from: new THREE.Vector3(), perch: new THREE.Vector3(), facing: 0, away: 0, late: 0, phase: 0,
      });
    }
  }

  protected prepare(defender: VehicleState): void {
    const { radius } = VEHICLES[defender.id];
    this.top = roof(defender.id);
    this.birds.forEach((b, i) => {
      // On the roof, half way up the sides and on the ground, all round.
      const row = i % 3;
      const a = i * 2.4;
      const r = [0.4, 0.95, 1.35][row] * radius;
      const up = [this.top, this.top * 0.55, 0][row] + BIRD_FEET;
      b.perch.set(this.base.x + Math.sin(a) * r, this.base.y + up, this.base.z + Math.cos(a) * r);
      if (i === 0) b.perch.copy(this.stop);
      b.from.set(this.base.x + Math.sin(a) * 7.5, this.base.y + 2 + (i % 4) * 0.8, this.base.z + Math.cos(a) * 7.5);
      b.away = a + (Math.random() - 0.5) * 0.8;
      b.facing = Math.atan2(this.base.x - b.perch.x, this.base.z - b.perch.z);
      b.late = (i % 5) * 0.018;
      b.phase = Math.random() * Math.PI * 2;
    });
  }

  protected show(t: number): void {
    this.birds.forEach((b, i) => this.move(b, i === 0, t));
    const high = this.quality === 'high';
    if (t > ROOSTER_HIT && t < LENGTH - 0.4) {
      for (let i = this.due(t, high ? 200 : 60); i > 0; i--) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * 1.8;
        this.fx.feather(
          this.base.x + Math.sin(a) * r, this.base.y + 0.5 + Math.random() * this.top, this.base.z + Math.cos(a) * r,
          high ? 0.16 : 0.2,
        );
      }
    }
    if (!this.passes(t, FLOCK_KILL)) return;
    this.at.copy(this.base).y += this.top;
    this.fx.spray(this.at, high ? 60 : 24, 6, 0.18, PLUMAGE, 0.9, 2);
  }

  /** One bird sweeps in, pecks at the vehicle, and flies off when that goes up. */
  private move(b: Bird, shot: boolean, t: number): void {
    const { obj } = b;
    const come = shot ? 1 : between(t, MOB_FROM + b.late, MOBBED + b.late);
    const go = share(t, FLOCK_KILL + b.late * 0.5, LENGTH);
    obj.visible = come > 0;
    if (!obj.visible) return;
    const flying = come < 1 || go > 0 || (shot && t < ROOSTER_HIT);
    if (shot && t < ROOSTER_HIT) this.fly(obj, t);
    else if (go > 0) {
      const far = 9 * go ** 1.3;
      obj.position.copy(b.perch);
      obj.position.x += Math.sin(b.away) * far;
      obj.position.y += 4.5 * go;
      obj.position.z += Math.cos(b.away) * far;
      obj.rotation.set(-0.4, b.away, Math.sin(t * 60 + b.phase) * 0.2);
    } else if (come < 1) {
      obj.position.copy(b.from).lerp(b.perch, come);
      obj.position.y += Math.sin(Math.PI * come) * 1.2;
      obj.rotation.set(0.15, Math.atan2(b.perch.x - b.from.x, b.perch.z - b.from.z), Math.sin(t * 60 + b.phase) * 0.15);
    } else {
      const peck = Math.abs(Math.sin(t * 42 + b.phase));
      obj.position.copy(b.perch);
      obj.position.y += (1 - peck) * 0.3;
      obj.rotation.set(peck * 0.75, b.facing + Math.sin(t * 15 + b.phase) * 0.3, 0);
    }
    const arrived = shot ? 1 : Math.min(1, come * 10);
    obj.scale.setScalar(BIRD_SCALE * Math.max(0.01, arrived * (1 - between(t, LENGTH - 0.2, LENGTH - 0.02))));
    if (b.body) {
      b.body.geometry = this.frames[Math.floor(t * (flying ? 36 : 18) + b.phase) % this.frames.length];
    }
  }
}
