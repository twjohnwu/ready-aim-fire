// The part of a building that one explosion takes, and whether any explosion can have taken a given part: a copy of a
// match is checked by that.
import { MAP_W } from '../contract';
import * as trig from './trig';

type Point = readonly [x: number, z: number];

/** Blocks² by which a place may be off a circle or line that it was reckoned to be on. */
const SLACK = 1e-9;
/** Blocks from such a place to the ones beside it: far more than the rounding, far less than any gap between two of them. */
const ASIDE = 1e-6;
/** So far to the side of the middle between two cells, both are still as near as in the middle: the rest is rounded off. */
const HAIR = 1e-9;
/** Parts of a block to which a place is rounded, as halves and quarters of one may be a digit off. */
const GRID = 1 << 20;

const middleOf = (cell: number): Point => [(cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5];

/** By the centre of the cell, whatever its height, as digCrater() has it. */
export function distanceTo(cell: number, [x, z]: Point): number {
  const [cx, cz] = middleOf(cell);
  return trig.hypot(cx - x, cz - z);
}

/**
 * What an explosion here takes of a building with these standing cells: those within `radius`, the nearest first and of
 * two as near the one that comes first on the map, but never more than half of them all.
 */
export function takenAt(place: Point, radius: number, cells: readonly number[]): number[] {
  const near = cells.map((cell) => ({ cell, away: distanceTo(cell, place) })).filter(({ away }) => away <= radius);
  near.sort((a, b) => a.away - b.away || a.cell - b.cell);
  return near.slice(0, Math.floor(cells.length / 2)).map(({ cell }) => cell);
}

/** A place at which an explosion with one of the radii takes just `gone` and leaves `left`, or null when there is none. */
export function placeOfBite(gone: readonly number[], left: readonly number[], radii: readonly number[]): Point | null {
  const cells = [...gone, ...left];
  const most = Math.floor(cells.length / 2);
  if (gone.length > most) return null;
  if (gone.length === 0) return most === 0 && cells.length > 0 ? middleOf(cells[0]) : null; // it reaches at least one
  const wanted = new Set(gone);
  const taken = gone.map(middleOf);
  for (const radius of radii) {
    const reach2 = 4 * radius * radius;
    if (taken.some((a, i) => taken.slice(0, i).some((b) => apart2(a, b) > reach2))) continue;
    // One that is farther than this from a cell that was taken is out of reach of any place that has that one in reach.
    const near = left.map(middleOf).filter((cell) => taken.every((other) => apart2(cell, other) <= reach2));
    // The geometry only proposes places; the rule itself decides.
    const place = (gone.length < most ? placesForAll(taken, near, radius) : placesForNearest(taken, near, radius)).find((p) => {
      if (gone.some((cell) => distanceTo(cell, p) > radius)) return false;
      const bite = takenAt(p, radius, cells);
      return bite.length === gone.length && bite.every((cell) => wanted.has(cell));
    });
    if (place) return place;
  }
  return null;
}

export const isBite = (gone: readonly number[], left: readonly number[], radii: readonly number[]): boolean => (
  placeOfBite(gone, left, radii) !== null
);

const apart2 = ([ax, az]: Point, [bx, bz]: Point): number => (ax - bx) * (ax - bx) + (az - bz) * (az - bz);
const rounded = ([x, z]: Point): Point => [Math.round(x * GRID) / GRID, Math.round(z * GRID) / GRID];

/**
 * Places to try for all `taken` within the radius and none of `near`. The circles around the cells divide the plane into
 * parts that take the same cells each. A part has a corner where two circles cross, and one of the four ways between
 * those leads into it, or it is a whole circle.
 */
function placesForAll(taken: readonly Point[], near: readonly Point[], radius: number): Point[] {
  const r2 = radius * radius;
  const places = [...taken];
  for (const { place, a, b } of crossings([...taken, ...near], radius)) {
    if (taken.some((t) => apart2(place, t) > r2 + SLACK)) continue;
    places.push(place, rounded(place));
    const [x, z] = place;
    const [sum, difference] = [[2 * x - a[0] - b[0], 2 * z - a[1] - b[1]], [b[0] - a[0], b[1] - a[1]]];
    for (const [dx, dz] of [sum, difference]) {
      const length = Math.sqrt(dx * dx + dz * dz);
      if (length < SLACK) continue; // the two only touch
      const [sx, sz] = [(dx / length) * ASIDE, (dz / length) * ASIDE];
      places.push([x + sx, z + sz], [x - sx, z - sz]);
    }
  }
  return places;
}

/**
 * Places to try for all `taken` within the radius and none of `near` closer than any of them. They are a convex area: the
 * middle of its corners is inside of it or, if it is cut off a circle by a single line, beside the inside.
 */
function placesForNearest(taken: readonly Point[], near: readonly Point[], radius: number): Point[] {
  const r2 = radius * radius;
  const [[x, z]] = taken;
  let area: Point[] = [[x - radius, z - radius], [x + radius, z - radius], [x + radius, z + radius], [x - radius, z + radius]];
  for (const t of taken) for (const n of near) area = closerTo(area, t, n);
  const corners = [
    ...taken, ...area, ...crossings(taken, radius).map(({ place }) => place),
    ...area.flatMap((from, i) => taken.flatMap((t) => onEdge(from, area[(i + 1) % area.length], t, r2))),
  ].filter((p) => {
    const farthest = Math.max(...taken.map((t) => apart2(p, t)));
    return farthest <= r2 + SLACK && near.every((n) => apart2(p, n) >= farthest - SLACK);
  });
  if (corners.length === 0) return [];
  const middle: Point = [
    corners.reduce((sum, p) => sum + p[0], 0) / corners.length, corners.reduce((sum, p) => sum + p[1], 0) / corners.length,
  ];
  const beside = [-ASIDE, 0, ASIDE].flatMap((dx) => [-ASIDE, 0, ASIDE].map((dz): Point => [middle[0] + dx, middle[1] + dz]));
  return [middle, ...beside, ...corners, ...[middle, ...corners].map(rounded)];
}

/** Where circles of this radius around two of the cells cross or touch. */
function crossings(cells: readonly Point[], radius: number): { place: Point; a: Point; b: Point }[] {
  const found: { place: Point; a: Point; b: Point }[] = [];
  cells.forEach((a, i) => {
    for (const b of cells.slice(0, i)) {
      const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
      const rest = (radius * radius) / (dx * dx + dz * dz) - 0.25;
      if (rest < 0) continue;
      const aside = Math.sqrt(rest) || HAIR; // when they only touch
      const [mx, mz] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      found.push({ place: [mx - dz * aside, mz + dx * aside], a, b }, { place: [mx + dz * aside, mz - dx * aside], a, b });
    }
  });
  return found;
}

/** The part of a convex area that is no farther from `a` than from `b`. */
function closerTo(area: Point[], a: Point, b: Point): Point[] {
  const over = area.map((p) => apart2(p, a) - apart2(p, b)); // linear in the place
  return area.flatMap((p, i) => {
    const next = (i + 1) % area.length;
    const kept = over[i] <= 0 ? [p] : [];
    if ((over[i] <= 0) === (over[next] <= 0)) return kept;
    const share = over[i] / (over[i] - over[next]);
    const [x, z] = area[next];
    return [...kept, [p[0] + (x - p[0]) * share, p[1] + (z - p[1]) * share] as const];
  });
}

/** Where the circle around a cell crosses the way between two places. */
function onEdge([x, z]: Point, [toX, toZ]: Point, [cx, cz]: Point, r2: number): Point[] {
  const [dx, dz] = [toX - x, toZ - z];
  const length2 = dx * dx + dz * dz;
  if (length2 === 0) return [];
  const middle = ((cx - x) * dx + (cz - z) * dz) / length2;
  const rest = middle * middle - (apart2([x, z], [cx, cz]) - r2) / length2;
  if (rest < 0) return [];
  return [middle - Math.sqrt(rest), middle + Math.sqrt(rest)]
    .filter((share) => share >= 0 && share <= 1)
    .map((share) => [x + dx * share, z + dz * share] as const);
}
