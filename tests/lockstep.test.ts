import { afterEach, describe, expect, it, vi } from 'vitest';
import { PITCH_MAX, PITCH_MIN, type MatchState, type ShellId, type SimEvent, type VehicleId } from '../src/contract';
import { createLoopback, type LoopbackOptions } from '../src/net/loopback';
import { Lockstep, REPAIR_PAUSE, REPAIRS_MAX } from '../src/net/lockstep';
import { isCopyOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage } from '../src/net/protocol';
import { createDuel, createSim, SHELLS, VEHICLES, type Snapshot } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { otherSide } from '../src/sim/damage';
import { hitPart } from '../src/sim/hit';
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
  }, 240_000);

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

  it('tell what happened in the ticks reckoned again, and that what was told of them before is void', () => {
    const logs: Map<number, SimEvent[]>[] = [new Map(), new Map()];
    let from = -1;
    let wired = false;
    let done = false;
    const { matches: [host, guest] } = play(randomSetup(5), [steady(1000 / 60), steady(1000 / 40)], { delay: () => 50 }, (matches) => {
      if (!wired) matches.forEach((match, i) => {
        match.onEvents = (tick, events) => {
          expect(logs[i].has(tick)).toBe(false);
          logs[i].set(tick, events);
        };
        match.onRewind = (tick) => {
          from = tick;
          for (const key of [...logs[i].keys()]) if (key >= tick) logs[i].delete(key);
        };
      });
      wired = true;
      if (done || matches[1].state.turnNumber < 2) return;
      done = true;
      matches[1].rules.state.player.hp -= 1;
    });
    expect(guest.repairs).toBe(1);
    expect(from).toBeGreaterThan(0);
    const after = (log: Map<number, SimEvent[]>) => [...log].filter(([tick]) => tick >= from);
    const mirrored = after(logs[1]).map(([tick, events]) => [tick, events.map((e) => {
      if (e.type === 'phase') return { ...e, turn: otherSide(e.turn) };
      if (e.type === 'over') return { ...e, winner: otherSide(e.winner) };
      return 'side' in e ? { ...e, side: otherSide(e.side) } : e;
    })]);
    expect(mirrored).toEqual(after(logs[0]));
    expect(host.repairs).toBe(0);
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

describe('a device that does not keep to the protocol', () => {
  const still = { x: 0, z: 0 };
  const KEPT_MAX = 750; // entries for each kind, however long the match and whatever is sent
  type Hands = { inputs: Record<string, Map<number, object>>; ours: Map<number, number>; theirs: Map<number, object> };
  const handsOf = (match: Lockstep) => match as unknown as Hands;

  /** One device alone, with the match as the other one would send it. */
  function alone(role: 'host' | 'guest') {
    const setup: MatchSetup = { ...randomSetup(5), map: 'battlefield' };
    const sent: SyncMessage[] = [];
    let reckoned = 0;
    const match = new Lockstep(role, 1, setup, (m) => void sent.push(m));
    match.onTick = () => {
      if (++reckoned > 10_000) throw new Error('ticks without end');
    };
    const other = new Lockstep(role === 'host' ? 'guest' : 'host', 1, setup, () => {});
    const copy = () => JSON.parse(JSON.stringify(other.rules.save())) as Snapshot;
    const snap = (n: number, e: number) => match.receive({ t: 'snap', m: 1, n, e, s: copy() });
    /** The other one tells of another match before this tick. */
    const differ = (n: number, e: number) => match.receive({ t: 'hash', m: 1, n, h: 1, e });
    /** Plays on with nobody doing anything. */
    const run = (ticks: number) => {
      const until = match.ticks + ticks;
      for (let i = 0; i < ticks && match.ticks < until; i++) {
        match.receive({ t: 'in', m: 1, n: match.ticks + setup.delay, i: [{}] });
        match.step(1 / 60, still);
      }
      expect(match.ticks).toBe(until);
    };
    return { match, sent, copy, snap, differ, run, setup };
  }

  it('cannot replace a match that was not found to differ, nor with an old copy', () => {
    const { match, snap, differ } = alone('guest');
    expect(snap(0, 1)).toBe(false);
    differ(0, 0);
    expect(snap(0, 0)).toBe(false);
    expect(match.repairs).toBe(0);
    expect(snap(0, 1)).toBe(true);
    expect(snap(0, 2)).toBe(false); // one repair for one difference
    differ(0, 1);
    expect(snap(0, 1)).toBe(false);
    expect(match.repairs).toBe(1);
    expect(snap(0, 2)).toBe(true);
    expect(match.repairs).toBe(2);
  });

  it.each([2 ** 40, 61])('cannot send the match %i ticks ahead', (n) => {
    const { match, snap, differ, sent } = alone('guest');
    differ(0, 0);
    expect(snap(n, 1)).toBe(false);
    expect([match.ticks, match.repairs]).toEqual([0, 0]);
    match.step(1 / 60, still);
    expect(sent.reduce((all, m) => all + (m.t === 'in' ? m.i.length : 0), 0)).toBeLessThan(20);
  });

  it('cannot send it far back either, and a repair close by is caught up with', () => {
    const { match, snap, differ, run, sent } = alone('guest');
    run(100);
    differ(60, 0);
    expect(snap(30, 1)).toBe(false);
    expect(snap(95, 1)).toBe(true);
    expect(match.ticks).toBe(100);
    differ(95, 1);
    expect(snap(161, 2)).toBe(false);
    sent.length = 0;
    expect(snap(150, 2)).toBe(true); // more than ever happens, but within bounds
    match.step(1 / 60, still);
    const inputs = sent.flatMap((m) => (m.t === 'in' ? m.i : []));
    expect(inputs.length).toBeGreaterThan(40);
    expect(inputs.length).toBeLessThan(130);
  });

  it('has the ticks up to the present told again after a repair', () => {
    const { match, snap, differ, run } = alone('guest');
    const told: string[] = [];
    match.onEvents = (tick, events) => void (events.some((e) => e.type === 'phase' && e.phase === 'aim') && told.push(`aim ${tick}`));
    match.onRewind = (tick) => void told.push(`back ${tick}`);
    match.receive({ t: 'in', m: 1, n: 20, i: [{ acts: ['endMove'] }] }); // the host moves first
    run(40);
    expect(told).toEqual(['aim 20']);
    differ(20, 0);
    expect(snap(5, 1)).toBe(true);
    expect(match.ticks).toBe(40);
    expect(told).toEqual(['aim 20', 'back 5', 'aim 20']);
  });

  it('gets no more than one copy of the match each second, and only so many', () => {
    const { match, sent, differ } = alone('host');
    const copies = () => sent.filter((m) => m.t === 'snap').length;
    for (let i = 0; i < 200; i++) differ(0, match.mismatches === 0 ? 0 : 1);
    expect(copies()).toBe(1);
    expect(match.broken).toBe(false);
    // The match stands still; what is owed is sent once the pause is over.
    for (let i = 0; i < 58; i++) match.step(1 / 60, still);
    expect(copies()).toBe(1);
    for (let i = 0; i < 3; i++) match.step(1 / 60, still);
    expect(copies()).toBe(2);

    let goesOn = true;
    let seconds = 0;
    for (; goesOn && seconds < 50; seconds++) {
      match.step(REPAIR_PAUSE, still);
      goesOn = differ(0, copies());
    }
    expect([goesOn, match.broken, copies()]).toEqual([false, true, REPAIRS_MAX]);
    match.step(REPAIR_PAUSE, still);
    expect(copies()).toBe(REPAIRS_MAX);
  });

  it('cannot have the guest take more copies than an honest host would send', () => {
    const { match, snap, differ } = alone('guest');
    for (let e = 1; e <= REPAIRS_MAX; e++) {
      differ(0, e - 1);
      expect(snap(0, e)).toBe(true);
    }
    differ(0, REPAIRS_MAX);
    expect(snap(0, REPAIRS_MAX + 1)).toBe(false);
    expect(match.repairs).toBe(REPAIRS_MAX);
  });

  it('cannot reopen a match whose end both have confirmed', () => {
    const { match, sent, differ } = alone('host');
    Object.assign(match.rules.state, { phase: 'over', winner: 'player' });
    match.step(1 / 60, still);
    const last = sent.at(-1)!;
    match.receive({ t: 'hash', m: 1, n: 0, h: last.t === 'hash' ? last.h : -1, e: 0, end: true });
    expect(match.settled).toBe(true);
    differ(0, 0);
    expect([match.settled, match.mismatches, sent.some((m) => m.t === 'snap')]).toEqual([true, 0, false]);
  });

  it.each<[string, (s: Snapshot, setup: MatchSetup) => void]>([
    ['another map', ({ state }) => (state.map = 'beach')],
    ['another vehicle', ({ state }, { player }) => (state.player.id = player.vehicle === 'abrams' ? 'tiger2' : 'abrams')],
    ['another shell and no swap used', ({ state }, { computer }) => (state.computerShell = computer.shell === 'beam' ? 'lance' : 'beam')],
  ])('cannot put %s into a repair', (_name, change) => {
    const { match, differ, copy, setup } = alone('guest');
    differ(0, 0);
    const s = copy();
    change(s, setup);
    expect(match.receive({ t: 'snap', m: 1, n: 0, e: 1, s })).toBe(false);
    expect(match.repairs).toBe(0);
    expect(match.receive({ t: 'snap', m: 1, n: 0, e: 1, s: copy() })).toBe(true);
  });

  it('cannot fill the memory with inputs and hashes of far ticks', () => {
    const { match, run } = alone('host');
    for (let round = 0; round < 20; round++) {
      for (let k = 0; k < 300; k++) {
        const n = round * 1000 + k * 37;
        match.receive({ t: 'in', m: 1, n: n + 200, i: [{}, {}, {}] });
        match.receive({ t: 'hash', m: 1, n, h: 1, e: 1000 });
      }
      run(60);
    }
    const { inputs, ours, theirs } = handsOf(match);
    for (const map of [inputs.player, inputs.computer, ours, theirs]) expect(map.size).toBeLessThan(KEPT_MAX);
    expect(Math.max(...inputs[match.local === 'player' ? 'computer' : 'player'].keys())).toBeLessThan(match.ticks + 61);
    expect(Math.max(...theirs.keys())).toBeLessThan(match.ticks + 61);
  });

  it('gets a message it can take, however often the buttons were pressed while it was away', () => {
    const { match, sent, setup } = alone('host');
    const { state } = match.rules;
    const [first, second] = state.playerShell === 'lance' || state.playerShell === 'boulder' ? ['shell', 'rooster'] as const : ['lance', 'boulder'] as const;
    /** Presses 300 times while nothing comes, and returns what is sent of it once the other one is back. */
    const held = (press: (i: number) => void) => {
      for (let i = 0; i < 20; i++) match.step(1 / 60, still);
      expect(match.starved).toBe(true);
      sent.length = 0;
      for (let i = 0; i < 300; i++) {
        press(i);
        match.step(1 / 60, still);
      }
      expect(sent).toEqual([]);
      match.receive({ t: 'in', m: 1, n: match.ticks, i: new Array(setup.delay + 2).fill({}) });
      for (let i = 0; i < 20; i++) match.step(1 / 60, still);
      for (const m of sent) expect(readMessage({ v: PROTOCOL, ...m })).not.toBeNull();
      return sent.flatMap((m) => (m.t === 'in' ? m.i.flatMap((input) => input.acts ?? []) : []));
    };
    expect(held((i) => match.changeShell(i % 2 ? first : second))).toHaveLength(5); // as many as there are swaps
    expect(held(() => match.endMove())).toEqual(['endMove']);
    expect(state.phase).toBe('aim');
    Object.assign(state, { playerShell: 'beam', beamCooldown: { player: 1, computer: 0 } });
    const acts = held((i) => (match.passTurn(), match.setAim(i / 1000, 0.5)));
    expect(acts).toEqual(['pass', { aim: [0.299, 0.5] }]);
    expect(state.turn).toBe('computer');
  });

  it('cannot take back an input', () => {
    const { match } = alone('host');
    const theirs = handsOf(match).inputs[match.local === 'player' ? 'computer' : 'player'];
    match.receive({ t: 'in', m: 1, n: 6, i: [{ drive: [1, 0] }] });
    match.receive({ t: 'in', m: 1, n: 5, i: [{}, { drive: [-1, 0] }, { drive: [0, 1] }] });
    expect([theirs.get(6), theirs.get(7)]).toEqual([{ drive: [1, 0] }, { drive: [0, 1] }]);
  });

  it('gets the same aim on both devices, however often the gun was turned round', () => {
    let turned = 0;
    const result = play(randomSetup(7), [steady(1000 / 60), steady(1000 / 40)], { delay: () => 50 }, (matches) => {
      for (const match of matches) {
        const { turn, phase, player } = match.state;
        if (turn !== 'player' || phase !== 'aim' || turned >= 4) continue;
        match.setAim(player.yaw + 16 * Math.PI, player.pitch);
        if (!match.fire()) continue;
        turned++;
        expect(Math.abs(match.state.player.yaw)).toBeLessThanOrEqual(Math.PI);
      }
    });
    expect(turned).toBe(4);
    expectAlike(result);
  });

  it('cannot hit with a shot that is nowhere', () => {
    const { player } = createSim({ seed: 1, playerVehicle: 'abrams', playerShell: 'shell' }).state;
    const at = { x: player.x, y: player.y + 0.8, z: player.z };
    expect(hitPart(player, at)).not.toBeNull();
    for (const bad of [NaN, Infinity, -Infinity]) {
      for (const axis of ['x', 'y', 'z'] as const) expect(hitPart(player, { ...at, [axis]: bad })).toBeNull();
    }
    expect(hitPart({ ...player, heading: NaN, yaw: NaN, pitch: NaN }, at)).toBeNull();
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

  it('is brought to an aim the controls can make', () => {
    const aims = (...list: [number, number][]) => {
      const message = read({ t: 'in', m: 1, n: 0, i: [{ acts: list.map((aim) => ({ aim })) }] });
      if (message === null || message === 'version' || message.t !== 'in') return null;
      return message.i[0].acts!.map((act) => (typeof act === 'object' && 'aim' in act ? act.aim : null));
    };
    expect(aims([1, 0.5], [-Math.PI, PITCH_MIN], [Math.PI, PITCH_MAX])).toEqual([[1, 0.5], [-Math.PI, PITCH_MIN], [Math.PI, PITCH_MAX]]);
    const [far, back, huge] = aims([1 + 20 * Math.PI, 9], [-4, -9], [1e300, 1e300])!;
    expect(far![0]).toBeCloseTo(1, 9);
    expect(back![0]).toBeCloseTo(2 * Math.PI - 4, 9);
    expect([far![1], back![1], huge![1]]).toEqual([PITCH_MAX, PITCH_MIN, PITCH_MAX]);
    expect(Math.abs(huge![0])).toBeLessThanOrEqual(Math.PI);
    expect(aims(huge!)).toEqual([huge]); // the second time changes nothing
    for (const bad of [NaN, Infinity, null]) expect(aims([bad as number, 0])).toBeNull();
  });

  /** A match with six pellets or one bomb in the air. */
  function flying(shell: 'shell' | 'bomb1910'): Snapshot {
    const duel = createDuel({
      seed: 12, map: 'battlefield', playerVehicle: 'mangonel', playerShell: shell, computerVehicle: 'runner', pvp: { computerShell: 'shell' },
    });
    duel.endMove('player');
    duel.setAim('player', 1.5, 0.8);
    duel.fire('player');
    duel.step(0.5, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
    return JSON.parse(JSON.stringify(duel.save())) as Snapshot;
  }
  const isTaken = (s: Snapshot) => read({ t: 'snap', m: 1, n: 90, e: 1, s }) !== null;

  it.each<[string, (s: Snapshot) => void]>([
    ['two shots of one name', ({ state }) => (state.projectiles[1].id = state.projectiles[0].id)],
    ['what is kept of a shot, twice', ({ shots }) => (shots.payloads[1].id = shots.payloads[0].id)],
    ['the next shot named like one in the air', ({ shots }) => (shots.nextId = 1)],
    ['more HP than a vehicle has', ({ state }) => (state.player.hp = 10_001)],
    ['HP below none', ({ state }) => (state.player.hp = -1)],
    ['a better vehicle', ({ state }) => (state.player.hp = state.player.maxHp = 20_000)],
    ['no HP and no winner', ({ state }) => (state.player.hp = 0)],
    ['a winner of a match that goes on', ({ state }) => (state.winner = 'player')],
    ['an end without a winner', ({ state }) => Object.assign(state, { phase: 'over', projectiles: [] })],
    ['a winner without a reason', ({ state }) => Object.assign(state, { phase: 'over', projectiles: [], winner: 'player' })],
    ['the loser as the winner', ({ state }) => {
      state.computer.hp = 0;
      Object.assign(state, { phase: 'over', projectiles: [], winner: 'computer', turn: 'player' });
    }],
    ['a vehicle off the map', ({ state }) => (state.computer.x = 64)],
    ['a vehicle that never gets anywhere', ({ state }) => (state.computer.speed = 0)],
    ['too much energy', ({ state }) => (state.computer.energy = 101)],
    ['a gun turned beyond its range', ({ state }) => (state.computer.pitch = 1.5)],
    ['shields nobody carries', ({ state }) => (state.computer.shieldTurns = 0)],
    ['a fire that never goes out', ({ state }) => (state.computer.burnStacks = 1)],
    ['too many swaps', ({ state }) => (state.shellChangesLeft = 6)],
    ['a shot too fast to follow', ({ state }) => (state.projectiles[0].vel.x = 1e9)],
    ['a shot out of the world', ({ state }) => (state.projectiles[0].pos.y = 1e6)],
    ['a shot that does more damage', ({ shots }) => (shots.payloads[0].damage = 5000)],
    ['too many shots', ({ state, shots }) => {
      for (let id = 100; id < 130; id++) {
        state.projectiles.push({ ...state.projectiles[0], id });
        shots.payloads.push({ ...shots.payloads[0], id });
      }
      shots.nextId = 200;
    }],
    ['a block that does not exist', ({ terrain }) => (terrain.kind = `~${terrain.kind.slice(1)}`)],
  ])('is refused as a copy of the match with %s', (_name, change) => {
    const s = flying('shell');
    expect(s.state.projectiles.length).toBeGreaterThan(1);
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['longer than any', ({ state }) => (state.projectiles[0].fuse = 7)],
    ['of another length than its track', ({ state }) => (state.projectiles[0].fuse -= 1)],
    ['without a track', ({ shots }) => delete shots.payloads[0].track],
  ])('is refused as a copy with a fuse %s', (_name, change) => {
    const s = flying('bomb1910');
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  /** Copies of a match with this shot in the air, one for each tick until it is over. */
  function copies(vehicle: VehicleId, shell: ShellId, seed: number, pitch = 0.6): Snapshot[] {
    const duel = createDuel({
      seed, map: 'battlefield', playerVehicle: vehicle, playerShell: shell, computerVehicle: 'runner', pvp: { computerShell: 'shell' },
    });
    duel.endMove('player');
    duel.setAim('player', 1.5, pitch);
    duel.fire('player');
    const all: Snapshot[] = [];
    while (duel.state.phase === 'flight') {
      all.push(JSON.parse(JSON.stringify(duel.save())) as Snapshot);
      duel.step(1 / 60, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
    }
    return all;
  }
  const NEAR = 0.1;
  const inAir = (vehicle: VehicleId, shell: ShellId, seed = 12) => copies(vehicle, shell, seed)[0];

  it('is taken as a copy with any shot of any vehicle, all the way', () => {
    const counts = new Set<number>();
    let [procs, fireballs] = [0, 0];
    for (const { id } of Object.values(VEHICLES).filter((v) => v.selectable)) {
      for (const shell of Object.keys(SHELLS) as ShellId[]) {
        // The three counts of a Mangonel, and a throw or two with an instant kill.
        for (const seed of id === 'mangonel' ? [1, 2, 3, 4, 5, 6] : [1]) {
          const all = copies(id, shell, seed);
          // The far shot may leave the field; the near one comes down on it.
          for (const s of [...all, ...copies(id, shell, seed, NEAR)]) {
            expect(isTaken(s), `${id} ${shell} ${seed}`).toBe(true);
            fireballs = Math.max(fireballs, s.state.projectiles.filter((p) => p.fragment).length);
          }
          if (id === 'mangonel' && shell !== 'beam') counts.add(all[0].state.projectiles.length);
          if (all[0].state.projectiles.some((p) => p.proc)) procs++;
        }
      }
    }
    expect([...counts].sort()).toEqual([4, 5, 6]);
    expect(procs).toBeGreaterThan(0);
    expect(fireballs).toBeGreaterThan(4);
  }, 60_000);

  it.each<[string, () => Snapshot, (s: Snapshot) => void]>([
    ['a hammer that kills at once', () => inAir('ballista', 'mjolnir'), ({ state }) => (state.projectiles[0].proc = true)],
    ['a flying sword that kills at once', () => inAir('ballista', 'sword'), ({ state }) => (state.projectiles[0].proc = true)],
    ['a bomb that kills at once', () => inAir('ballista', 'bomb1910'), ({ state }) => (state.projectiles[0].proc = true)],
    ['a bomb that does nothing', () => inAir('ballista', 'bomb1910'), ({ shots }) => (shots.payloads[0].damage = 0)],
    ['a lance that does less', () => inAir('ballista', 'lance'), ({ shots }) => (shots.payloads[0].damage = 250)],
    ['a pellet that does as much as a whole shell', () => inAir('mangonel', 'shell'), ({ shots }) => (shots.payloads[0].damage = 1000)],
    ['a pellet of a throw of three', () => inAir('mangonel', 'shell'), ({ shots }) => (shots.payloads[0].damage = 1000 / 3)],
    ['a whole sword that does what one of five does', () => inAir('ballista', 'sword'), ({ shots }) => (shots.payloads[0].damage = 200)],
    ['a split sword that does what the whole one does', () => copies('ballista', 'sword', 12).find((s) => s.state.projectiles.length === 5)!,
      ({ shots }) => (shots.payloads[0].damage = 1000)],
    ['a split sword that is whole again', () => copies('ballista', 'sword', 12).find((s) => s.state.projectiles.length === 5)!,
      ({ shots }) => (shots.payloads[0].whole = true)],
    ['a beam in the air', () => inAir('ballista', 'lance'), (s) => {
      s.state.projectiles[0].shell = 'beam';
      s.shots.payloads[0].damage = 3000;
    }],
  ])('is refused as a copy with %s', (_name, make, change) => {
    const s = make();
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  /** Puts another shot like the first one in the air: in its throw, or in one of its own. */
  const another = ({ state, shots }: Snapshot, ownThrow = false, change: Partial<Snapshot['state']['projectiles'][number]> = {}) => {
    const id = shots.nextId++;
    state.projectiles.push({ ...state.projectiles[0], ...change, id });
    if (ownThrow) shots.throws.push([]);
    shots.payloads.push({ ...shots.payloads[0], id, throw: ownThrow ? shots.throws.length - 1 : 0 });
  };
  const pieces = (vehicle: VehicleId, shell: ShellId, count: number, seed = 12) => (
    () => copies(vehicle, shell, seed, NEAR).find((s) => s.state.projectiles.length === count)!);

  it.each<[string, () => Snapshot, (s: Snapshot) => void]>([
    ['two whole hammers, each its own throw', () => inAir('trebuchet', 'mjolnir'), (s) => another(s, true)],
    ['two whole hammers in one throw', () => inAir('trebuchet', 'mjolnir'), (s) => another(s)],
    ['a hammer of either side', () => inAir('trebuchet', 'mjolnir'), (s) => another(s, true, { owner: 'computer' })],
    ['a hammer of either side in one throw', () => inAir('mangonel', 'mjolnir'), ({ state }) => (state.projectiles[1].owner = 'computer')],
    ['a shot of the side whose turn it is not', () => inAir('trebuchet', 'mjolnir'), ({ state }) => (state.projectiles[0].owner = 'computer')],
    ['two kinds of shell in one throw', () => inAir('mangonel', 'mjolnir'), ({ state }) => (state.projectiles[1].shell = 'shell')],
    ['a throw of nothing beside the real one', () => inAir('trebuchet', 'mjolnir'), ({ shots }) => shots.throws.push([])],
    ['something kept of a shot that is not there', () => inAir('mangonel', 'mjolnir'), ({ state }) => state.projectiles.pop()],
    ['a pellet too many', pieces('mangonel', 'mjolnir', 4, 1), (s) => another(s)],
    ['pellets of throws of different counts', () => inAir('mangonel', 'mjolnir'), ({ shots: { payloads } }) => {
      payloads[0].damage = payloads[0].damage === 200 ? 250 : 200;
    }],
    ['the pellets shared out over two throws', () => inAir('mangonel', 'mjolnir'), ({ shots }) => {
      shots.throws.push([]);
      shots.payloads[0].throw = 1;
    }],
    ['a sixth sword of one', pieces('ballista', 'sword', 5), (s) => another(s)],
    ['a whole sword beside those of another', pieces('ballista', 'sword', 5), ({ shots: { payloads } }) => (
      Object.assign(payloads[0], { whole: true, damage: 1000 }))],
    ['a fifth fireball of one bottle', pieces('ballista', 'molotov', 4), (s) => another(s)],
    ['the bottle beside its fireballs', pieces('ballista', 'molotov', 4), ({ state }) => (state.projectiles[0].fragment = false)],
    ['as many bottles as were thrown beside fireballs', () => copies('mangonel', 'molotov', 1, NEAR).find(({ state }) => (
      state.projectiles.some((p) => p.fragment) && !state.projectiles[0].fragment))!, (s) => {
      while (s.state.projectiles.filter((p) => !p.fragment).length < 6) another(s);
    }],
  ])('is refused as a copy with %s', (_name, make, change) => {
    const s = make();
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  it('is taken with what a shot that ended the match left behind', () => {
    let left = 0;
    for (const shell of ['shell', 'mjolnir', 'sword', 'molotov'] as const) {
      for (let seed = 1; seed <= 8; seed++) {
        const duel = createDuel({
          seed, map: 'battlefield', playerVehicle: 'mangonel', playerShell: shell, computerVehicle: 'tiger2', pvp: { computerShell: 'shell' },
        });
        const { player, computer, terrain } = duel.state;
        terrain.height.fill(3);
        player.y = computer.y = 3;
        computer.hp = 1;
        const { yaw, pitch } = exactAim(player, computer, shell, terrain);
        duel.endMove('player');
        duel.setAim('player', yaw, pitch);
        duel.fire('player');
        while (duel.state.phase === 'flight') duel.step(1 / 60, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
        const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
        expect(isTaken(s), `${shell} ${seed}`).toBe(true);
        if (s.state.phase === 'over' && s.shots.payloads.length > 0) left++;
      }
    }
    expect(left).toBeGreaterThan(5);
  });

  it('is a copy of this match only with what its rules can make of the picks', () => {
    const setup: MatchSetup = {
      seed: 3, host: 'player', delay: 6, player: { vehicle: 'runner', shell: 'shell' }, computer: { vehicle: 'abrams', shell: 'lance' },
    };
    const duel = createDuel({
      seed: 3, map: 'river', playerVehicle: 'runner', playerShell: 'shell', computerVehicle: 'abrams', pvp: { computerShell: 'lance' },
    });
    const fits = (change: (state: Snapshot['state']) => void) => {
      const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
      change(s.state);
      return isCopyOf(s, setup, 'river');
    };
    const shot = { id: 1, owner: 'player', shell: 'shell' } as MatchState['projectiles'][number];
    expect(fits(() => {})).toBe(true);
    expect(fits((s) => (s.player.id = 'runnerBike'))).toBe(true); // it has split
    expect(fits((s) => Object.assign(s, { playerShell: 'beam', shellChangesLeft: 4 }))).toBe(true);
    expect(fits((s) => Object.assign(s, { playerShell: 'shell', shellChangesLeft: 3 }))).toBe(true); // there and back
    expect(fits((s) => s.projectiles.push(shot))).toBe(true);
    expect(fits((s) => (s.map = 'beach'))).toBe(false);
    expect(fits((s) => (s.computer.id = 'runnerBike'))).toBe(false);
    expect(fits((s) => (s.player.id = 'abrams'))).toBe(false);
    expect(fits((s) => (s.playerShell = 'beam'))).toBe(false);
    expect(fits((s) => (s.shellChangesLeft = 4))).toBe(false); // a swap for the same shell
    expect(fits((s) => (s.computerShell = 'beam'))).toBe(false);
    expect(fits((s) => s.projectiles.push({ ...shot, shell: 'lance' }))).toBe(false);
    expect(fits((s) => s.projectiles.push({ ...shot, owner: 'computer' }))).toBe(false);
  });

  it('is taken as a copy at any moment of an honest match', () => {
    let copies = 0;
    for (let seed = 31; seed <= 50; seed++) {
      let frame = 0;
      const check = (match: Lockstep) => {
        copies++;
        const s = JSON.parse(JSON.stringify(match.rules.save())) as Snapshot;
        if (!isTaken(s) || !isCopyOf(s, randomSetup(seed), match.state.map)) throw new Error(`refused, seed ${seed}: ${JSON.stringify({ ...s, terrain: null })}`);
      };
      const { matches } = play(randomSetup(seed), [steady(1000 / 60), steady(1000 / 60)], {}, ([host]) => {
        if (frame++ % 9 === 0) check(host);
      });
      check(matches[0]);
    }
    expect(copies).toBeGreaterThan(1000);
  }, 240_000);

  it('tells another protocol from rubbish', () => {
    expect(readMessage({ v: PROTOCOL + 1, t: 'whatever' })).toBe('version');
    // A build from before the copy of the match changed its shape.
    expect(readMessage({ v: 1, t: 'hello', build: 'x' })).toBe('version');
  });
});
