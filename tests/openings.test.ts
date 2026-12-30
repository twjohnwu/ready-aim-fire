// The openings that a copy of a match tells of, against every sequence of draws that there can have been.
import { describe, expect, it } from 'vitest';
import { areDrawn, type Openings } from '../src/net/openings';
import { worked } from './helpers';

type Told = Pick<Openings, 'skipped' | 'began' | 'comes' | 'next'>;
interface Known { then: number; known: number[]; due: number | undefined; now: number; rounds: [number, number] }

const nameOf = ({ skipped, began, comes, next }: Told, boats: number) => [skipped ?? '-', began ?? '-', comes ?? '-', next, boats].join(' ');

/**
 * All that can be told of as turn `now` goes on, by playing every draw, every skip and every boat, `last` more of which end it. In an opening
 * that lasts the boat has sunk just when `isDown`.
 */
function possible({ then, known, due, now, rounds }: Known, sinks: (opens: number) => boolean, isDown: boolean, last: number): Set<string> {
  const steps = Array.from({ length: rounds[1] - rounds[0] + 1 }, (_, i) => 2 * (rounds[0] + i));
  const all = new Set<string>();
  const isOver = (opens: number) => opens + 4 <= now;
  const end = (told: Told, boats: number) => void all.add(nameOf(told, boats));
  /** The openings still to go through, then the draw as turn `draw`. */
  const go = (left: readonly number[], draw: number, told: Told, boats: number): void => {
    const [opens, ...rest] = left;
    if (opens !== undefined) {
      const isKnownToRun = opens <= then;
      if (opens > now) return go(rest, draw, { ...told, comes: opens }, boats);
      if (!isKnownToRun) go(rest, draw, { ...told, skipped: opens }, boats);
      const after = isOver(opens) ? told : { ...told, began: opens };
      const canSink = isOver(opens) ? sinks(opens) : isDown;
      if (canSink && boats + 1 === last) end({ ...after, next: null }, last);
      if (canSink && boats + 1 < last) go(rest, draw, after, boats + 1);
      if (isOver(opens) || !isDown) go(rest, draw, after, boats);
      return;
    }
    if (draw > now) return end({ ...told, next: draw }, boats);
    for (const step of steps) go([draw + 2], draw + step, told, boats);
  };
  if (due === undefined) for (const step of steps) go([], step - 1, { next: null }, 0);
  else go(known, due, { next: null }, 0);
  return all;
}

const CASES: [string, Known][] = [
  ['the beginning', { then: 1, known: [], due: undefined, now: 0, rounds: [2, 3] }],
  ['the beginning, with longer pauses', { then: 1, known: [], due: undefined, now: 0, rounds: [4, 6] }],
  ['a draw to come', { then: 6, known: [], due: 7, now: 0, rounds: [4, 6] }],
  ['one that lasts', { then: 9, known: [9], due: 11, now: 0, rounds: [2, 4] }],
  ['one that lasts and one that comes', { then: 11, known: [9, 13], due: 15, now: 0, rounds: [2, 3] }],
  ['one that is to come', { then: 8, known: [9], due: 15, now: 0, rounds: [4, 6] }],
];

describe('the openings of a copy', () => {
  it.each(CASES)('are taken when a sequence of draws has them, and else refused, since %s', (_name, known) => {
    let [taken, refused] = [0, 0];
    for (let now = known.then; now <= known.then + 21; now++) {
      const odd = Array.from({ length: 12 }, (_, i) => now + 3 - i).filter((turn) => turn % 2 === 1);
      const near = [undefined, ...odd];
      const ways: [(opens: number) => boolean, boolean][] = [
        [() => true, false], [() => true, true], [() => false, false], [(opens) => opens !== now - 4, false], [(opens) => opens !== (known.known[0] ?? 0), true],
      ];
      for (const [sinks, isDown] of ways) {
        for (const last of [2, 3]) {
          const all = possible({ ...known, now }, sinks, isDown, last);
          for (const began of near) for (const comes of near) for (const skipped of near) {
            // What the caller sees to: what lasts is of now, what is skipped is new and has come.
            if ((skipped !== undefined && (skipped > now || skipped <= known.then)) || (isDown && began === undefined)) continue;
            for (const next of [null, ...odd, ...[4, 5, 7, 8, 9, 11, 13].map((n) => now + n + (now % 2))]) {
              if (next !== null && next <= now) continue;
              for (let boats = Number(isDown); boats <= last; boats++) {
                if ((next === null) !== (boats === last)) continue;
                const told = { skipped, began, comes, next };
                const takes = areDrawn({ id: '', modes: {}, rounds: known.rounds }, { now, known: known.known, due: known.due, ...told }, boats, (opens) => (opens === began ? isDown : sinks(opens)));
                if (takes !== all.has(nameOf(told, boats))) throw new Error(`${takes} at ${now}, ${isDown}, ${last}: ${nameOf(told, boats)}`);
                if (takes) taken++;
                else refused++;
              }
            }
          }
        }
      }
    }
    expect([taken > 100, refused > 1000]).toEqual([true, true]);
  });

  it('are refused in no time with turns as far off as a copy can name', () => {
    const far = 1e9 - 1;
    const takes = (next: number) => areDrawn({ id: '', modes: {}, rounds: [4, 6] }, { now: far - 5, known: [], due: 7, next }, 0, () => true);
    const start = worked();
    expect([takes(far), takes(far - 1), takes(far + 20)]).toEqual([true, false, false]);
    expect(worked() - start).toBeLessThan(50);
  });
});
