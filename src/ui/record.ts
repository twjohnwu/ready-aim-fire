// Win and loss counts kept in local storage.

const KEY = 'raf-record';

export interface MatchRecord {
  wins: number;
  losses: number;
}

const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);

export function loadRecord(): MatchRecord {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<MatchRecord> | null;
    return { wins: count(data?.wins), losses: count(data?.losses) };
  } catch {
    return { wins: 0, losses: 0 }; // storage blocked or content damaged: start over
  }
}

export function addResult(won: boolean): MatchRecord {
  const record = loadRecord();
  if (won) record.wins += 1;
  else record.losses += 1;
  try {
    localStorage.setItem(KEY, JSON.stringify(record));
  } catch {
    // Storage full or blocked (private browsing): the counts still show for this result.
  }
  return record;
}
