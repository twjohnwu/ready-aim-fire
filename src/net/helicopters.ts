// Whether the helicopters in a copy of a match can be: the copy comes from the other device, which is not trusted. They move only on hell,
// and no match between two humans is that, so there each stays where it came until it is shot down.
import { Block, type Helicopters, type HelicopterWreck, type Salvo, type Terrain } from '../contract';
import type { Snapshot } from '../sim';
import { type Barrage, ROUND_TURNS, runningIn } from '../sim/barrage';
import { distanceTo } from '../sim/bite';
import {
  APART, ARRIVAL_TURNS, bombCells, cellsOfWreck, HELICOPTERS_MAX, isApartFrom, placesOf, replacedAt, under, WRECK_POINTS, WRECK_REACH, WRECK_TOP, wreckPlacesOf,
} from '../sim/helicopters';
import { type GeneratedMap, LARGE_CRATER_DEPTH, middleOf, SHALLOW_CRATER_DEPTH } from '../sim/terrain';

/**
 * More new wrecks than a repair can find. The last match alike is at most 11 s old by KEEP and REPAIR_WINDOW of the lockstep, so that 11 throws can have
 * settled since (SETTLE_TIME); no side goes without one for more than two turns on end, so those are under 40 turns: 10 more come than the 3 there were.
 */
const NEW_WRECKS_MAX = 16;

/** What is known of an earlier moment; `helicopters` is null at the beginning, before the first one comes. */
export interface EarlierHelicopters {
  turnNumber: number;
  /** The throw of that turn is over. */
  spent: boolean;
  helicopters: Helicopters | null;
  salvos: readonly Salvo[];
  terrain: Terrain;
}

/** What the throws since then can have done, as the caller knows them. */
export interface Throws {
  /** The points that the throw of this turn takes off what it reaches, 0 before it; and the one of the turn before. */
  points: number;
  pointsBefore: number;
  /** How many helicopters the throw of this turn can have brought down so far: 0 before it. And the one of the turn before. */
  down: number;
  downBefore: number;
  /** How many salvos that landed as this turn began can have struck something on these cells. */
  salvosOn: (cells: readonly number[]) => number;
}

/** The barrage that helicopters drop in this match, if any. */
const droppedIn = ({ barrages }: Pick<GeneratedMap, 'barrages'>, state: Snapshot['state']): Barrage | undefined => (
  runningIn(barrages, state).find(({ helicopters }) => helicopters)
);

/** The cells of all wrecks, those that are rubble too: what these are by now is for areHelicoptersOf() to say. */
export const cellsOfWrecks = ({ helicopters }: Pick<Snapshot['state'], 'helicopters'>): number[] => (helicopters?.wrecks ?? []).flatMap(cellsOfWreck);

/** Whether there are no more wrecks than can have come since `then`: asked before any other look at them, as each is held against all the others there. */
export const areWrecksFew = ({ helicopters }: Pick<Snapshot['state'], 'helicopters'>, then: Pick<EarlierHelicopters, 'helicopters'>): boolean => (
  (helicopters?.wrecks.length ?? 0) <= (then.helicopters?.wrecks.length ?? 0) + NEW_WRECKS_MAX
);

/**
 * Whether the helicopters of the map are where they can be, as many as have come and not been shot down since `then`, each with its bomb near
 * enough and in the salvo that is on its way; and whether each wreck is of one that was there to be shot down, and is what its points say.
 */
