// The counts behind the awards, and the levels that they do not fall below: two versioned objects in local storage.
import { DIFFICULTIES } from '../ui/difficulty';
import { loadRecord } from '../ui/record';
import { floorsOf } from './floors';
import type { Delta } from './tally';
import { AWARDS, heldLevel, PVP, type Counts, type Floors } from './table';

const KEY = 'raf-awards';
const VERSION = 1;
/**
 * The levels that an award does not fall below. Being there at all, it says that the counts have been read by the levels of
 * version 1.5.0, which happens once. It has a key of its own, as a page of 1.5.0 that is still open writes the counts anew
 * and leaves out of them what it does not know.
 */
const FLOORS_KEY = 'raf-award-floors';
/** '1' while a newly earned medal waits for the awards to be looked at. A key of its own, beside the two above. */
const WAITING_KEY = 'raf-award-waiting';
/** Only builds that were never released have written it. */
const OLD_TURN_KEY = 'raf-award-turn';
const MARK_MAX = 100; // characters
/** Held by a page for as long as it reads the counts and writes them anew: no other one does so in between. */
const LOCK = 'raf-awards';
/** ms until a page asks again whose request for it the browser has cut off. */
const AGAIN_AFTER = 1000;

/** For each count that a turn has added to: what it was before that, and after. */
type Added = Record<string, readonly [was: number, is: number]>;

/**
 * The journal: what the turn of a match that can be played again has added so far. It is stored in one value with the counts, so that neither is
 * ever there without the other.
 */
interface Turn {
  /** The name of the record of that turn. */
  mark: string;
  since: Added;
}

export interface Stored {
  counts: Counts;
  floors: Floors;
  /** Left out where there is none, or a damaged one. */
  turn?: Turn;
}

export interface Earned {
  id: string;
  level: number;
}

/** The start from the win records, until it is stored: a match that ends before that joins them, and is counted by itself. */
let seeded: Counts | null = null;

/** False when storage is full or blocked. */
function save({ counts, floors, turn }: Stored): boolean {
  try {
    // The floors first: without them the counts of now would be read by the old levels the next time.
    localStorage.setItem(FLOORS_KEY, JSON.stringify({ v: VERSION, floors }));
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, counts, turn }));
    seeded = null;
    return true;
  } catch {
    return false;
  }
}

/** Only levels that the awards have are taken. */
function readFloors(stored: unknown): Floors {
  const floors = Object(stored) as Record<string, unknown>;
  return Object.fromEntries(AWARDS.flatMap(({ id, levels }) => {
    const level = Object.hasOwn(floors, id) ? floors[id] : null;
    return Number.isInteger(level) && (level as number) > 0 && (level as number) <= levels.length ? [[id, level as number]] : [];
  }));
}

/** Without any when the text is damaged: it is there, so its counts have been read by the old levels before. */
function parseFloors(text: string): Floors {
  try {
    const data = JSON.parse(text) as { v?: unknown; floors?: unknown } | null;
    return data?.v === VERSION ? readFloors(data.floors) : {};
  } catch {
    return {};
  }
}

/**
 * A floor stands only on the counts that have earned it, by the old levels: counts never go down but by a reset, and a page of 1.5.0
 * that is still open resets them alone. What they do not earn is taken off.
 */
function lowered(floors: Floors, counts: Counts): Floors {
  const earned = floorsOf(counts);
  return Object.fromEntries(Object.entries(floors).flatMap(([id, level]) => (earned[id] ? [[id, Math.min(level, earned[id])]] : [])));
}

/** As it is written, whole; of a damaged one nothing is taken. A turn of a match between two humans is not played again, so it names none of those. */
function readTurn(stored: unknown): Turn | undefined {
  const { mark, since } = Object(stored) as { mark?: unknown; since?: unknown };
  if (typeof mark !== 'string' || mark.length > MARK_MAX || typeof since !== 'object' || !since || Array.isArray(since)) return undefined;
  const isRight = Object.entries(since).every(([key, change]) => (
    !key.startsWith(PVP) && Array.isArray(change) && change.length === 2 && change.every((n) => Number.isFinite(n) && n >= 0)
  ));
  return isRight ? { mark, since: since as Added } : undefined;
}

/** The stored counts, or null when the text is not a current one. `floors` only of a build in development, which kept them here. */
function parse(text: string | null): { counts: Counts; floors?: Floors; turn?: Turn } | null {
  try {
    const data = JSON.parse(text ?? 'null') as { v?: unknown; levels?: unknown; counts?: unknown; floors?: unknown; turn?: unknown } | null;
    if (data?.v !== VERSION || typeof data.counts !== 'object' || !data.counts) return null;
    const counts = Object.fromEntries( // only plain numbers are taken
      Object.entries(data.counts).filter(([, n]) => typeof n === 'number' && Number.isFinite(n) && n >= 0),
    ) as Record<string, number>;
    const turn = readTurn(data.turn);
    return data.levels === 2 ? { counts, floors: readFloors(data.floors), turn } : { counts, turn };
  } catch {
    return null;
  }
}

