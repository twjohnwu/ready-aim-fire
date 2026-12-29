// What stands on a ground cell until something breaks it. MatchState.obstacles has at most one for each cell,
// in the order of the cells, so that one is found by its cell without a look at all of them.
import { MAP_D, MAP_W } from '../contract';
import type { BreakCause, HazardKind, MatchState, Obstacle, ObstacleKind, Side, Terrain, Vec3, VehicleState } from '../contract';
import { hitWheel } from './damage';
import type { Arena } from './damage';
import { hitPart, sideReach } from './hit';
import type { PartHit } from './hit';
import { HAZARD_HEIGHT, HAZARDS } from './kinds';
import { isCovered } from './roof';
import * as trig from './trig';

/** A square post about the middle of its cell, from the top of the column up: half its width, and its height. */
const SWORD = { half: 0.5, height: HAZARD_HEIGHT }; // the whole cell
export const OBSTACLE_SHAPE: Record<ObstacleKind, { half: number; height: number }> = {
  sword: SWORD,
  ...(Object.fromEntries(HAZARDS.map((kind) => [kind, SWORD])) as Record<HazardKind, typeof SWORD>),
};
const HALF_MAX = Math.max(...Object.values(OBSTACLE_SHAPE).map(({ half }) => half));
const TOUCH_STEP = 0.25; // blocks between the places of a post that a vehicle is checked at
const EDGE = 1e-9; // blocks; rounding must not leave out a cell that is met on its edge

export type Field = Pick<MatchState, 'terrain'> & { obstacles: readonly Obstacle[] };

/** As much of an arena as it takes to stand and to break them. */
export type Stand = Pick<Arena, 'emit'> & { state: Pick<MatchState, 'terrain' | 'obstacles'> };