export function areHelicoptersOf(world: GeneratedMap, now: Terrain, { state }: Snapshot, then: EarlierHelicopters, throws: Throws): boolean {
  const { helicopters: of, turnNumber: turn, phase, salvos } = state;
  const barrage = droppedIn(world, state);
  if (!barrage || !of) return !barrage && !of;
  const { up, wrecks } = of;
  const places = new Set(placesOf(world));
  if (up.length > HELICOPTERS_MAX || !up.every(({ cell }, i) => places.has(cell) && isApartFrom(cell, up.slice(0, i)))) return false;

  // Each has dropped its bomb as the round began, unless the match ended just then.
  const salvo = salvos.find(({ barrage: id }) => id === barrage.id);
  const bombs = up.flatMap(({ bomb }) => (bomb === null ? [] : [bomb]));
  if (bombs.length !== (salvo ? up.length : 0) || (!salvo && up.length > 0 && phase !== 'over')) return false;
  if (salvo && (up.length === 0 || !isSame(salvo.cells, [...bombs].sort((a, b) => a - b)))) return false;
  if (salvo && !up.every(({ cell, bomb }) => bombCells(world, barrage, cell, salvo.lands).includes(bomb!))) return false;

  const was = then.helicopters ?? { up: [], wrecks: [], next: 1 };
  const fresh = wrecks.slice(was.wrecks.length);
  if (wrecks.length < was.wrecks.length || !was.wrecks.every((one, i) => isSameWreck(one, wrecks[i]))) return false;
  if (!was.up.every(({ cell, bomb }) => {
    const still = up.find((one) => one.cell === cell);
    const hasFallen = fresh.some(({ from }) => from === cell);
    if (hasFallen) return true;
    return still !== undefined && (!salvo || !then.salvos.some(({ barrage: id, lands }) => id === barrage.id && lands === salvo.lands) || still.bomb === bomb);
  })) return false;

  const isTimely = ({ turn: fell }: HelicopterWreck, i: number) => (
    fell <= turn && fell >= (i === 0 ? then.turnNumber : fresh[i - 1].turn) && !(fell === then.turnNumber && then.spent)
  );
  const fellIn = (when: number) => wrecks.filter(({ turn: fell }) => fell === when).length;
  if (!fresh.every(isTimely) || fellIn(turn) > throws.down || fellIn(turn - 1) > throws.downBefore) return false;
  if (!fresh.every(({ from }) => places.has(from)) || !areOthers(was, fresh, of, turn)) return false;

  // No crater is ever filled in, so what has come since came over none of those that there were then, nor over a wreck that has stood all along: they come as
  // a turn begins, so until the throw of this one. If they can have come with this turn alone, then over none at all that stood as it began.
  const isOfTurn = then.helicopters !== null && turn % ROUND_TURNS === 1 && then.turnNumber >= turn - ROUND_TURNS;
  const lay = isOfTurn ? wrecks.filter(({ turn: fell }) => fell < turn) : wrecks.slice(0, was.wrecks.length);
  const standing = new Set(lay.filter(({ before }) => before < WRECK_POINTS).flatMap(cellsOfWreck));
  const hovered = new Set(was.up.map(({ cell }) => cell));
  const come = [...up.map(({ cell }) => cell), ...fresh.map(({ from }) => from)].filter((cell) => !hovered.has(cell));
  if (come.some((cell) => under(cell).some((one) => then.terrain.crater[one] || standing.has(one)))) return false;
  if (fresh.some((wreck) => cellsOfWreck(wreck).some((cell) => then.terrain.crater[cell]))) return false;
  if (!isManned(was, fresh, of, turn, phase === 'over', waitsOver([...places], now, { was, then, wrecks, up, turn, throws }))) return false;

  const lying = wrecks.flatMap(cellsOfWreck);
  if (new Set(lying).size !== lying.length) return false;
  const beds = new Set(wreckPlacesOf(world));
  return wrecks.every((wreck, i) => {
    const { from, at } = wreck;
    if (at === null) return wreck.lost === 0 && wreck.before === 0;
    return beds.has(at) && distanceTo(at, [middleOf(from).x, middleOf(from).z]) <= WRECK_REACH
      && isLeftRight(wreck, was.wrecks[i], turn, then, throws) && isShown(world, now, wreck);
  });
}

const isSame = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((n, i) => n === b[i]);

const isSameWreck = (a: HelicopterWreck, b: HelicopterWreck): boolean => a.from === b.from && a.at === b.at && a.turn === b.turn && b.lost >= a.lost;

/**
 * Whether each kill since `was` is one of another helicopter, and those that are left are the ones that there were, in their order, and after them new ones. They
 * come only as a turn begins: all that fell in one turn hovered at the same time, so that each was far enough from the others, and
 * from each that is known to have been there and fell later or not at all.
 */
