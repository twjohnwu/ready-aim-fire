import type { ShellId, Terrain, VehicleId, VehicleState } from '../contract';
import { MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../contract';
import { direction, launchPoint, scale, solvePitch, traceShot } from './ballistics';
import { VEHICLES } from './data';
import { bodyCentre } from './hit';
import { randInt } from './rng';
import type { Rng } from './rng';

const OTHER_SHELLS: readonly ShellId[] = ['lance', 'boulder', 'rooster', 'beam', 'bomb1910', 'molotov'];
const OTHER_VEHICLES: readonly VehicleId[] = [
  'ballista', 'mangonel', 'trebuchet', 'howitzer', 'mortar', 'abrams', 'runner', 'quarryback',
];
const EVADE_BELOW = 0.7;
const EVADE_CHANCE = 0.3;
const MAX_DRIFT_DEG = 20;

/** First entry has the given share; the rest of the list splits what is left evenly. */
function draw<T>(rng: Rng, first: T, share: number, others: readonly T[]): T {
  const roll = rng();
  if (roll < share) return first;
  const index = Math.floor(((roll - share) / (1 - share)) * others.length);
  return others[Math.min(index, others.length - 1)];
}

/** 40% Shell, 10% each other. */
export function drawShell(rng: Rng): ShellId {
  return draw<ShellId>(rng, 'shell', 0.4, OTHER_SHELLS);
}

/** 20% Tiger II, 10% each other. */
export function drawVehicle(rng: Rng): VehicleId {
  return draw<VehicleId>(rng, 'tiger2', 0.2, OTHER_VEHICLES);
}

export interface Aim { yaw: number; pitch: number }

/** Angles that hit the target's body: the flat arc, or the high one when something is in the way. */
export function exactAim(v: VehicleState, target: VehicleState, shell: ShellId, terrain: Terrain): Aim {
  const goal = bodyCentre(target);
  const yaw = Math.atan2(goal.x - v.x, goal.z - v.z);
  const clamped = (pitch: number): Aim => ({ yaw, pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch)) });
  if (shell === 'beam') {
    const rise = goal.y - (v.y + VEHICLES[v.id].pivot[1]);
    return clamped(Math.atan2(rise, Math.hypot(goal.x - v.x, goal.z - v.z)));
  }

  const flat = clamped(solvePitch(v, goal, false));
  // The 1910 shell would burn its fuse in the air on a high arc.
  if (shell === 'bomb1910') return flat;
  const high = clamped(solvePitch(v, goal, true));
  const reaches = (aim: Aim) => {
    const from = launchPoint({ ...v, ...aim }, target, terrain);
    return traceShot(from, scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), terrain, target).hit === 'vehicle';
  };
  return !reaches(flat) && reaches(high) ? high : flat;
}

/** Half of the shots are exact, the other half drift 1 to 20 whole degrees to either side. */
export function computerAim(
  rng: Rng, v: VehicleState, target: VehicleState, shell: ShellId, terrain: Terrain,
): Aim {
  const aim = exactAim(v, target, shell, terrain);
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
