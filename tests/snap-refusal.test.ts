// A copy of the host's match that nothing here waits for is refused before anybody looks into it: the checks of a whole match take long.
import { describe, expect, it } from 'vitest';
import type { Role } from '../src/net/link';
import { Lockstep, REPAIR_WINDOW, REPAIRS_MAX } from '../src/net/lockstep';
import { headOfCopy, type MatchSetup, PROTOCOL, readMessage, type SyncMessage } from '../src/net/protocol';
import { Session } from '../src/net/session';
import type { Snapshot } from '../src/sim';
import { copyOf } from './tamper';

const pick = { vehicle: 'abrams', shell: 'shell' } as const;
const setup: MatchSetup = { seed: 5, map: 'battlefield', host: 'player', delay: 6, player: pick, computer: pick };

/** A copy that counts how often a part of it is looked at. */
function watched(s: Snapshot): { s: Snapshot; looks: () => number } {
  let looks = 0;
  const spied = {};
  for (const [key, value] of Object.entries(s)) {
    Object.defineProperty(spied, key, {
      enumerable: true,
      get: () => {
        looks++;
        return value as unknown;
      },
    });
  }
  return { s: spied as Snapshot, looks: () => looks };
}

/** One device alone, before the first tick, and what the other one sends: that the two differ, and a copy. */
function alone(role: Role) {
  const match = new Lockstep(role, 1, setup, () => {});
  const differ = () => match.receive({ t: 'hash', m: 1, n: match.ticks, h: 1, e: 0 });
  const copy = watched(copyOf(match.rules));
  const snap = (n = match.ticks, e = 1): SyncMessage => ({ t: 'snap', m: 1, n, e, s: copy.s });
  return { match, differ, snap, looks: copy.looks };
}

describe('a copy of the match that nobody waits for', () => {
  it('is told by its head, for which nothing of the copy is looked at', () => {
    const { snap, looks } = alone('guest');
    expect(headOfCopy({ v: PROTOCOL, ...snap(7, 2) })).toEqual({ m: 1, n: 7, e: 2 });
    expect(looks()).toBe(0);
    expect(readMessage({ v: PROTOCOL, ...snap() })).not.toBeNull();
    expect(looks()).toBeGreaterThan(0); // the spy sees the checks
  });

  it('has no such head when it is anything else, or not a valid one', () => {
    const { snap } = alone('guest');
    const wrong = [null, 'snap', [], { ...snap() }, { v: PROTOCOL + 1, ...snap() }, { v: PROTOCOL, t: 'hash', m: 1, n: 1, h: 1, e: 0 },
      ...['m', 'n', 'e'].flatMap((key) => [-1, 0.5, '1', null, undefined, 2 ** 60].map((value) => ({ v: PROTOCOL, ...snap(), [key]: value })))];
    for (const data of wrong) expect(headOfCopy(data)).toBeNull();
  });

  it('is due only on the guest, once the two were found to differ, and for a tick and a repair that can be', () => {
    const { match, differ } = alone('guest');
    expect(match.isCopyDue(0, 1)).toBe(false);
    differ();
    expect(match.isCopyDue(0, 1)).toBe(true);
    for (const [n, e] of [[0, 0], [0, REPAIRS_MAX + 1], [REPAIR_WINDOW + 1, 1], [-1, 1]]) expect(match.isCopyDue(n, e), `${n}, ${e}`).toBe(false);
    const host = alone('host');
    host.differ();
    expect(host.match.isCopyDue(0, 1)).toBe(false);
  });

  it('is refused by the match without a look at it, and one that is due is looked at', () => {
    const guest = alone('guest');
    expect([guest.match.receive(guest.snap()), guest.looks()]).toEqual([false, 0]);
    guest.differ();
    expect([guest.match.receive(guest.snap(0, 0)), guest.looks()]).toEqual([false, 0]);
    guest.match.receive(guest.snap());
    expect(guest.looks()).toBeGreaterThan(0);
    const host = alone('host');
    host.differ();
    expect([host.match.receive(host.snap()), host.looks()]).toEqual([true, 0]); // it passes over them
  });
});

/** A session in its first match, and the other end of its link in the hands of the test. */
function join(role: Role) {
  const told: string[] = [];
  let hear: (message: unknown) => void = () => {};
  const session = new Session({ send: () => {}, onMessage: (listener) => void (hear = listener), onClose: () => {}, close: () => {} }, role, {
    onOpen: () => {}, onMatch: () => told.push('match'), onPeer: () => {}, onRepair: () => told.push('repair'), onEnd: (reason) => told.push(reason),
  }, { build: 'v1', pickMatch: () => ({ seed: 5, map: 'battlefield' }) });
  session.begin();
  const say = (message: object) => hear({ v: PROTOCOL, ...message });
  const greet = () => say({ t: 'hello', build: 'v1' });
  const start = () => {
    greet();
    if (role === 'guest') say({ t: 'map', map: 'battlefield' });
    session.ready(pick);
    say({ t: 'ready', m: 1, ...pick });
    if (role === 'guest') say({ t: 'start', m: 1, ...setup });
    expect(told).toEqual(['match']);
  };
  /** Sends a copy, and tells how often it was looked at. */
  const snap = (head: { m?: number; e?: number } = {}): number => {
    const { s, looks } = watched(copyOf((session.match ?? new Lockstep('host', 1, setup, () => {})).rules));
    say({ t: 'snap', m: 1, n: 0, e: 1, ...head, s });
    return looks();
  };
  const differ = () => say({ t: 'hash', m: 1, n: 0, h: 1, e: 0 });
  return { told, session, greet, start, snap, differ };
}

describe('a session that is sent one', () => {
  it('ends on the guest, before a look at it, when no repair is due', () => {
    const { told, start, snap } = join('guest');
    start();
    expect([snap(), told]).toEqual([0, ['match', 'lost']]);
  });

  it('goes on at the host, which looks at none, however many come', () => {
    const { told, session, start, snap, differ } = join('host');
    start();
    differ();
    expect(Array.from({ length: 100 }, () => snap()).filter((looks) => looks > 0)).toEqual([]);
    expect([told, session.ended]).toEqual([['match'], false]);
  });

  it('looks at one that is due, and takes it', () => {
    const { told, start, snap, differ } = join('guest');
    start();
    differ();
    expect(snap()).toBeGreaterThan(0);
    expect(told).toEqual(['match', 'repair']);
  });

  it('passes over one of a match before, and ends on one of a match to come or before the greeting', () => {
    const old = join('guest');
    old.start();
    expect([old.snap({ m: 0 }), old.told]).toEqual([0, ['match']]);
    expect([old.snap({ m: 2 }), old.told]).toEqual([0, ['match', 'lost']]);
    const early = join('guest');
    expect([early.snap(), early.told]).toEqual([0, ['lost']]);
    const idle = join('guest');
    idle.greet();
    expect([idle.snap({ m: 0 }), idle.told]).toEqual([0, []]);
  });
});
