// The two views and the blend between them. The top view is orthographic; the blend
// runs on a perspective camera that starts from an equivalent narrow-angle framing.
import * as THREE from 'three';
import { MAP_D, MAP_W, PITCH_MAX, type MatchState } from '../contract';
import type { ViewMode } from '../contract';
import { VEHICLES } from '../sim/data';
import type { TerrainView } from './terrain';

const BLEND_SECONDS = 0.5;
/** Blend between the barrel view framings. */
const FRAMING_SECONDS = 0.4;
/** The camera follows a landed shot's impact point this long before moving on. */
const HOLD_SECONDS = 1;
const rad = THREE.MathUtils.degToRad;
const MIN_AIM_LOOK = rad(2);
/** However high the barrel points, the aim camera looks up no more than this. */
const MAX_LOOK_UP = rad(10);
/** Angle of the gun pivot below the view axis: keeps the barrel at the bottom of the screen. */
const PIVOT_DROP = rad(24);
const TOP_FOV = 20;
const BARREL_FOV = 62;
const GROUND = 3;
/** How far past the player's vehicle the view is kept clear in the aim and watch framings. */
const CLEAR_AHEAD = 5;
/** Screen-up in the top view is world -z, so +x (the long axis) points right. */
const TOP_YAW = Math.PI;

/** aim: behind the player's gun. follow: behind the player's shot. watch: facing the computer. */
type Framing = 'aim' | 'follow' | 'watch';

interface Pose { pos: THREE.Vector3; yaw: number; pitch: number }

const pose = (): Pose => ({ pos: new THREE.Vector3(), yaw: 0, pitch: 0 });

