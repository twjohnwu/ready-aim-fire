// What lies over the ground: the slabs of buildings, over ground that stays as it is. `terrain.roof` tells where one hangs, and is
// made anew by renewRoof() alone, as the points of a slab change and as a copy of a match is loaded.
import { MAP_D, MAP_W } from '../contract';
import type { Block, Decks, Fall, FallPart, Roof, Slab, Terrain, Vec3, VehicleState } from '../contract';
import { VEHICLES } from './data';
import { dropsOf, fallsOf, hangingOf, leftUntil, stageOf, stagesOf, strandingsOf } from './drops';
import { distanceToHull, middleOfHull } from './hit';
import { cellAt, inMap } from './terrain';
import type { Building } from './terrain';

/** The height that the tallest vehicle needs, its gun level: whoever is lower keeps to it too, so that all have the same ways. */
export const HEADROOM = Math.max(...Object.values(VEHICLES).flatMap(({ parts }) => (
  parts.filter(({ role }) => role !== 'deco').map(({ center, size }) => center[1] + size[1] / 2)
)));

/** Brings `terrain.roof` in line with the buildings, and with what of them stands on it; without any slab among them there is none. */
export function renewRoof(terrain: Terrain, buildings: readonly Building[]): void {
  if (!buildings.some(({ slabs }) => slabs)) return;
  const [bottom, top] = [new Uint8Array(MAP_W * MAP_D), new Uint8Array(MAP_W * MAP_D)];
  const hanging = buildings.filter(({ slabs, collapsed }) => slabs && !collapsed).flatMap((building) => {
    const { slabs = [], points = 0 } = building;
    const leftOf = (slab: Slab) => leftUntil(building, stagesOf(building).findIndex((stage) => stage.slabs.some((i) => slabs[i] === slab)));
    return hangingOf(building).map((slab) => ({ ...slab, points, left: leftOf(slab) }));
  });
  // What stands on a deck goes on from the top of that: the two are one column.
  for (const slab of hanging) for (const cell of slab.cells) [bottom[cell], top[cell]] = [slab.rides ? bottom[cell] : slab.bottom, slab.top];
  const falls = [
    ...buildings.filter(({ slabs }) => slabs).filter((building) => stageOf(building) < stagesOf(building).length).flatMap((building) => fallsOf(buildings, building, terrain)),
    ...strandingsOf(buildings, terrain),
  ];
  const drops = dropsOf(buildings, terrain);
  const decks = decksOf(buildings);
  // A new one: what a forecast has kept of an earlier moment stays as it was.
  terrain.roof = { bottom, top, slabs: hanging, falls, ...(drops.length > 0 && { drops }), ...(decks && { decks }), box: boxOf(hanging) };
}

/** Those that hang, by the place of each in this list. */
function decksOf(buildings: readonly Building[]): Decks | null {
  const [top, of, holds] = [new Uint8Array(MAP_W * MAP_D), new Int16Array(MAP_W * MAP_D).fill(-1), new Uint8Array(MAP_W * MAP_D)];
  let hangs = false;
  buildings.forEach((building, i) => {
    for (const slab of hangingOf(building)) {
      if (!slab.deck) continue;
      hangs = true;
      for (const cell of slab.cells) [top[cell], of[cell]] = [slab.top, i];
      for (const cell of building.holds ?? []) holds[cell] = 1;
    }
  });
  return hangs ? { top, of, holds } : null;
}

function boxOf(slabs: readonly Slab[]): Roof['box'] {
  const cells = slabs.flatMap((slab) => slab.cells);
  const around = (from: number[], to: number[]) => [Math.min(...from), Math.max(...to)] as const;
  const [xs, zs] = [cells.map((cell) => cell % MAP_W), cells.map((cell) => Math.floor(cell / MAP_W))];
  return {
    x: around(xs, xs.map((x) => x + 1)), y: around(slabs.map(({ bottom }) => bottom), slabs.map(({ top }) => top)), z: around(zs, zs.map((z) => z + 1)),
  };
}

