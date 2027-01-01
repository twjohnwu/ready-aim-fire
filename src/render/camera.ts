// The two views and the blend between them. The top view is orthographic; the blend
// runs on a perspective camera that starts from an equivalent narrow-angle framing.
// The barrel view cuts to a close look at a vehicle when a shot strikes it or lands beside it, and
// to a slow-motion scene, or a machine being loaded, for as long as it is staged.
import * as THREE from 'three';
import {
  MAP_D, MAP_W, PITCH_MAX, type DamageCause, type MatchState, type ProjectileState, type Side, type SimEvent, type Vec3,
} from '../contract';
import type { ViewMode } from '../contract';
import { VEHICLES } from '../sim/data';
import { distanceToHull } from '../sim/hit';
import { OPEN_GROUND } from '../sim/terrain';
import { type Beyond, offMap } from './beyond';
import { terrainTop } from './projectiles';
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
const GROUND = OPEN_GROUND;
/**
 * On an upright screen the barrel view needs this much more than its angle and distances: half of it
 * comes from a wider lens, half from standing further back. As much is then seen across as on a square one.
 */
const reachOf = (aspect: number) => 1 / Math.sqrt(Math.min(1, aspect));
/** The aim camera of an upright screen looks down by this more, so that the gun is above the controls. */
const UPRIGHT_TILT = rad(6);
/** Half of what an upright top view shows of the long axis, at least: the starts are clear of bars and controls. */
const UPRIGHT_HALF = 45;
/** How far past the player's vehicle the view is kept clear in the aim and watch framings. */
const CLEAR_AHEAD = 5;
/** Screen-up in the top view is world -z, so +x (the long axis) points right. */
const TOP_YAW = Math.PI;
/** On an upright screen it is +x: the long axis runs up, away from the player's start. */
const UPRIGHT_YAW = Math.PI / 2;

/** How long the close look at a struck vehicle lasts, and how near a landing must be to earn it. */
export const HIT_CAM_SECONDS = 1.6;
const HIT_NEAR = 3;
/** Angle of the close camera off the line from the shooter to the victim: a three-quarter view. */
const HIT_ANGLE = 0.75;

const NOT_OF_SHOT: ReadonlySet<DamageCause> = new Set(['burn', 'reflect', 'salvo', 'train', 'tram', 'scooters', 'bridge']);

/**
 * The vehicle to look at closely because of these events: the opponent of the turn owner, when the
 * shot struck it or landed within a few blocks. Fire that ticks, reflected shots, and the shells, trains and bridge of the map do not count.
 */
export function hitVictim(events: SimEvent[], state: MatchState): Side | null {
  const victim: Side = state.turn === 'player' ? 'computer' : 'player';
  const v = state[victim];
  for (const e of events) {
    if (e.type === 'damage') {
      if (e.side === victim && !NOT_OF_SHOT.has(e.cause)) return victim;
    } else if (e.type === 'impact') {
      if (e.barrage === undefined && distanceToHull(v, e.pos) <= HIT_NEAR) return victim;
    } else if (e.type === 'beam' && e.result === 'terrain') {
      if (distanceToHull(v, e.to) <= HIT_NEAR) return victim;
    }
  }
  return null;
}

/** Points between the camera and what it looks at that are tested for terrain in the way. */
const SIGHT_SAMPLES = 10;

/** What has to be in the picture while a machine is loaded: a ball around it, and the preferred view. */
export interface GunShot {
  at: THREE.Vector3;
  radius: number;
  /** Yaw of the fire, and how far the view is turned off it; the sign says which side comes first. */
  yaw: number;
  turn: number;
}
/** How high above the machine the camera stands (radians): the next one when both sides are blocked. */
const GUN_VIEW_RAISE = [0.3, 0.6, 0.9];
/** Room around the ball, so that nothing touches the edge of the screen. */
const GUN_VIEW_ROOM = 1.05;

/** A camera for a slow-motion scene: `back` blocks behind `at` along `yaw`, and `lift` above it. */
export interface StageView { at: THREE.Vector3; yaw: number; back: number; lift: number }