/** The matches from before there were awards, as far as the win records know them. */
function seed(): Counts {
  const counts: Record<string, number> = {};
  for (const mode of DIFFICULTIES) {
    const { wins, losses } = loadRecord(mode);
    counts[`wins.${mode}`] = wins;
    counts[`matches.${mode}`] = wins + losses;
  }
  return counts;
}

/**
 * What is stored. Without usable data it starts from the win records; what had been earned before the levels were raised is read here too, and a
 * floor that is too high for the counts is lowered. `isRight`: there was nothing of that to do, so it need not be written.
 */
function read(): { stored: Stored; isRight: boolean } {
  let text: string | null = null;
  let floorsText: string | null = null;
  try {
    text = localStorage.getItem(KEY);
    floorsText = localStorage.getItem(FLOORS_KEY);
  } catch {
    // storage blocked: as if nothing were stored
  }
  const found = parse(text);
  const known = floorsText === null ? null : parseFloors(floorsText);
  if (found) seeded = null;
  const counts = found?.counts ?? (seeded ??= seed());
  const kept = known ?? found?.floors ?? (found ? floorsOf(counts) : {});
  const floors = lowered(kept, counts);
  const isRight = found !== null && known !== null && Object.entries(kept).every(([id, level]) => floors[id] === level);
  return { stored: { counts, floors, turn: found?.turn }, isRight };
}

// ---------- changes, one page at a time ----------

/** What a change makes of the counts: of those that are stored by the time it is written, whoever wrote them. */
type Change = (stored: Stored) => Stored;

/**
 * What is yet to be written, in its order: for a moment, until the lock comes, or for this visit, when storage is full or blocked. It is lost with
 * the page. `then` is called once, right after the first try, while no other page can write.
 */
let waiting: { change: Change; then?: (stored: Stored, isStored: boolean) => void }[] = [];
let isAsked = false;

/** Reads, changes and writes without a pause. What is stored is always what some of the changes have made, up to one of them, and all before it. */
function writeWaiting(): void {
  const { stored: found, isRight } = read();
  let stored = found;
  let last = isRight ? found : null; // what is stored now
  let written = 0;
  waiting.forEach((item, i) => {
    stored = item.change(stored);
    const { then } = item;
    if (!then && i < waiting.length - 1) return;
    if (stored === last || save(stored)) {
      last = stored;
      written = i + 1;
    }
    item.then = undefined;
    then?.(stored, stored === last);
  });
  waiting = waiting.slice(written);
}

function askToWrite(): void {
  if (isAsked) return;
  const locks = navigator.locks as LockManager | undefined;
  if (!locks) return writeWaiting();
  isAsked = true;
  locks.request(LOCK, () => {
    isAsked = false;
    writeWaiting();
  }).catch((error: unknown) => {
    isAsked = false;
    if (Object(error).name !== 'AbortError') return writeWaiting(); // the browser refuses: as without the API
    // The page was left, and may be shown again: until then no timer of it runs.
    setTimeout(() => {
      if (waiting.length > 0) askToWrite();
    }, AGAIN_AFTER);
  });
}

/** In this page it holds at once; it is written as soon as no other page is writing. */
function apply(change: Change, then?: (stored: Stored, isStored: boolean) => void): void {
  waiting.push({ change, then });
  askToWrite();
}

/** The counts as this page knows them: what is stored, with its own changes that are yet to be. */
export function loadAwards(): Stored {
  const { stored, isRight } = read();
  if (waiting.length > 0) return waiting.reduce((now, { change }) => change(now), stored);
  if (!isRight) apply((now) => now); // written once as it was read, so that the win records are not read again
  return stored;
}

export const loadCounts = (): Counts => loadAwards().counts;

// ---------- the journal ----------

/** The names that the journal can have while a turn adds to it. */
export interface Names {
  /** Of the record of that turn: the name that it gets with the first thing added. */
  mark: string | null;
  /** What it was called as the turn began. */
  before: string | null;
}

/** The fewest turns of a win are no sum: what another win has made of them has nothing to do with this one. */
const isBest = (key: string): boolean => key.startsWith('fastest.');

/**
 * The journal once the turn of these names has made `after` of the counts, in place of that of the turn before it. One of any other name is of a
 * match that another page has gone on with, and stays.
 */
function noted(turn: Turn, { mark, before: last }: Names, before: Counts, after: Counts): Turn {
  if (mark === null || (turn.mark !== mark && turn.mark !== last)) return turn;
  const since: Added = turn.mark === mark ? { ...turn.since } : {};
  for (const key of Object.keys(after)) {
    if (after[key] === before[key]) continue;
    const now = before[key] ?? 0;
    const [was, is] = since[key] ?? [now, now];
    const from = isBest(key) ? now : Math.max(0, was + now - is); // when another page has changed it in between
    since[key] = [is === now ? was : from, after[key]!];
  }
  return { mark, since };
}

