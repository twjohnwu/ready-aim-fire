// The slow-motion scenes and their director. Two are here: a shield squad throws the beam back, and a
// machine gun shoots the rooster down; what it does to any other shell is in gunscenes.ts, a dodge in
// dodgescene.ts, and those of an instant kill are in killscenes.ts. They only show what the rules have
// already decided; the game holds the rules until a scene is over, so nothing it shows can move
// meanwhile. Everything but the after-images of a dodge is built once and belongs to Res; a scene's
// objects are in the scene graph only while it plays.
import * as THREE from 'three';
import {
  GRAVITY, type ProjectileState, type ShellId, type Side, type SimEvent, type VehicleId, type VehicleState,
} from '../contract';
import { VEHICLES } from '../sim/data';
import type { StageView } from './camera';
import { DodgeScene, type Shadow } from './dodgescene';
import { BURST_AT, GunScene, SHORT_OF, ShotDownScene } from './gunscenes';
import { BoulderScene, FlockScene, KillScene, LanceScene } from './killscenes';
import { armorColor, buildRooster } from './models';
import { voxelGeometry } from './projectiles';
import { pickQuality, type Quality } from './quality';
import type { Res } from './res';
import {
  between, groundBy, isResult, share, view,
  type Cues, type Floor, type ResultCue, type Scene, type SceneCue, type SceneFx,
} from './scene';
import { SlowMotion } from './slowmo';
import { ammoFrames } from './voxmodels/ammo';
import { COARSE, FINE, SHOULDER, shieldModel, soldierModel } from './voxmodels/squad';

/** Real seconds from the event until time runs normally again; the feathers fall for a moment longer. */
export const SLOW_SECONDS = 2.4;

type BeamEvent = Extract<SimEvent, { type: 'beam' }>;

// ---------- the beam is thrown back; times in slowed seconds ----------

const SQUAD: Record<Quality, number> = { high: 6, low: 4 };
const SPACING = 0.42;
/** The barrier is the cap of a sphere: radius of the sphere and of the cap's rim. */
const SPHERE = 3;
const RIM = 2;
const RIM_DEPTH = Math.sqrt(SPHERE * SPHERE - RIM * RIM);
/** How far from the middle of the barrier the beam may strike it. */
const OFF_CENTRE = 0.7;
/** The beam needs this much room in front of the barrier to be seen arriving. */
const MIN_RUN = 2;
const RAISE_AT = 0.07;
const BARRIER_AT = 0.13;
const BEAM_AT = 0.18;
const STRIKE_AT = 0.28;
const RETURN_AT = 0.42;
const FADE_AT = 0.62;
const REFLECT_LENGTH = 0.8;
const RIPPLES = 3;

interface Ray { obj: THREE.Group; from: THREE.Vector3; to: THREE.Vector3 }

/** How far the barrier bulges out at a distance `r` from its middle. */
const bulge = (r: number) => Math.sqrt(SPHERE * SPHERE - r * r) - RIM_DEPTH;

