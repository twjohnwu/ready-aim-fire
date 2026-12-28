// The spans of bridges and the deep water of a map. A span loses points by the table of the buildings (collapse.ts), but no
// part of it: with none left all of it falls, and its cells are the water that was under it.
import { Block, MAP_D, MAP_W } from '../contract';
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
 * The cells of the ground on which a vehicle fits, by how far it is over that alone from the one that it is over: that one, those that are one
 * step from it, two, and so on, each ring by the numbers of the cells. What is behind a wall comes as late as the way around that is long.
 * Where it does not fit where it is, it gets to where it does over the others. After all of these it is from the nearest one of `cells` to which
 * none of those ways leads, and so on until none is left.
 */
export function* landFrom({ terrain }: World3, v: VehicleState, cells: readonly number[]): Generator<number[]> {
  const fits = standing(terrain, VEHICLES[v.id].radius);
  const isFit = (cell: number) => fits(cell % MAP_W, Math.floor(cell / MAP_W));
  const isDry = (cell: number) => terrain.kind[cell] !== Block.Water;
  const known = new Set<number>();
  for (let first: number | undefined = cellAt(v.x, v.z); first !== undefined; first = nearestTo(v, cells.filter((cell) => !known.has(cell) && isFit(cell))).at(0)) {
    known.add(first);
    for (let ring: number[] = [first]; ring.length > 0;) {
      const fit = ring.filter(isFit);
      if (fit.length > 0) yield fit.sort((a, b) => a - b);
      const next: number[] = [];
      for (const cell of ring) {
        const x = cell % MAP_W;
        const isOut = isFit(cell); // from there on only where it fits
        for (const to of [...(x > 0 ? [cell - 1] : []), ...(x < MAP_W - 1 ? [cell + 1] : []), cell - MAP_W, cell + MAP_W]) {
          if (to < 0 || to >= MAP_W * MAP_D || known.has(to) || Math.abs(terrain.height[to] - terrain.height[cell]) > 1 || !isDry(to) || (isOut && !isFit(to))) continue;
          known.add(to);
          next.push(to);
        }
      }
      ring = next;
    }
  }
}

/** These cells, the one whose middle is the nearest first; of two as near the first one. */
function nearestTo(v: Spot, cells: Iterable<number>): number[] {
  const away = (cell: number) => trig.hypot(middleOf(cell).x - v.x, middleOf(cell).z - v.z);
  return [...cells].sort((a, b) => away(a) - away(b) || a - b);
}

/** Whether a vehicle can be set down in the middle of a cell: where it fits as one pushed by a train does, and which `isFree`. */
export function mayBeSetDown(world: World3, v: VehicleState, other: VehicleState, isFree: (spot: Spot) => boolean): (cell: number) => boolean {
  const fits = standing(world.terrain, VEHICLES[v.id].radius);
  return (cell) => {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    return fits(x, z) && isClear(world, v, other, x, z) && isFree(middleOf(cell));
  };
}

/**
 * Where a vehicle comes out of shallow water, or down from a deck when no way from under that leads to a free place: the middle of the cell
 * nearest to it on which it mayBeSetDown(). Of two as near it is the first one. Null when there is none on the whole map.
 */
export function bankFor(world: World3, v: VehicleState, other: VehicleState, isFree: (spot: Spot) => boolean): Spot | null {
  const cell = nearestTo(v, world.terrain.height.keys()).find(mayBeSetDown(world, v, other, isFree));
  return cell === undefined ? null : middleOf(cell);
}
