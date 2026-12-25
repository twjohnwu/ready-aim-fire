import { GRAVITY, MUZZLE_SPEED } from '../contract';
import type { Terrain, Vec3, VehicleState } from '../contract';
import { VEHICLES } from './data';
import { hitPart } from './hit';
import { isSolid } from './terrain';
import * as trig from './trig';

export const MAX_STEP = 0.15; // blocks between collision checks
export const BEAM_RANGE = 50;

export function direction(yaw: number, pitch: number): Vec3 {
  return {
    x: trig.sin(yaw) * trig.cos(pitch),
    y: trig.sin(pitch),
    z: trig.cos(yaw) * trig.cos(pitch),
  };
}

export function along(from: Vec3, dir: Vec3, distance: number): Vec3 {
  return { x: from.x + dir.x * distance, y: from.y + dir.y * distance, z: from.z + dir.z * distance };
}

export function scale(v: Vec3, factor: number): Vec3 {
  return { x: v.x * factor, y: v.y * factor, z: v.z * factor };
}

/**
 * Where a shot leaves the gun: the muzzle, or the last free point before it when
 * the barrel pokes into a wall or into the target.
 */
export function launchPoint(v: VehicleState, target: VehicleState, terrain: Terrain): Vec3 {
  const def = VEHICLES[v.id];
  const dir = direction(v.yaw, v.pitch);
  const pivot = { x: v.x, y: v.y + def.pivot[1], z: v.z };
  let free = 0;
  while (free < def.muzzleLen) {
    const next = Math.min(def.muzzleLen, free + MAX_STEP);
    const p = along(pivot, dir, next);
    if (isSolid(terrain, p.x, p.y, p.z) || hitPart(target, p)) break;
    free = next;
  }
  return along(pivot, dir, free);
}

/** Exact parabola, usable for any step length. */
export function flightAt(from: Vec3, vel: Vec3, t: number): Vec3 {
  return { x: from.x + vel.x * t, y: from.y + vel.y * t - (GRAVITY * t * t) / 2, z: from.z + vel.z * t };
}

export interface TraceResult {
  time: number;
  pos: Vec3;
  hit: 'vehicle' | 'terrain' | 'none';
}

function touching(p: Vec3, terrain: Terrain, target: VehicleState): 'vehicle' | 'terrain' | 'none' {
  if (hitPart(target, p)) return 'vehicle';
  return isSolid(terrain, p.x, p.y, p.z) ? 'terrain' : 'none';
}

/** Follows a ballistic shot until it touches something, falls off the map or runs out of time. */
export function traceShot(
  from: Vec3, vel: Vec3, terrain: Terrain, target: VehicleState, maxTime = 30,
): TraceResult {
  let time = 0;
  let pos = from;
  while (time < maxTime) {
    const speed = trig.hypot(vel.x, vel.y - GRAVITY * time, vel.z);
    time = Math.min(maxTime, time + MAX_STEP / Math.max(1, speed + 1));
    pos = flightAt(from, vel, time);
    const hit = touching(pos, terrain, target);
    if (hit !== 'none') return { time, pos, hit };
    if (pos.y < 0) break;
  }
  return { time, pos, hit: 'none' };
}

export function traceBeam(from: Vec3, dir: Vec3, terrain: Terrain, target: VehicleState): TraceResult {
  let distance = 0;
  let pos = from;
  while (distance < BEAM_RANGE) {
    distance = Math.min(BEAM_RANGE, distance + MAX_STEP);
    pos = along(from, dir, distance);
    const hit = touching(pos, terrain, target);
    if (hit !== 'none') return { time: 0, pos, hit };
    if (pos.y < 0) break;
  }
  return { time: 0, pos, hit: 'none' };
}

/** Pitch that sends a shot from the vehicle's gun through the target point; 45 degrees when out of range. */
export function solvePitch(v: VehicleState, target: Vec3, high: boolean): number {
  const def = VEHICLES[v.id];
  const reach = trig.hypot(target.x - v.x, target.z - v.z);
  const drop = target.y - (v.y + def.pivot[1]);
  const v2 = MUZZLE_SPEED * MUZZLE_SPEED;
  // Close up, a small turn of the flat barrel swings the line to the target by more than itself;
  // the shorter step keeps the repetition from overshooting back and forth.
  const step = high ? 1 : Math.max(0.1, 1 - def.muzzleLen / reach);
  let pitch = high ? 1.2 : 0.2;
  // The muzzle moves with the pitch, so solve for a fixed muzzle and repeat.
  for (let i = 0; i < 12; i++) {
    const d = Math.max(0.1, reach - def.muzzleLen * trig.cos(pitch));
    const h = drop - def.muzzleLen * trig.sin(pitch);
    const root = v2 * v2 - GRAVITY * (GRAVITY * d * d + 2 * h * v2);
    if (root < 0) return Math.PI / 4;
    pitch += (trig.atan((v2 + (high ? 1 : -1) * Math.sqrt(root)) / (GRAVITY * d)) - pitch) * step;
  }
  return pitch;
}
