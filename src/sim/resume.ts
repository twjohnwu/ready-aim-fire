// A match against the computer as one of its turns began, from which it can go on later in another page.
import { Block, type Barges, type Drawbridge, type Ferry, type MatchState, type Span, type Terrain, type VehicleId } from '../contract';
import { bargeColumns, visitAt } from './bargeplan';
import type { Barrage, Running } from './barrage';
import { SALVO_TURNS } from './barrage';
import { distanceTo } from './bite';
import { pointsOf } from './collapse';
import { columnsOf, isAfloat, openIn, placeOfBoat } from './drawbridge';
import type { Column } from './drawbridge';
import { deckAt, ferryColumns, spotAt } from './ferryplan';
import { cellsOfWreck, HELICOPTERS_MAX, isApartFrom, placesOf, WRECK_POINTS, WRECK_REACH, WRECK_TOP, wreckPlacesOf } from './helicopters';
import { unpackTerrain } from './snapshot';
import type { Snapshot } from './snapshot';
import type { Mind } from './tactics';
import { middleOf } from './terrain';
import type { GeneratedMap } from './terrain';
import type { Track } from './train';
import { isHullOver } from './vehicle';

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

const isSame = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((n, i) => n === b[i]);

/** Whether the ground has just these columns, which nothing but what moves there ever changes. */
const hasColumns = ({ height, kind, crater }: Terrain, columns: readonly Column[]): boolean => (
  columns.every((of) => height[of.cell] === of.height && kind[of.cell] === of.kind && !crater[of.cell])
);

/** Whether the bridge is open just in the turns of an opening, and with a boat then: afloat it is on its cells of this turn, sunken on those of this one or of one before. */
function isBridgeRight({ state, boatBefore, spans: lost }: Snapshot, bridge: Drawbridge, spans: readonly Span[], ground: Terrain): boolean {
  const { passage, turnNumber: now } = state;
  if (!passage) return false;
  const { openings, boat, sunk } = passage;
  const lasting = openIn(passage, now);
  const pending = openings.find(({ opens }) => opens > now);
  if (openings.length !== Number(!!lasting) + Number(!!pending) || openings[0] !== (lasting ?? pending)) return false;
  if ((boat === null) !== (lasting === undefined) || boatBefore !== (boat?.lost ?? 0)) return false;
  const afloat = isAfloat(bridge, boat) ? boat : null;
  if (boat && lasting) {
    const { points, places } = bridge.boat;
    const isThere = afloat ? isSame(boat.cells, placeOfBoat(bridge, lasting, now))
      : boat.lost === points && sunk > 0 && places.slice(0, now - lasting.opens + 1).some((cells) => isSame(boat.cells, cells));
    if (!isThere) return false;
  }
  return hasColumns(ground, columnsOf(bridge, spans.map((span, i) => ({ ...span, lost: lost[i] })), lasting !== undefined, afloat));
}

/** Whether the ferry is where it is in this turn, with the one aboard in the middle of its deck who is over that, and nobody else. */
function isFerryRight({ state }: Snapshot, ferry: Ferry, ground: Terrain): boolean {
  const { aboard, turnNumber: now } = state;
  if (!hasColumns(ground, ferryColumns(ferry, now))) return false;
  const deck = deckAt(ferry, now);
  if (!(['player', 'computer'] as const).every((side) => isHullOver(state[side], deck) === (aboard?.side === side))) return false;
  if (!aboard) return true;
  const { x, z } = spotAt(ferry, now);
  return aboard.since < now && state[aboard.side].x === x && state[aboard.side].z === z;
}

/** Whether the barges are there in the turns of a visit, with the stacks that these losses leave, and have lost none while they are away. */
function areBargesRight({ state: { stacks = [], turnNumber: now } }: Snapshot, barges: Barges, ground: Terrain): boolean {
  const isThere = visitAt(barges, now) !== null;
  return stacks.every((lost) => lost <= (isThere ? barges.points : 0)) && hasColumns(ground, bargeColumns(barges, isThere ? stacks : null));
}

