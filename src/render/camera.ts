// The camera of the views in views.ts, and the blends between them. The view from above is orthographic; its blend
// with one that has an eye runs on a perspective camera that starts from an equivalent narrow-angle framing. From
// one eye to another is a change of framing. The barrel view cuts to a close look at a vehicle when a shot strikes
// it or lands beside it, and to a slow-motion scene, or a machine being loaded, for as long as it is staged.
import * as THREE from 'three';
import {
  MAP_D, MAP_W, type MatchState, type ProjectileState, type Side, type SimEvent, type Vec3,
} from '../contract';
import type { ViewMode } from '../contract';
import { VEHICLES } from '../sim/data';
import { otherSide } from '../sim/damage';
import { distanceToHull } from '../sim/hit';
import { OPEN_GROUND } from '../sim/terrain';
import { type Beyond, offMap } from './beyond';
import { terrainTop } from './projectiles';
import type { TerrainView } from './terrain';
import { BARREL_FRAMES, type Frames, type Framing, type Pose, type View, VIEWS } from './views';

const BLEND_SECONDS = 0.5;
/** Blend between the framings of an eye, also those of two views. */
const FRAMING_SECONDS = 0.4;
/** The camera follows a landed shot's impact point this long before moving on. */
const HOLD_SECONDS = 1;
const rad = THREE.MathUtils.degToRad;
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
/** Screen-up in the top view is world -z, so +x (the long axis) points right. */
const TOP_YAW = Math.PI;
/** On an upright screen it is +x: the long axis runs up, away from the player's start. */
const UPRIGHT_YAW = Math.PI / 2;

/** How long the close look at a struck vehicle lasts, and how near a landing must be to earn it. */
export const HIT_CAM_SECONDS = 1.6;
const HIT_NEAR = 3;
/** Angle of the close camera off the line from the shooter to the victim: a three-quarter view. */
const HIT_ANGLE = 0.75;

/**
 * The vehicle to look at closely because of these events: the opponent of whoever fired, in whosever turn that is, when the shot
 * struck it or landed within a few blocks. Fire that ticks, reflected shots and all that is the map's doing do not count.
 */
