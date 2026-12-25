import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, SimEvent } from '../src/contract';
import { createLoopback, type LoopbackOptions } from '../src/net/loopback';
import { Lockstep } from '../src/net/lockstep';
import { PROTOCOL, readMessage, type MatchSetup, type SyncMessage } from '../src/net/protocol';
import { createDuel, createSim } from '../src/sim';
import * as trig from '../src/sim/trig';
import { Clock, createDuelist, randomSetup, recordTicks } from './duelists';

interface Device {
  /** Milliseconds between two frames, asked anew for each. */
  frame: () => number;
  /** Wraps everything this device reckons. */
  on?: <T>(work: () => T) => T;
}

const steady = (ms: number): Device => ({ frame: () => ms });

/** Two devices with one match, played by two scripts until it is settled on both. */
function play(setup: MatchSetup, devices: [Device, Device], link: LoopbackOptions = {}, during?: (matches: Lockstep[], ms: number) => void, sent?: (m: SyncMessage, from: number) => void) {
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
function expectAlike({ matches: [a, b], ticks: [one, two] }: ReturnType<typeof play>): void {
  expect([a.mismatches, b.mismatches, a.repairs, b.repairs]).toEqual([0, 0, 0, 0]);
  expect(one.size).toBeGreaterThan(100);
  expect([...two]).toEqual([...one]);
  expect(a.rules.hash()).toBe(b.rules.hash());
  expect(new Set([a.state.winner, b.state.winner])).toEqual(new Set(['player', 'computer']));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('determinism', () => {
  it('gives the same match at every tick on two devices, and again from its inputs, for 20 seeds and other frame times', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const setup = randomSetup(seed);
      let n = seed;
      const jumpy = () => 4 + ((n++ * 104729) % 90);
      const inputs: SyncMessage[][] = [[], []];
      const first = play(setup, [steady(1000 / 120), { frame: jumpy }], {}, undefined, (m, i) => m.t === 'in' && inputs[i].push(structuredClone(m)));
      expectAlike(first);

      const again = new Lockstep('host', 1, setup, () => {});
      const ticks = recordTicks(again);
      // Its own inputs are the recorded ones too, instead of what step() is given.
      const hands = again as unknown as { sent: number; inputs: Record<string, Map<number, object>> };
      hands.sent = Infinity;
      for (const m of inputs[0]) if (m.t === 'in') m.i.forEach((input, k) => hands.inputs[again.local].set(m.n + k, input));
      for (let i = 0; i < 100_000 && again.state.winner === null; i++) {
        if (again.starved && inputs[1].length) again.receive(inputs[1].shift()!); // one at a time: nothing far ahead is taken
        again.step(jumpy() / 1000, { x: 0, z: 0 });
      }
      expect([...ticks]).toEqual([...first.ticks[0]]);
    }
  }, 120_000);

  it('does not hang on the last digit of the engine\'s own functions', () => {
    // A device whose Math differs from the other's in the last digits, as browsers may.
    const { sin, cos, atan, atan2, hypot, pow } = Math;
    const off = (f: (...n: number[]) => number) => (...n: number[]) => f(...n) * (1 + 4e-16);
    const other: Device = {
      frame: () => 1000 / 60,
      on(work) {
        Object.assign(Math, { sin: off(sin), cos: off(cos), atan: off(atan), atan2: off(atan2), hypot: off(hypot), pow: off(pow) });
        try {
          return work();
        } finally {
          Object.assign(Math, { sin, cos, atan, atan2, hypot, pow });
        }
      },
    };
    for (let seed = 1; seed <= 6; seed++) expectAlike(play(randomSetup(seed), [steady(1000 / 60), other]));
  }, 60_000);

  it('has no other source of differences in the files of the rules', () => {
    // The computer player does not run between two humans; trig.ts holds the only choice.
    const skipped = ['computer.ts', 'tactics.ts', 'trig.ts'];
    const all = import.meta.glob<string>('../src/sim/**/*.ts', { query: '?raw', import: 'default', eager: true });
    const files = Object.entries(all).filter(([file]) => !skipped.some((name) => file.endsWith(`/${name}`)));
    expect(files.length).toBeGreaterThan(8);
    for (const [file, text] of files) {
      const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
      const found = code.match(/Math\.(?:random|sin|cos|tan|a?sinh?|acosh?|atan2?|hypot|pow|exp|log\w*|cbrt)\b|\*\*|\bDate\b|performance|navigator|window|document|localStorage|toLocale|Intl/g);
      expect(found, file).toBeNull();
    }
  });

  it('reckons sines and angles as the engine does, but for the last digits', () => {
    for (let i = -400; i <= 400; i++) {
      const x = i * 0.037;
      trig.exactly(() => {
        expect(Math.abs(trig.sin(x) - Math.sin(x)), `sin ${x}`).toBeLessThan(1e-14);
        expect(Math.abs(trig.cos(x) - Math.cos(x)), `cos ${x}`).toBeLessThan(1e-14);
        expect(Math.abs(trig.atan(x) - Math.atan(x)), `atan ${x}`).toBeLessThan(1e-15);
        expect(Math.abs(trig.atan2(x, 3 - i / 50) - Math.atan2(x, 3 - i / 50)), `atan2 ${x}`).toBeLessThan(1e-15);
      });
      expect(trig.sin(x)).toBe(Math.sin(x)); // against the computer nothing has changed
    }
    trig.exactly(() => {
      expect([trig.atan2(0, -1), trig.atan2(1, 0), trig.atan2(-1, 0), trig.atan2(0, 0)]).toEqual([Math.PI, Math.PI / 2, -Math.PI / 2, 0]);
      expect([trig.hypot(3, 4), trig.hypot(2, 3, 6), trig.power(0.5, 3), trig.power(7, 0)]).toEqual([5, 7, 0.125, 1]);
    });
  });
});