/** Whether each helicopter hovers where one may, clear of the others and with a bomb that is on its way, and each wreck lies where one can have come down. */
function areHelicoptersRight({ state: { helicopters, salvos } }: Snapshot, world: GeneratedMap, barrages: readonly Barrage[], ground: Terrain): boolean {
  if (!helicopters) return true;
  const { up, wrecks, next } = helicopters;
  const falling = salvos.filter(({ barrage }) => barrages.some((of) => of.id === barrage && of.helicopters)).flatMap(({ cells }) => cells);
  const [air, beds] = [new Set(placesOf(world)), new Set(wreckPlacesOf(world))];
  if ((next === null) !== (up.length === HELICOPTERS_MAX)) return false;
  if (!up.every(({ cell, bomb }, i) => air.has(cell) && isApartFrom(cell, up.slice(0, i)) && (bomb === null || falling.includes(bomb)))) return false;
  const lying = wrecks.flatMap(cellsOfWreck);
  return new Set(lying).size === lying.length && wrecks.every((wreck) => {
    const { from, at, lost } = wreck;
    if (!air.has(from)) return false;
    if (at === null) return lost === 0;
    const { x, z } = middleOf(from);
    return beds.has(at) && distanceTo(at, [x, z]) <= WRECK_REACH
      && (lost === WRECK_POINTS || hasColumns(ground, cellsOfWreck(wreck).map((cell) => ({ cell, height: WRECK_TOP, kind: Block.Brick }))));
  });
}

/**
 * Whether this can be of the match that began as `first`, on this map: that it names nothing which that does not have, and that all that moves
 * over the map is where the turn has it. The shape of each part has been checked before. It does not look for what is only unlikely: a player
 * who cheats is alone with that.
 */
export function fitsMatch(
  { snapshot, mind }: Omit<TurnStart, 'told'>, first: Omit<Snapshot, 'terrain'>, world: GeneratedMap,
  { drawbridge, ferry, barges }: Pick<MatchState, 'drawbridge' | 'ferry' | 'barges'>,
  barrages: readonly Running<Barrage>[], tracks: readonly Running<Track>[],
): boolean {
  const { buildings, spans = [], terrain } = world;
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
  if (!spans.every(({ points }, i) => snapshot.spans[i] <= points) || state.stacks?.some((lost) => lost > barges!.points)) return false;
  const isSoon = (turn: number) => turn > now && turn <= now + SALVO_TURNS;
  if (new Set(salvos.map(({ barrage }) => barrage)).size !== salvos.length || !salvos.every(({ barrage, cells, lands, hidden }) => {
    const of = barrages.find(({ id }) => id === barrage);
    return of !== undefined && of.hidden === hidden && cells.length > 0 && cells.length <= of.shells && isSoon(lands);
  })) return false;
  if (!trains.every(({ track, arrives, direction, hidden }) => {
    const of = tracks.find(({ id }) => id === track);
    return of !== undefined && of.hidden === hidden && direction === (of.direction ?? direction) && isSoon(arrives);
  })) return false;
  if (passage?.openings.some(({ opens }) => opens > now + SALVO_TURNS)) return false;
  const ground = { ...terrain, height: terrain.height.slice(), kind: terrain.kind.slice(), crater: terrain.crater.slice() };
  unpackTerrain(snapshot.terrain, ground);
  if (drawbridge && !isBridgeRight(snapshot, drawbridge, spans, ground)) return false;
  if (ferry && !isFerryRight(snapshot, ferry, ground)) return false;
  if (barges && !areBargesRight(snapshot, barges, ground)) return false;
  if (!areHelicoptersRight(snapshot, world, barrages, ground)) return false;
  return [...snapshot.nextSalvos, ...snapshot.nextTrains].every((turn) => turn > now)
    && !(mind?.aimed && !barrages.some(({ id }) => id === mind.aimed!.barrage));
}
