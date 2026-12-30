// What two pages do to the counts of the awards at the same time: each has scripts of its own, and they share the storage and the locks.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Store = typeof import('../src/awards/store');
type Run = () => unknown;

const LOCK = 'raf-awards';
const add = (key: string, n = 1) => ({ add: { [key]: n }, min: {} });

let store: Map<string, string>;
/** Those that ask for the lock, in order; `grant` lets the first one in, `cutOff` ends its request. */
let asking: { name: string; run: Run; fail: (error: Error) => void }[];
let api: { request: (name: string, run: Run) => Promise<unknown> } | undefined;

const counts = () => (JSON.parse(store.get('raf-awards')!) as { counts: Record<string, number> }).counts;
const flush = () => vi.advanceTimersByTimeAsync(0);
async function grant(): Promise<void> {
  asking.shift()!.run();
  await flush();
}
async function cutOff(name: string): Promise<void> {
  asking.shift()!.fail(Object.assign(new Error('cut off'), { name }));
  await flush();
}
async function open(): Promise<Store> {
  vi.resetModules();
  return import('../src/awards/store');
}

beforeEach(() => {
  vi.useFakeTimers();
  store = new Map([['raf-awards', '{"v":1,"counts":{"direct":10}}'], ['raf-award-floors', '{"v":1,"floors":{}}']]);
  asking = [];
  api = {
    request: (name, run) => new Promise((done, fail) => asking.push({ name, run: () => done(run()), fail })),
  };
  vi.stubGlobal('navigator', { get locks() { return api; } });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('two pages that change the counts', () => {
  it('do so under one lock, and a hit does not bring back what the other one has reset', async () => {
    const [a, b] = [await open(), await open()];
    a.addCounts(add('direct'));
    b.resetAwards();
    expect([asking.map(({ name }) => name), counts()]).toEqual([[LOCK, LOCK], { direct: 10 }]);
    expect([a.loadCounts(), b.loadCounts()]).toEqual([{ direct: 11 }, {}]); // each as it knows them
    asking.reverse();
    await grant(); // the reset, though the hit had been counted before it in its page
    expect(counts()).toEqual({});
    await grant();
    expect([counts(), a.loadCounts(), b.loadCounts()]).toEqual([{ direct: 1 }, { direct: 1 }, { direct: 1 }]);
  });

  it('lose nothing of each other, in one request for all that waits', async () => {
    const [a, b] = [await open(), await open()];
    for (let i = 0; i < 5; i++) {
      a.addCounts(add('direct'));
      b.addCounts(add('dodge'));
    }
    expect(asking).toHaveLength(2);
    await grant();
    await grant();
    expect(counts()).toEqual({ direct: 15, dodge: 5 });
  });

  it('do not write a rollback over by an older copy', async () => {
    store.set('raf-awards', '{"v":1,"counts":{"direct":10},"turn":{"mark":"m","since":{"direct":[4,10]}}}');
    const [a, b] = [await open(), await open()];
    b.addCounts(add('dodge'));
    expect(a.takeBack('m', 'l')).toBe(true);
    expect(a.loadCounts()).toEqual({ direct: 4 });
    asking.reverse();
    await grant();
    await grant();
    expect(JSON.parse(store.get('raf-awards')!)).toEqual({ v: 1, counts: { direct: 4, dodge: 1 }, turn: { mark: 'm', since: {} } });
  });

  it('do not bring back anything by what is put right as the counts are read', async () => {
    store.set('raf-award-floors', '{"v":1,"floors":{"mode.easy.wins":4}}'); // which the counts do not earn
    const [a, b] = [await open(), await open()];
    expect(a.loadAwards().floors).toEqual({});
    b.resetAwards();
    asking.reverse();
    await grant();
    await grant();
    expect([counts(), store.get('raf-award-floors')]).toEqual([{}, '{"v":1,"floors":{}}']);
  });
});

describe('changes that wait for the lock', () => {
  it('leave what is stored as it was when the page goes', async () => {
    const before = [...store];
    const a = await open();
    expect(a.addCounts(add('direct', 500)).length).toBeGreaterThan(0); // told at once
    expect([...store].filter(([key]) => key !== 'raf-award-waiting')).toEqual(before);
    asking = []; // it is gone
    expect((await open()).loadCounts()).toEqual({ direct: 10 });
  });

  it('are written later when the browser has cut the request off', async () => {
    const a = await open();
    a.addCounts(add('direct'));
    await cutOff('AbortError');
    expect([counts(), asking.length]).toEqual([{ direct: 10 }, 0]);
    await vi.advanceTimersByTimeAsync(1000);
    await grant();
    expect(counts()).toEqual({ direct: 11 });
  });

  it('are written without a lock when the browser refuses one or has none', async () => {
    const a = await open();
    a.addCounts(add('direct'));
    await cutOff('SecurityError');
    expect(counts()).toEqual({ direct: 11 });
    api = undefined;
    a.addCounts(add('direct'));
    expect([counts(), asking.length]).toEqual([{ direct: 12 }, 0]);
  });

  it('start from the win records of before a match that ends while they wait', async () => {
    store.clear();
    store.set('raf-record', '{"wins":4,"losses":2}');
    const a = await open();
    a.loadCounts();
    a.addCounts(add('wins.easy'));
    store.set('raf-record', '{"wins":5,"losses":2}');
    expect(a.loadCounts()['wins.easy']).toBe(5);
    await grant();
    expect(counts()['wins.easy']).toBe(5);
  });

  it('stay for the visit when storage is full, and are written on top of what is there once it is not', async () => {
    const a = await open();
    const { setItem, getItem } = localStorage;
    vi.stubGlobal('localStorage', { getItem, setItem: () => { throw new Error('full'); } });
    a.addCounts(add('direct'));
    await grant();
    expect([counts(), a.loadCounts()]).toEqual([{ direct: 10 }, { direct: 11 }]);
    vi.stubGlobal('localStorage', { getItem, setItem });
    store.set('raf-awards', '{"v":1,"counts":{}}'); // another page has reset them
    a.addCounts(add('dodge'));
    await grant();
    expect([counts(), a.loadCounts()]).toEqual([{ direct: 1, dodge: 1 }, { direct: 1, dodge: 1 }]);
  });
});
