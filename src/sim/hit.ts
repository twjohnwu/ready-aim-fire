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

type Frames = Record<PartBox['attach'], [x: number, y: number, z: number]>;

/** A place so far from the vehicle's origin, as each of the three groups of its parts has it. */
function inFrames(v: VehicleState, dx: number, dy: number, dz: number): Frames {
  const [, pivot] = VEHICLES[v.id].pivot;
  const rise = dy - pivot;
  const spin = (yaw: number): [number, number, number] => {
    const [sin, cos] = [trig.sin(yaw), trig.cos(yaw)];
    return [dx * cos - dz * sin, dy, dx * sin + dz * cos];
  };
  const hull = spin(v.heading);
  const turret = spin(v.yaw);
  const sin = trig.sin(v.pitch);
  const cos = trig.cos(v.pitch);
  return { hull, turret, barrel: [turret[0], pivot + rise * cos - turret[2] * sin, rise * sin + turret[2] * cos] };
}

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
  const reach = sideReach(v.id) + 2 * margin + ROUNDING; // a corner of a part is that much farther out at most
  if (dx * dx + rise * rise + dz * dz > reach * reach) return null;
  const local = inFrames(v, dx, dy, dz);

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

/**
 * The share of a straight way at which something first comes into a part of the vehicle from outside of all of them; null when it does not. One that
 * is in there from the beginning and does not get out is in its way at once, but for one that `leaves` it. As a `hull`, that counts only once it has come out
 * of all the parts that it began in, and of those that it came into from there. By its `parts`, as a shell leaves its own vehicle, just those in which it
 * begins are not in its way, each until it is out of that: every other one is, also where the two overlap.
 */
export function hullEntry(v: VehicleState, from: Vec3, to: Vec3, leaves?: 'hull' | 'parts'): number | null {
  const { parts, pivot } = VEHICLES[v.id];
  const [dx, dy, dz] = [to.x - from.x, to.y - from.y, to.z - from.z];
  const [ox, oy, oz] = [v.x - from.x, v.y + pivot[1] - from.y, v.z - from.z];
  // Most steps of a shot end here, away from all of it: by how near the way comes to the pivot of the gun.
  const long = dx * dx + dy * dy + dz * dz;
  const nearest = long > 0 ? Math.min(1, Math.max(0, (ox * dx + oy * dy + oz * dz) / long)) : 0;
  const [px, py, pz] = [ox - dx * nearest, oy - dy * nearest, oz - dz * nearest];
  const reach = sideReach(v.id) + ROUNDING;
  if (!(px * px + py * py + pz * pz <= reach * reach)) return null;

  const [starts, ends] = [inFrames(v, -ox, from.y - v.y, -oz), inFrames(v, to.x - v.x, to.y - v.y, to.z - v.z)];
  const within: [enters: number, leaves: number][] = [];
  for (const { role, attach, center, size } of parts) {
    if (role === 'deco') continue;
    let [enters, exits] = [0, 1];
    for (let axis = 0; axis < 3; axis++) {
      const [at, half] = [starts[attach][axis] - center[axis], size[axis] / 2];
      const way = ends[attach][axis] - starts[attach][axis];
      if (way === 0) {
        if (Math.abs(at) > half) exits = -1;
        continue;
      }
      const side = way > 0 ? half : -half;
      enters = Math.max(enters, (-side - at) / way);
      exits = Math.min(exits, (side - at) / way);
    }
    if (enters <= exits) within.push([enters, exits]);
  }
  within.sort((a, b) => a[0] - b[0]);
  if (leaves === 'parts') return within.find(([enters]) => enters > 0)?.[0] ?? null;
  let out = 0; // since when it is out of all that it began in
  for (const [enters, exits] of within) {
    if (enters > out) return enters;
    if (exits >= 1) return leaves ? null : 0;
    out = Math.max(out, exits);
  }
  return null;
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

/** What of a vehicle can be against something that lies on the ground: the boxes of its hull, and of its wheels or tracks. */
const lowerParts = (id: VehicleId): PartBox[] => VEHICLES[id].parts.filter(({ role, attach }) => role !== 'deco' && attach === 'hull');

/** The answers of footReach(), which every step of a drive among fuel tanks asks for. */
const footReaches = new Map<VehicleId, number>();

/** Seen from above, none of those reaches farther than this from the vehicle's origin, wherever it is headed. */
export function footReach(id: VehicleId): number {
  const known = footReaches.get(id);
  if (known !== undefined) return known;
  const reach = trig.exactly(() => Math.max(...lowerParts(id).map(({ center: [x, , z], size: [w, , d] }) => trig.hypot(Math.abs(x) + w / 2, Math.abs(z) + d / 2))));
  footReaches.set(id, reach);
  return reach;
}

/** A rectangle on the ground: from where to where along x and z. */
export type Patch = Record<'x' | 'z', readonly [from: number, to: number]>;

/**
 * The share of a straight way at which a vehicle, headed as it is, first touches this patch with any of its hull, a wheel or a track, seen
 * from above; null when it does not. Two rectangles are apart just when they are so along a side of one of them. `within`: only this part of the way counts.
 */
export function footEntry(v: VehicleState, from: Pick<Vec3, 'x' | 'z'>, to: Pick<Vec3, 'x' | 'z'>, { x: [x0, x1], z: [z0, z1] }: Patch, within: readonly [since: number, until: number] = [0, 1]): number | null {
  const [sin, cos] = [trig.sin(v.heading), trig.cos(v.heading)];
  const [along, across] = [Math.abs(cos), Math.abs(sin)];
  const [wide, deep] = [(x1 - x0) / 2, (z1 - z0) / 2];
  const [wayX, wayZ] = [to.x - from.x, to.z - from.z];
  let first: number | null = null;
  for (const { center: [x, , z], size: [w, , d] } of lowerParts(v.id)) {
    const [offX, offZ] = [(x0 + x1) / 2 - from.x - (x * cos + z * sin), (z0 + z1) / 2 - from.z - (z * cos - x * sin)];
    const sides = [
      [1, 0, wide + (w * along + d * across) / 2], [0, 1, deep + (w * across + d * along) / 2],
      [cos, -sin, w / 2 + wide * along + deep * across], [sin, cos, d / 2 + wide * across + deep * along],
    ];
    let [enters, exits] = within;
    for (const [ux, uz, reach] of sides) {
      const [off, way] = [offX * ux + offZ * uz, wayX * ux + wayZ * uz];
      if (way === 0) {
        if (Math.abs(off) > reach) exits = -1;
        continue;
      }
      const side = way > 0 ? reach : -reach;
      enters = Math.max(enters, (off - side) / way);
      exits = Math.min(exits, (off + side) / way);
    }
    if (enters <= exits && (first === null || enters < first)) first = enters;
  }
  return first;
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
