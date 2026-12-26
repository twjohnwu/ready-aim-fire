// The slow-motion scene of a dodge: the vehicle slips aside and leaves dark after-images of itself,
// the shot flies through the first of them, and the vehicle glides back. The rules never moved it,
// so it ends where it began.
import * as THREE from 'three';
import type { ProjectileState, ShellId, Side, VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { StageView } from './camera';
import { FilmedShot } from './filmedshot';
import type { Quality } from './quality';
import type { Res } from './res';
import { between, groundBy, share, view, type Cues, type Floor, type Scene, type SceneFx } from './scene';

/** A copy of the vehicle's model as it is drawn now, all in the given material. */
export type Shadow = (material: THREE.Material) => THREE.Group;

/** After-images: the first stands where the vehicle was struck at, the others on its way. */
export const SHADOW_COUNT: Record<Quality, number> = { high: 3, low: 2 };
const SHADOW = 0x2a2438;
const SHADOW_OPACITY = 0.6;
const SMOKE = 0x3a3448;

// Times in slowed seconds.
const SLIP_AT = 0.08;
const ASIDE_AT = 0.26;
const PASS_AT = 0.32;
const FADE_AT = 0.46;
const BACK_AT = 0.52;
const GONE_AT = 0.76;
const LENGTH = 0.82;
/** How far the vehicle slips, in its own radii. */
const SLIP = 1.9;

export class DodgeScene implements Scene {
  readonly group = new THREE.Group();
  readonly views: [StageView, StageView] = [view(), view()];
  readonly length = LENGTH;
  readonly cues: Cues = [[SLIP_AT, 'slipped'], [PASS_AT, 'missed']];
  private shot: FilmedShot;
  private paints: THREE.MeshLambertMaterial[] = [];
  private shadows: THREE.Group[] = [];
  private side: Side = 'player';
  /** From the vehicle's place to where it slips. */
  private aside = new THREE.Vector3();
  private floor: Floor = () => 0;
  private passed = false;
  private landed = false;

  constructor(res: Res, private fx: SceneFx, private quality: Quality) {
    this.shot = new FilmedShot(res, quality, ['lance', 'boulder', 'rooster', 'shell', 'molotov', 'mjolnir', 'sword']);
    this.group.add(this.shot.root);
    for (let i = 0; i < SHADOW_COUNT[quality]; i++) {
      this.paints.push(res.own(new THREE.MeshLambertMaterial({
        // Only the voxel models have their colours in the vertices.
        color: SHADOW, vertexColors: quality === 'high', emissive: SHADOW, emissiveIntensity: 0.4,
        transparent: true, depthWrite: false,
      })));
    }
  }

  set(shot: ProjectileState, defender: VehicleState, shooter: VehicleState, floor: Floor, shadow: Shadow): void {
    this.clear();
    this.side = defender.side;
    this.floor = floor;
    this.passed = this.landed = false;
    this.shot.set(shot, shooter);
    this.chooseWay(shot, defender, floor);
    this.paints.forEach((paint, i) => {
      const copy = shadow(paint);
      copy.position.copy(this.aside).multiplyScalar(i / this.paints.length);
      this.shadows.push(copy);
      this.group.add(copy);
    });

    const { radius, pivot } = VEHICLES[defender.id];
    const facing = Math.atan2(shooter.x - defender.x, shooter.z - defender.z);
    this.views.forEach((v, i) => {
      v.at.set(defender.x, defender.y + pivot[1] / 2 + 0.3, defender.z).addScaledVector(this.aside, 0.5);
      // From the shooter's side: the slip is seen across the picture, and the shot flies into it.
      v.yaw = facing + Math.PI + (i === 0 ? 0.65 : -0.65);
      v.back = 3.5 + radius * 2.4;
      v.lift = 1.8;
    });
  }

  /** Across the shot's heading, away from where it comes in if the ground lets it, and less far if it is tight. */
  private chooseWay(shot: ProjectileState, v: VehicleState, floor: Floor): void {
    const flat = Math.max(1e-6, Math.hypot(shot.vel.x, shot.vel.z));
    const ux = shot.vel.z / flat;
    const uz = -shot.vel.x / flat;
    const away = (shot.pos.x - v.x) * ux + (shot.pos.z - v.z) * uz > 0 ? -1 : 1;
    const { radius } = VEHICLES[v.id];
    const free = (reach: number) => Math.abs(floor(v.x + ux * reach, v.z + uz * reach) - v.y) <= 1;
    const far = radius * SLIP;
    const reach = [far * away, -far * away, (far * away) / 2, (-far * away) / 2]
      .find((r) => free(r) && free(r + Math.sign(r) * radius)) ?? (far * away) / 2;
    this.aside.set(ux * reach, 0, uz * reach);
    this.aside.y = groundBy(v, floor, v.x + this.aside.x, v.z + this.aside.z) - v.y;
  }

  /** Adds to `out` how far this side's vehicle is drawn from where the rules have it, `t` into the scene. */
  shift(side: Side, t: number, out: THREE.Vector3): void {
    if (side === this.side) out.addScaledVector(this.aside, this.way(t));
  }

  /** Share of the way aside at which the vehicle is. */
  private way(t: number): number {
    return between(t, SLIP_AT, ASIDE_AT) * (1 - between(t, BACK_AT, GONE_AT));
  }

  draw(t: number): void {
    this.shadows.forEach((copy, i) => {
      // Each is left behind as the vehicle leaves its spot.
      const left = share(this.way(Math.min(t, ASIDE_AT)), i / this.shadows.length, (i + 0.5) / this.shadows.length);
      const fade = 1 - between(t, FADE_AT + i * 0.05, GONE_AT);
      this.paints[i].opacity = SHADOW_OPACITY * left * fade;
      copy.visible = this.paints[i].opacity > 0;
    });

    this.shot.fly(t - PASS_AT);
    const { x, y, z } = this.shot.root.position;
    if (t >= PASS_AT && !this.passed) {
      this.passed = true;
      for (let i = 0; i < (this.quality === 'high' ? 6 : 3); i++) this.fx.haze(x, y, z, 0.35, SMOKE, 0.5, 0.6, 0.5);
    }
    if (t >= PASS_AT && !this.landed && y <= this.floor(x, z)) {
      this.landed = true;
      for (let i = 0; i < (this.quality === 'high' ? 4 : 2); i++) this.fx.haze(x, y + 0.1, z, 0.35, 0xbfae90, 0.5, 0.5, 0.5);
    }
    if (this.landed) this.shot.root.visible = false;
  }

  /** Takes the after-images away; what they share with the vehicle stays. */
  clear(): void {
    for (const copy of this.shadows) {
      copy.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
      copy.removeFromParent();
    }
    this.shadows.length = 0;
  }
}
