// A check that fails on what the other device sends: it is refused like anything else that is wrong, and the session ends.
import { describe, expect, it, vi } from 'vitest';
import { createLoopback } from '../src/net/loopback';
import { PROTOCOL } from '../src/net/protocol';
import { Session } from '../src/net/session';
import { Clock } from './duelists';
import { drawAll } from '../src/net/draw';
import { copyOf } from './tamper';

const faulty = vi.hoisted(() => ({ isCopyOf: false, readMessage: false, reckonTo: false, drawAll: false, drawPick: false, createDuel: false }));
vi.mock('../src/net/protocol', async (original) => {
  const real = await original<typeof import('../src/net/protocol')>();
  const failing = <A extends unknown[], R>(name: keyof typeof faulty, work: (...args: A) => R) => (...args: A): R => {
    if (faulty[name]) throw new TypeError('a check has failed');
    return work(...args);
  };
  return { ...real, isCopyOf: failing('isCopyOf', real.isCopyOf), readMessage: failing('readMessage', real.readMessage) };
});

vi.mock('../src/net/draw', async (original) => {
  const real = await original<typeof import('../src/net/draw')>();
  const failing = <A extends unknown[], R>(name: 'drawAll' | 'drawPick', work: (...args: A) => R) => (...args: A): R => {
    if (faulty[name]) throw new TypeError('a draw has failed');
    return work(...args);
  };
  return { ...real, drawAll: failing('drawAll', real.drawAll), drawPick: failing('drawPick', real.drawPick) };
});

// The match reckoned again for a copy is the only one that is made while this is set.
vi.mock('../src/sim', async (original) => {
  const real = await original<typeof import('../src/sim')>();
  return {
    ...real,
    createDuel: (...args: Parameters<typeof real.createDuel>) => {
      if (faulty.createDuel) throw new TypeError('no match can be made');
      const duel = real.createDuel(...args);
      return faulty.reckonTo ? { ...duel, load: () => { throw new TypeError('the rules have failed'); } } : duel;
    },
  };
});

/** A guest, and the host's end of the link in the hands of the test. */
function join() {
  const own = new Clock();
  const { host, guest } = createLoopback({ schedule: own.after });
  const told: string[] = [];
  const session = new Session(guest, 'guest', {
    onOpen: () => told.push('open'), onMatch: () => told.push('match'), onPeer: () => {},
    onRepair: () => told.push('repair'), onEnd: (reason) => told.push(reason),
  }, { build: 'v1' });
  session.begin();
  const say = (message: object) => {
    host.send({ v: PROTOCOL, ...message });
    own.to(own.now + 10);
  };
  say({ t: 'hello', build: 'v1' });
  return { told, session, say };
}

const pick = { vehicle: 'abrams', shell: 'shell' } as const;

/** A guest in a match that was found to differ, and what the host sends then. */
function repair() {
  const { told, session, say } = join();
  say({ t: 'map', map: 'battlefield' });
  session.ready(pick);
  say({ t: 'ready', m: 1, ...pick });
  say({ t: 'start', m: 1, seed: 5, map: 'battlefield', host: 'player', delay: 6, player: pick, computer: pick });
  const { match } = session;
  match!.step(0.05, { x: 0, z: 0 });
  say({ t: 'hash', m: 1, n: match!.ticks, h: 1, e: 0 });
  return { told, session, send: () => say({ t: 'snap', m: 1, n: match!.ticks, e: 1, s: copyOf(match!.rules) }) };
}

describe('a copy of the match', () => {
  it('is taken when the checks go through', () => {
    const { told, session, send } = repair();
    send();
    expect([told, session.ended]).toEqual([['open', 'match', 'repair'], false]);
  });

  it.each(['isCopyOf', 'readMessage', 'reckonTo'] as const)('on which %s() itself fails ends the session as lost, and nothing is thrown', (name) => {
    const { told, session, send } = repair();
    faulty[name] = true;
    try {
      expect(send).not.toThrow();
    } finally {
      faulty[name] = false;
    }
    expect([told, session.ended]).toEqual([['open', 'match', 'lost'], true]);
  });
});

describe('the start of a match', () => {
  const ordinary = { player: pick, computer: pick };
  it.each([
    ['drawAll', { ...drawAll(5), all: true }], ['drawPick', ordinary], ['createDuel', ordinary], ['createDuel', { ...drawAll(5), all: true }],
  ] as const)('on which %s() fails ends the session as lost, and leaves no match', (name, setup) => {
    const { told, session, say } = join();
    if ('all' in setup) session.lobby();
    else session.ready(pick);
    say({ t: 'ready', m: 1, ...pick });
    faulty[name] = true;
    try {
      expect(() => say({ t: 'start', m: 1, seed: 5, host: 'player', delay: 6, ...setup })).not.toThrow();
    } finally {
      faulty[name] = false;
    }
    expect([told, session.ended, session.match]).toEqual([['open', 'lost'], true, null]);
    expect(session).toHaveProperty('number', 0);
  });
});

/** A host, and the guest's end of the link in the hands of the test. */
function host() {
  const own = new Clock();
  const { host: link, guest } = createLoopback({ schedule: own.after });
  const told: string[] = [];
  const sent: { t?: string }[] = [];
  guest.onMessage((message) => sent.push(message as { t?: string }));
  const session = new Session(link, 'host', {
    onOpen: () => told.push('open'), onMatch: () => told.push('match'), onPeer: () => {},
    onRepair: () => told.push('repair'), onEnd: (reason) => told.push(reason),
  }, { build: 'v1' });
  session.begin();
  const say = (message: object) => {
    guest.send({ v: PROTOCOL, ...message });
    own.to(own.now + 10);
  };
  say({ t: 'hello', build: 'v1' });
  return { told, session, say, sent, own };
}

describe('a match that the host cannot make', () => {
  it.each(['drawPick', 'createDuel'] as const)('ends the session as lost when %s() fails, and the guest is told of no start', (name) => {
    const { told, session, say, sent, own } = host();
    session.ready(pick);
    faulty[name] = true;
    try {
      expect(() => say({ t: 'ready', m: 1, ...pick })).not.toThrow();
    } finally {
      faulty[name] = false;
    }
    own.to(own.now + 10);
    expect([told, session.ended, session.match]).toEqual([['open', 'lost'], true, null]);
    expect(session).toHaveProperty('number', 0);
    expect(sent.filter((message) => message.t === 'start')).toEqual([]);
  });
});
