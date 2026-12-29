// How a shot comes into the water of a fountain (fountain.ts). Apart from that, which the maps need before there is any terrain.
import { MAP_W } from '../contract';
import type { Terrain, Vec3 } from '../contract';
import { isInFountain, type Wall } from './fountain';
import { comesDownTo } from './roof';
import { inMap, isSolid } from './terrain';
import * as trig from './trig';

const INSIDE = 1e-6; // blocks from the sides that are no part of the wall to a place in it

/** Where something on its way comes into the water, at once inside of it, and the share of the way until then, from 0 to 1. */
export interface Splash {
  share: number;
  pos: Vec3;
  /** The ground is before the water, a bank for one: it ends there, and this place is just inside of that. */
  onGround?: true;
}

/** Whether what begins its way here is in the water from the beginning, as at a muzzle that reaches into it: that takes it before it does anything. */
export const startsInWater = (terrain: Terrain, at: Vec3): boolean => isInFountain(terrain, at) && !isSolid(terrain, at.x, at.y, at.z);

/** Where something on its way comes into the ground, just inside of that, and when: into the column of a cell from above, or from beside it, or it was in there before. */
interface Grounded { time: number; pos: Vec3; face: 'top' | 'side'; top: number }

/**
 * The first place on its way at which something is in the ground before `until`, cell by cell; null for none. `to`: where it is then, for what
 * comes down off the map too, on level 0.
 */
export function groundBefore(terrain: Terrain, from: Vec3, speed: Vec3, until: number, fall: number, to?: Vec3): Grounded | null {
  const topAt = (x: number, z: number) => (inMap(x, z) ? terrain.height[Math.floor(z) * MAP_W + Math.floor(x)] : to ? 0 : -Infinity);
  if (isSolid(terrain, from.x, from.y, from.z) || (to && from.y < 0)) return { time: 0, pos: from, face: 'side', top: topAt(from.x, from.z) };
  const heightAt = (t: number) => from.y + speed.y * t - (fall * t * t) / 2;
  const leavesAt = (at: number, pace: number, cell: number) => (pace === 0 ? Infinity : ((pace > 0 ? cell + 1 : cell) - at) / pace);
  const within = (at: number, cell: number) => Math.min(cell + 1 - INSIDE, Math.max(cell, at));
  let [x, z] = [Math.floor(from.x), Math.floor(from.z)];
  for (let enters = 0; enters < until;) {
    const [endX, endZ] = [leavesAt(from.x, speed.x, x), leavesAt(from.z, speed.z, z)];
    const leaves = Math.min(endX, endZ, until);
    if (enters < leaves) {
      const top = topAt(x, z);
      const face = heightAt(enters) < top ? 'side' : 'top';
      const time = face === 'side' ? enters : Math.max(enters, comesDownTo(from.y - top, speed.y, fall));
      if (time < leaves) {
        const pos = { x: within(from.x + speed.x * time, x), y: Math.min(top - INSIDE, heightAt(time)), z: within(from.z + speed.z * time, z) };
        return { time, pos, face, top };
      }
    }
    enters = Math.max(enters, leaves);
    if (endX <= endZ) x += Math.sign(speed.x);
    else z += Math.sign(speed.z);
  }
  // By rounding alone it is in there at the end: the next step is to begin over the ground.
  const top = to ? topAt(to.x, to.z) : -Infinity;
  return to && to.y < top ? { time: until, pos: to, face: from.y >= top ? 'top' : 'side', top } : null;
}

/** When something on its way comes into the wall, if nothing else ends it before that, and where; null when it goes past it. */
function entryOf(wall: Wall, from: Vec3, speed: Vec3, fall: number): { time: number; pos: Vec3 } | null {
  const [endX, endZ] = [wall.x1 + 1, wall.z1 + 1];
  // When it is between the two sides that are across x, and the two across z.
  let [enters, leaves] = [0, Infinity];
  for (const [at, pace, low, high] of [[from.x, speed.x, wall.x0, endX], [from.z, speed.z, wall.z0, endZ]]) {
    if (pace === 0) {
      if (at < low || at >= high) return null;
      continue;
    }
    enters = Math.max(enters, ((pace > 0 ? low : high) - at) / pace);
    leaves = Math.min(leaves, ((pace > 0 ? high : low) - at) / pace);
  }
  if (enters >= leaves) return null;
  const heightAt = (t: number) => from.y + speed.y * t - (fall * t * t) / 2;
  if (heightAt(enters) >= wall.top) enters = Math.max(enters, comesDownTo(from.y - wall.top, speed.y, fall)); // from above
  if (enters >= leaves) return null;
  return {
    time: enters,
    pos: {
      x: Math.min(endX - INSIDE, Math.max(wall.x0, from.x + speed.x * enters)),
      y: Math.min(wall.top - INSIDE, heightAt(enters)),
      z: Math.min(endZ - INSIDE, Math.max(wall.z0, from.z + speed.z * enters)),
    },
  };
}

