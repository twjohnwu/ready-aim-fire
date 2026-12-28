// Trains that a map sends over its tracks. A run is drawn, announced and kept in the match as a salvo is (see barrage.ts);
// when it comes the whole of it is over at once: no shot can hit a train, and nothing waits for one.
import { Block, MAP_D, MAP_W } from '../contract';
import type { TrainRun, VehicleState } from '../contract';
import { GUARDED_ROUNDS, firstDraw, ROUND_TURNS, SALVO_TURNS } from './barrage';
import type { Running, Scheduled } from './barrage';
import { VEHICLES } from './data';
import { isApart } from './deck';
import { reachesTrack } from './maps/builder';
import { randInt } from './rng';
import type { Rng } from './rng';
import { standing } from './terrain';
import type { Spot, World3 } from './terrain';
import * as trig from './trig';
import { distanceToCell } from './vehicle';

/** A straight track from one edge of the field to the other. */
export interface Track extends Scheduled {
  /** The axis that its trains run along. */
  along: 'x' | 'z';
  /** The rows of cells that it takes, or the columns when it runs along z; both ends included. */
  lanes: readonly [first: number, last: number];
}

/** The first turn as which begins a train may come: none does in the rounds in which the starts are guarded from salvos. */
export const FIRST_TRAIN = GUARDED_ROUNDS * ROUND_TURNS + 1;
/** A vehicle is pushed at least this far, in blocks. */
export const PUSH_LEAST = 3;

/** The turn as which begins the first run on a track is drawn. */
export const firstRun = (track: Track, rng: Rng): number => Math.max(FIRST_TRAIN - SALVO_TURNS, firstDraw(track, rng));

/** The run drawn as `turn` begins, on one of the tracks that are `due`: which one, then which way. */
export function drawRun(due: readonly Running<Track>[], turn: number, rng: Rng): TrainRun {
  const { id, hidden } = due[randInt(rng, 0, due.length - 1)];
  return { track: id, direction: randInt(rng, 0, 1) === 0 ? 1 : -1, arrives: turn + SALVO_TURNS, hidden };
}

/** Whether a vehicle whose hull has its middle here stands on the track. */
export const isOnTrack = (track: Track, { x, z }: Spot): boolean => reachesTrack(track, Math.floor(x), Math.floor(z));

/** The cells of the track in the order in which a train reaches them. */
export function cellsOf({ along, lanes: [first, last] }: Track, direction: TrainRun['direction']): number[] {
  const length = along === 'x' ? MAP_W : MAP_D;
  const cells: number[] = [];
  for (let i = 0; i < length; i++) {
    const at = direction > 0 ? i : length - 1 - i;
    for (let lane = first; lane <= last; lane++) cells.push(along === 'x' ? lane * MAP_W + at : at * MAP_W + lane);
  }
  return cells;
}

/** How far along the track a place is. */
export const placeAlong = ({ along }: Track, { x, z }: Spot): number => (along === 'x' ? x : z);

/**
 * Where a train pushes this vehicle: along its own lane, to the middle of the first cell at least PUSH_LEAST blocks on where
 * it fits. Null when there is none before the edge of the field, or before water: it is not pushed into that, nor across it.
 */
export function pushedTo(world: World3, v: VehicleState, other: VehicleState, track: Track, direction: TrainRun['direction']): Spot | null {
  const { along } = track;
  const fits = standing(world.terrain, VEHICLES[v.id].radius);
  const lane = Math.floor(along === 'x' ? v.z : v.x);
  const from = placeAlong(track, v);
  const length = along === 'x' ? MAP_W : MAP_D;
  const first = direction > 0 ? Math.ceil(from + PUSH_LEAST - 0.5) : Math.floor(from - PUSH_LEAST - 0.5);
  for (let at = Math.floor(from) + direction; at >= 0 && at < length; at += direction) {
    const [cx, cz] = along === 'x' ? [at, lane] : [lane, at];
    if (world.terrain.kind[cz * MAP_W + cx] === Block.Water) return null;
    if ((at - first) * direction < 0) continue; // not far enough
    if (fits(cx, cz) && isClear(world, v, other, cx, cz)) return { x: cx + 0.5, z: cz + 0.5 };
  }
  return null;
}

/** Whether no building, tree or other vehicle is under its hull in the middle of this cell; rubble can be stood on. */
export function isClear({ terrain, ground }: World3, v: VehicleState, other: VehicleState, cx: number, cz: number): boolean {
  const { radius } = VEHICLES[v.id];
  const [x, z] = [cx + 0.5, cz + 0.5];
  const isBeside = trig.hypot(x - other.x, z - other.z) < radius + VEHICLES[other.id].radius;
  if (isBeside && !isApart({ y: terrain.height[cz * MAP_W + cx] }, other)) return false;
  for (let nz = Math.max(0, Math.floor(z - radius)); nz <= Math.min(MAP_D - 1, Math.floor(z + radius)); nz++) {
    for (let nx = Math.max(0, Math.floor(x - radius)); nx <= Math.min(MAP_W - 1, Math.floor(x + radius)); nx++) {
      const cell = nz * MAP_W + nx;
      const stands = terrain.height[cell] > ground[cell] && terrain.kind[cell] !== Block.Rubble;
      if (stands && distanceToCell(x, z, nx, nz) < radius) return false;
    }
  }
  return true;
}
