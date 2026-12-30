import { GRAVITY, MUZZLE_SPEED } from '../contract';
import type { Obstacle, ProjectileState, Terrain, Vec3, VehicleState } from '../contract';
import { VEHICLES } from './data';
import { helicopterOn } from './hover';
import type { InAir, Sky } from './hover';
import { hitPart, REACH, sideReach } from './hit';
import { firstJet, jetBefore, jetTop } from './hydrants';
import { firstMet, highestTop, hitBefore } from './obstacles';
import type { Field, Met } from './obstacles';
import { between, firstSlab } from './roof';
import type { Touch } from './roof';
import { startsInWater, waterBefore } from './splash';
import { isSolid } from './terrain';
import * as trig from './trig';

export const MAX_STEP = 0.15; // blocks between collision checks
export const TICK = 1 / 60; // s, the longest step of a match; every tick starts a collision step of its own
export const BEAM_RANGE = 50;
export const MAX_TIME = 30; // s, longer than any shot is in the air
const ROUNDING = 1e-3; // blocks between a parabola and the steps of a shot along it, at most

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

/** The point about which the gun turns. */
export function gunPivot(v: VehicleState): Vec3 {
  return { x: v.x, y: v.y + VEHICLES[v.id].pivot[1], z: v.z };
}

/**
 * Where a shot leaves the gun: the muzzle, or the last free point before it when
 * the barrel pokes into a wall, an obstacle or the target. A beam goes through obstacles, so it is not given any.
 * When the barrel passes through a jet, or begins in one, it is the place where it comes into that: there the shot is lost. A beam gets a dry() terrain.
 */
export function launchPoint(
  v: VehicleState, target: VehicleState, terrain: Terrain, obstacles: readonly Obstacle[] = [],
): Vec3 {
  const { muzzleLen } = VEHICLES[v.id];
  const dir = direction(v.yaw, v.pitch);
  const pivot = gunPivot(v);
  const field = { terrain, obstacles };
  let free = 0;
  let from = along(pivot, dir, free);
  while (free < muzzleLen) {
    free = Math.min(muzzleLen, free + MAX_STEP);
    const p = along(pivot, dir, free);
    if (isSolid(terrain, p.x, p.y, p.z) || firstSlab(terrain, from, between(from, p)) || firstMet(field, from, p) || hitPart(target, p)) break;
    from = p;
  }
  return firstJet(terrain, pivot, from)?.pos ?? from;
}

/** Exact parabola, usable for any step length. */
export function flightAt(from: Vec3, vel: Vec3, t: number): Vec3 {
  return { x: from.x + vel.x * t, y: from.y + vel.y * t - (GRAVITY * t * t) / 2, z: from.z + vel.z * t };
}

/**
 * Whether a shot that starts within `spare` blocks of `from` can touch the vehicle at all, by its parabola alone and whatever is
 * in the way: where it cannot, nothing has to be traced.
 */
export function comesNear(from: Vec3, vel: Vec3, target: VehicleState, spare: number): boolean {
  const { x, y, z } = gunPivot(target);
  const reach = sideReach(target.id) + spare + ROUNDING; // no part is farther from the pivot
  const [dx, dz] = [x - from.x, z - from.z];
  const pace = vel.x * vel.x + vel.z * vel.z;
  // It is over the circle around the target from one time to the other.
  const middle = (dx * vel.x + dz * vel.z) / pace;
  const beside = dx * dx + dz * dz - middle * middle * pace;
  if (beside > reach * reach) return false;
  const half = Math.sqrt((reach * reach - beside) / pace);
  const [enters, leaves] = [Math.max(0, middle - half), middle + half];
  if (leaves < 0) return false;
  const heightAt = (t: number) => vel.y * t - (GRAVITY * t * t) / 2 + from.y - y;
  const top = heightAt(Math.min(leaves, Math.max(enters, vel.y / GRAVITY)));
  return top >= -reach && Math.min(heightAt(enters), heightAt(leaves)) <= reach;
}

export type Moving = Pick<ProjectileState, 'pos' | 'vel'>;

/** Whether a flying sword splits here. */
export const isAtTop = ({ vel }: Moving): boolean => vel.y <= 1e-9;

