// Trains that a map sends over its tracks. A run is drawn, announced and kept in the match as a salvo is (see barrage.ts);
// when it comes the whole of it is over at once: no shot can hit a train, and nothing waits for one. A tram and a wave of
// scooters are runs like it, by numbers of their own (RUNS).
import { Block, MAP_D, MAP_W } from '../contract';
import type { RunKind, TrainRun, VehicleState } from '../contract';
import { GUARDED_ROUNDS, firstDraw, ROUND_TURNS, SALVO_TURNS } from './barrage';
import type { Running, Scheduled } from './barrage';
import { BASE_DAMAGE } from './damage';
import { VEHICLES } from './data';
import { isApart } from './deck';
import { reachesTrack } from './maps/builder';
import { randInt } from './rng';
import type { Rng } from './rng';
import { standing } from './terrain';
import type { Spot, World3 } from './terrain';
import * as trig from './trig';
import { canStand, distanceToCell, refreshVehicle } from './vehicle';

/** A straight track from one edge of the field to the other. */
export interface Track extends Scheduled {
  /** The axis that its trains run along. */
  along: 'x' | 'z';
  /** The rows of cells that it takes, or the columns when it runs along z; both ends included. */
  lanes: readonly [first: number, last: number];
  /** What runs there; a train when it is left out. */
  kind?: Exclude<RunKind, 'train'>;
  /** The only way that it runs; else each run draws its own. */
  direction?: TrainRun['direction'];
}

/** What sets one kind of run apart from another. */
interface RunRules {
  damage: number;
  /**
   * How it pushes whom it hits along the track, and so takes the next move from it. 'clear': to the first place that is free at
   * least PUSH_LEAST blocks on, past what stands before that; without one it stays, and may drive. 'shove': as far as nothing is
   * in its way, SHOVE_MOST blocks at most; it may not drive then, though it could not be moved at all.
   */
  pushes: 'clear' | 'shove' | null;
  /** Whether it breaks the swords, scenery, trees and fuel tanks on its track. */
  breaks: boolean;
  /** Whether the computer on hell knows of one that nobody is told of. */
  foresees: boolean;
}

export const RUNS: Record<RunKind, RunRules> = {
  train: { damage: BASE_DAMAGE.shell, pushes: 'clear', breaks: true, foresees: false },
  tram: { damage: 500, pushes: 'shove', breaks: true, foresees: true },
  scooters: { damage: 300, pushes: null, breaks: false, foresees: true }, // they weave between all that stands there
};

export const rulesOf = ({ kind }: Pick<Track, 'kind'>): RunRules => RUNS[kind ?? 'train'];
/** For an event that tells of a run on this track. */
export const kindIn = ({ kind }: Pick<Track, 'kind'>): Pick<Track, 'kind'> => (kind ? { kind } : {});

/** The first turn as which begins a train may come: none does in the rounds in which the starts are guarded from salvos. */
export const FIRST_TRAIN = GUARDED_ROUNDS * ROUND_TURNS + 1;
/** A vehicle is pushed at least this far, in blocks. */
export const PUSH_LEAST = 3;
/** And shoved so far at most, by steps of so many blocks, which a double holds exactly. */
export const SHOVE_MOST = 3;
const SHOVE_STEP = 0.125;

/** The first turn as which begins a run on this track can be drawn, whatever the rolls. */
export const earliestDraw = ({ rounds: [least] }: Track): number => Math.max(FIRST_TRAIN - SALVO_TURNS, 1 - SALVO_TURNS + ROUND_TURNS * least);

/** And the first turn as which begins one can come. */
export const earliestRun = (track: Track): number => earliestDraw(track) + SALVO_TURNS;

/** The turn as which begins the first run on a track is drawn. */
export const firstRun = (track: Track, rng: Rng): number => Math.max(FIRST_TRAIN - SALVO_TURNS, firstDraw(track, rng));

