// The shot of a slow-motion scene: one model of each kind that can come, of which one is shown on
// the arc the rules flew it on.
import * as THREE from 'three';
import { GRAVITY, type ProjectileState, type VehicleState } from '../contract';
import { buildShot } from './models';
import { voxelGeometry } from './projectiles';
import type { Quality } from './quality';
import type { Res } from './res';
import { flownFor, onArc } from './scene';
import { ammoFrames, type AmmoKind } from './voxmodels/ammo';

/** The voxel model of a shell, or the plain one on low quality. */
export function shotModel(res: Res, kind: AmmoKind, quality: Quality): THREE.Group {
  const obj = quality === 'high'
    ? new THREE.Group().add(new THREE.Mesh(res.own(voxelGeometry(ammoFrames(kind)[0])), res.voxel()))
    : buildShot(res, kind);
  obj.rotation.order = 'YXZ';
  return obj;
}

/** Drawn a little larger than life, as the camera is not near. */
const SCALE = 1.4;
/** Radians a tumbling shot turns in a second. */
const TUMBLE = 7;

export class FilmedShot {
  readonly root = new THREE.Group();
  private models = new Map<string, THREE.Group>();
  private tumbles = false;
  private stop = new THREE.Vector3();
  private vel = new THREE.Vector3();
  /** Seconds it had been in the air when the rules stopped it. */
  private flown = 0;

  constructor(res: Res, quality: Quality, kinds: readonly AmmoKind[]) {
    for (const kind of kinds) {
      const obj = shotModel(res, kind, quality);
      obj.scale.setScalar(SCALE);
      this.models.set(kind, obj);
      this.root.add(obj);
    }
  }

  /** Takes the shot as the rules left it. */
  set(shot: ProjectileState, shooter: VehicleState): void {
    this.stop.set(shot.pos.x, shot.pos.y, shot.pos.z);
    this.vel.set(shot.vel.x, shot.vel.y, shot.vel.z);
    this.flown = flownFor(shot, shooter);
    this.tumbles = shot.shell === 'boulder' || shot.shell === 'molotov' || shot.shell === 'mjolnir';
    this.models.forEach((obj, kind) => { obj.visible = kind === shot.shell; });
  }

  /** Puts it where it was, or would have been, `s` seconds after the rules stopped it, nose first. */
  fly(s: number): void {
    this.root.visible = s >= -this.flown;
    const { x, y, z } = this.vel;
    const pitch = this.tumbles ? s * TUMBLE : -Math.atan2(y - GRAVITY * s, Math.hypot(x, z));
    onArc(this.stop, this.vel, s, this.root.position);
    for (const obj of this.root.children) obj.rotation.set(pitch, Math.atan2(x, z), 0);
  }
}