/**
 * The one test of whether something on its way comes into the wall within `time`, by its speed and, in the air, by the `fall` of a shot;
 * null too when what is already `met` on it is there no later. The ground that something on its way to the water comes to before that ends it
 * instead, also when the water is not reached until a later step. As firstSlab() it goes by the way itself and not by places on it, so that
 * a shot and its forecast are told the same, however each is cut up into steps.
 */
export function waterBefore(
  met: { share: number } | null, terrain: Terrain, from: Vec3, speed: Vec3, time: number, fall = 0,
): Splash | null {
  if (!terrain.fountain || !(time > 0)) return null;
  const water = entryOf(terrain.fountain, from, speed, fall);
  if (!water || isSolid(terrain, water.pos.x, water.pos.y, water.pos.z)) return null; // it is in the ground long before that
  const ground = groundBefore(terrain, from, speed, Math.min(time, water.time), fall);
  const first = ground ?? water;
  if (first.time >= time || (met && met.share <= first.time / time)) return null;
  return { share: first.time / time, pos: first.pos, ...(ground && { onGround: true }) };
}

/**
 * Whether all shots from here get past the wall, over its top or beside it, that are thrown between these two pitches and between the
 * directions of `left` and `right`, less than half a turn apart. It is told by the angles alone, exactly and with no shot traced: at one distance
 * the height is least at one of the two pitches, and at one pitch at the nearest or the farthest place of the wall between those directions.
 */
export function isPastWall(wall: Wall, from: Vec3, left: Vec3, right: Vec3, pitches: readonly number[], speed: number, fall: number): boolean {
  const reach = reachOf(wall, from, left, right);
  return !reach || reach.every((away) => pitches.every((pitch) => {
    const time = away / (speed * trig.cos(pitch));
    return from.y + speed * trig.sin(pitch) * time - (fall * time * time) / 2 >= wall.top + INSIDE;
  }));
}

/** From how near to how far, level with the ground, the wall lies between these two directions; null when it does not. */
export function reachOf({ x0, x1, z0, z1 }: Wall, from: Vec3, left: Vec3, right: Vec3): readonly [nearest: number, farthest: number] | null {
  let corners = [[x0, z0], [x1 + 1, z0], [x1 + 1, z1 + 1], [x0, z1 + 1]].map(([x, z]) => ({ x: x - from.x, z: z - from.z }));
  // What of it is on the inner side of both.
  for (const [dir, side] of [[left, 1], [right, -1]] as const) {
    const inside = ({ x, z }: { x: number; z: number }) => (x * dir.z - z * dir.x) * side;
    corners = corners.flatMap((a, i) => {
      const b = corners[(i + 1) % corners.length];
      const [ina, inb] = [inside(a), inside(b)];
      const share = ina / (ina - inb);
      const cut = (ina < 0) !== (inb < 0) ? [{ x: a.x + (b.x - a.x) * share, z: a.z + (b.z - a.z) * share }] : [];
      return ina >= 0 ? [a, ...cut] : cut;
    });
  }
  if (corners.length === 0) return null;
  const nearest = corners.map((a, i) => {
    const b = corners[(i + 1) % corners.length];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const share = Math.min(1, Math.max(0, -(a.x * dx + a.z * dz) / (dx * dx + dz * dz || 1)));
    return trig.hypot(a.x + dx * share, a.z + dz * share);
  });
  return [Math.min(...nearest), Math.max(...corners.map(({ x, z }) => trig.hypot(x, z)))];
}