/** The run drawn as `turn` begins, on one of the tracks that are `due`: which one, then which way if the track leaves that open. */
export function drawRun(due: readonly Running<Track>[], turn: number, rng: Rng): TrainRun {
  const { id, hidden, direction } = due[randInt(rng, 0, due.length - 1)];
  return { track: id, direction: direction ?? (randInt(rng, 0, 1) === 0 ? 1 : -1), arrives: turn + SALVO_TURNS, hidden };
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

/**
 * Where a shove leaves this vehicle: straight along the track from where it stands, step by step for as long as it could drive
 * there itself, whatever is left of its wheels and energy, with the whole of its hull clear of what stands there and of the other
 * vehicle on all of the way. It is where it was when the first step is one too many.
 */
export function shovedTo(
  { terrain, ground }: World3, v: VehicleState, other: VehicleState, { along }: Track, direction: TrainRun['direction'], walls: readonly number[] = [],
): Spot {
  const probe = { ...v };
  for (let step = 1; step <= SHOVE_MOST / SHOVE_STEP; step++) {
    const to = { x: v.x, z: v.z };
    to[along] += direction * step * SHOVE_STEP;
    if (!canStand(probe, other, terrain, walls, to.x, to.z) || brushes(probe, other, along, to)) break;
    const was = { ...probe };
    Object.assign(probe, to);
    refreshVehicle(probe, terrain);
    if (isInto({ terrain, ground }, probe, was)) return { x: was.x, z: was.z };
  }
  return { x: probe.x, z: probe.z };
}

/** Whether it comes nearer to the other vehicle than their hulls allow anywhere on this straight step, though it may end beyond that. */
function brushes(v: VehicleState, other: VehicleState, along: Track['along'], to: Spot): boolean {
  const from = { x: v.x, z: v.z };
  const [least, most] = [Math.min(from[along], to[along]), Math.max(from[along], to[along])];
  const nearest = { ...from, [along]: Math.min(most, Math.max(least, other[along])) };
  const gapAt = ({ x, z }: Spot) => trig.hypot(x - other.x, z - other.z);
  const gap = gapAt(nearest);
  return gap < VEHICLES[v.id].radius + VEHICLES[other.id].radius && gap < gapAt(from) && !isApart(v, other);
}

/**
 * Whether its hull is over something on the ground of the map that is more than a block higher than it stands: the slope that a drive
 * may lead up under the far part of a hull is none there. What was too high for it already where it was, only stops it from coming
 * closer; not so what has only become that as it came down a block, into a crater.
 */
function isInto({ terrain: { height }, ground }: World3, v: VehicleState, was: Spot & Pick<VehicleState, 'y'>): boolean {
  const { radius } = VEHICLES[v.id];
  for (let cz = Math.max(0, Math.floor(v.z - radius)); cz <= Math.min(MAP_D - 1, Math.floor(v.z + radius)); cz++) {
    for (let cx = Math.max(0, Math.floor(v.x - radius)); cx <= Math.min(MAP_W - 1, Math.floor(v.x + radius)); cx++) {
      const cell = cz * MAP_W + cx;
      if (height[cell] <= ground[cell] || height[cell] <= v.y + 1) continue;
      const distance = distanceToCell(v.x, v.z, cx, cz);
      if (distance < radius && (height[cell] <= was.y + 1 || distance < distanceToCell(was.x, was.z, cx, cz))) return true;
    }
  }
  return false;
}

/** Whether a shove this way can have taken a vehicle from one place to the other, for all that may have been in its way. */
export const isShoveFrom = ({ along }: Track, direction: TrainRun['direction'], from: Spot, to: Spot): boolean => {
  const across = along === 'x' ? 'z' : 'x';
  const steps = Math.round((direction * (to[along] - from[along])) / SHOVE_STEP);
  return to[across] === from[across] && steps >= 0 && steps <= SHOVE_MOST / SHOVE_STEP && to[along] === from[along] + direction * steps * SHOVE_STEP;
};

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