class ReflectScene implements Scene {
  readonly group = new THREE.Group();
  readonly views: [StageView, StageView] = [view(), view()];
  readonly length = REFLECT_LENGTH;
  readonly cues: Cues = [[STRIKE_AT, 'deflected'], [RETURN_AT, 'returned']];
  private paint: THREE.MeshLambertMaterial;
  private soldiers: { body: THREE.Mesh; shield: THREE.Mesh; y: number }[] = [];
  private shapes = new Map<number, [THREE.BufferGeometry, THREE.BufferGeometry]>();
  private barrier = new THREE.Group();
  private skin: THREE.MeshBasicMaterial;
  private rim: THREE.MeshBasicMaterial;
  private ripples: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }[] = [];
  private incoming: Ray;
  private outgoing: Ray;
  private strike = new THREE.Vector3();
  private struck = false;
  private tmp = new THREE.Vector3();

  constructor(private res: Res, private fx: SceneFx, private quality: Quality) {
    this.paint = res.own(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true }));
    for (let i = 0; i < SQUAD[quality]; i++) {
      const body = new THREE.Mesh(res.box, this.paint);
      const shield = new THREE.Mesh(res.box, this.paint);
      shield.position.y = SHOULDER;
      body.add(shield);
      this.group.add(body);
      this.soldiers.push({ body, shield, y: 0 });
    }

    const round = quality === 'high' ? 40 : 16;
    const light = (color: number) => res.own(new THREE.MeshBasicMaterial({
      color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    }));
    // Not additive: against a bright sky the blue would be lost.
    this.skin = res.own(new THREE.MeshBasicMaterial({
      color: 0x2f8dff, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.rim = light(0x8fdcff);
    const cap = new THREE.SphereGeometry(SPHERE, round, round / 4, 0, Math.PI * 2, 0, Math.asin(RIM / SPHERE));
    cap.rotateX(Math.PI / 2).translate(0, 0, -RIM_DEPTH);
    this.barrier.add(
      new THREE.Mesh(res.own(cap), this.skin),
      new THREE.Mesh(res.own(new THREE.TorusGeometry(RIM, 0.06, 6, round)), this.rim),
    );
    const ring = res.own(new THREE.RingGeometry(0.84, 1, round));
    for (let i = 0; i < RIPPLES; i++) {
      const mat = light(0xd6f4ff);
      const mesh = new THREE.Mesh(ring, mat);
      this.ripples.push({ mesh, mat });
      this.barrier.add(mesh);
    }
    this.group.add(this.barrier);

    const ray = (core: number, halo: number): Ray => {
      const obj = new THREE.Group();
      res.cube(obj, light(core), 0.2, 0.2, 1);
      const outer = light(halo);
      outer.opacity = 0.65;
      res.cube(obj, outer, 0.55, 0.55, 1);
      this.group.add(obj);
      return { obj, from: new THREE.Vector3(), to: new THREE.Vector3() };
    };
    this.incoming = ray(0xf0d8ff, 0x8b2cf5);
    this.outgoing = ray(0xe2f6ff, 0x3f7dff);
  }

  /** Places everything; false when the shooter is too close for the scene to fit in between. */
  set(beam: BeamEvent, defender: VehicleState, shooter: VehicleState, floor: Floor): boolean {
    const { from, to } = beam;
    const flat = Math.hypot(from.x - to.x, from.z - to.z);
    const def = VEHICLES[defender.id];
    const stand = Math.max(def.radius + 1.7, def.muzzleLen + 0.4);
    if (flat < 0.1) return false;
    // Unit vector to the shooter (ux, uz) and the one across it.
    const ux = (from.x - to.x) / flat;
    const uz = (from.z - to.z) / flat;
    const ahead = (from.x - defender.x) * ux + (from.z - defender.z) * uz;
    if (ahead < stand + bulge(0) + MIN_RUN) return false;

    // Where the beam meets the bulging barrier; the barrier shifts so as to be struck near its middle.
    const centre = this.barrier.position;
    let out = bulge(0);
    let across = 0;
    let up = 0;
    for (let i = 0; i < 3; i++) {
      this.strike.set(from.x, from.y, from.z)
        .lerp(this.tmp.set(to.x, to.y, to.z), Math.min(1, (ahead - stand - out) / flat));
      const dx = this.strike.x - defender.x;
      const dz = this.strike.z - defender.z;
      across = dx * uz - dz * ux;
      up = this.strike.y - defender.y - 1.3;
      const off = Math.hypot(across, up);
      const shift = Math.max(0, 1 - OFF_CENTRE / Math.max(off, 1e-6));
      centre.set(
        defender.x + ux * stand + uz * across * shift, defender.y + 1.3 + up * shift,
        defender.z + uz * stand - ux * across * shift,
      );
      across *= 1 - shift;
      up *= 1 - shift;
      out = bulge(Math.hypot(across, up));
    }
    const facing = Math.atan2(ux, uz);
    this.barrier.rotation.y = facing;
    for (const { mesh } of this.ripples) {
      mesh.position.set(across, up, out + 0.03);
      mesh.quaternion.setFromUnitVectors(
        this.tmp.set(0, 0, 1), new THREE.Vector3(across, up, out + RIM_DEPTH).normalize(),
      );
    }

    const [bodyShape, shieldShape] = this.shapesFor(defender.id);
    this.soldiers.forEach((s, i) => {
      const side = (i - (this.soldiers.length - 1) / 2) * SPACING;
      const back = 0.75 + side * side * 0.12;
      const x = centre.x - ux * back + uz * side;
      const z = centre.z - uz * back - ux * side;
      s.y = groundBy(defender, floor, x, z);
      s.body.geometry = bodyShape;
      s.shield.geometry = shieldShape;
      s.body.position.set(x, s.y, z);
      s.body.rotation.y = facing;
    });

    this.incoming.from.set(from.x, from.y, from.z);
    this.incoming.to.copy(this.strike);
    this.outgoing.from.copy(this.strike);
    this.outgoing.to.set(shooter.x, shooter.y + VEHICLES[shooter.id].pivot[1], shooter.z);
    this.struck = false;
    this.views.forEach((v, i) => {
      v.at.set(centre.x, defender.y + 1, centre.z);
      // From the shooter's side, so that the shields, the barrier and both beams are in view.
      v.yaw = facing + Math.PI + (i === 0 ? 0.65 : -0.65);
      v.back = 4.4;
      v.lift = 1;
    });
    return true;
  }

  private shapesFor(id: VehicleId): [THREE.BufferGeometry, THREE.BufferGeometry] {
    const color = armorColor(id);
    let shapes = this.shapes.get(color);
    if (!shapes) {
      const voxel = this.quality === 'high' ? FINE : COARSE;
      shapes = [
        this.res.own(voxelGeometry(soldierModel(voxel, color))),
        this.res.own(voxelGeometry(shieldModel(voxel, color))),
      ];
      this.shapes.set(color, shapes);
    }
    return shapes;
  }

  draw(t: number): void {
    const left = 1 - between(t, FADE_AT, REFLECT_LENGTH);
    this.paint.opacity = left;
    this.soldiers.forEach((s, i) => {
      const late = i * 0.006;
      s.body.position.y = s.y - (1 - between(t, 0, RAISE_AT + late)) * 0.6;
      const raised = between(t, RAISE_AT + late, BARRIER_AT + 0.03 + late);
      s.shield.rotation.x = 0.9 - raised * 1.05;
      s.shield.position.y = SHOULDER + raised * 0.08;
    });

    const open = between(t, BARRIER_AT, BARRIER_AT + 0.09);
    const hit = t < STRIKE_AT ? 0 : Math.exp((STRIKE_AT - t) * 14);
    this.barrier.visible = open > 0;
    this.barrier.scale.setScalar(Math.max(0.01, open * (1 + hit * 0.05)));
    this.skin.opacity = (0.26 + 0.4 * hit) * left;
    this.rim.opacity = (0.75 + 0.25 * hit) * left;
    this.ripples.forEach(({ mesh, mat }, i) => {
      const k = share(t, STRIKE_AT + i * 0.05, STRIKE_AT + i * 0.05 + 0.2);
      mesh.visible = k > 0 && k < 1;
      mesh.scale.setScalar(0.1 + k * 1.3);
      mat.opacity = 1 - k;
    });

    // Each beam is a pulse: its head runs ahead and its tail catches up.
    this.pulse(this.incoming, share(t, BEAM_AT, STRIKE_AT), share(t, 0.34, 0.4));
    this.pulse(this.outgoing, share(t, STRIKE_AT + 0.02, RETURN_AT), share(t, 0.46, 0.54));
    if (hit > 0.05) {
      const { x, y, z } = this.strike;
      this.fx.glow.sprite(x, y, z, 0.8 + 1.8 * hit, 0x8fc8ff, hit);
    }
    if (t < STRIKE_AT || this.struck) return;
    this.struck = true;
    this.fx.spray(this.strike, this.quality === 'high' ? 26 : 12, 5, 0.12, [0xd6f4ff, 0x6fb8ff, 0xb45cff], 0.35, 3);
  }

  private pulse({ obj, from, to }: Ray, head: number, tail: number): void {
    obj.visible = head > tail;
    if (!obj.visible) return;
    obj.position.copy(from).lerp(to, (head + tail) / 2);
    obj.lookAt(to);
    obj.scale.z = from.distanceTo(to) * (head - tail);
  }
}

// ---------- the machine gun stops the rooster ----------

export const FEATHER_COUNT: Record<Quality, number> = { high: 64, low: 24 };
const FEATHER_COLORS = [0xffffff, 0x8f3b1e, 0xf4efe2, 0xa8481f];
const FEATHER_LIFE = 1.05;
const FEATHER_DRAG = 7;
const FEATHER_FALL = 1.2; // blocks / s

interface Feather { dir: THREE.Vector3; speed: number; phase: number; spin: number; size: number }

class InterceptScene extends GunScene {
  private rooster: THREE.Object3D;
  private body: THREE.Mesh | undefined;
  private frames: THREE.BufferGeometry[] = [];
  private plume: THREE.InstancedMesh;
  private feathers: Feather[] = [];
  private size = new THREE.Vector3();
  private turn = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private m = new THREE.Matrix4();

  constructor(res: Res, fx: SceneFx, quality: Quality) {
    super(res, fx, quality, FEATHER_LIFE, 'burst');
    if (quality === 'high') {
      this.frames = ammoFrames('rooster').map((m) => res.own(voxelGeometry(m)));
      this.body = new THREE.Mesh(this.frames[0], res.voxel());
      this.rooster = new THREE.Group().add(this.body);
    } else this.rooster = buildRooster(res);
    this.rooster.rotation.order = 'YXZ';
    this.rooster.scale.setScalar(1.4);
    this.group.add(this.rooster);

    const count = FEATHER_COUNT[quality];
    this.plume = res.own(new THREE.InstancedMesh(
      res.box, res.own(new THREE.MeshLambertMaterial({ color: 0xffffff })), count,
    ));
    this.plume.frustumCulled = false; // instances change after the bounds are cached
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      this.plume.setColorAt(i, color.setHex(FEATHER_COLORS[i % FEATHER_COLORS.length]));
      this.feathers.push({ dir: new THREE.Vector3(), speed: 0, phase: 0, spin: 0, size: 0 });
    }
    this.group.add(this.plume);
  }

  protected prepare(): void {
    for (const f of this.feathers) {
      f.dir.randomDirection();
      f.dir.y = f.dir.y * 0.8 + 0.25;
      f.speed = 5 + Math.random() * 11;
      f.phase = Math.random() * Math.PI * 2;
      f.spin = (Math.random() - 0.5) * 14;
      f.size = 0.75 + Math.random() * 0.6;
    }
  }

  protected drawShot(t: number, s: number): void {
    const flying = t < BURST_AT;
    this.rooster.visible = flying && s >= -this.flown;
    if (flying) {
      const { x, y, z } = this.vel;
      this.pathAt(s, this.rooster.position);
      this.rooster.rotation.set(-Math.atan2(y - GRAVITY * s, Math.hypot(x, z)), Math.atan2(x, z), Math.sin(t * 60) * 0.12);
      if (this.body) this.body.geometry = this.frames[Math.floor(t * 28) % this.frames.length];
    }
    this.drawFeathers(t - BURST_AT);
  }

  protected pop(): void {
    const { x, y, z } = this.pathAt(-SHORT_OF, this.at);
    const high = this.quality === 'high';
    this.fx.glow.bloom(x, y, z, 1.8);
    this.fx.spray(this.at, high ? 14 : 6, 4, 0.12, [0xffffff, 0xf4efe2, 0xd9822b], 0.35, 3);
    for (let i = 0; i < (high ? 5 : 2); i++) this.fx.haze(x, y, z, 0.4, 0xe8e4da, 0.5, 0.45, 0.4);
  }

  /** Each feather is thrown out, brakes in the air, then rocks and tumbles down. */
  private drawFeathers(age: number): void {
    this.plume.visible = age >= 0;
    if (!this.plume.visible) return;
    const from = this.pathAt(-SHORT_OF, this.at);
    const thrown = (1 - Math.exp(-FEATHER_DRAG * age)) / FEATHER_DRAG;
    const shrink = Math.min(1, Math.max(0, FEATHER_LIFE - age) / 0.2);
    this.feathers.forEach((f, i) => {
      const rock = f.phase + age * 7;
      this.target.copy(from).addScaledVector(f.dir, f.speed * thrown);
      this.target.x += Math.sin(rock) * 0.16;
      this.target.z += Math.cos(rock * 0.8) * 0.16;
      this.target.y = Math.max(this.ground + 0.04, this.target.y - FEATHER_FALL * f.size * age);
      this.turn.setFromEuler(this.euler.set(Math.sin(rock) * 0.8, f.phase + f.spin * age, Math.cos(rock) * 0.9));
      this.size.set(0.1, 0.025, 0.32).multiplyScalar(f.size * shrink);
      this.plume.setMatrixAt(i, this.m.compose(this.target, this.turn, this.size));
    });
    this.plume.instanceMatrix.needsUpdate = true;
  }
}