/** Moves one collision step along the parabola and returns the time used. `whole`: a step ends at the top of the arc. */
export function moveInAir(p: Moving, limit: number, whole = false): number {
  const speed = trig.hypot(p.vel.x, p.vel.y, p.vel.z);
  const h = Math.min(limit, whole ? p.vel.y / GRAVITY : Infinity, MAX_STEP / Math.max(1, speed + 1));
  p.pos = {
    x: p.pos.x + p.vel.x * h,
    y: p.pos.y + p.vel.y * h - (GRAVITY * h * h) / 2,
    z: p.pos.z + p.vel.z * h,
  };
  p.vel = { x: p.vel.x, y: p.vel.y - GRAVITY * h, z: p.vel.z };
  return h;
}

export interface TraceResult {
  time: number;
  /** The last place: inside of what ended it, or on the edge of an obstacle or a slab. */
  pos: Vec3;
  /** 'fountain': the water of one has taken it, and it does nothing there. */
  hit: 'vehicle' | 'terrain' | 'fountain' | 'none';
  /** Where it comes down by the rules, when the ground ended it: the place before it was inside. */
  down?: Vec3;
  /** The slab that ended it, if one did. */
  slab?: Touch;
  /** It is gone in the jet of a hydrant: it goes off nowhere. */
  lost?: true;
  /** The helicopter that it was spent on: that ended it, and nothing was hit. */
  over?: InAir;
}

/** What a shot flies through: with helicopters it is spent on the first one that it comes to, as in a match. */
export type Air = Field & Sky;

/** Where a traced shot tells to have come down, by the rules of a match. */
export const landingOf = ({ pos, down }: Pick<TraceResult, 'pos' | 'down'>): Vec3 => down ?? pos;

/** `split`: where the sword was at the top of its arc and how it moved; none when something ended it before. */
export interface SwordTrace extends TraceResult { split?: Moving }

/** Whether there is a slab to meet, the water of a fountain or a jet: a shot is then followed by the steps of the flight itself, as among obstacles. */
const goesByTicks = ({ roof, fountain, jets }: Terrain): boolean => (
  fountain !== undefined || jets !== undefined || (roof !== undefined && roof.slabs.length > 0)
);

/**
 * Follows a ballistic shot until it touches something, falls off the map or runs out of time. An obstacle ends it
 * as the ground does, one around `from` at once. With no target, only the ground and obstacles are met.
 * `whole`: it is a flying sword that has yet to split; the middle one of those it splits into is followed.
 */
export function traceShot(
  from: Vec3, vel: Vec3, terrain: Terrain, target: VehicleState | null, maxTime = MAX_TIME,
  obstacles: readonly Obstacle[] = [], whole = false,
): TraceResult {
  if (obstacles.length > 0 || goesByTicks(terrain)) return traceTicks(from, vel, target, maxTime, { terrain, obstacles }, whole);
  let time = 0;
  let pos = from;
  while (time < maxTime) {
    const speed = trig.hypot(vel.x, vel.y - GRAVITY * time, vel.z);
    time = Math.min(maxTime, time + MAX_STEP / Math.max(1, speed + 1));
    const before = pos;
    pos = flightAt(from, vel, time);
    if (target && hitPart(target, pos)) return { time, pos, hit: 'vehicle' };
    if (isSolid(terrain, pos.x, pos.y, pos.z)) return { time, pos, hit: 'terrain', down: before };
    if (pos.y < 0) break;
  }
  return { time, pos, hit: 'none' };
}

/** What the rules make of a throw of swords, for a trial of all of them. It may change the field that is flown through. */
export interface SwordRules {
  /** The velocities of those that leave the one that splits here. */
  arms(split: Moving): Vec3[];
  /** One came down here: on the obstacle that it met, on a slab, or on the ground. */
  down(pos: Vec3, met: Met | null, slab?: Touch): void;
  /** One has hit the target here. */
  hit(pos: Vec3): void;
  /** One was spent on this helicopter, where the field has any. */
  over?(met: InAir): void;
}

/** One shot of a trial. `end`: null while it is in the air. */
interface Flight { body: Moving; time: number; end: TraceResult['hit'] | null; down?: Vec3; slab?: Touch; lost?: true; split?: Moving; over?: InAir }

/**
 * The same by the very steps of a shot in the air, for a place that has to be the same to the last digit: a shot can fly
 * along the face of an obstacle, and one reckoned in any other way may be on the other side.
 */
export function traceTicks(
  from: Vec3, vel: Vec3, target: VehicleState | null, maxTime: number, field: Air, whole: boolean,
): SwordTrace {
  const shot: Flight = { body: { pos: from, vel }, time: 0, end: null };
  const clear = clearOf(field, target);
  while (!shot.end) {
    if (!whole || shot.split) flyOver(shot, maxTime, clear);
    flyTick(shot, target, maxTime, field, clear, whole);
  }
  return traceOf(shot);
}