/**
 * Adds to the counts; returns the awards that reached a higher level by it. `names`: of the turn that adds this, for the journal, as they are when
 * it is written. One that has gone is not begun anew, as it would not know of what the turn has added before.
 */
export function addCounts({ add, min }: Delta, names?: Names): Earned[] {
  if (Object.keys(add).length === 0 && Object.keys(min).length === 0) return [];
  const { counts: before, floors } = loadAwards();
  const added: Change = (stored) => {
    const counts: Record<string, number> = { ...stored.counts };
    for (const [key, amount] of Object.entries(add)) counts[key] = (counts[key] ?? 0) + amount;
    for (const [key, value] of Object.entries(min)) counts[key] = counts[key] ? Math.min(counts[key], value) : value;
    return { ...stored, counts, turn: stored.turn && names ? noted(stored.turn, names, stored.counts, counts) : stored.turn };
  };
  const { counts } = added({ counts: before, floors });
  apply(added);
  const earned = AWARDS.flatMap((award) => {
    const level = heldLevel(award, counts, floors);
    return level > heldLevel(award, before, floors) ? [{ id: award.id, level }] : [];
  });
  if (earned.length > 0) setMedalWaits(true);
  return earned;
}

/**
 * The name that the journal goes by at the moment. One is begun, by the name of `fresh`, where there is none: only so is it seen later that it has
 * gone. `then` gets the name that is stored, once all that was added before is stored too, or that it cannot be: what it writes itself comes after
 * that, and before all that is added later.
 */
export function openJournal(fresh: string, then: (name: string, isStored: boolean) => void): string {
  const begun: Change = (stored) => (stored.turn ? stored : { ...stored, turn: { mark: fresh, since: {} } });
  const { turn } = begun(loadAwards());
  apply(begun, (stored, isStored) => then(stored.turn!.mark, isStored));
  return turn!.mark;
}

/**
 * Takes back, once, what the turn of this `mark` had added, as it is played again. A count that has changed since loses as much as was added
 * then; a best time only goes back to the one before when it is still that of this turn. The levels that they had earned go with them, and are told
 * anew. `before`: what the journal was called as that turn began, and still is when it has added nothing. False when the journal is of neither:
 * then nobody knows what the turn has added, and nothing is taken back.
 */
export function takeBack(mark: string, before: string): boolean {
  const { turn } = loadAwards();
  if (!turn || (turn.mark !== mark && turn.mark !== before)) return false;
  if (turn.mark !== mark || Object.keys(turn.since).length === 0) return true;
  apply((stored) => {
    if (stored.turn?.mark !== mark) return stored;
    const counts: Record<string, number> = { ...stored.counts };
    for (const [key, [was, is]] of Object.entries(stored.turn.since)) {
      if (!Object.hasOwn(counts, key) || (!isBest(key) && is < was)) continue;
      if (counts[key] === is) counts[key] = was;
      else if (!isBest(key)) counts[key] = Math.max(0, counts[key] - (is - was));
      if (counts[key] === 0) delete counts[key];
    }
    return { ...stored, counts, turn: { mark, since: {} } };
  });
  return true;
}

/** Takes away what builds before the release of saved matches kept beside the counts. */
export function forgetOldJournal(): void {
  try {
    localStorage.removeItem(OLD_TURN_KEY);
  } catch {
    // storage blocked: there is none
  }
}

/** The same amounts for the counters of the matches between two humans. */
export function forPvp({ add, min }: Delta): Delta {
  const renamed = (counts: Record<string, number>) => (
    Object.fromEntries(Object.entries(counts).map(([key, n]) => [PVP + key, n]))
  );
  return { add: renamed(add), min: renamed(min) };
}

/** What could not be written of that (storage full or blocked); it lasts for this visit. */
let unsavedWaiting: boolean | null = null;

export function setMedalWaits(waits: boolean): void {
  try {
    localStorage.setItem(WAITING_KEY, waits ? '1' : '0');
    unsavedWaiting = null;
  } catch {
    unsavedWaiting = waits;
  }
}

/** Anything but what setMedalWaits() writes for true means that nothing waits. */
export function medalWaits(): boolean {
  if (unsavedWaiting !== null) return unsavedWaiting;
  try {
    return localStorage.getItem(WAITING_KEY) === '1';
  } catch {
    return false; // storage blocked
  }
}

/** An empty store rather than none, so the win records do not fill it again. Of the turn that is under way nothing is left to be taken back. */
export function resetAwards(): void {
  apply(({ turn }) => ({ counts: {}, floors: {}, turn: turn && { ...turn, since: {} } }));
  setMedalWaits(false);
}
