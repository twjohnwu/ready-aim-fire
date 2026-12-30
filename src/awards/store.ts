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
/** What the turn of a match that could be played again has added so far. Of its own too: it is only of use for a moment. */
const TURN_KEY = 'raf-award-turn';

export interface Stored {
  counts: Counts;
  floors: Floors;
}

export interface Earned {
  id: string;
  level: number;
}

/** What could not be written (storage full or blocked); it lasts for this visit. */
let unsaved: Stored | null = null;

function save({ counts, floors }: Stored): void {
  try {
    // The floors first: without them the counts of now would be read by the old levels the next time.
    localStorage.setItem(FLOORS_KEY, JSON.stringify({ v: VERSION, floors }));
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, counts }));
    unsaved = null;
  } catch {
    unsaved = { counts, floors };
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

/** The stored counts, or null when the text is not a current one. `floors` only of a build in development, which kept them here. */
function parse(text: string | null): { counts: Counts; floors?: Floors } | null {
  try {
    const data = JSON.parse(text ?? 'null') as { v?: unknown; levels?: unknown; counts?: unknown; floors?: unknown } | null;
    if (data?.v !== VERSION || typeof data.counts !== 'object' || !data.counts) return null;
    const counts = Object.fromEntries( // only plain numbers are taken
      Object.entries(data.counts).filter(([, n]) => typeof n === 'number' && Number.isFinite(n) && n >= 0),
    ) as Record<string, number>;
    return data.levels === 2 ? { counts, floors: readFloors(data.floors) } : { counts };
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
 * Without usable data it starts from the win records and stores that, so it happens once. So does the reading of what had
 * been earned before the levels were raised. A floor that is too high for the counts is stored anew too.
 */
export function loadAwards(): Stored {
  if (unsaved) return unsaved;
  let text: string | null = null;
  let floorsText: string | null = null;
  try {
    text = localStorage.getItem(KEY);
    floorsText = localStorage.getItem(FLOORS_KEY);
  } catch {
    // storage blocked: as if nothing were stored
  }
  const stored = parse(text);
  const known = floorsText === null ? null : parseFloors(floorsText);
  const counts = stored?.counts ?? seed();
  const kept = known ?? stored?.floors ?? (stored ? floorsOf(counts) : {});
  const loaded = { counts, floors: lowered(kept, counts) };
  const isRight = Object.entries(kept).every(([id, level]) => loaded.floors[id] === level);
  if (!stored || !known || !isRight) save(loaded);
  return loaded;
}

export const loadCounts = (): Counts => loadAwards().counts;

/** Whether the counts are written, and not only of this visit. */
export const areCountsStored = (): boolean => unsaved === null;

/** Adds to the counts and stores them; returns the awards that reached a higher level by it. */
export function addCounts({ add, min }: Delta): Earned[] {
  if (Object.keys(add).length === 0 && Object.keys(min).length === 0) return [];
  const { counts: before, floors } = loadAwards();
  const counts: Record<string, number> = { ...before };
  for (const [key, amount] of Object.entries(add)) counts[key] = (counts[key] ?? 0) + amount;
  for (const [key, value] of Object.entries(min)) counts[key] = counts[key] ? Math.min(counts[key], value) : value;
  save({ counts, floors });
  const earned = AWARDS.flatMap((award) => {
    const level = heldLevel(award, counts, floors);
    return level > heldLevel(award, before, floors) ? [{ id: award.id, level }] : [];
  });
  if (earned.length > 0) setMedalWaits(true);
  return earned;
}

/** For each count that a turn has added to: what it was before that, and after. */
export type Added = Record<string, [was: number, is: number]>;

/** Keeps in store what the turn of this `mark` has added so far, in place of any turn before it. False when it cannot be written. */
export function noteAdded(mark: string, since: Added): boolean {
  try {
    localStorage.setItem(TURN_KEY, JSON.stringify({ v: VERSION, mark, since }));
    return true;
  } catch {
    return false;
  }
}

/** What is stored of that turn; nothing when the last one that added anything was another. Never of a match between two humans, which is not played again. */
function addedIn(mark: string): [key: string, was: number, is: number][] {
  try {
    const data = JSON.parse(localStorage.getItem(TURN_KEY) ?? 'null') as { v?: unknown; mark?: unknown; since?: unknown } | null;
    if (data?.v !== VERSION || data.mark !== mark) return [];
    return Object.entries(Object(data.since) as Record<string, unknown>).flatMap(([key, change]) => {
      const [was, is] = Array.isArray(change) ? change as unknown[] : [];
      return !key.startsWith(PVP) && Number.isFinite(was) && Number.isFinite(is) && (was as number) >= 0 && (is as number) >= (was as number)
        ? [[key, was as number, is as number]] : [];
    });
  } catch {
    return []; // storage blocked or content damaged
  }
}

function forgetTurn(): void {
  try {
    localStorage.removeItem(TURN_KEY);
  } catch {
    // storage blocked: there is none
  }
}

/**
 * Takes back, once, what the turn of this `mark` had added, as it is played again. A count that has changed since loses as much as was added
 * then. The levels that they had earned go with them, and are told anew.
 */
export function takeBack(mark: string): void {
  const added = addedIn(mark);
  forgetTurn();
  if (added.length === 0) return;
  const { counts: before, floors } = loadAwards();
  const counts: Record<string, number> = { ...before };
  for (const [key, was, is] of added) {
    if (!Object.hasOwn(counts, key)) continue; // reset meanwhile
    counts[key] = counts[key] === is ? was : Math.max(0, counts[key] - (is - was));
    if (counts[key] === 0) delete counts[key];
  }
  save({ counts, floors });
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

/** An empty store rather than none, so the win records do not fill it again. */
export function resetAwards(): void {
  save({ counts: {}, floors: {} });
  forgetTurn();
  setMedalWaits(false);
}
