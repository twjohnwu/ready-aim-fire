import type { Obstacle, ShellId, Terrain, Vec3, VehicleId, VehicleState } from '../contract';
import { GRAVITY, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../contract';
import { along, comesNear, direction, gunPivot, launchPoint, scale, solvePitch, traceShot } from './ballistics';
import { VEHICLES } from './data';
import { bodyCentre, sideReach } from './hit';
import { type Lighters, lightersOf } from './contact';
import { PELLET_PITCH_SPREAD, PELLET_YAW_SPREAD, landBomb } from './projectile';
import { randInt } from './rng';
import type { Rng } from './rng';
import { comesDownTo } from './roof';
import { isPastWall, reachOf } from './splash';
import { cellAt, inMap } from './terrain';
import * as trig from './trig';

const OTHER_SHELLS: readonly ShellId[] = ['lance', 'boulder', 'rooster', 'beam', 'bomb1910', 'molotov', 'mjolnir', 'sword'];
const OTHER_VEHICLES: readonly VehicleId[] = [
  'ballista', 'mangonel', 'trebuchet', 'howitzer', 'mortar', 'abrams', 'runner', 'quarryback',
];
const EVADE_BELOW = 0.7;
const EVADE_CHANCE = 0.3;
const MAX_DRIFT_DEG = 20;
const SCAN_STEP = (0.25 * Math.PI) / 180;
const LOOK_STEP = 0.5; // blocks over the ground between two looks along an arc
const LOOK_MARGIN = 0.2; // blocks inside a column: more than a step of a traced shot, so that one of those ends in there too
const LOOK_NEAR = 1; // blocks around the target in which only the trace itself tells

/** First entry has the given share; the rest of the list splits what is left evenly. */
function draw<T>(rng: Rng, first: T, share: number, others: readonly T[]): T {
  const roll = rng();
  if (roll < share) return first;
  const index = Math.floor(((roll - share) / (1 - share)) * others.length);
  return others[Math.min(index, others.length - 1)];
}

/** 40% Shell, 7.5% each other. */
export function drawShell(rng: Rng): ShellId {
  return draw<ShellId>(rng, 'shell', 0.4, OTHER_SHELLS);
}

/** The same draw without the beam, for a turn on which it is cooling: 40% Shell, 60% split evenly among the others. */
export function drawShellButBeam(rng: Rng): ShellId {
  return draw<ShellId>(rng, 'shell', 0.4, OTHER_SHELLS.filter((id) => id !== 'beam'));
}

/** 20% Tiger II, 10% each other. */
export function drawVehicle(rng: Rng): VehicleId {
  return draw<VehicleId>(rng, 'tiger2', 0.2, OTHER_VEHICLES);
}

export interface Aim { yaw: number; pitch: number }

export const arcs = {
  /**
   * Whether the ground is sure to end a shot from here before it is anywhere near the target, by its parabola alone: then nothing has to be traced to tell
   * that it does not hit that. False says nothing.
   */
  endsShort(from: Vec3, vel: Vec3, target: VehicleState, { height }: Terrain): boolean {
    const step = LOOK_STEP / Math.sqrt(vel.x * vel.x + vel.z * vel.z);
    const near = sideReach(target.id) + LOOK_NEAR;
    for (let t = 0; ; t += step) {
      const [x, z] = [from.x + vel.x * t, from.z + vel.z * t];
      if (!inMap(x, z) || (x - target.x) ** 2 + (z - target.z) ** 2 <= near * near) return false;
      const [east, south] = [x - Math.floor(x), z - Math.floor(z)];
      const isInside = Math.min(east, south) >= LOOK_MARGIN && Math.max(east, south) <= 1 - LOOK_MARGIN;
      if (isInside && from.y + vel.y * t - (GRAVITY * t * t) / 2 < height[cellAt(x, z)] - LOOK_MARGIN) return true;
    }
  },
};

/** Whether a shot of this shell, any but the beam, at these angles meets the target before anything else. */
export function reaches(
  v: VehicleState, aim: Aim, target: VehicleState, terrain: Terrain, obstacles: readonly Obstacle[],
  shell: ShellId = 'shell',
): boolean {
  const dir = direction(aim.yaw, aim.pitch);
  const vel = scale(dir, MUZZLE_SPEED);
  const half = VEHICLES[v.id].muzzleLen / 2;
  if (!comesNear(along(gunPivot(v), dir, half), vel, target, half)) return false; // most of a scan of every pitch
  const from = launchPoint({ ...v, ...aim }, target, terrain, obstacles);
  if (arcs.endsShort(from, vel, target, terrain)) return false;
  return traceShot(from, vel, terrain, target, undefined, obstacles, shell === 'sword').hit === 'vehicle';
}

/**
 * Angles that hit the target's body: the flat arc, or the high one when something is in the way.
 * When neither hits, the lowest pitch that hits any part; the flat arc again if there is none.
 */
export function exactAim(
  v: VehicleState, target: VehicleState, shell: ShellId, terrain: Terrain, obstacles: readonly Obstacle[] = [],
): Aim {
  const goal = bodyCentre(target);
  const yaw = Math.atan2(goal.x - v.x, goal.z - v.z);
  const clamped = (pitch: number): Aim => ({ yaw, pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch)) });
  if (shell === 'beam') {
    const rise = goal.y - (v.y + VEHICLES[v.id].pivot[1]);
    return clamped(Math.atan2(rise, Math.hypot(goal.x - v.x, goal.z - v.z)));
  }

  const hits = (aim: Aim) => reaches(v, aim, target, terrain, obstacles, shell);
  const flat = clamped(solvePitch(v, goal, false));
  if (hits(flat)) return flat;
  const high = clamped(solvePitch(v, goal, true));
  if (hits(high)) return high;
  const steps = Math.floor((PITCH_MAX - PITCH_MIN) / SCAN_STEP + 1e-9);
  for (let i = 0; i <= steps; i++) {
    const aim = clamped(PITCH_MIN + i * SCAN_STEP);
    if (hits(aim)) return aim;
  }
  return flat;
}

