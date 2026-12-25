// The counts behind the awards, one versioned object in local storage.
import { DIFFICULTIES } from '../ui/difficulty';
import { loadRecord } from '../ui/record';
import type { Delta } from './tally';
import { AWARDS, levelOf, PVP, type Counts } from './table';

const KEY = 'raf-awards';
const VERSION = 1;

export interface Earned {
  id: string;
  level: number;
}

/** The counts that could not be written (storage full or blocked); they last for this visit. */
let unsaved: Counts | null = null;

function save(counts: Counts): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, counts }));
    unsaved = null;
  } catch {
    unsaved = counts;
  }
}

/** The counts of the stored text, or null when it is not a current one. Only plain numbers are taken. */
function parse(text: string | null): Counts | null {
  try {
    const data = JSON.parse(text ?? 'null') as { v?: unknown; counts?: unknown } | null;
    if (data?.v !== VERSION || typeof data.counts !== 'object' || !data.counts) return null;
    return Object.fromEntries(
      Object.entries(data.counts).filter(([, n]) => typeof n === 'number' && Number.isFinite(n) && n >= 0),
    ) as Record<string, number>;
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

/** Without usable data it starts from the win records and stores that, so it happens once. */
export function loadCounts(): Counts {
  if (unsaved) return unsaved;
  let text: string | null = null;
  try {
    text = localStorage.getItem(KEY);
  } catch {
    // storage blocked: as if nothing were stored
  }
  const stored = parse(text);
  if (stored) return stored;
  const counts = seed();
  save(counts);
  return counts;
}

/** Adds to the counts and stores them; returns the awards that reached a higher level by it. */
export function addCounts({ add, min }: Delta): Earned[] {
  if (Object.keys(add).length === 0 && Object.keys(min).length === 0) return [];
  const before = loadCounts();
  const counts: Record<string, number> = { ...before };
  for (const [key, amount] of Object.entries(add)) counts[key] = (counts[key] ?? 0) + amount;
  for (const [key, value] of Object.entries(min)) counts[key] = counts[key] ? Math.min(counts[key], value) : value;
  save(counts);
  return AWARDS.flatMap((award) => {
    const level = levelOf(award, counts);
    return level > levelOf(award, before) ? [{ id: award.id, level }] : [];
  });
}

/** The same amounts for the counters of the matches between two humans. */
export function forPvp({ add, min }: Delta): Delta {
  const renamed = (counts: Record<string, number>) => (
    Object.fromEntries(Object.entries(counts).map(([key, n]) => [PVP + key, n]))
  );
  return { add: renamed(add), min: renamed(min) };
}

/** An empty store rather than none, so the win records do not fill it again. */
export function resetAwards(): void {
  save({});
}