// ---------- the director ----------

export class Cutscenes {
  /** Empty unless a scene is playing. */
  readonly root = new THREE.Group();
  private readonly slow = new SlowMotion();
  private readonly reflection: ReflectScene;
  private readonly interception: InterceptScene;
  private readonly shooting: ShotDownScene;
  private readonly dodging: DodgeScene;
  private readonly kills: Partial<Record<ShellId, KillScene>>;
  private scene: Scene | null = null;
  /** Slowed seconds since the scene began. */
  private t = 0;
  /** Told of each cue as its moment is drawn; a scene that is cancelled gives no more. */
  onCue: ((cue: SceneCue) => void) | null = null;

  constructor(res: Res, fx: SceneFx, quality: Quality = pickQuality()) {
    this.reflection = new ReflectScene(res, fx, quality);
    this.interception = new InterceptScene(res, fx, quality);
    this.shooting = new ShotDownScene(res, fx, quality);
    this.dodging = new DodgeScene(res, fx, quality);
    this.kills = {
      lance: new LanceScene(res, fx, quality),
      boulder: new BoulderScene(res, fx, quality),
      rooster: new FlockScene(res, fx, quality),
    };
  }

  /** The rules wait and the camera stays on the scene for as long as this is true. */
  get playing(): boolean {
    return this.scene !== null;
  }

