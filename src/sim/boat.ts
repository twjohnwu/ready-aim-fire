// The boats that pass under an open drawbridge (drawbridge.ts). One is a column of metal over the cells it is on, takes
// points as a building does, and sinks with none left; it hurts nobody and digs nothing.
import type { MatchState, Vec3 } from '../contract';
import { distanceTo } from './bite';
import type { Stage } from './damage';
import { BOATS_MAX, isAfloat, settleBridge } from './drawbridge';

/** The cells of the boat that is there to be shot at. */
export const boatCells = ({ drawbridge, passage }: Pick<MatchState, 'drawbridge' | 'passage'>): readonly number[] => (
  drawbridge && passage && isAfloat(drawbridge, passage.boat) ? passage.boat.cells : []
);

/**
 * Takes points off the boat when a cell of it is within `radius`, once for a whole throw: `place` is its own in `struck`,
 * after the buildings and the spans. With the last of BOATS_MAX of them no opening comes any more that has not begun.
 */
export function strikeBoat(stage: Stage, place: number, pos: Vec3, radius: number, points: number, struck: Set<number>): void {
  const { state: { drawbridge, passage, turnNumber }, emit } = stage;
  if (!drawbridge || !passage || !isAfloat(drawbridge, passage.boat) || struck.has(place)) return;
  const { cells, lost } = passage.boat;
  if (!cells.some((cell) => distanceTo(cell, [pos.x, pos.z]) <= radius)) return;
  struck.add(place);
  passage.boat = { cells, lost: Math.min(drawbridge.boat.points, lost + points) };
  const left = drawbridge.boat.points - passage.boat.lost;
  if (left > 0) return emit({ type: 'boatHit', cells: [...cells], left });
  passage.sunk += 1;
  if (passage.sunk >= BOATS_MAX) passage.openings = passage.openings.filter(({ opens }) => opens <= turnNumber);
  settleBridge(stage);
  emit({ type: 'boatSunk', cells: [...cells], sunk: passage.sunk });
}
