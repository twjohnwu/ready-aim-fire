// Win and loss counts of each mode and of the matches between two humans, kept in local storage.
import type { Difficulty } from '../contract';

export type RecordId = Difficulty | 'pvp';

// Easy has the key from before there were modes, so the older counts are its own.
const KEYS: Record<RecordId, string> = {
  easy: 'raf-record', hard: 'raf-record-hard', hell: 'raf-record-hell', pvp: 'raf-record-pvp',
};

export interface MatchRecord {
  wins: number;
  losses: number;
}

const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);

export function loadRecord(mode: RecordId): MatchRecord {
  try {
    const data = JSON.parse(localStorage.getItem(KEYS[mode]) ?? '{}') as Partial<MatchRecord> | null;
    return { wins: count(data?.wins), losses: count(data?.losses) };
  } catch {
    return { wins: 0, losses: 0 }; // storage blocked or content damaged: start over
  }
}

export function addResult(mode: RecordId, won: boolean): MatchRecord {
  const record = loadRecord(mode);
  if (won) record.wins += 1;
  else record.losses += 1;
  try {
    localStorage.setItem(KEYS[mode], JSON.stringify(record));
  } catch {
    // Storage full or blocked (private browsing): the counts still show for this result.
  }
  return record;
}