/** Whether a slab lies between the ground of this cell and something at the height `y`. */
export const isSheltered = ({ roof }: Terrain, cell: number, y: number): boolean => (
  roof !== undefined && roof.top[cell] > 0 && y >= roof.top[cell]
);

/** Whether the tallest vehicle, or something of another height, has room at this height under what lies over the cell. */
export const hasRoom = ({ roof }: Pick<Terrain, 'roof'>, cell: number, y: number, tall = HEADROOM): boolean => (
  roof === undefined || roof.top[cell] === 0 || roof.bottom[cell] - y >= tall
);

/** Whether this place is inside of a slab: what has come there has struck that, and not the ground of the cell. */
export function isInSlab({ roof }: Pick<Terrain, 'roof'>, { x, y, z }: Vec3): boolean {
  if (!roof || !inMap(x, z)) return false;
  const cell = cellAt(x, z);
  return y >= roof.bottom[cell] && y < roof.top[cell];
}

/** The top of what is under something at this height: the slab when it is over that, or else the column; 0 off the map. */
export function topBelow(terrain: Terrain, x: number, y: number, z: number): number {
  if (!inMap(x, z)) return 0;
  const cell = cellAt(x, z);
  return isSheltered(terrain, cell, y) ? terrain.roof!.top[cell] : terrain.height[cell];
}

/** Where something on its way met a slab first, and with which side of that. */
export interface Touch {
  /** The share of the way, from 0 to 1. */
  share: number;
  /** On that side of it, still outside. */
  pos: Vec3;
  face: 'top' | 'bottom' | 'side';
  cell: number;
  /** The height of its top, and what it is of. */
  top: number;
  kind: Block;
}

const ASIDE = 1e-6; // blocks from the sides that count as a part of a slab to a place that is outside of it

/**
 * A part of a step: from one time to another. `after`: it begins only right after the first one, as something that comes down is
 * not in the slab at its top, but at once below that. `before`: it is over right before the second one.
 */
interface Span { from: number; after: boolean; to: number; before: boolean }

const ALWAYS: Span = { from: -Infinity, after: false, to: Infinity, before: false };

/** The part of both. Of two that begin at the same time the one that begins right after it is the later one. */
function shared(a: Span, b: Span): Span | null {
  const begins = a.from > b.from || (a.from === b.from && a.after) ? a : b;
  const ends = a.to < b.to || (a.to === b.to && a.before) ? a : b;
  const isOne = begins.from < ends.to || (begins.from === ends.to && !begins.after && !ends.before);
  return isOne ? { from: begins.from, after: begins.after, to: ends.to, before: ends.before } : null;
}

/**
 * When a coordinate is at `lo` or less than a block beyond it, in a step of so much `time`. Whether it is there as the step begins and
 * as it ends is told by the places alone, so that the next step, which begins there, says the same.
 */
function within(from: number, to: number, speed: number, time: number, lo: number): Span | null {
  const [starts, stays] = [from >= lo && from < lo + 1, to >= lo && to < lo + 1];
  if (speed === 0) return starts ? ALWAYS : null;
  const rises = speed > 0;
  if (rises ? from >= lo + 1 || to < lo : from < lo || to >= lo + 1) return null;
  const enters = starts ? -Infinity : Math.min(time, ((rises ? lo : lo + 1) - from) / speed);
  const leaves = stays ? Infinity : Math.min(time, ((rises ? lo + 1 : lo) - from) / speed);
  return {
    from: enters, after: !starts && !rises && !(stays && enters === time), to: leaves, before: !stays && (rises || leaves === time),
  };
}