export class CameraRig {
  mode: ViewMode = 'top';
  /** 0 = top, 1 = barrel. */
  blend = 0;
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 500);
  private persp = new THREE.PerspectiveCamera(BARREL_FOV, 1, 0.3, 3000);
  private halfH = MAP_D / 2 + 1;
  private topDistance = 100;
  private target = new THREE.Vector3();
  /** Yaw of the camera as last drawn, and its turn away from TOP_YAW at the barrel end. */
  private drawnYaw = TOP_YAW;
  private swing = 0;
  /** What the barrel view shows now, where it is heading, and where the blend started. */
  private current = pose();
  private goal = pose();
  private from = pose();
  private framing: Framing = 'aim';
  private mix = 1;
  private fresh = true;
  private hold = 0;
  /** Centre of the player's shots, and the smoothed point the camera looks at. */
  private centre = new THREE.Vector3();
  private focus = new THREE.Vector3();
  private followYaw = 0;
  private time = 0;

  constructor(private terrainView: TerrainView) {
    this.ortho.position.set(MAP_W / 2, 100, MAP_D / 2);
    this.ortho.up.set(0, 0, -1);
    this.ortho.lookAt(MAP_W / 2, 0, MAP_D / 2);
    this.resize(16 / 9);
  }

  resize(aspect: number): void {
    const needW = MAP_W / 2 + 1;
    const needH = MAP_D / 2 + 1;
    this.halfH = Math.max(needH, needW / aspect);
    const halfW = this.halfH * aspect;
    this.ortho.left = -halfW;
    this.ortho.right = halfW;
    this.ortho.top = this.halfH;
    this.ortho.bottom = -this.halfH;
    this.ortho.updateProjectionMatrix();
    this.persp.aspect = aspect;
    this.topDistance = this.halfH / Math.tan(THREE.MathUtils.degToRad(TOP_FOV / 2));
  }

  /** Yaw of the picture on screen, also part-way through a blend. */
  yaw(): number {
    return this.drawnYaw;
  }

  /**
   * The barrel camera's eye and what it looks at, for clearing terrain out of the way.
   * False once the picture is the top view. Call after update().
   */
  sight({ player }: MatchState, eye: THREE.Vector3, at: THREE.Vector3): boolean {
    // Stays true while the camera leaves the gun, so cut columns do not rise around it.
    if (this.blend === 0) return false;
    eye.copy(this.current.pos);
    if (this.framing === 'follow') {
      at.copy(this.focus);
      return true;
    }
    // Watching, the computer is far off and marked by its arrow: only the own vehicle is cleared.
    const yaw = this.framing === 'aim' ? player.yaw : this.current.yaw;
    at.set(player.x + Math.sin(yaw) * CLEAR_AHEAD, player.y, player.z + Math.cos(yaw) * CLEAR_AHEAD);
    return true;
  }

  /** Forget the last match: the next frame starts on its framing without a blend. */
  reset(): void {
    this.fresh = true;
    this.framing = 'aim';
    this.hold = 0;
    this.mix = 1;
    this.drawnYaw = TOP_YAW;
    this.swing = 0;
  }

  /** Distance beyond which the barrel view fades; pushed out of sight in the top view. */
  fog(fog: THREE.Fog): void {
    const t = this.ease();
    fog.near = THREE.MathUtils.lerp(this.topDistance + 100, 28, t);
    fog.far = THREE.MathUtils.lerp(this.topDistance + 400, 110, t);
  }

  private ease(): number {
    return this.blend * this.blend * (3 - 2 * this.blend);
  }

  update(state: MatchState, dt: number, shake: number): THREE.Camera {
    this.time += dt;
    // Coming from the top view, the top blend does the smoothing.
    if (this.blend === 0) this.fresh = true;
    const step = dt / BLEND_SECONDS;
    this.blend = this.mode === 'barrel' ? Math.min(1, this.blend + step) : Math.max(0, this.blend - step);
    this.frameBarrel(state, dt);
    const sx = Math.sin(this.time * 61) * shake;
    const sz = Math.cos(this.time * 47) * shake;

    if (this.blend === 0) {
      this.drawnYaw = TOP_YAW;
      this.swing = 0; // the next blend takes the short way round
      this.ortho.position.set(MAP_W / 2 + sx, 100, MAP_D / 2 + sz);
      return this.ortho;
    }

    const { pos, yaw, pitch } = this.current;
    // Yaw and pitch are blended separately: the picture never rolls, so it always has one
    // yaw that the stick can follow. Mid-blend the turn keeps going the same way round.
    const short = Math.atan2(Math.sin(yaw - TOP_YAW), Math.cos(yaw - TOP_YAW));
    const turns = this.blend < 1 ? Math.round((this.swing - short) / (Math.PI * 2)) : 0;
    this.swing = short + turns * Math.PI * 2;

    const t = this.ease();
    this.target.set(MAP_W / 2, GROUND + this.topDistance, MAP_D / 2); // top-view eye
    this.persp.position.copy(this.target).lerp(pos, t);
    this.persp.position.x += sx;
    this.persp.position.y += sz * 0.5;
    this.drawnYaw = TOP_YAW + this.swing * t;
    // A camera looks along its local -z, hence the half turn.
    this.persp.rotation.set(THREE.MathUtils.lerp(-Math.PI / 2, pitch, t), this.drawnYaw + Math.PI, 0, 'YXZ');
    this.persp.fov = THREE.MathUtils.lerp(TOP_FOV, BARREL_FOV, t);
    this.persp.updateProjectionMatrix();
    return this.persp;
  }

  /** Picks the barrel view framing for this moment and moves the current pose towards it. */
  private frameBarrel(state: MatchState, dt: number): void {
    const shots = state.projectiles;
    const following = state.turn === 'player' && state.phase === 'flight' && shots.length > 0;
    if (following) {
      this.centre.set(0, 0, 0);
      for (const p of shots) {
        this.centre.x += p.pos.x / shots.length;
        this.centre.y += Math.max(0, p.pos.y) / shots.length;
        this.centre.z += p.pos.z / shots.length;
      }
      if (this.hold === 0) this.focus.copy(this.centre);
      this.hold = HOLD_SECONDS;
      this.followYaw = state.player.yaw;
    } else {
      this.hold = Math.max(0, this.hold - dt);
    }
    // Smoothed so that a pellet landing does not jerk the view; settles on the impact point.
    this.focus.lerp(this.centre, Math.min(1, dt * 12));

    let next: Framing = this.framing;
    if (following || this.hold > 0) next = 'follow';
    else if (state.phase !== 'over') next = state.turn === 'computer' ? 'watch' : 'aim';

    if (next === 'aim') this.aimPose(state);
    else if (next === 'follow') this.followPose(state);
    else this.watchPose(state);

    const { current, goal, from } = this;
    if (this.fresh) {
      this.mix = 1;
      this.fresh = false;
    } else if (next !== this.framing) {
      from.pos.copy(current.pos);
      from.yaw = current.yaw;
      from.pitch = current.pitch;
      this.mix = 0;
    }
    this.framing = next;
    this.mix = Math.min(1, this.mix + dt / FRAMING_SECONDS);
    if (this.mix === 1) {
      current.pos.copy(goal.pos);
      current.yaw = goal.yaw;
      current.pitch = goal.pitch;
      return;
    }
    const k = this.mix * this.mix * (3 - 2 * this.mix);
    const turn = Math.atan2(Math.sin(goal.yaw - from.yaw), Math.cos(goal.yaw - from.yaw));
    current.pos.copy(from.pos).lerp(goal.pos, k);
    current.yaw = from.yaw + turn * k;
    current.pitch = THREE.MathUtils.lerp(from.pitch, goal.pitch, k);
  }

  /** Drawn height of the column the barrel camera would be over. */
  private topAt({ terrain, player, computer }: MatchState, x: number, z: number): number {
    return this.terrainView.topUnderCamera(terrain, x, z, player, computer);
  }

  /** Behind and above the player's gun, along the aim yaw. */
  private aimPose(state: MatchState): void {
    const { player } = state;
    const def = VEHICLES[player.id];
    const back = def.muzzleLen * 1.2 + 4.5;
    const pivot = player.y + def.pivot[1];
    const raise = THREE.MathUtils.clamp(player.pitch / PITCH_MAX, 0, 1);
    const wanted = Math.min(MAX_LOOK_UP, THREE.MathUtils.lerp(MIN_AIM_LOOK, MAX_LOOK_UP, raise));
    const x = player.x - Math.sin(player.yaw) * back;
    const z = player.z - Math.cos(player.yaw) * back;
    const y = Math.max(pivot + back * Math.tan(PIVOT_DROP - wanted), this.topAt(state, x, z) + 1.2);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = player.yaw;
    // Tilts down further if a wall pushed the camera up, so the barrel stays on screen.
    this.goal.pitch = Math.min(wanted, PIVOT_DROP - Math.atan2(y - pivot, back));
  }

  /** Behind and above the player's shot, looking at it. */
  private followPose(state: MatchState): void {
    const back = 9;
    const x = this.focus.x - Math.sin(this.followYaw) * back;
    const z = this.focus.z - Math.cos(this.followYaw) * back;
    const y = Math.max(this.focus.y + 4.5, this.topAt(state, x, z) + 1.5);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = this.followYaw;
    this.goal.pitch = Math.atan2(this.focus.y - y, back);
  }

  /** Behind and above the player's vehicle, facing the computer's; independent of the barrel. */
  private watchPose(state: MatchState): void {
    const { player, computer } = state;
    const back = 10;
    const yaw = Math.atan2(computer.x - player.x, computer.z - player.z);
    const x = player.x - Math.sin(yaw) * back;
    const z = player.z - Math.cos(yaw) * back;
    const y = Math.max(player.y + 6, this.topAt(state, x, z) + 1.5);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = yaw;
    this.goal.pitch = Math.min(rad(-14), rad(13) - Math.atan2(y - player.y - 1, back));
  }
}
