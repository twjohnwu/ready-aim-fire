// The spans of bridges and the deep water of a map. A span loses points by the table of the buildings (collapse.ts), but no
// part of it: with none left all of it falls, and its cells are the water that was under it.
import { Block, MAP_W } from '../contract';
import type { MatchState, Span, Vec3, VehicleState } from '../contract';
import { distanceTo } from './bite';
import { VEHICLES } from './data';
import { cellAt, inMap, middleOf, standing } from './terrain';
import type { Spot, World3 } from './terrain';
import { isClear } from './train';
import * as trig from './trig';

/** Whole, with cracks, with a single point left, or gone. */
export type SpanStage = 'whole' | 'cracked' | 'bitten' | 'fallen';

export const pointsLeft = ({ points, lost }: Span): number => points - lost;

export function spanStage(span: Span): SpanStage {
  const left = pointsLeft(span);
  if (left === 0) return 'fallen';
  if (span.lost === 0) return 'whole';
  return left === 1 ? 'bitten' : 'cracked';
}

type Bridged = Pick<MatchState, 'spans'>;

/** The cells of a deck that are drawn with cracks: more of them the fewer points it has left. */
export function cracksOf(span: Span): number[] {
  const stage = spanStage(span);
  if (stage === 'whole' || stage === 'fallen') return [];
  return span.cells.filter((cell) => stage === 'bitten' || (cell + Math.floor(cell / MAP_W)) % 2 === 0);
}

/** The span on whose deck this place is; none once that has fallen. */
export function spanAt({ spans }: Bridged, { x, z }: Spot): Span | null {
  if (!spans || !inMap(x, z)) return null;
  const cell = cellAt(x, z);
  return spans.find((span) => pointsLeft(span) > 0 && span.cells.includes(cell)) ?? null;
}

/** Whether the water at this place, also that under a deck, is deep. */
export const isDeep = ({ deep }: Pick<MatchState, 'deep'>, { x, z }: Spot): boolean => (
  deep !== undefined && inMap(x, z) && deep.includes(cellAt(x, z))
);

export const isOnWater = ({ terrain }: Pick<MatchState, 'terrain'>, { x, z }: Spot): boolean => (
  inMap(x, z) && terrain.kind[cellAt(x, z)] === Block.Water
);

/** Whether this vehicle is lost because it has drowned: a wreck that burnt out stands on the ground. */
export const isDrowned = (state: Pick<MatchState, 'terrain'>, v: VehicleState): boolean => v.hp === 0 && isOnWater(state, v);

/**
 * Takes points off each span with a cell within `radius`, once for a whole throw. `struck` is that of the buildings: a
 * span has the place in it that it would have in their list, were it at the end of that. Those to `spare` are raised.
 * Returns those struck.
 */
export function strikeSpans(
  spans: readonly Span[], first: number, pos: Vec3, radius: number, points: number, struck: Set<number>, spare: readonly Span[] = [],
): Span[] {
  return spans.filter((span, i) => {
    if (span.unbreakable || spare.includes(span) || pointsLeft(span) === 0 || struck.has(first + i)) return false;
    if (!span.cells.some((cell) => distanceTo(cell, [pos.x, pos.z]) <= radius)) return false;
    struck.add(first + i);
    span.lost = Math.min(span.points, span.lost + points);
    return true;
  });
}

/** Makes these spans, and what stood on them, the water under them. */
export function sink({ terrain }: World3, spans: readonly Span[]): void {
  for (const { cells, under } of spans) {
    cells.forEach((cell, i) => {
      terrain.height[cell] = under[i];
      terrain.kind[cell] = Block.Water;
      terrain.crater[cell] = 0;
    });
  }
}

/**
 * Where a vehicle comes out of shallow water: the middle of the cell nearest to it on which it fits as one pushed by a train
 * does, and which `isFree`. Of two as near it is the first one. Null when there is none on the whole map.
 */
export function bankFor(world: World3, v: VehicleState, other: VehicleState, isFree: (spot: Spot) => boolean): Spot | null {
  const fits = standing(world.terrain, VEHICLES[v.id].radius);
  const away = (cell: number) => trig.hypot(middleOf(cell).x - v.x, middleOf(cell).z - v.z);
  const cells = [...world.terrain.height.keys()].sort((a, b) => away(a) - away(b) || a - b);
  const cell = cells.find((at) => {
    const { x, z } = middleOf(at);
    return fits(Math.floor(x), Math.floor(z)) && isClear(world, v, other, Math.floor(x), Math.floor(z)) && isFree({ x, z });
  });
  return cell === undefined ? null : middleOf(cell);
}