  get scale(): number {
    return this.slow.scale;
  }

  /** The cue at which the playing scene shows its result; null once it has, or with no scene. */
  get awaits(): ResultCue | null {
    const next = this.scene?.cues.find(([at, cue]) => isResult(cue) && this.t < at);
    return next ? (next[1] as ResultCue) : null;
  }

  /** True until the thrown-back beam has reached the shooter: its damage is shown then. */
  get bouncing(): boolean {
    return this.awaits === 'returned';
  }

  /** True while the scene of an instant kill plays. */
  get killing(): boolean {
    return this.scene instanceof KillScene;
  }

  get views(): readonly [StageView, StageView] | null {
    return this.scene?.views ?? null;
  }

  /** The defender's shield squad throws the beam back. False if the scene cannot be shown. */
  reflect(beam: BeamEvent, defender: VehicleState, shooter: VehicleState, floor: Floor): boolean {
    return this.reflection.set(beam, defender, shooter, floor) && this.play(this.reflection);
  }

  /** The defender's machine gun stops `shot`, a rooster or another shell. False if the scene cannot be shown. */
  intercept(shot: ProjectileState, defender: VehicleState, shooter: VehicleState, floor: Floor): boolean {
    const scene = shot.shell === 'rooster' ? this.interception : this.shooting;
    return scene.set(shot, defender, shooter, floor) && this.play(scene);
  }