/** When something that rises so fast, and is drawn down by `fall`, comes down to a height that it is over; never in a straight line that does not go down. */
export function comesDownTo(over: number, speed: number, fall: number): number {
  const root = Math.sqrt(Math.max(0, speed * speed + 2 * fall * over));
  if (speed < 0) return (2 * over) / (root - speed); // with no difference of two that are nearly the same
  return fall === 0 ? Infinity : (speed + root) / fall;
}

/** And when it comes up to one that it is `under`; Infinity when it does not get there. */
function comesUpTo(under: number, speed: number, fall: number): number {
  const square = speed * speed - 2 * fall * under;
  return speed > 0 && square >= 0 ? (2 * under) / (speed + Math.sqrt(square)) : Infinity;
}

/** The same as within() for the height, from `bottom` up to below `top`: once from below, and once from above, when it has been there. */
function atHeight(
  from: number, to: number, speed: number, time: number, fall: number, bottom: number, top: number,
): { up: Span | null; down: Span | null } {
  const [starts, stays] = [from >= bottom && from < top, to >= bottom && to < top];
  const passes = from >= top ? 0 : comesUpTo(top - from, speed, fall); // over its top
  const falls = stays ? Infinity : Math.min(time, comesDownTo(from - bottom, speed, fall));
  const out = { to: falls, before: falls === time };
  const rises = starts ? -Infinity : comesUpTo(bottom - from, speed, fall);
  const comes = comesDownTo(from - top, speed, fall);
  return {
    up: from >= top || (rises > time && !stays) ? null
      : { from: Math.min(time, rises), after: false, ...(passes <= time ? { to: passes, before: true } : out) },
    down: passes > time || (comes > time && !stays) ? null
      : { from: Math.min(time, comes), after: !(stays && comes >= time), ...out },
  };
}

/** Whether a step stays off all slabs because it is above, below or beside what holds them: it falls to where it ends, if at all. */
function isPast({ slabs, box: { x, y, z } }: Roof, from: Vec3, speed: Vec3, time: number, fall: number): boolean {
  if (slabs.length === 0) return true;
  const [dx, dy, dz] = [speed.x * time, speed.y * time, speed.z * time];
  return Math.min(from.y, from.y + dy - (fall * time * time) / 2) >= y[1] || Math.max(from.y, from.y + dy) < y[0]
    || Math.max(from.x, from.x + dx) < x[0] || Math.min(from.x, from.x + dx) >= x[1]
    || Math.max(from.z, from.z + dz) < z[0] || Math.min(from.z, from.z + dz) >= z[1];
}

/** The slab over a cell of which something at this height is a part, or is on: a deck, or what stands on that. */
const slabAt = ({ slabs }: Roof, cell: number, y: number): Slab => {
  const over = slabs.filter(({ cells }) => cells.includes(cell));
  return over.find(({ top }) => y <= top) ?? over.at(-1)!;
};

/**
 * The one test of whether something on its way meets a slab: the first that it comes into within `time`, by its speed and, in
 * the air, by the `fall` of a shot. It goes by the way itself and not by places on it, so the answer is the same however the way is
 * cut up into steps, and a corner that is only cut off, or touched, is met too. As for isSolid(), the underside and the sides at the
 * lower coordinates are a part of it, the top and the others are not: those are met as the way goes on from there. `face` is what it
 * has come through, of an edge the side that it is through last, and 'side' when it has been inside from the beginning.
 */
