// A match against the computer as one of its turns began, from which it can go on later in another page.
import type { VehicleId } from '../contract';
import type { Barrage, Running } from './barrage';
import { SALVO_TURNS } from './barrage';
import { pointsOf } from './collapse';
import type { Snapshot } from './snapshot';
import type { Mind } from './tactics';
import type { GeneratedMap } from './terrain';
import type { Track } from './train';

/**
 * The match once the map has done all that it does as a turn begins, and before the side on turn has done anything: also before the roll for a
 * breakdown, and before the computer has made a plan. It is plain data.
 */
export interface TurnStart {
  snapshot: Snapshot;
  /** What the hard and the hell computer remember; null on easy. */
  mind: Mind | null;
  /** How many of the events of the step in which it began came before this. */
  told: number;
}

/** No match gets near this: from SUDDEN_DEATH_ROUND on every map is shelled. */
const TURNS_MAX = 100_000;

const sameKeys = (a: object, b: object): boolean => (
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => Object.hasOwn(b, key))
);
const isVehicleOf = (picked: VehicleId, id: VehicleId): boolean => id === picked || (picked === 'runner' && id === 'runnerBike');

/**
 * Whether this can be of the match that began as `first`, on this map: that it names nothing which that does not have. The shape of each part
 * has been checked before. It does not look for what is only unlikely: a player who cheats is alone with that.
 */
export function fitsMatch(
  { snapshot, mind }: Omit<TurnStart, 'told'>, first: Omit<Snapshot, 'terrain'>, { buildings, spans = [], barges, terrain }: GeneratedMap,
  barrages: readonly Running<Barrage>[], tracks: readonly Running<Track>[],
): boolean {
  const { terrain: _, ...rest } = snapshot;
  const { state } = snapshot;
  const { turnNumber: now, salvos, trains, passage } = state;
  if (!sameKeys(rest, first) || !sameKeys(state, first.state)) return false; // each map has records of its own
  if (state.map !== first.state.map || state.difficulty !== first.state.difficulty || (mind === null) !== (state.difficulty === 'easy')) return false;
  if (state.phase !== 'move' || now > TURNS_MAX || snapshot.driven) return false;
  const lists = ['lost', 'lostBefore', 'spans', 'spansBefore', 'nextSalvos', 'nextTrains', 'stacksBefore'] as const;
  if (lists.some((name) => snapshot[name]?.length !== first[name]?.length) || state.stacks?.length !== first.state.stacks?.length) return false;
  if (!(['player', 'computer'] as const).every((side) => {
    const { id, deck } = state[side];
    return isVehicleOf(first.state[side].id, id) && (deck === undefined || terrain.roof?.decks?.of.includes(deck));
  })) return false;
  const down = new Set(snapshot.collapsed);
  if (snapshot.collapsed.some((i) => i >= buildings.length)) return false;
  // One may be down with points left, as what stood under it is gone.
  if (!buildings.every((building, i) => snapshot.lost[i] < pointsOf(building) || (snapshot.lost[i] === pointsOf(building) && down.has(i)))) return false;
  if (!spans.every(({ points }, i) => snapshot.spans[i] <= points) || state.stacks?.some((lost) => lost > barges!.layout.points)) return false;
  const isSoon = (turn: number) => turn > now && turn <= now + SALVO_TURNS;
  if (new Set(salvos.map(({ barrage }) => barrage)).size !== salvos.length || !salvos.every(({ barrage, cells, lands, hidden }) => {
    const of = barrages.find(({ id }) => id === barrage);
    return of !== undefined && of.hidden === hidden && cells.length <= of.shells && isSoon(lands);
  })) return false;
  if (!trains.every(({ track, arrives }) => tracks.some(({ id }) => id === track) && isSoon(arrives))) return false;
  if (passage?.openings.some(({ opens }) => opens > now + SALVO_TURNS)) return false;
  return [...snapshot.nextSalvos, ...snapshot.nextTrains].every((turn) => turn > now)
    && !(mind?.aimed && !barrages.some(({ id }) => id === mind.aimed!.barrage));
}
