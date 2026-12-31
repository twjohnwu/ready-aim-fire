// What the lockstep test files share: two devices with one match, and the tidying after each test.
import { afterEach, expect, vi } from 'vitest';
import { createLoopback, type LoopbackOptions } from '../src/net/loopback';
import { Lockstep } from '../src/net/lockstep';
import { PROTOCOL, readMessage, type MatchSetup, type SyncMessage } from '../src/net/protocol';
import type { SimEvent } from '../src/contract';
import { Clock, createDuelist, recordTicks } from './duelists';

export function restoreMocksAfterEach(): void {
  afterEach(() => {
    vi.restoreAllMocks();
  });
}

export interface Device {
  /** Milliseconds between two frames, asked anew for each. */
  frame: () => number;
  /** Wraps everything this device reckons. */
  on?: <T>(work: () => T) => T;
}

export const steady = (ms: number): Device => ({ frame: () => ms });

/** Two devices with one match, played by two scripts until it is settled on both. */
export function play(setup: MatchSetup, devices: [Device, Device], link: LoopbackOptions = {}, during?: (matches: Lockstep[], ms: number) => void, sent?: (m: SyncMessage, from: number) => void) {
  const clock = new Clock();
  const { host, guest } = createLoopback({ ...link, schedule: clock.after });
  const ends = [host, guest];
  const seats = devices.map(({ frame, on = (work) => work() }, i) => {
    const send = (m: SyncMessage) => {
      sent?.(m, i);
      ends[i].send({ v: PROTOCOL, ...m });
    };
    const match = on(() => new Lockstep(i === 0 ? 'host' : 'guest', 1, setup, send));
    const seat = { match, on, frame, ticks: recordTicks(match), script: createDuelist(setup.seed * 2 + i), next: 0, events: [] as SimEvent[] };
    ends[i].onMessage((data) => {
      const message = readMessage(data);
      if (!message || message === 'version') throw new Error(`refused ${JSON.stringify(data).slice(0, 200)}`);
      on(() => match.receive(message as SyncMessage));
    });
    return seat;
  });
  const matches = seats.map((s) => s.match);
  while (!matches.every((m) => m.settled)) {
    if (clock.now > 3_600_000) throw new Error('no end');
    const seat = seats[0].next <= seats[1].next ? seats[0] : seats[1];
    clock.to(seat.next);
    during?.(matches, clock.now);
    const ms = seat.frame();
    seat.on(() => seat.events.push(...seat.match.step(ms / 1000, seat.script(seat.match, ms / 1000))));
    seat.next += ms;
  }
  return { matches, ticks: seats.map((s) => s.ticks), events: seats.map((s) => s.events), took: clock.now };
}

/** Both devices had the same match at every tick they both reckoned, and the same end. */
export function expectAlike({ matches: [a, b], ticks: [one, two] }: ReturnType<typeof play>): void {
  expect([a.mismatches, b.mismatches, a.repairs, b.repairs]).toEqual([0, 0, 0, 0]);
  expect(one.size).toBeGreaterThan(100);
  expect([...two]).toEqual([...one]);
  expect(a.rules.hash()).toBe(b.rules.hash());
  expect(new Set([a.state.winner, b.state.winner])).toEqual(new Set(['player', 'computer']));
}
