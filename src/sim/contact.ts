// What a 1910 shell comes against first in one collision step, and when in that: the one question that a shot of the match, the way that is
// foretold for one and the copy in which a whole throw is flown ahead all ask. Everything is met on the way itself and not at its end, so
// that a corner which is only cut off counts too, and a wall is told from a roof by the side that the shell comes through.
import { Block, GRAVITY } from '../contract';
import type { Barges, MatchState, Obstacle, Terrain, Vec3, VehicleState } from '../contract';
import { bargeContact, isAtBarge } from './barges';
import { FUEL_SHAPE } from './fuel';
import { hullEntry, REACH } from './hit';
import { helicopterOn } from './hover';
import type { InAir, Sky } from './hover';
import { firstJet, HYDRANT_SHAPE, jetTop } from './hydrants';
import { entry, exit, firstMet, highestTop } from './obstacles';
import type { Met } from './obstacles';
import { deckTop, isHeldUp } from './deck';
import { SCENERY } from './kinds';
import { firstSlab } from './roof';
import type { Touch } from './roof';
import { sceneryMet } from './scenery';
import { groundBefore, waterBefore } from './splash';
import { cellAt, inMap, middleOf } from './terrain';
import * as trig from './trig';

/** What only lights the fuse of a 1910 shell that touches it, and stops that as little as any shot: the scenery, the hydrants that are whole and the fuel tanks. */
export type Lighters = Partial<Pick<MatchState, 'scenery' | 'hydrants' | 'fuel'>>;

/** Just those of a match, or of a part of one. */
export const lightersOf = ({ scenery, hydrants, fuel }: Lighters): Lighters => ({ scenery, hydrants, fuel });

/**
 * What is in the way of one. The barges of the map, when it has some, set it off. `own`: the vehicle that has thrown it, as that aimed, which is in its way
 * like the other one once the shell has come out of it. With helicopters it is spent on the first one that it comes to.
 */
export interface BombField extends Lighters, Sky {
  terrain: Terrain;
  obstacles: readonly Obstacle[];
  barges?: Barges;
  own?: VehicleState;
  /** The height over which there is nothing at all but helicopters, for one that follows many: see clearOver(). */
  clear?: number;
}

/** What it has come to, after so many seconds of the step and where. */
export type Contact = { time: number; pos: Vec3 } & (
  | { by: 'barge' | 'jet' | 'fountain' }
  | { by: 'helicopter'; over: InAir }
  | { by: 'post'; met: Met }
  | { by: 'slab'; slab: Touch }
  /** `pos`: right before that, outside of it, but for one that was in there from the beginning. */
  | { by: 'hull'; hull: VehicleState }
  /** The column of a cell, or off the map the level 0. `top`: its height. */
  | { by: 'ground'; face: 'top' | 'side'; top: number }
);

/** `light`: after how many seconds it came into something that lights its fuse and stops it as little as any shot, unless it was stopped before. */
export interface Contacts { stop: Contact | null; light?: number }

const NOTHING: Contacts = { stop: null };
/** Blocks: the way between two steps is straight here, and in the air it is not quite. */
const BEND = 0.01;
/** Blocks on its way before a hull that it stops at, so that it is still outside of that. */
const OUTSIDE = 1e-6;

/**
 * The first on the way of a shell that goes on from `from` with this velocity for so much `time`, which leads it `to` there. Of two at one moment it is the
 * earlier one here. One that is `lit` already asks for no more that lights it. One that slides `off` a hull goes straight on, with no `fall`, and leaves that if it is in there.
 */
