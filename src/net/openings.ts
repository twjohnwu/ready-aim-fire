// The openings of a drawbridge as a copy of a match tells of them: whether one sequence of draws has all of them come of what was
// known before. A copy can name any turn there is, so that none of this goes through the turns one by one.
import { ROUND_TURNS, SALVO_TURNS, type Scheduled } from '../sim/barrage';
import { OPEN_TURNS } from '../sim/bridgeplan';

/** Turns are those as which something begins; an opening is named by the turn as which it does. */
export interface Openings {
  now: number;
  /** Known before: the openings that were not over, and the turn of the draw after them; undefined at the beginning, null for none any more. */
  known: readonly number[];
  due: number | null | undefined;
  /** The last one that was skipped, if that was not known before; the one that lasts; the one that is to come; the turn of the next draw. */
  skipped?: number;
  began?: number;
  comes?: number;
  /** Null when the last boat has sunk: what had yet to open by then is cancelled, and nothing more is drawn. */
  next: number | null;
}

/**
 * Whether there is a sequence of draws, each so many rounds after the one before, that has just these openings: each that has
 * come is over by now, or is the one that lasts or was skipped; each that is to come is told of; and `boats` of them, or more, are of
 * those in which one can have sunk since (`sinks`). Once the last boat has sunk, the sequence ends with the opening of that.
 */
export function areDrawn({ rounds }: Scheduled, openings: Openings, boats: number, sinks: (opens: number) => boolean): boolean {
  const { now, known, due, skipped, began, comes, next } = openings;
  const [least, most] = rounds.map((n) => n * ROUND_TURNS);
  const named = [skipped, began, comes].filter((opens) => opens !== undefined);
  if (named.some((opens, i) => i > 0 && opens <= named[i - 1])) return false;
  if ((began !== undefined && (began > now || began + OPEN_TURNS <= now)) || (comes !== undefined && (comes <= now || comes > now + SALVO_TURNS))) return false;
  const isTold = (opens: number) => opens + OPEN_TURNS <= now || named.includes(opens);
  if (due === null) return next === null && boats === 0 && known.every(isTold) && named.every((opens) => known.includes(opens));

  let [found, told] = [0, 0];
  const boatOf = (opens: number) => Number(opens <= now && opens !== skipped && sinks(opens));
  const isLast = (opens: number) => next === null && boatOf(opens) > 0 && found >= boats && told === named.length;
  /** Takes this one into the sequence: false when it cannot be in it. */
  const take = (opens: number): boolean => {
    found += boatOf(opens);
    if (named.includes(opens)) told++;
    return isTold(opens);
  };
  for (const opens of known) {
    if (!take(opens)) return false;
    if (isLast(opens)) return true;
  }

  const over = now - OPEN_TURNS - SALVO_TURNS; // the latest draw of an opening that is over by now
  const leads = (from: number, to: number) => (
    to > from && (to - from) % ROUND_TURNS === 0 && to - from <= Math.floor((to - from) / least) * most
  );
  /**
   * The most boats of the openings drawn after `from` and up to one of the draws in this range, all of them over by now; -1 when no
   * draw can be there. Between the first and the last of them all are alike.
   */
  const boatsUntil = (from: number, first: number, last: number, mustSink = false): number => {
    let best = -1;
    for (let draw = Math.min(last, over); draw >= Math.max(first, from + 1); draw--) {
      if (!leads(from, draw) || (mustSink && boatOf(draw + SALVO_TURNS) === 0)) continue;
      const others = Math.floor((draw - from) / least) - 1;
      best = Math.max(best, boatOf(draw + SALVO_TURNS) + (others > 0 ? others * boatOf(draw + SALVO_TURNS - least) : 0));
    }
    return best;
  };
  /** The same for the openings drawn between these two draws. */
  const boatsBetween = (from: number, to: number): number => ((to - from) % ROUND_TURNS !== 0 ? -1 : Math.max(
    leads(from, to) && to - from <= most ? 0 : -1, boatsUntil(from, to - most, to - least),
  ));

  let from = due ?? 1 - SALVO_TURNS;
  const drawn = named.filter((opens) => !known.includes(opens));
  if (due !== undefined) {
    if (next === due) return drawn.length === 0 && found >= boats;
    if (due > now || !take(due + SALVO_TURNS)) return false;
    if (isLast(due + SALVO_TURNS)) return true;
    if (drawn[0] === due + SALVO_TURNS) drawn.shift();
  }
  for (const opens of drawn) {
    const between = boatsBetween(from, opens - SALVO_TURNS);
    if (between < 0) return false;
    found += between;
    take(opens);
    if (isLast(opens)) return true;
    from = opens - SALVO_TURNS;
  }
  if (next !== null) {
    const between = boatsBetween(from, next);
    return between >= 0 && found + between >= boats;
  }
  const rest = boatsUntil(from, over - most, over, true);
  return rest > 0 && found + rest >= boats && told === named.length;
}