describe('a link that is slow and uneven', () => {
  it.each([
    ['up to 300 ms with jitter', 0, 300], ['in the wrong order', 8, 120],
  ])('gives the same match with messages %s', (_name, overtake, most) => {
    for (let seed = 21; seed <= 24; seed++) {
      let n = seed;
      const delay = () => most * (0.4 + 0.6 * (((n++ * 7919) % 100) / 100));
      expectAlike(play(randomSetup(seed), [steady(1000 / 60), steady(1000 / 25)], { delay, overtake }));
    }
  }, 30_000);

  it('keeps its pace while messages take less than the input delay', () => {
    const near = play(randomSetup(3), [steady(1000 / 60), steady(1000 / 60)], { delay: () => 40 });
    expect(near.took / 1000).toBeLessThan((near.ticks[0].size / 60) * 1.1);
  });
});

/** The guest's match is changed behind the rules' back, a second into the given turn. */
function corrupted(change: (state: MatchState) => void, turn = 2) {
  let done = false;
  return play(randomSetup(5), [steady(1000 / 60), steady(1000 / 40)], { delay: () => 50 }, ([, guest]) => {
    if (done || guest.state.turnNumber < turn) return;
    done = true;
    change(guest.rules.state);
  });
}

describe('two matches that have come to differ', () => {
  it.each<[string, (state: MatchState) => void]>([
    ['a hit point', (s) => (s.player.hp -= 1)],
    ['the ground', (s) => (s.terrain.height[700] += 1)],
    ['a match lost too early', (s) => Object.assign(s, { phase: 'over', winner: 'player' })],
    ['a match won by nobody else', (s) => (s.computer.hp = 1)],
  ])('are found out and repaired: %s', (_name, change) => {
    const { matches: [host, guest] } = corrupted(change);
    expect(host.mismatches).toBeGreaterThan(0);
    expect([host.repairs, guest.repairs]).toEqual([0, host.mismatches]);
    expect(host.mismatches).toBeLessThan(3);
    expect(guest.rules.hash()).toBe(host.rules.hash());
    expect(guest.state.winner).not.toBe(host.state.winner);
  });

  it('goes on from a copy exactly like the original, with shots of every kind in the air', () => {
    for (const shell of ['rooster', 'bomb1910', 'molotov'] as const) {
      const config = {
        seed: 12, map: 'downtown', playerVehicle: 'mangonel', playerShell: shell, computerVehicle: 'mortar',
        pvp: { computerShell: 'shell' },
      } as const;
      const [a, b] = [createDuel(config), createDuel(config)];
      const still = { player: { x: 0, z: 0 }, computer: { x: 0.6, z: 0.3 } };
      for (const [duel, pitch, time] of [[a, 1, 0.5], [b, 0.1, 9]] as const) { // the other one has gone its own way
        duel.endMove('player');
        duel.setAim('player', Math.PI / 2, pitch);
        duel.fire('player');
        duel.step(time, still);
      }
      expect(a.state.projectiles.length).toBeGreaterThan(0);
      const copy = JSON.stringify(a.save());
      const message = { v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s: JSON.parse(copy) as unknown };
      expect(readMessage(message)).not.toBeNull();
      b.load(JSON.parse(copy));
      a.load(JSON.parse(copy)); // the host goes on from the copy too
      expect(b.hash()).toBe(a.hash());
      for (let i = 0; i < 900; i++) {
        expect(b.step(1 / 60, still)).toEqual(a.step(1 / 60, still));
        expect(b.hash()).toBe(a.hash());
      }
    }
  });
});