const traceOf = ({ body, time, end, down, slab, lost, split, over }: Flight): SwordTrace => (
  { time, pos: body.pos, hit: end ?? 'none', down, slab, ...(lost && { lost }), split, ...(over && { over }) }
);

/** The heights over which no obstacle is looked for, and nothing at all: most of a high arc. `sky`: what hovers in it, if anything does. */
interface Clear { posts: number; all: number; sky: Sky | null }

function clearOf(field: Air, target: VehicleState | null): Clear {
  const { height, roof, fountain } = field.terrain;
  const posts = highestTop(field) + 1e-6;
  let all = Math.max(posts, jetTop(field.terrain), roof && roof.slabs.length > 0 ? roof.box.y[1] : 0, fountain?.top ?? 0, target ? target.y + REACH : 0);
  for (let cell = 0; cell < height.length; cell++) if (height[cell] > all) all = height[cell];
  return { posts, all, sky: field.helicopters && field.helicopters.up.length > 0 ? field : null };
}

/** The slab that a step in the air comes to, unless what was `met` on it is there no later. `vel`: as the step began. */
export function slabBefore(met: Met | null, terrain: Terrain, before: Vec3, vel: Vec3, used: number): Touch | null {
  const slab = terrain.roof ? firstSlab(terrain, before, vel, used, GRAVITY) : null;
  return slab && met && met.share <= slab.share ? null : slab;
}

/**
 * Moves a shot on over all that there is, by all the ticks that end up there too: what flyTick() would do, to the last digit, but
 * without a look at anything. A near target is hit from above by an arc of eight seconds, of which that is nearly all.
 */
function flyOver(shot: Flight, maxTime: number, { all, sky }: Clear): void {
  if (sky) return;
  const { body } = shot;
  const { x: vx, z: vz } = body.vel;
  let [{ x, y, z }, rise, { time }] = [body.pos, body.vel.y, shot];
  while (y > all) {
    for (let left = TICK; left > 1e-9;) {
      const h = Math.min(left, maxTime - time, MAX_STEP / Math.max(1, trig.hypot(vx, rise, vz) + 1)); // as moveInAir()
      x += vx * h;
      y = y + rise * h - (GRAVITY * h * h) / 2;
      z += vz * h;
      rise -= GRAVITY * h;
      left -= h;
      time += h;
      if (y <= all || time >= maxTime) return; // that tick is for flyTick()
    }
    body.pos = { x, y, z };
    body.vel = { x: vx, y: rise, z: vz };
    shot.time = time;
  }
}

/** Moves a shot on by one tick and returns the obstacle that it met, if that ended it. */
function flyTick(
  shot: Flight, target: VehicleState | null, maxTime: number, field: Air, clear: Clear, whole: boolean,
): Met | null {
  const { body } = shot;
  for (let left = TICK; left > 1e-9;) {
    if (shot.time >= maxTime) {
      shot.end = 'none';
      return null;
    }
    if (startsInWater(field.terrain, body.pos)) {
      shot.end = 'fountain';
      return null;
    }
    if (whole && !shot.split && isAtTop(body)) {
      const jet = firstJet(field.terrain, body.pos, body.pos);
      if (jet) {
        body.pos = jet.pos;
        shot.end = 'none';
        shot.lost = true;
        return null;
      }
      shot.split = { ...body };
    }
    const { pos: before, vel } = body;
    const used = moveInAir(body, Math.min(left, maxTime - shot.time), whole && !shot.split);
    left -= used;
    let { pos } = body;
    const hovering = clear.sky && helicopterOn(clear.sky, before, pos, { vel, used });
    if (hovering) {
      Object.assign(shot, { over: hovering, end: 'none', time: shot.time + used * hovering.share });
      body.pos = hovering.pos;
      return null;
    }
    if (before.y > clear.all && pos.y > clear.all) {
      shot.time += used;
      continue;
    }
    const post = before.y > clear.posts && pos.y > clear.posts ? null : firstMet(field, before, pos);
    const over = slabBefore(post, field.terrain, before, vel, used);
    const splash = waterBefore(over ?? post, field.terrain, before, vel, used, GRAVITY);
    if (splash?.onGround) pos = body.pos = splash.pos;
    const [water, slab] = splash?.onGround ? [null, null] : [splash, over];
    const met = slab || splash ? null : post;
    const jet = jetBefore(water ?? slab ?? met, field.terrain, before, pos);
    const hit = target && hitBefore(jet ?? water ?? slab ?? met, target, pos);
    shot.time += hit ? used : used * (jet ?? splash ?? slab ?? met ?? { share: 1 }).share;
    if (hit) shot.end = 'vehicle';
    else if (jet) {
      body.pos = jet.pos;
      shot.end = 'none';
      shot.lost = true;
    } else if (water) {
      body.pos = water.pos;
      shot.end = 'fountain';
    } else if (slab) {
      body.pos = slab.pos;
      shot.end = 'terrain';
      shot.slab = slab;
    } else if (met) {
      body.pos = met.pos;
      shot.end = 'terrain';
      return met;
    } else if (isSolid(field.terrain, pos.x, pos.y, pos.z)) {
      shot.end = 'terrain';
      shot.down = before;
    } else if (pos.y < 0) shot.end = 'none';
    if (shot.end) return null;
  }
  return null;
}

