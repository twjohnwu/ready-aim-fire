// The slow-motion scenes of a machine gun that stops a shot in the air: what they have in common, and
// the one of a shell that bursts. The rooster, which leaves feathers, is in cutscenes.ts.
import * as THREE from 'three';
import type { ProjectileState, ShellId, VehicleState } from '../contract';
import type { StageView } from './camera';
import { FilmedShot } from './filmedshot';
import { voxelGeometry } from './projectiles';
import type { Quality } from './quality';
import type { Res } from './res';
import {
  between, flownFor, groundBy, onArc, roof, view, type Cues, type Floor, type ResultCue, type Scene, type SceneFx,
} from './scene';
import { COARSE, FINE, GUN_FOOT, GUN_LENGTH, gunModel, gunPostModel } from './voxmodels/squad';

// Times in slowed seconds.
const ROUNDS: Record<Quality, number> = { high: 10, low: 6 };
const AIMED_AT = 0.14;
const FIRE_AT = 0.15;
export const BURST_AT = 0.3;
/** The shot bursts this long before the point where the rules stopped it, which is at the hull. */
export const SHORT_OF = 0.2;
const TRACER_SPEED = 55; // blocks / s
const TRACER_LENGTH = 0.55;
const FLASH_TIME = 0.02;
const GUN_SCALE = 1.6;

export abstract class GunScene implements Scene {
  readonly group = new THREE.Group();
  readonly views: [StageView, StageView] = [view(), view()];
  readonly length: number;
  readonly cues: Cues;
  private mount = new THREE.Group();
  private gun = new THREE.Group();
  private tracers: { mesh: THREE.Mesh; miss: THREE.Vector3 }[] = [];
  /** The shot where the rules stopped it, and how long it had flown. */
  protected stop = new THREE.Vector3();
  protected vel = new THREE.Vector3();
  protected flown = 0;
  private restYaw = 0;
  protected ground = 0;
  private burst = false;
  private swivel = new THREE.Vector3();
  protected target = new THREE.Vector3();
  private muzzle = new THREE.Vector3();
  protected at = new THREE.Vector3();

  /** The scene goes on for `after` once the shot has burst, which is told by `cue`. */
  constructor(res: Res, protected fx: SceneFx, protected quality: Quality, after: number, cue: ResultCue) {
    this.length = BURST_AT + after;
    this.cues = [[BURST_AT, cue]];
    const voxel = quality === 'high' ? FINE : COARSE;
    this.gun.rotation.order = 'YXZ';
    this.gun.add(new THREE.Mesh(res.own(voxelGeometry(gunModel(voxel))), res.voxel()));
    this.mount.add(new THREE.Mesh(res.own(voxelGeometry(gunPostModel(voxel))), res.voxel()), this.gun);
    this.group.add(this.mount);

    for (let i = 0; i < ROUNDS[quality]; i++) {
      const mesh = res.cube(this.group, res.flat(0xfff3a0), 0.07, 0.07, TRACER_LENGTH);
      this.tracers.push({ mesh, miss: new THREE.Vector3() });
    }
  }

  /** Sets the scene up from the shot as the rules left it; false when it was fired point-blank. */
  set(shot: ProjectileState, defender: VehicleState, shooter: VehicleState, floor: Floor): boolean {
    this.flown = flownFor(shot, shooter);
    if (this.flown < SHORT_OF * 2) return false;
    this.stop.set(shot.pos.x, shot.pos.y, shot.pos.z);
    this.vel.set(shot.vel.x, shot.vel.y, shot.vel.z);
    this.restYaw = defender.yaw;
    this.swivel.set(defender.x, defender.y + roof(defender.id) + GUN_FOOT * GUN_SCALE, defender.z);
    this.mount.position.copy(this.swivel);
    this.burst = false;
    for (const t of this.tracers) t.miss.randomDirection().multiplyScalar(0.25 + Math.random() * 0.3);
    this.tracers[this.tracers.length - 1].miss.set(0, 0, 0);
    this.prepare(shot, shooter);

    this.pathAt(-SHORT_OF, this.at);
    this.ground = groundBy(defender, floor, this.at.x, this.at.z);
    const facing = Math.atan2(shooter.x - defender.x, shooter.z - defender.z);
    // A shot from high above needs a wider picture.
    const steep = Math.abs(shot.vel.y) / Math.max(1, Math.hypot(shot.vel.x, shot.vel.y, shot.vel.z));
    this.views.forEach((v, i) => {
      v.at.set(
        defender.x + Math.sin(facing) * 2.6, this.swivel.y + (this.at.y - this.swivel.y) * 0.6,
        defender.z + Math.cos(facing) * 2.6,
      );
      // From beside and a little behind the defender: it stands on one side, the shot comes in on the other.
      v.yaw = facing + Math.PI + (i === 0 ? 2.06 : -2.06);
      v.back = 7 * (1 + steep * 0.4);
      v.lift = 1;
    });
    return true;
  }

  /** Readies the shot itself. */
  protected abstract prepare(shot: ProjectileState, shooter: VehicleState): void;
  /** Draws the shot and what is left of it; `s` is the time from where the rules stopped it. */
  protected abstract drawShot(t: number, s: number): void;
  /** The shot bursts. */
  protected abstract pop(): void;

