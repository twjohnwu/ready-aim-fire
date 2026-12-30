// The clock of the tests with a time limit: a slow machine is allowed for, a slow rule is not.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** Milliseconds that the thread has spent, and what everything takes that the clock does between two looks at that, as its yardstick. */
let [spent, look] = [0, 0];
let worked: () => number;

beforeEach(async () => {
  [spent, look] = [0, 0.05];
  const { process } = globalThis as unknown as { process: { threadCpuUsage(): { user: number; system: number } } };
  vi.spyOn(process, 'threadCpuUsage').mockImplementation(() => ({ user: 1000 * (spent += look), system: 0 }));
  vi.resetModules(); // a clock that has not begun
  ({ worked } = await import('./helpers'));
  worked();
});
afterEach(() => void vi.restoreAllMocks());

/** What the clock tells of so many milliseconds of work, which may do something else besides. */
function time(ms: number, besides = () => {}): number {
  const start = worked();
  spent += ms;
  besides();
  return worked() - start;
}

it('does not allow for a slowness that the timed work itself has brought about', () => {
  expect(time(24, () => { look = 0.96; })).toBeGreaterThanOrEqual(24);
});

it('allows for a machine that was slow before the work, but only so far', () => {
  expect(time(24)).toBeGreaterThanOrEqual(24);
  look = 0.96;
  time(24); // by its end the clock knows
  expect(time(24)).toBeLessThan(16);
  look = 1000;
  time(24);
  expect(time(6000)).toBeGreaterThanOrEqual(1000);
});