/**
 * Whether the water may take one of the shells that a Mangonel throws from here at these angles, wherever they scatter to. Not when all of the
 * wall is farther off than the target: only what has missed that gets there.
 */
function mayScatterInto(terrain: Terrain, from: Vec3, { yaw, pitch }: Aim, target: VehicleState): boolean {
  const { fountain: wall } = terrain;
  if (!wall) return false;
  const sidesOf = (middle: number) => [-1, 1].map((side) => direction(middle + side * PELLET_YAW_SPREAD, 0));
  const steepest = pitch + PELLET_PITCH_SPREAD;
  // Raised so far, some of them come down behind it, no farther than on the level and as long again as they rise.
  if (steepest > Math.PI / 2) {
    const [left, right] = sidesOf(yaw + Math.PI);
    const behind = reachOf(wall, from, left, right);
    if (behind && behind[0] <= -MUZZLE_SPEED * trig.cos(steepest) * ((3 * MUZZLE_SPEED) / GRAVITY)) return true;
  }
  const [left, right] = sidesOf(yaw);
  const reach = reachOf(wall, from, left, right);
  if (!reach || trig.hypot(target.x - from.x, target.z - from.z) <= reach[0]) return false;
  const flattest = pitch - PELLET_PITCH_SPREAD;
  // From halfway up on, the one that is thrown the flattest gets the farthest, on level 0 if nothing ends it before: none comes to a wall beyond that.
  if (flattest >= Math.PI / 4) {
    const farthest = MUZZLE_SPEED * trig.cos(flattest) * comesDownTo(from.y, MUZZLE_SPEED * trig.sin(flattest), GRAVITY);
    if (reach[0] > farthest) return false;
  }
  return !isPastWall(wall, from, left, right, [flattest, Math.min(Math.PI / 2, steepest)], MUZZLE_SPEED, GRAVITY);
}

/** Whether the water of a fountain takes a shot of this shell at these angles; of a Mangonel's, any that it may throw. `lighters`: what lights a 1910 shell. */
export function isSwallowed(
  v: VehicleState, aim: Aim, target: VehicleState, terrain: Terrain, obstacles: readonly Obstacle[], shell: ShellId, lighters: Lighters = {},
): boolean {
  if (!terrain.fountain || shell === 'beam') return false;
  const from = launchPoint({ ...v, ...aim }, target, terrain, obstacles);
  if (v.id === 'mangonel' && mayScatterInto(terrain, from, aim, target)) return true;
  const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
  if (shell === 'bomb1910') return landBomb(from, vel, target, terrain, obstacles, undefined, { ...lightersOf(lighters), own: { ...v, ...aim } }).by === 'fountain';
  return traceShot(from, vel, terrain, target, undefined, obstacles, shell === 'sword').hit === 'fountain';
}

/** The high arc to the target, which goes over a fountain. */
export function highArc(v: VehicleState, target: VehicleState): Aim {
  const goal = bodyCentre(target);
  return { yaw: Math.atan2(goal.x - v.x, goal.z - v.z), pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, solvePitch(v, goal, true))) };
}

/** What else it may fire at when a fountain takes its shot. */
export const aimsPast = (
  v: VehicleState, target: VehicleState, shell: ShellId, terrain: Terrain, obstacles: readonly Obstacle[],
): Aim[] => [exactAim(v, target, shell, terrain, obstacles), highArc(v, target)];

/** Half of the shots are exact, the other half drift 1 to 20 whole degrees to either side. */
export function computerAim(
  rng: Rng, v: VehicleState, target: VehicleState, shell: ShellId, terrain: Terrain,
  obstacles: readonly Obstacle[] = [],
): Aim {
  const aim = exactAim(v, target, shell, terrain, obstacles);
  if (rng() < 0.5) return aim;
  const drift = (randInt(rng, 1, MAX_DRIFT_DEG) * Math.PI) / 180;
  return { yaw: aim.yaw + (rng() < 0.5 ? -drift : drift), pitch: aim.pitch };
}

/** Sideways drive direction for a hurt computer when the player fires, or null to stay put. */
export function evadeDirection(
  rng: Rng, v: VehicleState, threat: VehicleState,
): { x: number; z: number } | null {
  if (v.hp >= v.maxHp * EVADE_BELOW || rng() >= EVADE_CHANCE) return null;
  const dx = threat.x - v.x;
  const dz = threat.z - v.z;
  const length = Math.hypot(dx, dz) || 1;
  const side = rng() < 0.5 ? 1 : -1;
  return { x: (-dz / length) * side, z: (dx / length) * side };
}