/** Follows a flying sword, and the middle one of those it splits into, and tells where it splits. */
export function traceSword(
  from: Vec3, vel: Vec3, terrain: Terrain, target: VehicleState, obstacles: readonly Obstacle[],
): SwordTrace {
  if (obstacles.length > 0 || goesByTicks(terrain)) return traceTicks(from, vel, target, MAX_TIME, { terrain, obstacles }, true);
  const climb = traceShot(from, vel, terrain, target, Math.max(0, vel.y) / GRAVITY);
  if (climb.hit !== 'none') return climb;
  const split = { pos: climb.pos, vel: { ...vel, y: Math.min(0, vel.y) } };
  const fall = traceShot(split.pos, split.vel, terrain, target);
  return { ...fall, time: climb.time + fall.time, split };
}

/**
 * The same among obstacles, with all the swords it splits into, the middle one first. They fly side by side as in a
 * match, tick by tick and in the order of their numbers, for one can clear the way of another or block it.
 */
export function traceSwords(from: Vec3, vel: Vec3, target: VehicleState, field: Air, rules: SwordRules): SwordTrace[] {
  const middle: Flight = { body: { pos: from, vel }, time: 0, end: null };
  const flights = [middle];
  let clear = clearOf(field, target);
  while (flights.some(({ end }) => !end)) {
    for (const shot of [...flights]) { // those that a split adds start with the next tick
      if (shot.end) continue;
      const met = flyTick(shot, target, MAX_TIME, field, clear, shot === middle);
      const { split } = middle;
      if (split && flights.length === 1) {
        flights.push(...rules.arms(split).map((arm) => ({ body: { pos: split.pos, vel: arm }, time: 0, end: null })));
      }
      if (shot.over) rules.over?.(shot.over);
      else if (shot.end === 'vehicle') rules.hit(shot.body.pos);
      else if (shot.end === 'terrain') rules.down(shot.body.pos, met, shot.slab);
      else continue;
      clear = clearOf(field, target);
    }
  }
  return flights.map(traceOf);
}

/** Of a beam, which goes through water. */
type BeamResult = TraceResult & { hit: Exclude<TraceResult['hit'], 'fountain'> };

/** Obstacles do not count: the beam goes through them, but not through what hovers in this `sky`. */
export function traceBeam(from: Vec3, dir: Vec3, terrain: Terrain, target: VehicleState, sky: Sky = {}): BeamResult {
  const end = beamOnGround(from, dir, terrain, target);
  const over = helicopterOn(sky, from, end.pos); // straight all the way, so that one step will do
  return over ? { time: 0, pos: over.pos, hit: 'none', over } : end;
}

function beamOnGround(from: Vec3, dir: Vec3, terrain: Terrain, target: VehicleState): BeamResult {
  let distance = 0;
  let pos = from;
  while (distance < BEAM_RANGE) {
    distance = Math.min(BEAM_RANGE, distance + MAX_STEP);
    const before = pos;
    pos = along(from, dir, distance);
    const slab = terrain.roof && firstSlab(terrain, before, between(before, pos));
    if (hitBefore(slab ?? null, target, pos)) return { time: 0, pos, hit: 'vehicle' };
    if (slab) return { time: 0, pos: slab.pos, hit: 'terrain', slab };
    if (isSolid(terrain, pos.x, pos.y, pos.z)) return { time: 0, pos, hit: 'terrain' };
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