describe('the rules for two humans', () => {
  const config = { seed: 4, map: 'battlefield', playerVehicle: 'abrams', playerShell: 'shell', computerVehicle: 'howitzer', pvp: { computerShell: 'beam' } } as const;
  const none = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };

  it('leave every decision of the second one to the human', () => {
    const duel = createDuel(config);
    duel.endMove('player');
    duel.setAim('player', 0, 1.3);
    duel.fire('player');
    duel.step(20, none);
    expect(duel.state).toMatchObject({ turn: 'computer', phase: 'move', computerShell: 'beam' });
    duel.step(60, none);
    expect(duel.state).toMatchObject({ turn: 'computer', phase: 'move' });
    const { x } = duel.state.computer;
    duel.step(0.5, { player: { x: 1, z: 0 }, computer: { x: -1, z: 0 } });
    expect(duel.state.computer.x).toBeLessThan(x - 1);
    expect(duel.state.player.x).toBe(10);
    expect([duel.endMove('player'), duel.fire('computer'), duel.endMove('computer')]).toEqual([false, false, true]);
  });

  it('give both five swaps, the beam\'s cooldown and the pass', () => {
    const duel = createDuel(config);
    const miss = (side: 'player' | 'computer') => {
      duel.endMove(side);
      duel.setAim(side, 0, 1.3);
      expect(duel.fire(side)).toBe(true);
      for (let i = 0; i < 600 && duel.state.turn === side; i++) duel.step(0.1, none);
    };
    miss('player');
    miss('computer');
    miss('player');
    expect(duel.state.beamCooldown).toEqual({ player: 0, computer: 1 });
    duel.endMove('computer');
    expect([duel.fire('computer'), duel.passTurn('player')]).toEqual([false, false]);
    for (const id of ['lance', 'shell', 'lance', 'shell', 'beam', 'lance'] as const) duel.changeShell('computer', id);
    expect(duel.state).toMatchObject({ computerShell: 'beam', computerChangesLeft: 0, shellChangesLeft: 5 });
    expect(duel.passTurn('computer')).toBe(true);
    expect(duel.state.turn).toBe('player');
  });

  it('are those of the match against the computer, digit for digit where no angle is reckoned', () => {
    const one = createSim({ ...config, pvp: undefined });
    const two = createDuel(config);
    expect(two.state.terrain).toEqual(one.state.terrain);
    one.endMove();
    two.endMove('player');
    one.setAim(1.5, 0.45);
    two.setAim('player', 1.5, 0.45);
    one.fire();
    two.fire('player');
    for (let i = 0; i < 60; i++) {
      one.step(1 / 60, none.player);
      two.step(1 / 60, none);
    }
    one.state.projectiles.forEach((p, i) => {
      for (const axis of ['x', 'y', 'z'] as const) expect(two.state.projectiles[i].pos[axis]).toBeCloseTo(p.pos[axis], 9);
    });
  });
});

describe('what the other device sends', () => {
  const pick = { vehicle: 'abrams', shell: 'shell' };
  const start = { v: PROTOCOL, t: 'start', m: 1, seed: 1, host: 'player', delay: 6, player: pick, computer: pick };
  const read = (message: object) => readMessage({ v: PROTOCOL, ...message });

  it('is taken when it is one of the messages', () => {
    expect(readMessage(start)).toMatchObject({ t: 'start', seed: 1 });
    expect(read({ t: 'in', m: 1, n: 0, i: [{}, { drive: [0, 1], acts: ['fire', { shell: 'beam' }, { aim: [1, 2] }] }] })).not.toBeNull();
  });

  it.each<[string, unknown]>([
    ['no object', 'hello'], ['nothing', null], ['no version', { t: 'hello', build: 'x' }], ['no type', { v: PROTOCOL }],
    ['a type of the language', { v: PROTOCOL, t: 'constructor' }],
    ['an unknown field', { ...start, extra: 1 }], ['a missing field', { v: PROTOCOL, t: 'away' }],
    ['a vehicle nobody can choose', { ...start, player: { vehicle: 'runnerBike', shell: 'shell' } }],
    ['a name of the language as a shell', { ...start, player: { vehicle: 'abrams', shell: 'toString' } }],
    ['no number to steer by', { v: PROTOCOL, t: 'in', m: 1, n: 0, i: [{ drive: [null, 0] }] }],
    ['too many ticks', { v: PROTOCOL, t: 'in', m: 1, n: 0, i: new Array(5000).fill({}) }],
    ['a broken copy', { v: PROTOCOL, t: 'snap', m: 1, n: 0, e: 1, s: { terrain: {} } }],
  ])('is refused when it is %s', (_name, message) => {
    expect(readMessage(message)).toBeNull();
  });

  it('tells another protocol from rubbish', () => {
    expect(readMessage({ v: PROTOCOL + 1, t: 'whatever' })).toBe('version');
  });
});