export function hitVictim(events: SimEvent[], state: MatchState): Side | null {
  const isNear = (side: Side, pos: Vec3) => distanceToHull(state[side], pos) <= HIT_NEAR;
  for (const e of events) {
    if (e.type === 'damage') {
      if (e.by !== 'field' && e.by !== e.side && e.cause !== 'burn') return e.side;
    } else if (e.type === 'impact') {
      if (e.by !== 'field' && isNear(otherSide(e.by), e.pos)) return otherSide(e.by);
    } else if (e.type === 'beam' && e.result === 'terrain') {
      if (isNear(otherSide(e.side), e.to)) return otherSide(e.side);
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
 * aim, follow, watch: as the view has them (`View.eye`).
 * hit: close on a victim. stage: on a slow-motion scene or a machine being loaded.
 */
type Moment = keyof Frames | 'hit' | 'stage';

const pose = (): Pose => ({ pos: new THREE.Vector3(), yaw: 0, pitch: 0 });

export class CameraRig {
  mode: ViewMode = 'top';
  /** True while the player's shot is still in the gun or has just left it: the view does not follow it yet. */
  loading = false;
  /** 0 = from above, 1 = from an eye. */
  blend = 0;
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 500);
  private persp = new THREE.PerspectiveCamera(BARREL_FOV, 1, 0.3, 3000);
  private halfH = MAP_D / 2 + 1;
  private topYaw = TOP_YAW;
  /** What the framings read of the rig (`Stand` in views.ts): only the rig writes it. */
  private stand = {
    /** See reachOf; 1 unless the screen is upright. */
    reach: 1,
    tilt: 0,
    /** Smoothed towards `centre`, and the yaw of the shots that it is the middle of. */
    focus: new THREE.Vector3(),
    followYaw: 0,
    topAt: (state: MatchState, x: number, z: number) => this.topAt(state, x, z),
  };
  private lens = BARREL_FOV;
  private topDistance = 100;
  private target = new THREE.Vector3();
  /** Yaw of the camera as last drawn, and its turn away from topYaw at the end of the eye. */
  private drawnYaw = TOP_YAW;
  private swing = 0;
  /** What the eye shows now, where it is heading, and where the blend started. */
  private current = pose();
  private goal = pose();
  private from = pose();
  private moment: Moment = 'aim';
  /** Those of the last view that had an eye: on the way up from it the eye stays what it was. */
  private frames: Frames = BARREL_FRAMES;
  /** The one of them that is shown; null for a close look or a scene. */
  private framing: Framing | null = null;
  private mix = 1;
  private fresh = true;
  private hold = 0;
  /** Centre of the player's shots. */
  private centre = new THREE.Vector3();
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
    this.stand.reach = reachOf(aspect);
    this.lens = upright ? 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(rad(BARREL_FOV / 2)) * this.stand.reach)) : BARREL_FOV;
    this.stand.tilt = UPRIGHT_TILT * Math.min(1, 2 * Math.max(0, 1 - aspect)); // all of it from 1:2 on
    this.topDistance = this.halfH / Math.tan(THREE.MathUtils.degToRad(TOP_FOV / 2));
  }

  /** What the view that is set is like. */
  get view(): View {
    return VIEWS[this.mode];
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
      this.topAt(state, at.x - Math.sin(yaw) * back * this.stand.reach, at.z - Math.cos(yaw) * back * this.stand.reach)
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

  /** Cuts to a close look at `victim`, once the gun has been seen; once per shot, and only from a view that has them. */
  hit(victim: Side): void {
    if (this.hitUsed || this.staged || !this.view.closeLook) return;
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
   * The camera's eye and what it looks at, for clearing terrain out of the way.
   * False once the picture is the one from above. Call after update().
   */
  sight(state: MatchState, eye: THREE.Vector3, at: THREE.Vector3): boolean {
    // Stays true while the camera leaves the gun, so cut columns do not rise around it.
    if (this.blend === 0) return false;
    eye.copy(this.current.pos);
    if (this.moment === 'hit') {
      const v = state[this.victim];
      at.set(v.x, v.y, v.z);
      return true;
    }
    if (this.moment === 'stage') {
      at.copy(this.stageView.at);
      return true;
    }
    this.frames[this.moment].clear(at, state, this.stand, this.current.yaw);
    return true;
  }

  /** Forget the last match: the next frame starts on its framing without a blend. */
  reset(): void {
    this.fresh = true;
    this.moment = 'aim';
    // A match loaded under the view from above must not leave a scene by the framings of the one before it.
    this.frames = BARREL_FRAMES;
    this.hold = 0;
    this.onStage = null;
    this.newShot();
    this.mix = 1;
    this.drawnYaw = this.topYaw;
    this.swing = 0;
  }

  /** Distance beyond which the view of an eye fades; pushed out of sight from above. */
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
    // Coming from above, that blend does the smoothing.
    if (this.blend === 0) this.fresh = true;
    this.tickHit(state, dt);
    const { eye } = this.view;
    if (eye) this.frames = eye;
    const step = dt / BLEND_SECONDS;
    // The close look outlasts the turn's end by a moment before the view rises.
    this.blend = eye || this.hitting ? Math.min(1, this.blend + step) : Math.max(0, this.blend - step);
    this.frameEye(state, dt);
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

  /** Picks the framing of the eye for this moment and moves the current pose towards it. */
  private frameEye(state: MatchState, dt: number): void {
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
      if (this.hold === 0) this.stand.focus.copy(this.centre);
      this.hold = HOLD_SECONDS;
      this.stand.followYaw = state.player.yaw;
    } else if (!flight || state.projectiles.length === 0) {
      // While only what a tank threw is in the air, the view stays where the shot was last seen.
      this.hold = Math.max(0, this.hold - dt);
    }
    // Smoothed so that a pellet landing does not jerk the view; settles on the impact point.
    this.stand.focus.lerp(this.centre, Math.min(1, dt * 12));

    let next = this.moment;
    if (this.filming) next = 'stage';
    else if (this.hitting) next = 'hit';
    else if (following || this.hold > 0) next = 'follow';
    else if (state.phase !== 'over' || next === 'stage') next = state.turn === 'computer' ? 'watch' : 'aim';

    const framing = next === 'hit' || next === 'stage' ? null : this.frames[next];
    if (framing) framing.place(this.goal, state, this.stand);
    else if (next === 'hit') this.hitPose(state);
    else this.stagePose(state);

    const { current, goal, from } = this;
    // Going to the close look or a scene is a cut; leaving it is blended like the others.
    if (this.fresh || (!framing && this.moment !== next)) {
      this.mix = 1;
      this.fresh = false;
    } else if (framing !== this.framing) {
      from.pos.copy(current.pos);
      from.yaw = current.yaw;
      from.pitch = current.pitch;
      this.mix = 0;
    }
    this.moment = next;
    this.framing = framing;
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

  /** Drawn height of the column the camera would be over. */
  topAt({ terrain, player, computer }: MatchState, x: number, z: number): number {
    if (this.beyond && offMap(x, z)) return this.beyond.top(x, z);
    return this.terrainView.topUnderCamera(terrain, x, z, player, computer);
  }

  /** Close on the struck vehicle, three quarters on from the shooter's side. */
  private hitPose(state: MatchState): void {
    const v = state[this.victim];
    const foe = state[this.victim === 'player' ? 'computer' : 'player'];
    const back = (VEHICLES[v.id].radius * 1.5 + 6) * this.stand.reach;
    const yaw = Math.atan2(v.x - foe.x, v.z - foe.z) + HIT_ANGLE;
    const x = v.x - Math.sin(yaw) * back;
    const z = v.z - Math.cos(yaw) * back;
    const y = Math.max(v.y + 4.5 * this.stand.reach, this.topAt(state, x, z) + 1.5);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = yaw;
    this.goal.pitch = Math.atan2(v.y + 1.4 - y, back);
  }

  /** Where the scene or the machine wants the camera, raised over whatever stands there. */
  private stagePose(state: MatchState): void {
    const { at, yaw } = this.stageView;
    const reach = this.onStage === 'scene' ? this.stand.reach : 1; // a machine being loaded is framed for the screen already
    const back = this.stageView.back * reach;
    const lift = this.stageView.lift * reach;
    const x = at.x - Math.sin(yaw) * back;
    const z = at.z - Math.cos(yaw) * back;
    const y = Math.max(at.y + lift, this.topAt(state, x, z) + 1);
    this.goal.pos.set(x, y, z);
    this.goal.yaw = yaw;
    this.goal.pitch = Math.atan2(at.y - y, back);
  }
}
