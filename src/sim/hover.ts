// Where the helicopters hover, and the one test for whether something that flies has come to one: for shots, beams, lines of aim and what
// the computers reckon with alike, on each of the very steps of the flight.
import { GRAVITY } from '../contract';
import type { MatchState, Vec3 } from '../contract';
import { OPEN_GROUND } from './maps/builder';
import { middleOf } from './terrain';

/** The lowest and the highest that a shot can hit one: it hovers 8 blocks over the ground. */
export const HOVER = OPEN_GROUND + 8;
export const HOVER_TOP = HOVER + 2;
/** Half of what a shot can hit, across and along. */
const HALF = { x: 1.5, z: 2.5 };

/** What hovers in the way of a shot. `spare`: so many blocks beside one count as a hit too, for one that stands for others beside it. */
export type Sky = Pick<MatchState, 'helicopters'> & { spare?: number };

/** Where something that flies came to one, which one of them that is, and the share of its way until there. */
export interface InAir { place: number; pos: Vec3; share: number }

/** How a shot on an arc went from the one place to the other: its velocity at the first one, and the time that it took. */
export interface Arc { vel: Vec3; used: number }

/**
 * The first helicopter on the way between two places, if there is any: straight, or along this `arc`. Its height is then told by the parabola itself, which rises
 * over the straight line between the two: so it comes to the same ones by long steps as by short ones.
 */
export function helicopterOn({ helicopters, spare = 0 }: Sky, from: Vec3, to: Vec3, arc?: Arc): InAir | null {
  if (!helicopters || helicopters.up.length === 0) return null; // asked at every step of every shot
  const [low, high] = [HOVER - spare, HOVER_TOP + spare];
  const rise = arc ? (GRAVITY * arc.used * arc.used) / 8 : 0; // over the straight line, at most
  if (Math.max(from.y, to.y) + rise < low || Math.min(from.y, to.y) > high) return null;
  let first: InAir | null = null;
  let share = Infinity;
  helicopters.up.forEach(({ cell }, place) => {
    const { x, z } = middleOf(cell);
    let [enters, leaves] = [0, 1];
    for (const [at, way, least, most] of [[from.x, to.x - from.x, x - HALF.x, x + HALF.x], [from.z, to.z - from.z, z - HALF.z, z + HALF.z]]) {
      const within = shareWithin(at, way, least - spare, most + spare);
      if (!within) return;
      [enters, leaves] = [Math.max(enters, within[0]), Math.min(leaves, within[1])];
      if (enters > leaves) return; // mostly: it flies past far from it
    }
    const level = arc ? arcOver(from.y, arc, low) : shareWithin(from.y, to.y - from.y, low, high);
    if (!level) return;
    [enters, leaves] = [Math.max(enters, level[0]), Math.min(leaves, level[1])];
    const above = arc ? arcOver(from.y, arc, high) : null;
    if (above && enters > above[0] && enters < above[1]) enters = above[1]; // it is over it by then, and comes down on it
    if (enters > leaves || enters >= share) return;
    share = enters;
    const time = arc ? arc.used * share : 0;
    const y = arc ? from.y + arc.vel.y * time - (GRAVITY * time * time) / 2 : from.y + (to.y - from.y) * share;
    first = { place, share, pos: { x: from.x + (to.x - from.x) * share, y, z: from.z + (to.z - from.z) * share } };
  });
  return first;
}

type Shares = readonly [enters: number, leaves: number];

/** The shares of a straight way between which a coordinate is within these two; null for none. */
function shareWithin(at: number, way: number, low: number, high: number): Shares | null {
  if (way === 0) return at < low || at > high ? null : [-Infinity, Infinity];
  return way > 0 ? [(low - at) / way, (high - at) / way] : [(high - at) / way, (low - at) / way];
}

/** The shares of an arc between which it is as high as this, before it and after it too; null when even its top is lower. */
function arcOver(y: number, { vel, used }: Arc, level: number): Shares | null {
  const root = vel.y * vel.y - 2 * GRAVITY * (level - y);
  if (root < 0) return null;
  return [(vel.y - Math.sqrt(root)) / (GRAVITY * used), (vel.y + Math.sqrt(root)) / (GRAVITY * used)];
}