export function firstSlab({ roof }: Pick<Terrain, 'roof'>, from: Vec3, speed: Vec3, time = 1, fall = 0): Touch | null {
  if (!roof || isPast(roof, from, speed, time, fall)) return null; // asked at every step of every shot
  const touch = (first: number, cell: number, face: Touch['face'], pos: Vec3): Touch => ({
    share: first === 0 ? 0 : first / time, pos, face, cell, top: roof.top[cell], kind: slabAt(roof, cell, pos.y).kind,
  });
  if (!(time > 0)) return isInSlab({ roof }, from) ? touch(0, cellAt(from.x, from.z), 'side', { ...from }) : null; // it goes nowhere
  const heightAt = (t: number) => from.y + speed.y * t - (fall * t * t) / 2;
  const to = { x: from.x + speed.x * time, y: heightAt(time), z: from.z + speed.z * time };
  const step: Span = { from: 0, after: false, to: time, before: false };
  let first: Span | null = null;
  let at = -1;
  let through: 'top' | 'x' | 'z' | 'bottom' | null = null;
  const lastRow = Math.min(MAP_D - 1, Math.floor(Math.max(from.z, to.z)));
  for (let z = Math.max(0, Math.floor(Math.min(from.z, to.z))); z <= lastRow; z++) {
    const row = within(from.z, to.z, speed.z, time, z);
    if (!row) continue;
    const [x0, x1] = [from.x + speed.x * Math.max(0, row.from), from.x + speed.x * Math.min(time, row.to)];
    // One more to either side, as these may be rounded over the edge of a cell.
    const last = Math.min(MAP_W - 1, Math.floor(Math.max(x0, x1) + ASIDE));
    for (let x = Math.max(0, Math.floor(Math.min(x0, x1) - ASIDE)); x <= last; x++) {
      const cell = z * MAP_W + x;
      const [bottom, top] = [roof.bottom[cell], roof.top[cell]];
      if (top === 0) continue;
      const column = within(from.x, to.x, speed.x, time, x);
      const over = column && shared(column, row);
      const passes = over && shared(over, step);
      if (!passes) continue;
      const { up, down } = atHeight(from.y, to.y, speed.y, time, fall, bottom, top);
      const rising = up && shared(passes, up);
      const meets = rising ?? (down && shared(passes, down));
      if (!meets || (first && (meets.from > first.from || (meets.from === first.from && (meets.after || !first.after))))) continue;
      const begins = (of: Span | null) => of !== null && of.from === meets.from && of.after === meets.after;
      [first, at] = [meets, cell];
      through = !rising && begins(down) ? 'top' : begins(column) ? 'x' : begins(row) ? 'z' : rising && begins(up) ? 'bottom' : null;
    }
  }
  if (!first) return null;
  const pos = { x: from.x + speed.x * first.from, y: heightAt(first.from), z: from.z + speed.z * first.from };
  if (through === 'top') pos.y = roof.top[at];
  else if (through === 'bottom') pos.y = roof.bottom[at] - ASIDE;
  else if (through === 'x') pos.x = (at % MAP_W) + (speed.x > 0 ? -ASIDE : 1);
  else if (through === 'z') pos.z = Math.floor(at / MAP_W) + (speed.z > 0 ? -ASIDE : 1);
  return touch(first.from, at, through === 'top' || through === 'bottom' ? through : 'side', pos);
}

export const between = (from: Vec3, to: Vec3): Vec3 => ({ x: to.x - from.x, y: to.y - from.y, z: to.z - from.z });

/** Whether a slab is in the straight way from one place to another: from a blast to whom or what it would reach. */
export const isCovered = (terrain: Terrain, from: Vec3, to: Vec3): boolean => firstSlab(terrain, from, between(from, to)) !== null;

/** Whether the middle of the hull is under the slab, or under this piece of what falls. */
export const isUnder = ({ cells, bottom }: FallPart, { x, y, z }: Vec3): boolean => (
  y < bottom && inMap(x, z) && cells.includes(cellAt(x, z))
);

/** Whether it is under any piece of a fall, each by its own cells and height: the one question of whom a fall harms. */
export const isUnderFall = ({ parts }: Pick<Fall, 'parts'>, v: Vec3): boolean => parts.some((part) => isUnder(part, v));

/** Whether a blast at `pos` gets to the hull: near enough, and with no slab in the straight way to the middle of it. */
export const blastReaches = (terrain: Terrain, v: VehicleState, pos: Vec3, radius: number): boolean => (
  distanceToHull(v, pos) <= radius && !isCovered(terrain, pos, middleOfHull(v))
);