/** Where the obstacle of this cell is in the list, or where it belongs. */
function place(obstacles: readonly Obstacle[], cell: number): number {
  let lo = 0;
  let hi = obstacles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (obstacles[mid].cell < cell) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function obstacleOn({ obstacles }: Field, cell: number): Obstacle | null {
  const found = obstacles[place(obstacles, cell)];
  return found?.cell === cell ? found : null;
}

/** The obstacles on the cells whose middle lies in this rectangle, in the order of the cells. */
function standingIn(state: Field, x0: number, x1: number, z0: number, z1: number): Obstacle[] {
  const { obstacles } = state;
  const found: Obstacle[] = [];
  const first = Math.max(0, Math.ceil(x0 - 0.5));
  const last = Math.min(MAP_W - 1, Math.floor(x1 - 0.5));
  for (let cz = Math.max(0, Math.ceil(z0 - 0.5)); cz <= Math.min(MAP_D - 1, Math.floor(z1 - 0.5)); cz++) {
    for (let i = place(obstacles, cz * MAP_W + first); i < obstacles.length && obstacles[i].cell <= cz * MAP_W + last; i++) {
      found.push(obstacles[i]);
    }
  }
  return found;
}

/** All that a vehicle can come against from where it is, or within so many blocks of a drive. */
export function obstaclesNear(state: Field, v: VehicleState, distance = 0): Obstacle[] {
  const reach = sideReach(v.id, HALF_MAX) + distance + EDGE;
  return standingIn(state, v.x - reach, v.x + reach, v.z - reach, v.z + reach);
}

function postOf(terrain: Terrain, { kind, cell }: Obstacle) {
  return {
    ...OBSTACLE_SHAPE[kind], x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5, base: terrain.height[cell],
  };
}

/** The height that none of them reaches above. */
export function highestTop({ terrain, obstacles }: Field): number {
  return obstacles.reduce((top, { kind, cell }) => Math.max(top, terrain.height[cell] + OBSTACLE_SHAPE[kind].height), 0);
}

/** `by`: the side whose doing it is, for the scenery that stands here. */
export function breakObstacle({ state, emit }: Stand, { cell }: Obstacle, cause: BreakCause, by: Side | null = null): void {
  const at = place(state.obstacles, cell);
  if (state.obstacles[at]?.cell !== cell) return;
  const [{ kind }] = state.obstacles.splice(at, 1);
  if (kind === 'sword') emit({ type: 'swordBroken', cell, cause });
  else emit({ type: 'sceneryBroken', ...(by && { side: by }), cell, kind, cause });
}

/** Puts one on the cell, unless one stands there. */
export function standObstacle(arena: Stand, kind: 'sword', cell: number): void {
  if (obstacleOn(arena.state, cell)) return;
  arena.state.obstacles.splice(place(arena.state.obstacles, cell), 0, { kind, cell });
  arena.emit({ type: 'swordLanded', cell });
}

/** Where something on its way met an obstacle first: the share of the way, from 0 to 1, and the place. */
export interface Met { obstacle: Obstacle; share: number; pos: Vec3 }

/** The share of the way at which one coordinate gets between `lo` and `hi`; below 0 when it starts there. */
export function entry(from: number, way: number, lo: number, hi: number): number {
  if (way === 0) return from >= lo && from <= hi ? -Infinity : Infinity;
  return ((way > 0 ? lo : hi) - from) / way;
}

/** And at which it gets out again. */
export function exit(from: number, way: number, lo: number, hi: number): number {
  return way === 0 ? Infinity : ((way > 0 ? hi : lo) - from) / way;
}

/**
 * The one test of whether something that moves meets an obstacle: the first that comes within `margin` blocks, on
 * every axis, of the straight way between two places. Its faces count as a part of it, and one around `from` is met
 * at once. Of two met at the same place it is the one on the lower cell. Breaks nothing.
 * Looks only at the cells that the way crosses, row by row.
 */
export function firstMet(state: Field, from: Vec3, to: Vec3, margin = 0): Met | null {
  if (state.obstacles.length === 0) return null; // asked at every step of every shot
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  if (!Number.isFinite(dx + dy + dz + margin)) return null; // every comparison below is false for NaN
  const reach = HALF_MAX + margin + EDGE;
  let obstacle: Obstacle | null = null;
  let share = Infinity;
  const firstRow = Math.max(0, Math.ceil(Math.min(from.z, to.z) - reach - 0.5));
  const lastRow = Math.min(MAP_D - 1, Math.floor(Math.max(from.z, to.z) + reach - 0.5));
  for (let cz = firstRow; cz <= lastRow; cz++) {
    // The part of the way that is in reach of this row, and from it the cells.
    const all = firstRow === lastRow;
    const x0 = all ? from.x : from.x + dx * Math.max(0, entry(from.z, dz, cz + 0.5 - reach, cz + 0.5 + reach));
    const x1 = all ? to.x : from.x + dx * Math.min(1, exit(from.z, dz, cz + 0.5 - reach, cz + 0.5 + reach));
    const last = Math.min(MAP_W - 1, Math.floor(Math.max(x0, x1) + reach - 0.5));
    for (let cx = Math.max(0, Math.ceil(Math.min(x0, x1) - reach - 0.5)); cx <= last; cx++) {
      const found = obstacleOn(state, cz * MAP_W + cx);
      if (!found) continue;
      const { x, z, base, half, height } = postOf(state.terrain, found);
      const wide = half + margin;
      const low = base - margin;
      const high = base + height + margin;
      const enters = Math.max(
        0, entry(from.x, dx, x - wide, x + wide), entry(from.y, dy, low, high), entry(from.z, dz, z - wide, z + wide),
      );
      const leaves = Math.min(
        1, exit(from.x, dx, x - wide, x + wide), exit(from.y, dy, low, high), exit(from.z, dz, z - wide, z + wide),
      );
      if (enters > leaves || enters >= share) continue;
      obstacle = found;
      share = enters;
    }
  }
  return obstacle && { obstacle, share, pos: { x: from.x + dx * share, y: from.y + dy * share, z: from.z + dz * share } };
}

/** The part of the vehicle at the end of a step, unless what was `met` on the way there, a slab too, came before the vehicle. */
export function hitBefore(met: Pick<Met, 'pos'> | null, v: VehicleState, p: Vec3, margin = 0): PartHit | null {
  const part = hitPart(v, p, margin);
  return part && met && !hitPart(v, met.pos, margin) ? null : part;
}

/** Breaks all that the way between two places meets, in the order in which it meets them. */
export function breakMet(arena: Arena, from: Vec3, to: Vec3, cause: BreakCause, margin = 0, by: Side | null = null): void {
  for (let met = firstMet(arena.state, from, to, margin); met; met = firstMet(arena.state, from, to, margin)) {
    breakObstacle(arena, met.obstacle, cause, by);
  }
}

export function breakInBlast(arena: Arena, pos: Vec3, radius: number, by: Side | null = null): void {
  const { state } = arena;
  if (radius <= 0 || state.obstacles.length === 0) return;
  const reach = radius + HALF_MAX;
  for (const obstacle of standingIn(state, pos.x - reach, pos.x + reach, pos.z - reach, pos.z + reach)) {
    const { x, z, base, half, height } = postOf(state.terrain, obstacle);
    const dx = Math.max(Math.abs(pos.x - x) - half, 0);
    const dy = Math.max(base - pos.y, 0, pos.y - base - height);
    const dz = Math.max(Math.abs(pos.z - z) - half, 0);
    if (trig.hypot(dx, dy, dz) <= radius && !isCovered(state.terrain, pos, { x, y: base, z })) breakObstacle(arena, obstacle, 'blast', by);
  }
}

/** A crater takes away what stood on the cells it was dug in, and a train what stood on its track. */
export function breakOnCells(arena: Arena, cells: readonly number[], cause: BreakCause = 'crater', by: Side | null = null): void {
  for (const cell of cells) {
    const obstacle = obstacleOn(arena.state, cell);
    if (obstacle) breakObstacle(arena, obstacle, cause, by);
  }
}

/** The part of the vehicle that is against the post, a wheel or track before any other; null when none is. */
function contact(v: VehicleState, terrain: Terrain, obstacle: Obstacle): PartHit | null {
  const { x, z, base, half, height } = postOf(terrain, obstacle);
  let touched: PartHit | null = null;
  for (let rise = 0; rise <= height; rise += TOUCH_STEP) {
    const part = hitPart(v, { x, y: base + rise, z }, half);
    if (part?.wheel !== undefined) return part;
    touched ??= part;
  }
  return touched;
}

/** The cells of those that the vehicle is against. */
export const touchedBy = (state: Field, v: VehicleState): number[] => (
  obstaclesNear(state, v).filter((obstacle) => contact(v, state.terrain, obstacle)).map(({ cell }) => cell)
);

/**
 * After a vehicle has driven, or a crater has let it down: it breaks what it is against, but for what stands on the cells to
 * `spare`, unharmed except for a wheel that did the breaking. `by`: as for breakObstacle(); of a drive it is the driver.
 */
export function trample(
  arena: Stand, v: VehicleState, cause: BreakCause = 'vehicle', by: Side | null = v.side, spare: readonly number[] = [],
): void {
  const { state } = arena;
  if (state.obstacles.length === 0) return;
  for (const obstacle of obstaclesNear(state, v)) {
    if (spare.includes(obstacle.cell)) continue;
    const part = contact(v, state.terrain, obstacle);
    if (!part) continue;
    breakObstacle(arena, obstacle, cause, by);
    if (part.wheel !== undefined) hitWheel(arena, v, part.wheel);
  }
}