  /** The defender dodges `shot`; `shadow` makes the after-images it leaves. */
  dodge(shot: ProjectileState, defender: VehicleState, shooter: VehicleState, floor: Floor, shadow: Shadow): true {
    this.cancel(); // first, as it takes the after-images away
    this.dodging.set(shot, defender, shooter, floor, shadow);
    return this.play(this.dodging);
  }

  /** Adds to `out` how far this side's vehicle is drawn from where the rules have it. */
  shift(side: Side, out: THREE.Vector3): void {
    if (this.scene === this.dodging) this.dodging.shift(side, this.t, out);
  }

  /** The shot `shot` kills the defender, given as it was before. False if the scene cannot be shown. */
  kill(shot: ProjectileState, defender: VehicleState, shooter: VehicleState, floor: Floor): boolean {
    const scene = this.kills[shot.shell];
    return scene !== undefined && scene.set(shot, defender, shooter, floor) && this.play(scene);
  }

  private play(scene: Scene): true {
    this.cancel();
    this.scene = scene;
    this.t = 0;
    this.root.add(scene.group);
    this.slow.start(SLOW_SECONDS);
    return true;
  }

  /** Ends the scene at once: its objects go and time runs normally. */
  cancel(): void {
    this.root.clear();
    this.scene?.clear?.();
    this.scene = null;
    this.slow.cancel();
  }

  /** Real seconds in, slowed seconds out. */
  advance(dt: number): number {
    return this.slow.advance(dt);
  }

  /** `dt` in slowed seconds. */
  update(dt: number): void {
    if (!this.scene) return;
    const before = this.t;
    this.t += dt;
    for (const [at, cue] of this.scene.cues) if (before < at && this.t >= at) this.onCue?.(cue);
    if (this.t < this.scene.length) this.scene.draw(this.t);
    else this.cancel();
  }
}