function areOthers(was: Helicopters, fresh: readonly HelicopterWreck[], { up, wrecks }: Helicopters, turn: number): boolean {
  const known = was.up.map(({ cell }) => cell);
  const isFree = (cell: number, others: readonly number[]) => isApartFrom(cell, others.map((other) => ({ cell: other })));
  for (const { from } of fresh) {
    const place = known.indexOf(from);
    if (place >= 0) known.splice(place, 1);
    if (!isFree(from, known)) return false;
  }
  if (up.length < known.length || !known.every((cell, i) => up[i].cell === cell)) return false;
  const fellIn = (when: number) => wrecks.filter(({ turn: fell }) => fell === when).map(({ from }) => from);
  for (const when of new Set(fresh.map(({ turn: fell }) => fell))) {
    const fallen = fellIn(when);
    if (!fallen.every((cell, i) => isFree(cell, fallen.slice(0, i)))) return false;
  }
  const last = fellIn(turn);
  const now = [...up.map(({ cell }) => cell), ...last];
  if (!last.every((cell) => isFree(cell, up.map((one) => one.cell))) || now.length > HELICOPTERS_MAX) return false;
  // Of those that hover in this turn one at most has come with it, if a round began, and was not there in the turn before.
  const fallen = fellIn(turn - 1);
  const isAlone = (cell: number) => !isFree(cell, fallen);
  const strangers = now.filter(isAlone).length;
  const most = turn % ROUND_TURNS === 1 ? 1 : 0;
  return strangers <= most && now.length + fallen.length <= HELICOPTERS_MAX + most;
}

/**
 * Whether so many that hover can have kept the next one from coming after the first `fallen` of the new wrecks: as the turn `at` began, or left out at some
 * moment since what is known. See waitsOver().
 */
type Waits = (fallen: number, count: number, at?: number) => boolean;

/** No fewer than the places of which one that hovers keeps another one, however they lie: all that are nearer than APART across and along. */
const KEPT = (2 * APART - 1) * (2 * APART - 1);

/**
 * One that is due waits a round when there is no place for it. What was there as this turn began the copy tells: the wrecks by what they had lost
 * `before`, and the craters but for those that the throw of this turn can have dug. Of a moment before that it does not tell, but none had a place that
 * is free of everything that there can have been by then: of the craters that there are now, of the wrecks that lay there, and of those that
 * hovered, which hover still or were shot down after it.
 */
function waitsOver(places: readonly number[], { crater }: Terrain, { was, then, wrecks, up, turn, throws }: {
  was: Helicopters; then: EarlierHelicopters; wrecks: readonly HelicopterWreck[]; up: Helicopters['up']; turn: number; throws: Throws;
}): Waits {
  const fresh = wrecks.slice(was.wrecks.length);
  const free: number[][] = []; // after so many of the new wrecks
  const isOff = (taken: (cell: number) => boolean) => (cell: number) => !under(cell).some(taken);
  const without = (cells: readonly number[], lying: readonly HelicopterWreck[]) => {
    const taken = new Set(lying.flatMap(cellsOfWreck));
    return taken.size === 0 ? [...cells] : cells.filter(isOff((one) => taken.has(one)));
  };
  const freeAfter = (fallen: number): number[] => {
    if (free.length === 0) free.push(without(places.filter(isOff((one) => crater[one] > 0)), was.wrecks.filter(({ lost }) => lost < WRECK_POINTS)));
    while (free.length <= fallen) free.push(without(free[free.length - 1], [fresh[free.length - 1]]));
    return free[fallen];
  };
  let atTurn: number[] | null = null;
  const freeNow = (): number[] => {
    if (atTurn) return atTurn;
    // Known to the last crater when nothing of this throw has come down, or when all of the one before had, or that digs none: then only the bombs that landed
    // since dug more.
    const isKnown = then.turnNumber === turn - 1 && (then.spent || throws.pointsBefore === 0);
    const wasDug = (one: number) => crater[one] > 0 && (throws.down === 0 || !isKnown || then.terrain.crater[one] > 0 || throws.salvosOn([one]) > 0);
    return atTurn = without(places.filter(isOff(wasDug)), wrecks.filter(({ turn: fell, before }) => fell < turn && before < WRECK_POINTS));
  };
  const isKept = (cells: readonly number[], by: readonly number[], count: number): boolean => {
    if (cells.length === 0) return true;
    if (cells.length > count * KEPT) return false;
    return by.some((cell) => !isApartFrom(cells[0], [{ cell }]) && isKept(cells.filter((one) => isApartFrom(one, [{ cell }])), by, count - 1));
  };
  const hovering = (since: readonly HelicopterWreck[]) => [...up.map(({ cell }) => cell), ...since.map(({ from }) => from)];
  return (fallen, count, at) => (
    at === turn ? isKept(freeNow(), hovering(wrecks.filter(({ turn: fell }) => fell === turn)), count) : isKept(freeAfter(fallen), hovering(fresh.slice(fallen)), count)
  );
}