/**
 * aim: behind the player's gun. follow: behind the player's shot. watch: facing the computer.
 * hit: close on a victim. stage: on a slow-motion scene or a machine being loaded.
 */
type Framing = 'aim' | 'follow' | 'watch' | 'hit' | 'stage';

interface Pose { pos: THREE.Vector3; yaw: number; pitch: number }

const pose = (): Pose => ({ pos: new THREE.Vector3(), yaw: 0, pitch: 0 });

export class CameraRig {
  mode: ViewMode = 'top';
  /** True while the player's shot is still in the gun or has just left it: the view does not follow it yet. */
  loading = false;
  /** 0 = top, 1 = barrel. */
  blend = 0;
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 500);
  private persp = new THREE.PerspectiveCamera(BARREL_FOV, 1, 0.3, 3000);
  private halfH = MAP_D / 2 + 1;
  private topYaw = TOP_YAW;
  /** See reachOf; 1 unless the screen is upright. */
  private reach = 1;
  private tilt = 0;
  private lens = BARREL_FOV;
  private topDistance = 100;
  private target = new THREE.Vector3();
  /** Yaw of the camera as last drawn, and its turn away from topYaw at the barrel end. */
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
  /** Seconds left of the close look, whom it is at, and whether this shot has had one. */
  private hitLeft = 0;
  private victim: Side = 'computer';
  private hitUsed = false;
  /** What is being filmed, and whether that is a slow-motion scene or a machine being loaded. */
  private stageView: StageView = { at: new THREE.Vector3(), yaw: 0, back: 0, lift: 0 };
  private onStage: 'scene' | 'gun' | null = null;
  /** Where the player stood when the own move phase began under the close look. */
  private stood: { x: number; z: number } = { x: 0, z: 0 };
  private standing = false;

  /** `shown` is where a shot is seen: off the map it lies where it came down, though the rules fly it on. */
  constructor(
    private terrainView: TerrainView, private beyond: Beyond | null = null,
    private shown: (p: ProjectileState) => Vec3 = (p) => p.pos,
  ) {
    this.resize(16 / 9);
  }

  resize(aspect: number): void {
    const upright = aspect < 1;
    const needLong = MAP_W / 2 + 1;
    const needShort = MAP_D / 2 + 1;
    this.halfH = upright ? Math.max(UPRIGHT_HALF, needShort / aspect) : Math.max(needShort, needLong / aspect);
    this.topYaw = upright ? UPRIGHT_YAW : TOP_YAW;
    this.ortho.position.set(MAP_W / 2, 100, MAP_D / 2);
    this.ortho.up.set(upright ? 1 : 0, 0, upright ? 0 : -1);
    this.ortho.lookAt(MAP_W / 2, 0, MAP_D / 2);
    const halfW = this.halfH * aspect;
    this.ortho.left = -halfW;
    this.ortho.right = halfW;
    this.ortho.top = this.halfH;
    this.ortho.bottom = -this.halfH;
    this.ortho.updateProjectionMatrix();
    this.persp.aspect = aspect;
    this.reach = reachOf(aspect);
    this.lens = upright ? 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(rad(BARREL_FOV / 2)) * this.reach)) : BARREL_FOV;
    this.tilt = UPRIGHT_TILT * Math.min(1, 2 * Math.max(0, 1 - aspect)); // all of it from 1:2 on
    this.topDistance = this.halfH / Math.tan(THREE.MathUtils.degToRad(TOP_FOV / 2));
  }

  /** Yaw of the picture on screen, also part-way through a blend. */
  yaw(): number {
    return this.drawnYaw;
  }

  /** True while the close look at a struck vehicle is on. */
  get hitting(): boolean {
    return this.hitLeft > 0;
  }

  /** True while a slow-motion scene is filmed. */
  get staged(): boolean {
    return this.onStage === 'scene';
  }

  /** True while a scene is filmed or a machine that is loaded: aiming marks have no place there. */
  get filming(): boolean {
    return this.onStage !== null;
  }

  /**
   * Cuts to a slow-motion scene, from whichever of its two sides is less built up. A climb from the
   * top view is skipped: in slow motion it would outlast the start of the scene.
   */
  stage(views: readonly [StageView, StageView], state: MatchState): void {
    const obstacle = ({ at, yaw, back }: StageView) => (
      this.topAt(state, at.x - Math.sin(yaw) * back * this.reach, at.z - Math.cos(yaw) * back * this.reach)
    );
    this.cutTo('scene', obstacle(views[0]) <= obstacle(views[1]) ? views[0] : views[1]);
  }

  /** Cuts to a machine being loaded: from the side with nothing in between, or else from higher up. */
  stageGun(shot: GunShot, state: MatchState): void {
    const half = Math.tan(rad(this.lens / 2)) * Math.min(1, this.persp.aspect);
    const distance = (shot.radius * GUN_VIEW_ROOM) / Math.sin(Math.atan(half));
    let best: StageView | null = null;
    let least = Infinity;
    for (const raise of GUN_VIEW_RAISE) {
      for (const turn of [shot.turn, -shot.turn]) {
        const view = {
          at: shot.at, yaw: shot.yaw + turn, back: distance * Math.cos(raise), lift: distance * Math.sin(raise),
        };
        const blocked = this.blocked(view, shot, state);
        if (blocked >= least) continue;
        best = view;
        least = blocked;
      }
    }
    if (best) this.cutTo('gun', best);
  }

  /** How many points between the camera and the middle, ends and top of the machine are inside terrain. */
  private blocked({ at, yaw, back, lift }: StageView, { radius }: GunShot, { terrain }: MatchState): number {
    const x = at.x - Math.sin(yaw) * back;
    const z = at.z - Math.cos(yaw) * back;
    let n = 0;
    for (const [across, up] of [[0, 0], [-0.7, 0], [0.7, 0], [0, 0.7]]) {
      const tx = at.x + Math.cos(yaw) * across * radius;
      const tz = at.z - Math.sin(yaw) * across * radius;
      const ty = at.y + up * radius;
      for (let i = 0; i < SIGHT_SAMPLES; i++) {
        const k = i / SIGHT_SAMPLES;
        const y = at.y + lift + (ty - at.y - lift) * k;
        if (terrainTop(terrain, x + (tx - x) * k, z + (tz - z) * k) >= y) n++;
      }
    }
    return n;
  }

  private cutTo(what: 'scene' | 'gun', view: StageView): void {
    this.stageView = view;
    this.onStage = what;
    this.hitLeft = this.hold = 0;
    this.blend = 1;
  }

  unstage(): void {
    this.onStage = null;
  }

  /** A shot was fired: any close look ends, and this shot may earn one. */
  newShot(): void {
    this.hitLeft = 0;
    this.hitUsed = false;
  }

  /** Cuts to a close look at `victim`, once the gun has been seen; once per shot, and only from the barrel view. */
  hit(victim: Side): void {
    if (this.hitUsed || this.staged || this.mode !== 'barrel') return;
    this.hitUsed = true;
    this.victim = victim;
    this.hitLeft = HIT_CAM_SECONDS;
    this.standing = false;
  }

  /** Keeps the close look at `side` for `seconds` more; false if the picture is not on it. */
  dwell(side: Side, seconds: number): boolean {
    if (!this.hitting || this.victim !== side || this.filming) return false;
    this.hitLeft = Math.max(this.hitLeft, seconds);
    return true;
  }

  /** Runs the close look down. It gives way at once to the player's aiming, and to driving. */
  private tickHit(state: MatchState, dt: number): void {
    if (this.hitLeft === 0 || this.filming) return;
    this.hitLeft = Math.max(0, this.hitLeft - dt);
    if (this.takenOver(state)) this.hitLeft = 0;
  }

  private takenOver({ turn, phase, player }: MatchState): boolean {
    if (turn !== 'player') return false;
    if (phase === 'aim') return true;
    if (phase !== 'move') return false;
    if (this.standing) return player.x !== this.stood.x || player.z !== this.stood.z;
    this.standing = true;
    this.stood.x = player.x;
    this.stood.z = player.z;
    return false;
  }

  /**
   * The barrel camera's eye and what it looks at, for clearing terrain out of the way.
   * False once the picture is the top view. Call after update().
   */
  sight({ player, computer }: MatchState, eye: THREE.Vector3, at: THREE.Vector3): boolean {
    // Stays true while the camera leaves the gun, so cut columns do not rise around it.
    if (this.blend === 0) return false;
    eye.copy(this.current.pos);
    if (this.framing === 'hit') {
      const v = this.victim === 'player' ? player : computer;
      at.set(v.x, v.y, v.z);
      return true;
    }
    if (this.framing === 'stage') {
      at.copy(this.stageView.at);
      return true;
    }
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
    this.onStage = null;
    this.newShot();
    this.mix = 1;
    this.drawnYaw = this.topYaw;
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
    this.tickHit(state, dt);
    const step = dt / BLEND_SECONDS;
    // The close look outlasts the turn's end by a moment before the view rises.
    this.blend = this.mode === 'barrel' || this.hitting ? Math.min(1, this.blend + step) : Math.max(0, this.blend - step);
    this.frameBarrel(state, dt);
    const sx = Math.sin(this.time * 61) * shake;
    const sz = Math.cos(this.time * 47) * shake;

    if (this.blend === 0) {
      this.drawnYaw = this.topYaw;
      this.swing = 0; // the next blend takes the short way round
      this.ortho.position.set(MAP_W / 2 + sx, 100, MAP_D / 2 + sz);
      return this.ortho;
    }

    const { pos, yaw, pitch } = this.current;
    // Yaw and pitch are blended separately: the picture never rolls, so it always has one
    // yaw that the stick can follow. Mid-blend the turn keeps going the same way round.
    const short = Math.atan2(Math.sin(yaw - this.topYaw), Math.cos(yaw - this.topYaw));
    const turns = this.blend < 1 ? Math.round((this.swing - short) / (Math.PI * 2)) : 0;
    this.swing = short + turns * Math.PI * 2;

    const t = this.ease();
    this.target.set(MAP_W / 2, GROUND + this.topDistance, MAP_D / 2); // top-view eye
    this.persp.position.copy(this.target).lerp(pos, t);
    this.persp.position.x += sx;
    this.persp.position.y += sz * 0.5;
    this.drawnYaw = this.topYaw + this.swing * t;
    // A camera looks along its local -z, hence the half turn.
    this.persp.rotation.set(THREE.MathUtils.lerp(-Math.PI / 2, pitch, t), this.drawnYaw + Math.PI, 0, 'YXZ');
    this.persp.fov = THREE.MathUtils.lerp(TOP_FOV, this.lens, t);
    this.persp.updateProjectionMatrix();
    return this.persp;
  }

  /** Picks the barrel view framing for this moment and moves the current pose towards it. */
  private frameBarrel(state: MatchState, dt: number): void {
    const flight = state.turn === 'player' && state.phase === 'flight' && !this.loading;
    const shots = state.projectiles.filter((p) => p.fuel === undefined); // those of a fuel tank are nobody's shot
    const following = flight && shots.length > 0;
    if (following) {
      this.centre.set(0, 0, 0);
      for (const p of shots) {
        const pos = this.shown(p);
        this.centre.x += pos.x / shots.length;
        this.centre.y += Math.max(0, pos.y) / shots.length;
        this.centre.z += pos.z / shots.length;
      }
      if (this.hold === 0) this.focus.copy(this.centre);
      this.hold = HOLD_SECONDS;
      this.followYaw = state.player.yaw;
    } else if (!flight || state.projectiles.length === 0) {
      // While only what a tank threw is in the air, the view stays where the shot was last seen.
      this.hold = Math.max(0, this.hold - dt);
    }
    // Smoothed so that a pellet landing does not jerk the view; settles on the impact point.
    this.focus.lerp(this.centre, Math.min(1, dt * 12));

    let next: Framing = this.framing;
    if (this.filming) next = 'stage';
    else if (this.hitting) next = 'hit';
    else if (following || this.hold > 0) next = 'follow';
    else if (state.phase !== 'over' || next === 'stage') next = state.turn === 'computer' ? 'watch' : 'aim';

    if (next === 'aim') this.aimPose(state);
    else if (next === 'follow') this.followPose(state);
    else if (next === 'watch') this.watchPose(state);
    else if (next === 'hit') this.hitPose(state);
    else this.stagePose(state);

    const { current, goal, from } = this;
    // Going to the close look or a scene is a cut; leaving it is blended like the others.
    if (this.fresh || ((next === 'hit' || next === 'stage') && this.framing !== next)) {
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
    if (this.beyond && offMap(x, z)) return this.beyond.top(x, z);
    return this.terrainView.topUnderCamera(terrain, x, z, player, computer);
  }

  /** Behind and above the player's gun, along the aim yaw. */
  private aimPose(state: MatchState): void {
    const { player } = state;
    const def = VEHICLES[player.id];
    const back = (def.muzzleLen * 1.2 + 4.5) * this.reach;
    const pivot = player.y + def.pivot[1];
    const raise = THREE.MathUtils.clamp(player.pitch / PITCH_MAX, 0, 1);
    const wanted = Math.min(MAX_LOOK_UP, THREE.MathUtils.lerp(MIN_AIM_LOOK, MAX_LOOK_UP, raise));
    const x = player.x - Math.sin(player.yaw) * back;
    const z = player.z - Math.cos(player.yaw) * back;
    const y = Math.max(pivot + back * Math.tan(PIVOT_DROP - wanted), this.topAt(state, x, z) + 1.2);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = player.yaw;
    // Tilts down further if a wall pushed the camera up, so the barrel stays on screen.
    this.goal.pitch = Math.min(wanted, PIVOT_DROP - Math.atan2(y - pivot, back)) - this.tilt;
  }

  /** Behind and above the player's shot, looking at it. */
  private followPose(state: MatchState): void {
    const back = 9 * this.reach;
    const x = this.focus.x - Math.sin(this.followYaw) * back;
    const z = this.focus.z - Math.cos(this.followYaw) * back;
    const y = Math.max(this.focus.y + 4.5 * this.reach, this.topAt(state, x, z) + 1.5);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = this.followYaw;
    this.goal.pitch = Math.atan2(this.focus.y - y, back);
  }

  /** Close on the struck vehicle, three quarters on from the shooter's side. */
  private hitPose(state: MatchState): void {
    const v = state[this.victim];
    const foe = state[this.victim === 'player' ? 'computer' : 'player'];
    const back = (VEHICLES[v.id].radius * 1.5 + 6) * this.reach;
    const yaw = Math.atan2(v.x - foe.x, v.z - foe.z) + HIT_ANGLE;
    const x = v.x - Math.sin(yaw) * back;
    const z = v.z - Math.cos(yaw) * back;
    const y = Math.max(v.y + 4.5 * this.reach, this.topAt(state, x, z) + 1.5);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = yaw;
    this.goal.pitch = Math.atan2(v.y + 1.4 - y, back);
  }

  /** Where the scene or the machine wants the camera, raised over whatever stands there. */
  private stagePose(state: MatchState): void {
    const { at, yaw } = this.stageView;
    const reach = this.onStage === 'scene' ? this.reach : 1; // a machine being loaded is framed for the screen already
    const back = this.stageView.back * reach;
    const lift = this.stageView.lift * reach;
    const x = at.x - Math.sin(yaw) * back;
    const z = at.z - Math.cos(yaw) * back;
    const y = Math.max(at.y + lift, this.topAt(state, x, z) + 1);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = yaw;
    this.goal.pitch = Math.atan2(at.y - y, back);
  }

  /** Behind and above the player's vehicle, facing the computer's; independent of the barrel. */
  private watchPose(state: MatchState): void {
    const { player, computer } = state;
    const back = 10 * this.reach;
    const yaw = Math.atan2(computer.x - player.x, computer.z - player.z);
    const x = player.x - Math.sin(yaw) * back;
    const z = player.z - Math.cos(yaw) * back;
    const y = Math.max(player.y + 6 * this.reach, this.topAt(state, x, z) + 1.5);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = yaw;
    this.goal.pitch = Math.min(rad(-14), rad(13) - Math.atan2(y - player.y - 1, back));
  }
}
