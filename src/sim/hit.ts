import type { PartBox, Vec3, VehicleId, VehicleState } from '../contract';
import { VEHICLES } from './data';
import * as trig from './trig';

export type HitRole = Exclude<PartBox['role'], 'deco'>;

export interface PartHit {
  role: HitRole;
  wheel?: number;
}

export const REACH = 6; // no part is farther than this from the vehicle's origin
const VEHICLE_HEIGHT = 2;
const ROUNDING = 1e-6; // blocks, more than turning a point about the vehicle can shift it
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
  const rise = dy - def.pivot[1];
  // Most steps of a shot end here, away from all of it.
  const reach = sideReach(v.id) + ROUNDING;
  if (margin === 0 && dx * dx + rise * rise + dz * dz > reach * reach) return null;
  const spin = (yaw: number): [number, number, number] => {
    const [sin, cos] = [trig.sin(yaw), trig.cos(yaw)];
    return [dx * cos - dz * sin, dy, dx * sin + dz * cos];
  };
  const hull = spin(v.heading);
  const turret = spin(v.yaw);
  const sin = trig.sin(v.pitch);
  const cos = trig.cos(v.pitch);
  const barrel: [number, number, number] = [
    turret[0], def.pivot[1] + rise * cos - turret[2] * sin, rise * sin + turret[2] * cos,
  ];
  const local = { hull, turret, barrel };

  let best: PartHit | null = null;
  for (const part of def.parts) {
    if (part.role === 'deco') continue;
    const [x, y, z] = local[part.attach];
    const { center, size } = part;
    const isIn = Math.abs(x - center[0]) <= size[0] / 2 + margin && Math.abs(y - center[1]) <= size[1] / 2 + margin
      && Math.abs(z - center[2]) <= size[2] / 2 + margin;
    if (!isIn) continue;
    if (!best || PRIORITY[part.role] < PRIORITY[best.role]) best = { role: part.role, wheel: part.wheel };
  }
  return best;
}

/** The answers of sideReach() without a margin, which every step of a shot asks for. */
const reaches = new Map<VehicleId, number>();

/**
 * No part reaches farther than this from the pivot of the gun, nor sideways from the vehicle's origin, wherever it and its gun
 * point; nor does what hitPart() finds within `margin` of one, which it adds on the axes of the part.
 */
export function sideReach(id: VehicleId, margin = 0): number {
  const known = margin === 0 ? reaches.get(id) : undefined;
  if (known !== undefined) return known;
  const { parts, pivot } = VEHICLES[id];
  // Kept for every match to come, so not by the engine's own digits.
  const reach = trig.exactly(() => Math.max(...parts.filter(({ role }) => role !== 'deco').map(({ center: [x, y, z], size: [w, h, d] }) => (
    trig.hypot(Math.abs(x) + w / 2 + margin, Math.abs(y - pivot[1]) + h / 2 + margin, Math.abs(z) + d / 2 + margin)
  ))));
  if (margin === 0) reaches.set(id, reach);
  return reach;
}

/** Distance from a point to the vehicle's hull, taken as an upright cylinder of its driving radius. */
export function distanceToHull(v: VehicleState, p: Vec3): number {
  const flat = Math.max(0, trig.hypot(p.x - v.x, p.z - v.z) - VEHICLES[v.id].radius);
  const vertical = Math.max(v.y - p.y, 0, p.y - v.y - VEHICLE_HEIGHT);
  return trig.hypot(flat, vertical);
}

/** The middle of that cylinder. */
export const middleOfHull = ({ x, y, z }: VehicleState): Vec3 => ({ x, y: y + VEHICLE_HEIGHT / 2, z });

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
