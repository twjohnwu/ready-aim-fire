// @ts-expect-error: this project has no types for Node
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, expect } from 'vitest';

/** The keys asked for so far, of each fixture that this test file has registered. */
const asked = new Map<string, Set<string>>();
const fixture = (name: string) => new URL(`./fixtures/${name}.json`, import.meta.url);
const recorded = (name: string) => JSON.parse(readFileSync(fixture(name), 'utf8')) as Record<string, unknown>;

type Ran = { tasks?: Ran[]; result?: { state?: string } };
const allPassed = (task: Ran): boolean => (task.tasks ? task.tasks.every(allPassed) : task.result?.state === 'pass');

// A value that no test asks for is left over. Only a run of the whole file in which all tests passed can tell.
afterAll(({}, file) => {
  if (!allPassed(file as Ran)) return;
  for (const [name, keys] of asked) {
    expect(Object.keys(recorded(name)).filter((key) => !keys.has(key)), `fixtures/${name}.json has values that no test reads`)
      .toEqual([]);
  }
});

/**
 * Recorded digests of matches and maps, one file for each test file: fixtures/<name>.json.
 * After a change of the rules on purpose, record them all again with
 *   RAF_UPDATE_DIGESTS=1 npm test -- difficulty maps
 * Without that variable nothing is written, and a value that is not there fails the test; so does one that
 * no test reads. In CI the variable is refused.
 * A test file calls this once, as it loads: its fixture is checked for unread values even if nothing is compared.
 */
export function recordedIn(name: string): (key: string, actual: unknown, message?: string) => void {
  const keys = new Set<string>();
  asked.set(name, keys);
  return (key, actual, message = key) => {
    keys.add(key);
    expectRecorded(name, key, actual, message);
  };
}

function expectRecorded(name: string, key: string, actual: unknown, message: string): void {
  const file = fixture(name);
  const values = recorded(name);
  if (import.meta.env.RAF_UPDATE_DIGESTS === '1') {
    if (import.meta.env.CI) throw new Error('RAF_UPDATE_DIGESTS is set in CI: nothing would be checked; unset it');
    values[key] = actual;
    // one value to a line, so that a change shows which seeds it moved
    const lines = Object.entries(values).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
    writeFileSync(file, `{\n${lines.join(',\n')}\n}\n`);
    return;
  }
  expect(Object.keys(values), `fixtures/${name}.json has no value "${key}"`).toContain(key);
  expect(actual, message).toEqual(values[key]);
}