  /** The shot's own arc, `s` seconds after (or, below 0, before) the rules stopped it. */
  protected pathAt(s: number, out: THREE.Vector3): THREE.Vector3 {
    return onArc(this.stop, this.vel, s, out);
  }

  draw(t: number): void {
    this.drawGun(t);
    if (t >= BURST_AT && !this.burst) {
      this.burst = true;
      this.pop();
    }
    this.drawShot(t, t - BURST_AT - SHORT_OF);
  }

  private drawGun(t: number): void {
    this.mount.scale.setScalar(GUN_SCALE * Math.max(0.01, 1 - between(t, this.length - 0.15, this.length)));

    // Turns from where the turret points onto the shot, then follows it to the end.
    this.pathAt(Math.min(t, BURST_AT) - BURST_AT - SHORT_OF, this.target).sub(this.swivel);
    const yaw = Math.atan2(this.target.x, this.target.z);
    const pitch = Math.atan2(this.target.y, Math.hypot(this.target.x, this.target.z));
    const aim = between(t, 0.02, AIMED_AT);
    const swing = Math.atan2(Math.sin(yaw - this.restYaw), Math.cos(yaw - this.restYaw));
    this.gun.rotation.set(-pitch * aim, this.restYaw + swing * aim, 0);

    // The last round reaches the shot at the moment it bursts.
    const reach = GUN_LENGTH * GUN_SCALE;
    const flight = Math.min(
      0.1, Math.max(0.02, (this.pathAt(-SHORT_OF, this.at).distanceTo(this.swivel) - reach) / TRACER_SPEED),
    );
    const every = (BURST_AT - flight - FIRE_AT) / (this.tracers.length - 1);
    let flash = 0;
    this.tracers.forEach(({ mesh, miss }, i) => {
      const age = t - FIRE_AT - i * every;
      if (age >= 0 && age < FLASH_TIME) flash = 1 - age / FLASH_TIME;
      // Rounds that miss fly on past it.
      const k = age / flight;
      mesh.visible = k >= 0 && k <= (i === this.tracers.length - 1 ? 1 : 1.8);
      if (!mesh.visible) return;
      this.pathAt(t - age + flight - BURST_AT - SHORT_OF, this.target).add(miss);
      this.muzzle.copy(this.target).sub(this.swivel).setLength(reach).add(this.swivel);
      mesh.position.copy(this.muzzle).lerp(this.target, k);
      mesh.lookAt(this.at.copy(this.target).sub(this.muzzle).add(mesh.position));
      this.fx.glow.sprite(mesh.position.x, mesh.position.y, mesh.position.z, 0.5, 0xffd070, 0.7);
    });

    this.muzzle.set(0, 0, 1).applyEuler(this.gun.rotation);
    this.gun.position.copy(this.muzzle).multiplyScalar(-0.07 * flash);
    if (flash === 0) return;
    this.muzzle.multiplyScalar(reach + 0.1).add(this.swivel);
    this.fx.glow.sprite(this.muzzle.x, this.muzzle.y, this.muzzle.z, 0.5 + flash, 0xffc04a, 0.5 + flash);
  }
}

// ---------- a shell bursts in the air ----------

/** Slowed seconds for which its splinters are watched. */
const SPLINTER_TIME = 0.55;
/** What flies out of each shell that a machine gun can stop, apart from the rooster. */
const SPLINTERS: Partial<Record<ShellId, number[]>> = {
  lance: [0xfff1a8, 0xffd23c, 0x8a7a5a], boulder: [0x8b8b8b, 0x6a6662, 0xa8a29a],
  shell: [0x4a4d50, 0x2f3234, 0xc89a4a], molotov: [0x3f7a4a, 0xff8a1e, 0xffc23c],
};
const SPARKS = [0xffffff, 0xffe08a, 0xffa030];

export class ShotDownScene extends GunScene {
  private shell: FilmedShot;
  private splinters: number[] = SPARKS;

  constructor(res: Res, fx: SceneFx, quality: Quality) {
    super(res, fx, quality, SPLINTER_TIME, 'downed');
    this.shell = new FilmedShot(res, quality, ['lance', 'boulder', 'shell', 'molotov', 'mjolnir', 'sword']);
    this.group.add(this.shell.root);
  }

  protected prepare(shot: ProjectileState, shooter: VehicleState): void {
    this.shell.set(shot, shooter);
    this.splinters = SPLINTERS[shot.shell] ?? SPARKS;
  }

  protected drawShot(t: number, s: number): void {
    if (t < BURST_AT) this.shell.fly(s);
    else this.shell.root.visible = false;
  }

  /** A fireball, sparks, splinters that fall and a cloud of smoke. */
  protected pop(): void {
    const { x, y, z } = this.pathAt(-SHORT_OF, this.at);
    const high = this.quality === 'high';
    this.fx.glow.bloom(x, y, z, 2.6);
    this.fx.spray(this.at, high ? 26 : 10, 7, 0.1, SPARKS, 0.35, 4);
    this.fx.spray(this.at, high ? 18 : 8, 4.5, 0.2, this.splinters, 0.7, 9);
    for (let i = 0; i < (high ? 7 : 3); i++) this.fx.haze(x, y, z, 0.5, 0x4a4643, 0.7, 0.6, 0.5);
  }
}