export function firstContact(
  field: BombField, target: VehicleState, from: Vec3, vel: Vec3, to: Vec3, time: number,
  { lit = false, fall = GRAVITY, off }: { lit?: boolean; fall?: number; off?: VehicleState } = {},
): Contacts {
  const over = helicopterOn(field, from, to, fall > 0 ? { vel, used: time } : undefined);
  let stop: Contact | null = over && { by: 'helicopter', time: time * over.share, pos: over.pos, over };
  if (field.clear !== undefined && from.y > field.clear && to.y > field.clear) return stop ? { stop } : NOTHING;
  const { terrain, own, barges } = field;
  const consider = (one: Contact | null) => {
    if (one && (!stop || one.time < stop.time)) stop = one;
  };
  const at = (share: number) => time * Math.min(1, share);

  const barge = barges ? bargeContact(field, from, to) : null;
  if (barge) consider({ by: 'barge', time: at(barge.share), pos: barge.pos });
  const met = firstMet(field, from, to);
  if (met) consider({ by: 'post', time: at(met.share), pos: met.pos, met });
  const slab = terrain.roof ? firstSlab(terrain, from, vel, time, fall) : null;
  if (slab) consider({ by: 'slab', time: at(slab.share), pos: slab.pos, slab });
  const water = waterBefore(null, terrain, from, vel, time, fall);
  if (water && !water.onGround) consider({ by: 'fountain', time: at(water.share), pos: water.pos });
  const jet = firstJet(terrain, from, to);
  if (jet) consider({ by: 'jet', time: at(jet.share), pos: jet.pos });
  for (const hull of own ? [target, own] : [target]) {
    const share = hullEntry(hull, from, to, hull === off ? 'hull' : hull === own ? 'parts' : undefined);
    if (share === null) continue;
    const before = at(Math.max(0, share - OUTSIDE / (trig.hypot(to.x - from.x, to.y - from.y, to.z - from.z) || 1)));
    const pos = { x: from.x + vel.x * before, y: from.y + vel.y * before - (fall * before * before) / 2, z: from.z + vel.z * before };
    consider({ by: 'hull', time: at(share), pos, hull });
  }
  const ground = isOver(terrain, from, to) ? null : groundBefore(terrain, from, vel, time, fall, to);
  if (ground) {
    const { time: when, pos, face, top } = ground;
    // The column of a barge is a barge, on whichever side of a moment the two are reckoned to be met.
    if (!isAtBarge(field, pos)) consider({ by: 'ground', time: when, pos: face === 'top' ? { ...pos, y: top } : pos, face, top });
    else if (!barge) consider({ by: 'barge', time: when, pos });
  }

  const share = lit ? null : lighterMet(field, from, to);
  const light = share === null ? undefined : at(share);
  const end = stop as Contact | null;
  return light === undefined || (end && light > end.time) ? { stop: end } : { stop: end, light };
}

/** Whether both ends of a way of less than a block, and so all of its arc, are higher than each column on it: most steps in the air end here. */
function isOver({ height }: Terrain, from: Vec3, to: Vec3): boolean {
  const low = Math.min(from.y, to.y);
  const [x1, z1] = [Math.floor(Math.max(from.x, to.x)), Math.floor(Math.max(from.z, to.z))];
  for (let z = Math.floor(Math.min(from.z, to.z)); z <= z1; z++) {
    for (let x = Math.floor(Math.min(from.x, to.x)); x <= x1; x++) if (low <= (inMap(x, z) ? height[cellAt(x, z)] : 0)) return false;
  }
  return true;
}

/** The share of a straight way of less than a block at which something first comes into what lights the fuse of a 1910 shell. */
function lighterMet({ terrain, scenery, hydrants, fuel }: BombField, from: Vec3, to: Vec3): number | null {
  let first = scenery ? sceneryMet(terrain, scenery, from, to) : null;
  const low = Math.min(from.y, to.y);
  for (const [cells, { x: wide, high, z: deep }] of [[hydrants?.whole, HYDRANT_SHAPE], [fuel, FUEL_SHAPE]] as const) {
    if (!cells || cells.length === 0) continue;
    // The cells whose own may be on this way: a tank reaches a little over the edge of its.
    const [x0, x1] = [Math.ceil(Math.min(from.x, to.x) - 0.5 - wide[1]), Math.floor(Math.max(from.x, to.x) - 0.5 - wide[0])];
    const [z0, z1] = [Math.ceil(Math.min(from.z, to.z) - 0.5 - deep[1]), Math.floor(Math.max(from.z, to.z) - 0.5 - deep[0])];
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if (!inMap(x, z)) continue;
        const cell = cellAt(x, z);
        const isUp = isHeldUp(terrain, cell);
        const base = isUp ? deckTop(terrain, cell) : terrain.height[cell];
        if (low > base + high || (!isUp && terrain.kind[cell] === Block.Leaf) || !cells.includes(cell)) continue; // under a tree none is come to
        const middle = middleOf(cell);
        const [dx, dy, dz] = [to.x - from.x, to.y - from.y, to.z - from.z];
        const sides = [[from.x, dx, middle.x + wide[0], middle.x + wide[1]], [from.y, dy, base, base + high], [from.z, dz, middle.z + deep[0], middle.z + deep[1]]] as const;
        const enters = Math.max(0, ...sides.map((side) => entry(...side)));
        if (enters <= Math.min(1, ...sides.map((side) => exit(...side))) && (first === null || enters < first)) first = enters;
      }
    }
  }
  return first;
}

const TALLEST = Math.max(...Object.values(SCENERY).map(({ height }) => height), HYDRANT_SHAPE.high, FUEL_SHAPE.high);

/** The height over which none of all this is, but for helicopters: most of a high arc, on which nothing has to be asked for. */
export function clearOver(field: BombField, target: VehicleState): number {
  const { terrain, own } = field;
  const { height, roof, fountain } = terrain;
  let ground = 0;
  for (let cell = 0; cell < height.length; cell++) if (height[cell] > ground) ground = height[cell];
  if (roof && roof.slabs.length > 0) ground = Math.max(ground, roof.box.y[1]);
  return BEND + Math.max(ground + TALLEST, highestTop(field), jetTop(terrain), fountain?.top ?? 0, target.y + REACH, own ? own.y + REACH : 0);
}