/**
 * Whether as many are there, and the next one is due when it is, as come of those that there were and these that were shot down since. All that
 * can have come of them is followed at once: how many there are, and as of when the next one is due, which is within ARRIVAL_TURNS of the moment
 * looked at. So the numbers in the copy cannot make this long. A match that ends as a turn begins lets none come with that.
 */
function isManned(was: Helicopters, fresh: readonly HelicopterWreck[], { up, next: due }: Helicopters, turn: number, isOver: boolean, waits: Waits): boolean {
  let crews = [{ count: was.up.length, next: was.next }];
  const comeBy = (until: number, fallen: number): typeof crews => {
    const lastRound = until - ((until + 1) % ROUND_TURNS);
    const all = new Map<string, (typeof crews)[number]>();
    const add = (count: number, next: number | null) => void all.set(`${count} ${next}`, { count, next });
    /** Of so many, with the next one due as any round begins from the one to the other. */
    const go = (count: number, first: number, last: number): void => {
      if (count === HELICOPTERS_MAX) return add(count, null);
      for (let next = Math.max(first, lastRound + ROUND_TURNS); next <= last; next += ROUND_TURNS) add(count, next);
      if (first > until) return;
      if (waits(fallen, count, lastRound)) add(count, lastRound + ROUND_TURNS);
      // One that came later than it was due had waited in a round before that.
      const mayBeLate = first < lastRound && waits(fallen, count);
      go(count + 1, first + ARRIVAL_TURNS, (mayBeLate ? lastRound : Math.min(last, lastRound)) + ARRIVAL_TURNS);
    };
    for (const { count, next } of crews) if (next === null) add(count, null); else go(count, next, next);
    return [...all.values()];
  };
  const isOne = (all: typeof crews) => all.some(({ count, next }) => count === up.length && next === due);
  for (const [i, { turn: fell }] of fresh.entries()) {
    crews = comeBy(fell, i).filter(({ count }) => count > 0).map(({ count, next }) => ({ count: count - 1, next: next ?? replacedAt(fell) }));
    if (crews.length === 0) return false;
  }
  if (isOver && turn % ROUND_TURNS === 1 && isOne(comeBy(turn - 1, fresh.length))) return true;
  return isOne(comeBy(turn, fresh.length));
}

/** Whether a wreck has lost no more since `had`, or since it fell, than the throws and the bombs of the map can have taken. */
function isLeftRight(
  wreck: HelicopterWreck, had: HelicopterWreck | undefined, turn: number, then: EarlierHelicopters, { points, pointsBefore, salvosOn }: Throws,
): boolean {
  const { lost, before, turn: fell } = wreck;
  if (lost !== before && lost !== Math.min(WRECK_POINTS, before + points)) return false;
  if (fell === turn) return before === 0;
  if (then.turnNumber === turn) return had !== undefined && before === had.before && (then.spent ? lost === had.lost : lost >= had.lost);
  if (then.turnNumber < turn - 1) return before >= (had?.lost ?? 0);
  const byThrow = then.spent || (had && had.lost > had.before) ? 0 : pointsBefore;
  return before >= (had?.lost ?? 0) && before <= (had?.lost ?? 0) + byThrow + salvosOn(cellsOfWreck(wreck));
}

/** Whether the ground has what this wreck is by now: all of it as long as it has points, and then flat rubble, or the craters dug in that. */
function isShown({ ground }: GeneratedMap, { height, kind, crater }: Terrain, wreck: HelicopterWreck): boolean {
  return cellsOfWreck(wreck).every((cell) => {
    if (wreck.lost < WRECK_POINTS) return height[cell] === WRECK_TOP && kind[cell] === Block.Brick && !crater[cell];
    if (!crater[cell]) return height[cell] === ground[cell] && kind[cell] === Block.Rubble;
    return kind[cell] === Block.Scorched && [SHALLOW_CRATER_DEPTH, LARGE_CRATER_DEPTH].some((depth) => height[cell] === ground[cell] - depth);
  });
}
