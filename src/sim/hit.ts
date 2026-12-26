import type { PartBox, Vec3, VehicleId, VehicleState } from '../contract';
import { VEHICLES } from './data';
import * as trig from './trig';

export type HitRole = Exclude<PartBox['role'], 'deco'>;

export interface PartHit {
  role: HitRole;
  wheel?: number;
}

const REACH = 6; // no part is farther than this from the vehicle's origin
const VEHICLE_HEIGHT = 2;
// Where boxes overlap, the part with the most specific rule wins.
const PRIORITY: Record<HitRole, number> = { barrel: 0, wheel: 1, turret: 2, body: 3 };

/** The vehicle part containing the world point, or coming within `margin` of it on every axis, or null. */
export function hitPart(v: VehicleState, p: Vec3, margin = 0): PartHit | null {
  const dx = p.x - v.x;
  const dy = p.y - v.y;
  const dz = p.z - v.z;
  if (!Number.isFinite(dx + dy + dz)) return null; // every comparison below is false for NaN
  if (Math.abs(dx) > REACH || Math.abs(dy) > REACH || Math.abs(dz) > REACH) return null;

  const def = VEHICLES[v.id];
  const spin = (yaw: number): [number, number, number] => [
    dx * trig.cos(yaw) - dz * trig.sin(yaw), dy, dx * trig.sin(yaw) + dz * trig.cos(yaw),
  ];
  const hull = spin(v.heading);
  const turret = spin(v.yaw);
  const rise = dy - def.pivot[1];
  const sin = trig.sin(v.pitch);
  const cos = trig.cos(v.pitch);
  const barrel: [number, number, number] = [
    turret[0], def.pivot[1] + rise * cos - turret[2] * sin, rise * sin + turret[2] * cos,
  ];
  const local = { hull, turret, barrel };

  let best: PartHit | null = null;
  for (const part of def.parts) {
    if (part.role === 'deco') continue;
    const at = local[part.attach];
    if (!at.every((value, axis) => Math.abs(value - part.center[axis]) <= part.size[axis] / 2 + margin)) continue;
    if (!best || PRIORITY[part.role] < PRIORITY[best.role]) best = { role: part.role, wheel: part.wheel };
  }
  return best;
}

/** No part reaches farther than this sideways from the vehicle's origin, wherever it and its gun point. */
export function sideReach(id: VehicleId): number {
  const { parts, pivot } = VEHICLES[id];
  return Math.max(...parts.filter(({ role }) => role !== 'deco').map(({ center: [x, y, z], size: [w, h, d] }) => (
    trig.hypot(Math.abs(x) + w / 2, Math.abs(y - pivot[1]) + h / 2, Math.abs(z) + d / 2)
  )));
}

/** Distance from a point to the vehicle's hull, taken as an upright cylinder of its driving radius. */
export function distanceToHull(v: VehicleState, p: Vec3): number {
  const flat = Math.max(0, trig.hypot(p.x - v.x, p.z - v.z) - VEHICLES[v.id].radius);
  const vertical = Math.max(v.y - p.y, 0, p.y - v.y - VEHICLE_HEIGHT);
  return trig.hypot(flat, vertical);
}

/** World position of the centre of a part. */
export function partCentre(v: VehicleState, part: PartBox): Vec3 {
  let [x, y, z] = part.center;
  if (part.attach === 'barrel') {
    const rise = y - VEHICLES[v.id].pivot[1];
    y += rise * (trig.cos(v.pitch) - 1) + z * trig.sin(v.pitch);
    z = z * trig.cos(v.pitch) - rise * trig.sin(v.pitch);
  }
  const yaw = part.attach === 'hull' ? v.heading : v.yaw;
  return {
    x: v.x + x * trig.cos(yaw) + z * trig.sin(yaw), y: v.y + y, z: v.z - x * trig.sin(yaw) + z * trig.cos(yaw),
  };
}

/** Centre of the largest body box: what the computer aims at. */
export function bodyCentre(v: VehicleState): Vec3 {
  const volume = (part: PartBox) => part.size[0] * part.size[1] * part.size[2];
  const [body] = VEHICLES[v.id].parts
    .filter((part) => part.role === 'body')
    .sort((a, b) => volume(b) - volume(a));
  return { x: v.x, y: v.y + body.center[1], z: v.z };
}
