// Where a vehicle can drive to by the rules of driving themselves, for a check of what wrecks shut off.
import { Block, MAP_D, MAP_W, type Terrain, type VehicleState } from '../src/contract';
import { VEHICLES } from '../src/sim';
import { hasRoom } from '../src/sim/roof';
import { cellAt } from '../src/sim/terrain';
import { canStand, distanceToCell } from '../src/sim/vehicle';

/** Blocks from one place to the next, as far as one drives between two checks. */
const STEP = 0.1;
const [WIDE, DEEP] = [Math.round(MAP_W / STEP), Math.round(MAP_D / STEP)];

/** The places to which a vehicle has driven, on a net that goes out from where it is, and what it is over at each. */
export interface Driven { reached: Uint8Array; at(place: number): VehicleState }

/** All to which it gets from where it stands by steps of canStand(), nobody else being there. */
export function drivenFrom(v: VehicleState, terrain: Terrain): Driven {
  const { height, roof } = terrain;
  const [firstX, firstZ] = [v.x - Math.floor(v.x / STEP) * STEP, v.z - Math.floor(v.z / STEP) * STEP];
  const start = Math.round((v.z - firstZ) / STEP) * WIDE + Math.round((v.x - firstX) / STEP);
  const xOf = (place: number) => (place === start ? v.x : firstX + (place % WIDE) * STEP);
  const zOf = (place: number) => (place === start ? v.z : firstZ + Math.floor(place / WIDE) * STEP);
  const at = (place: number): VehicleState => {
    const [x, z] = [xOf(place), zOf(place)];
    return { ...v, x, z, y: height[cellAt(x, z)] };
  };
  const far = { ...v, x: -1000 };
  /** 1 where all that any hull can be over is as high: most of a field. */
  const flat = height.map((level, cell) => {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    if (x < 2 || x > MAP_W - 3 || z < 2 || z > MAP_D - 3) return 0;
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) if (height[cell + dz * MAP_W + dx] !== level || (roof?.top[cell + dz * MAP_W + dx] ?? 0) > 0) return 0;
    return 1;
  });
  const room = new Int8Array(WIDE * DEEP);
  const isRoom = (place: number): boolean => {
    if (room[place] === 0) {
      const one = at(place);
      room[place] = flat[cellAt(one.x, one.z)] || isFree(one, terrain) ? 1 : -1;
    }
    return room[place] > 0;
  };
  const reached = new Uint8Array(WIDE * DEEP);
  reached[start] = 1;
  const queue = [start];
  while (queue.length > 0) {
    const from = queue.pop()!;
    const [px, pz] = [from % WIDE, Math.floor(from / WIDE)];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (px + dx < 0 || px + dx >= WIDE || pz + dz < 0 || pz + dz >= DEEP) continue;
      const to = from + dz * WIDE + dx;
      if (reached[to]) continue;
      const [x, z] = [xOf(to), zOf(to)];
      const level = height[cellAt(xOf(from), zOf(from))];
      if (isRoom(to) ? height[cellAt(x, z)] > level + 1 : !canStand(at(from), far, terrain, [], x, z)) continue;
      reached[to] = 1;
      queue.push(to);
    }
  }
  return { reached, at };
}

/**
 * Whom a wreck has shut in: of all to which it had driven `before` how many places it no longer gets to although it would have room there now, the first of
 * them. What the wreck itself is on or too near to does not count.
 */
export function shutOff(v: VehicleState, before: Driven, was: Terrain, now: Terrain): string | null {
  const after = drivenFrom(v, now);
  const wreck = [...now.height.keys()].filter((cell) => now.height[cell] !== was.height[cell]);
  let [lost, first] = [0, -1];
  for (let place = 0; place < before.reached.length; place++) {
    if (!before.reached[place] || after.reached[place]) continue;
    const there = before.at(place);
    if (wreck.some((cell) => distanceToCell(there.x, there.z, cell % MAP_W, Math.floor(cell / MAP_W)) < VEHICLES[v.id].radius) || !isFree(there, now)) continue;
    if (lost++ === 0) first = place;
  }
  return lost === 0 ? null : `${v.id} at ${v.x} ${v.z}: ${lost} places, ${before.at(first).x} ${before.at(first).z}`;
}

/** Whether it could stand here whatever way it came, so that it is up against nothing: canStand() lets one stay that is. */
export function isFree(v: VehicleState, { height, kind, roof }: Terrain): boolean {
  const r = VEHICLES[v.id].radius;
  if (v.x < r || v.x > MAP_W - r || v.z < r || v.z > MAP_D - r) return false;
  const level = height[cellAt(v.x, v.z)];
  for (let z = Math.floor(v.z - r); z <= Math.min(MAP_D - 1, Math.floor(v.z + r)); z++) {
    for (let x = Math.floor(v.x - r); x <= Math.min(MAP_W - 1, Math.floor(v.x + r)); x++) {
      const [cell, distance] = [z * MAP_W + x, distanceToCell(v.x, v.z, x, z)];
      if (distance < r && (height[cell] > level + 1 + Math.floor(distance) || kind[cell] === Block.Water || !hasRoom({ roof }, cell, level))) return false;
    }
  }
  return true;
}
