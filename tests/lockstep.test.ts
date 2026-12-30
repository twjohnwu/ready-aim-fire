import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, PITCH_MAX, PITCH_MIN, type MatchState, type ShellId, type Side, type SimEvent, type VehicleId } from '../src/contract';
import { createLoopback, type LoopbackOptions } from '../src/net/loopback';
import { Lockstep, REPAIR_PAUSE, REPAIRS_MAX } from '../src/net/lockstep';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage, type TickInput } from '../src/net/protocol';
import { createDuel, createSim, SHELLS, VEHICLES, type Snapshot } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { pointsTaken } from '../src/sim/collapse';
import { BURN_TURNS, otherSide } from '../src/sim/damage';
import { hitPart } from '../src/sim/hit';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';
import * as trig from '../src/sim/trig';
import { Clock, createDuelist, randomSetup, recordTicks, watchTicks } from './duelists';
import { land, throwAt, throwOnto } from './helpers';
import { oldField } from './oldfield';
import { cellOf, guns, line, RANGE, range } from './range';
import { TAMPERS, TRAIN_TAMPERS } from './tamper';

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

describe('a map that fires at itself', () => {
  const BARRAGES = [
    guns([], { area: { rect: [2, 61, 2, 37] }, shells: 6 }),
    guns([], { id: 'coast', area: { rect: [4, 30, 5, 35] }, shells: 3, rounds: [1, 3], modes: { pvp: 'hidden' } }),
  ];

  it('gives the same match at every tick on two devices', () => {
    range(BARRAGES);
    let landed = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const played = play({ ...randomSetup(seed), map: RANGE }, [steady(1000 / 120), steady(1000 / 35)]);
      expectAlike(played);
      const salvos = played.events.map((events) => events.filter((e) => e.type === 'salvoLanded'));
      expect(salvos[1]).toEqual(salvos[0]);
      landed += salvos[0].length;
    }
    expect(landed).toBeGreaterThan(20);
  }, 60_000);

  it('goes on from a copy exactly like the original, in a match that had come elsewhere', () => {
    range(BARRAGES);
    const config = duelOf({ ...randomSetup(5), map: RANGE });
    const [a, b] = [createDuel(config), createDuel(config)];
    const still = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
    const next = (duel: typeof a) => {
      const { turn, turnNumber } = duel.state;
      duel.endMove(turn);
      duel.setAim(turn, Math.PI, 0.3);
      if (!duel.fire(turn)) duel.passTurn(turn);
      const events: SimEvent[] = [];
      for (let i = 0; duel.state.turnNumber === turnNumber && i < 3000; i++) events.push(...duel.step(1 / 60, still));
      return events;
    };
    next(a);
    for (let i = 0; i < 4; i++) next(b);
    expect([a.state.turnNumber, a.state.salvos.length > 0, b.state.turnNumber]).toEqual([2, true, 5]);
    b.load(JSON.parse(JSON.stringify(a.save())));
    let landed = 0;
    for (let i = 0; i < 6; i++) {
      expect(b.hash()).toBe(a.hash());
      const events = next(a);
      landed += events.filter((e) => e.type === 'salvoLanded').length;
      expect(next(b)).toEqual(events);
    }
    expect(b.hash()).toBe(a.hash());
    expect(landed).toBeGreaterThan(1);
  });

  it.each([1, 2])('goes on alike on a guest that takes the copy between draw and landing, in turn %i', (turn) => {
    range(BARRAGES);
    let done = false;
    const pending: number[] = [];
    const { matches: [host, guest], events } = play({ ...randomSetup(5), map: RANGE }, [steady(1000 / 60), steady(1000 / 40)], { delay: () => 50 }, ([, other]) => {
      const { state } = other.rules;
      if (other.repairs === 1 && pending.length === 0) pending.push(state.turnNumber, state.salvos.length);
      if (done || state.turnNumber < turn) return;
      done = true;
      state.salvos = []; // it has lost sight of them
    });
    expect([host.repairs, guest.repairs]).toEqual([0, 1]);
    expect(pending[0]).toBeLessThan(3);
    expect(pending[1]).toBeGreaterThan(0);
    expect(guest.rules.hash()).toBe(host.rules.hash());
    expect(events.map((all) => all.filter((e) => e.type === 'salvoLanded').length > 0)).toEqual([true, true]);
  });
});

describe('a map with trains, that fires at itself too', () => {
  const BARRAGES = [guns([], { area: { rect: [2, 61, 2, 37] }, shells: 4, rounds: [1, 2] })];
  // One track before each start, so that the vehicles are often on one, and one across both.
  const TRACKS = [line({ lanes: [18, 21], modes: { pvp: 'marked' } }), line({ id: 'branch', along: 'z', lanes: [9, 12], rounds: [1, 3], modes: { pvp: 'hidden' } })];
  const TANKS = [cellOf(20, 19), cellOf(14, 20), cellOf(50, 20), cellOf(11, 30)];
  const onTracks = () => range(BARRAGES, undefined, TANKS, TRACKS);
  const still = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };

  it('gives the same match at every tick on two devices', () => {
    onTracks();
    const seen = { trainPassed: 0, pushed: 0, salvoLanded: 0 };
    for (let seed = 1; seed <= 16; seed++) {
      const played = play({ ...randomSetup(seed), map: RANGE }, [steady(1000 / 120), steady(1000 / 35)]);
      expectAlike(played);
      for (const type of ['trainPassed', 'pushed', 'salvoLanded'] as const) {
        const [one, two] = played.events.map((events) => events.filter((e) => e.type === type).length);
        expect(two).toBe(one);
        seen[type] += one;
      }
    }
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(8);
  }, 60_000);

  it('goes on alike on a guest that takes the copy between the draw of a train and its coming', () => {
    onTracks();
    let done = false;
    let taken: [turn: number, trains: number] | null = null;
    const { matches: [host, guest], events } = play({ ...randomSetup(5), map: RANGE }, [steady(1000 / 60), steady(1000 / 40)], { delay: () => 50 }, ([, other]) => {
      const { state } = other.rules;
      if (other.repairs === 1) taken ??= [state.turnNumber, state.trains.length];
      if (done || state.turnNumber < 3) return;
      done = true;
      state.trains = []; // it has lost sight of it
    });
    expect([host.repairs, guest.repairs]).toEqual([0, 1]);
    expect(taken).toEqual([expect.any(Number), 1]);
    expect(taken![0]).toBeLessThan(5);
    expect(guest.rules.hash()).toBe(host.rules.hash());
    expect(events.map((all) => all.filter((e) => e.type === 'trainPassed').length > 0)).toEqual([true, true]);
  }, 60_000);

  it('a copy goes on exactly like the original, taken with a train on its way or with a vehicle just pushed', () => {
    onTracks();
    const config = duelOf({ ...randomSetup(5), map: RANGE });
    const next = (duel: ReturnType<typeof createDuel>) => {
      const { turn, turnNumber } = duel.state;
      duel.endMove(turn);
      duel.setAim(turn, Math.PI, 0.3);
      if (!duel.fire(turn)) duel.passTurn(turn);
      const events: SimEvent[] = [];
      for (let i = 0; duel.state.turnNumber === turnNumber && i < 3000; i++) events.push(...duel.step(1 / 60, still));
      return events;
    };
    for (const turn of [3, 5]) {
      const [a, b] = [createDuel(config), createDuel(config)]; // the other one has not gone as far
      while (a.state.turnNumber < turn) next(a);
      if (turn === 3) expect(a.state.trains.length).toBe(1);
      else expect(a.state.player.pushed || a.state.computer.pushed).toBe(true);
      b.load(JSON.parse(JSON.stringify(a.save())));
      let came = 0;
      for (let i = 0; i < 4; i++) {
        expect(b.hash()).toBe(a.hash());
        const events = next(a);
        came += events.filter((e) => e.type === 'trainPassed').length;
        expect(next(b)).toEqual(events);
      }
      expect(b.hash()).toBe(a.hash());
      expect(came).toBeGreaterThan(0);
    }
  });

  it('a copy is taken after every step, and none that was tampered with', () => {
    const tampered: Record<string, { all: number; undone: number }> = {};
    let pushes = 0;
    for (let seed = 1; seed <= 16; seed++) {
      onTracks();
      const match: MatchSetup = { ...randomSetup(seed), map: RANGE, host: 'player' };
      const world = mapOf(match);
      const duel = createDuel(duelOf(match));
      const { state } = duel;
      const [dice, luck] = [mulberry32(seed + 500), mulberry32(seed + 900)];
      const ways = () => ({ x: dice() * 2 - 1, z: dice() * 2 - 1 });
      const known = [{ tick: 0, match: structuredClone(duel.save()) }];
      const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
      let drives = { player: ways(), computer: ways() };
      let turn = 0;
      let acts = 0;
      for (let steps = 0; state.phase !== 'over' && state.turnNumber <= 14;) {
        if (state.turnNumber !== turn) {
          turn = state.turnNumber;
          drives = { player: ways(), computer: ways() };
          acts = 30 * dice();
        }
        const events = duel.step(1 / 60, drives);
        pushes += events.filter((e) => e.type === 'pushed').length;
        for (const side of ['player', 'computer'] as const) inputs[side].set(steps, { drive: [drives[side].x, drives[side].z] });
        if (state.phase === 'move' && --acts < 0) {
          const { turn: me } = state;
          duel.endMove(me);
          const aim = boundAim(Math.PI, 0.3);
          duel.setAim(me, ...aim);
          const fired = duel.fire(me);
          if (!fired) duel.passTurn(me);
          inputs[me].get(steps)!.acts = ['endMove', { aim }, fired ? 'fire' : 'pass'];
        }
        const s = duel.save();
        if (++steps % 60 === 0) known.unshift({ tick: steps, match: structuredClone(s) });
        const then = known[steps % Math.min(5, known.length)];
        const isTaken = (t: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s: t }) !== null;
        if (!isTaken(s) || !isCopyOf(s, match, RANGE, world, steps % 10 ? then.match : undefined)) {
          throw new Error(`refused, seed ${seed}, turn ${turn}: ${JSON.stringify({ ...s, terrain: null })}`);
        }
        if (luck() > (state.player.pushed || state.computer.pushed ? 0.03 : 0.004)) continue;
        const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
        Object.assign(guest, { tick: steps, agreed: then, inputs, repairDue: true });
        const takes = (t: Snapshot) => isTaken(t) && guest.receive({ t: 'snap', m: 1, n: steps, e: 1, s: structuredClone(t) });
        const honest = JSON.stringify(s);
        for (const [kind, tamper] of Object.entries(TRAIN_TAMPERS)) {
          const t = JSON.parse(honest) as Snapshot;
          tamper(t, world, luck);
          if (JSON.stringify(t) === honest) continue;
          const tally = (tampered[kind] ??= { all: 0, undone: 0 });
          tally.all++;
          if (isTaken(t) && isCopyOf(t, match, RANGE, world, s)) tally.undone++;
          if (takes(t)) throw new Error(`taken with ${kind}, seed ${seed}, tick ${steps}`);
        }
        if (!takes(JSON.parse(honest) as Snapshot)) throw new Error(`an honest repair refused, seed ${seed}, tick ${steps}`);
      }
    }
    expect(pushes).toBeGreaterThan(10);
    for (const kind of Object.keys(TRAIN_TAMPERS)) expect(tampered[kind]?.all, kind).toBeGreaterThan(5);
    // Whoever knows the match at that very moment needs no inputs to tell; only the place of a vehicle is not looked at.
    for (const [kind, { undone }] of Object.entries(tampered)) if (kind !== 'a vehicle pushed farther') expect(undone, kind).toBe(0);
  }, 180_000);
});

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
    const all = (log: Map<number, SimEvent[]>) => [...log].sort(([a], [b]) => a - b);
    const mirrored = all(logs[1]).map(([tick, events]) => [tick, events.map((e) => {
      if (e.type === 'phase') return { ...e, turn: otherSide(e.turn) };
      if (e.type === 'over') return { ...e, winner: otherSide(e.winner) };
      if (e.type === 'impact' && e.struck) return { ...e, struck: otherSide(e.struck) };
      return 'side' in e ? { ...e, side: otherSide(e.side) } : e;
    })]);
    expect(mirrored).toEqual(all(logs[0])); // those before the repair too, back to the last match alike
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

describe('a building that has been damaged', () => {
  const SEED = 12;
  const config = {
    seed: SEED, map: 'downtown', playerVehicle: 'mangonel', playerShell: 'bomb1910', computerVehicle: 'mangonel',
    pvp: { computerShell: 'shell' },
  } as const;
  const { buildings, terrain } = generateMap('downtown', mulberry32(SEED));
  const at = buildings.findIndex(({ cells }) => cells.length > 20);
  const [cell] = buildings[at].cells;
  const roof = { x: (cell % MAP_W) + 0.5, y: terrain.height[cell], z: Math.floor(cell / MAP_W) + 0.5 };
  const types = (events: SimEvent[]) => new Set(events.map((e) => e.type));

  /** Of the same building, out of reach of the bite around the other. */
  const last = buildings[at].cells.at(-1)!;
  const farther = { x: (last % MAP_W) + 0.5, y: terrain.height[last] + 1, z: Math.floor(last / MAP_W) + 0.5 };

  /** The match after the first hit as the other device gets it, with or without the rest of the throw in the air. */
  function hitOnce(midThrow = false) {
    // All bombs of a throw go off at once, so in the middle of one it is a throw of shells.
    const duel = createDuel(midThrow ? { ...config, playerShell: 'shell' } : config);
    throwAt(duel, 'player', [{ ...roof, y: roof.y + 1 }].map((spot) => (midThrow ? spot : roof)));
    if (midThrow) for (let i = 0; i < 60 && !duel.save().lost.some(Boolean); i++) duel.step(1 / 60, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
    else expect(types(land(duel))).toContain('buildingBitten');
    return { duel, copy: JSON.parse(JSON.stringify(duel.save())) as Snapshot };
  }
  const setup: MatchSetup = {
    seed: SEED, map: 'downtown', host: 'player', delay: 6, player: { vehicle: 'mangonel', shell: 'bomb1910' }, computer: { vehicle: 'mangonel', shell: 'shell' },
  };
  const isTaken = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s }) !== null;
  /** The same with a look at the map, which alone tells how many points a building starts with. */
  const isTakenHere = (s: Snapshot) => isTaken(s) && isCopyOf(s, setup, 'downtown');
  /** The same with all damage from turns before this one. */
  const old = (s: Snapshot) => {
    s.state.turnNumber = s.state.turn === 'player' ? 5 : 6;
    s.lostBefore = [...s.lost];
    s.shots.struck = s.shots.throws.map(() => []);
    return s;
  };

  it('falls at the next throw on a device that has the match from a copy as well', () => {
    const { duel, copy } = hitOnce();
    expect(isTaken(copy)).toBe(true);
    const other = createDuel(config);
    other.load(structuredClone(copy));
    expect(other.hash()).toBe(duel.hash());
    const [here, there] = [duel, other].map((d) => throwOnto(d, 'computer', [farther]));
    expect(types(here)).toContain('collapse');
    expect(there).toEqual(here);
    expect(other.hash()).toBe(duel.hash());
    expect(isTaken(JSON.parse(JSON.stringify(duel.save())) as Snapshot)).toBe(true);
  });

  it('makes a match that differs from one in which it was not', () => {
    const { duel, copy } = hitOnce();
    const other = createDuel(config);
    other.load({ ...structuredClone(copy), lost: copy.lost.map(() => 0) });
    expect(other.hash()).not.toBe(duel.hash());
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['more points lost than there are', (s) => (s.lost[at] = 4)],
    ['less than none', (s) => (s.lost[at] = -1)],
    ['half a point', (s) => (s.lost[at] = 0.5)],
    ['no points left, but up', (s) => (s.lost[at] = 3)],
    ['points left, but down', (s) => s.collapsed.push(at)],
  ])('is refused with %s', (_name, change) => {
    const { copy } = hitOnce();
    expect(copy.lost[at]).toBe(2);
    expect([isTakenHere(copy), isTakenHere(old(copy))]).toEqual([true, true]);
    change(copy);
    expect(isTakenHere(old(copy))).toBe(false);
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['no points at all', (s) => delete (s as Partial<Snapshot>).lost],
    ['none for the beginning of the turn', (s) => delete (s as Partial<Snapshot>).lostBefore],
    ['those of one building too few', (s) => s.lostBefore.pop()],
    ['more than there are', (s) => (s.lostBefore[at] = 4)],
    ['more than are left', (s) => (s.lostBefore[(at + 1) % s.lost.length] = 1)],
    ['a loss that is not what the throw takes', (s) => (s.lostBefore[at] = 1)],
    ['a loss before anything is thrown', (s) => (s.state.phase = 'aim')],
    ['a loss to a shell that takes nothing', (s) => (s.state.playerShell = 'lance')],
  ])('is refused at the end of a throw with %s', (_name, change) => {
    const { copy } = hitOnce();
    expect([copy.state.phase, copy.lostBefore[at], copy.lost[at]]).toEqual(['flight', 0, 2]);
    expect(isTakenHere(copy)).toBe(true);
    change(copy);
    expect(isTakenHere(copy)).toBe(false);
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['a building the throw reached that lost less than that', (s) => (s.lost[at] = 0)],
    ['a building that the throw did not reach, but that lost something', (s) => (s.lostBefore[at] = 0, s.shots.struck[0].splice(s.shots.struck[0].indexOf(at), 1))],
    ['one that it reached and that lost nothing', (s) => (s.lostBefore[at] = s.lost[at])],
    ['one that is not there', ({ shots }) => shots.struck[0].push(9999)],
    ['one twice', ({ shots }) => shots.struck[0].push(shots.struck[0][0])],
    ['the buildings of no throw', ({ shots }) => shots.struck.push([])],
    ['none for the throw', ({ shots }) => shots.struck.pop()],
  ])('is refused in the middle of a throw with %s', (_name, change) => {
    const { copy } = hitOnce(true);
    expect(copy.shots.struck[0]).toContain(at);
    expect(isTaken(copy)).toBe(true);
    change(copy);
    expect(isTaken(copy)).toBe(false);
  });

  describe('and the map it was generated on', () => {
    const setup: MatchSetup = {
      seed: SEED, map: 'downtown', host: 'player', delay: 6,
      player: { vehicle: 'mangonel', shell: 'bomb1910' }, computer: { vehicle: 'mangonel', shell: 'shell' },
    };
    const fits = (s: Snapshot) => isTaken(s) && isCopyOf(s, setup, 'downtown');
    const { cells } = buildings[at];
    const next = buildings.findIndex((b, i) => i !== at && b.cells.length > 20);
    /** Changes one layer of the terrain on these cells to what the ground, or another cell, would have. */
    const put = (s: Snapshot, layer: 'height' | 'kind' | 'crater', places: number[], value: number) => {
      const text = [...s.terrain[layer]];
      for (const c of places) text[c] = String.fromCharCode(48 + value);
      s.terrain[layer] = text.join('');
    };
    const flatten = (s: Snapshot, places: number[]) => {
      put(s, 'height', places, 3);
      put(s, 'kind', places, Block.Rubble);
    };
    const goneOf = (s: Snapshot) => cells.filter((c) => s.terrain.height.charCodeAt(c) - 48 === 3);
    const fallen = () => {
      const { duel } = hitOnce();
      throwOnto(duel, 'computer', [farther]);
      return JSON.parse(JSON.stringify(duel.save())) as Snapshot;
    };

    it('is taken as it was left by a bite and by the fall', () => {
      const { copy } = hitOnce();
      expect([buildings.length, copy.lost.length]).toEqual([30, 30]);
      expect(goneOf(copy).length).toBeGreaterThan(1);
      expect(fits(copy)).toBe(true);
      const down = fallen();
      expect(down.lost[at]).toBe(3);
      expect(fits(down)).toBe(true);
    });

    it.each<[string, () => Snapshot, (s: Snapshot) => void]>([
      ['the points of no building', () => hitOnce().copy, (s) => (s.lost = [])],
      ['those of one too few', () => createDuel(config).save(), (s) => s.lost.pop()],
      ['those of one too many', () => hitOnce().copy, (s) => s.lost.push(0)],
      ['two points off a tower that is whole', () => hitOnce().copy, (s) => (s.lost[next] = 2)],
      ['a tower without its bite', () => hitOnce().copy, (s) => {
        const gone = goneOf(s);
        gone.forEach((c) => put(s, 'height', [c], terrain.height[c]));
        gone.forEach((c) => put(s, 'kind', [c], terrain.kind[c]));
      }],
      ['a bite out of a tower that only cracked', () => hitOnce().copy, (s) => (s.lost[at] = 1)],
      ['a bite out of a tower that nothing hit', () => hitOnce().copy, (s) => (s.lost[at] = 0)],
      ['more than half of it bitten off', () => hitOnce().copy, (s) => flatten(s, cells.slice(0, Math.floor(cells.length / 2) + 1))],
      ['cells that no single explosion reaches', () => createDuel(config).save(), (s) => {
        // Around (28.5, 0.5) and (28.5, 6.5), just 6 apart, there is only the place between them, and (31.5, 1.5) is out of its reach.
        const far = [28, 1 * MAP_W + 31, 6 * MAP_W + 28];
        const tower = buildings.findIndex((b) => far.every((c) => b.cells.includes(c)));
        s.lost[tower] = 2;
        flatten(s, far);
      }],
      ['a hole in its bite', () => hitOnce().copy, (s) => {
        const [first] = goneOf(s);
        for (const layer of ['height', 'kind'] as const) put(s, layer, [first], terrain[layer][first]);
      }],
      ['a bite with one cell more, a little farther off', () => hitOnce().copy, (s) => {
        const far = (c: number) => Math.hypot((c % MAP_W) + 0.5 - roof.x, Math.floor(c / MAP_W) + 0.5 - roof.z);
        const gone = goneOf(s);
        const reach = Math.max(...gone.map(far));
        flatten(s, cells.filter((c) => far(c) > reach + 1).slice(0, 1));
      }],
      ['a bite here and one at the far end', () => hitOnce().copy, (s) => flatten(s, [last])],
      ['a bite not down to the ground', () => hitOnce().copy, (s) => put(s, 'height', goneOf(s).slice(0, 1), 4)],
      ['a floor less of what stands', () => hitOnce().copy, (s) => put(s, 'height', [last], terrain.height[last] - 1)],
      ['a crater under what stands', () => hitOnce().copy, (s) => put(s, 'crater', [last], 1)],
      ['a wall left of a fallen tower', fallen, (s) => put(s, 'height', [last], terrain.height[last])],
      ['its rubble too high', fallen, (s) => put(s, 'height', [last], 6)],
      ['bricks where its rubble lies', fallen, (s) => put(s, 'kind', [last], terrain.kind[last])],
      ['a fallen tower that is whole', () => hitOnce().copy, (s) => {
        s.lost[next] = 3;
        s.collapsed.push(next);
        s.collapsed.sort((a, b) => a - b);
      }],
    ])('is refused with %s', (_name, make, change) => {
      const s = structuredClone(make());
      expect([fits(s), fits(old(s))]).toEqual([true, true]);
      change(s);
      expect(fits(old(s))).toBe(false);
    });

    it('is refused when the throw is said to have reached it with every bomb, or all but one, still in the air', () => {
      const duel = createDuel(config);
      duel.endMove('player');
      duel.fire('player');
      duel.step(1, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
      const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
      expect(s.state.projectiles.length).toBeGreaterThanOrEqual(4);
      expect(fits(s)).toBe(true);
      const { copy } = hitOnce();
      Object.assign(s, { terrain: copy.terrain, lost: copy.lost });
      expect(fits(s)).toBe(false); // there was no throw before this one
      expect(fits(old(s))).toBe(true);
      s.lostBefore[at] = 0;
      s.shots.struck[0].push(at);
      expect(fits(s)).toBe(false);
      s.state.projectiles.pop();
      s.shots.payloads.pop();
      expect(fits(s)).toBe(false);
    });

    describe('with shells of a throw in the air', () => {
      const shells: MatchSetup = { ...setup, player: { vehicle: 'mangonel', shell: 'shell' } };
      const taken = (s: Snapshot) => isTaken(s) && isCopyOf(s, shells, 'downtown');
      const none = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
      /** The first moment at which some of a throw has reached a tower and the rest flies on. */
      function between(): Snapshot {
        for (let yaw = 1; yaw < 2.2; yaw += 0.02) {
          for (const pitch of [0.2, 0.3, 0.4]) {
            const duel = createDuel({ ...config, playerShell: 'shell' });
            duel.endMove('player');
            duel.setAim('player', yaw, pitch);
            duel.fire('player');
            for (duel.step(1 / 60, none); duel.state.projectiles.length > 1; duel.step(1 / 60, none)) {
              if (duel.save().lost.some(Boolean)) return JSON.parse(JSON.stringify(duel.save())) as Snapshot;
            }
          }
        }
        throw new Error('no such throw');
      }
      const middle = (i: number) => {
        const of = buildings[i].cells;
        return { x: of.reduce((sum, c) => sum + (c % MAP_W) + 0.5, 0) / of.length, z: of.reduce((sum, c) => sum + Math.floor(c / MAP_W) + 0.5, 0) / of.length };
      };
      /** The same, with another building in place of the one that was reached. */
      const instead = (s: Snapshot, other: number) => {
        const [i] = s.shots.struck[0];
        [s.lost[i], s.lost[other]] = [0, 1];
        s.shots.struck[0] = [other];
        return s;
      };

      it('is taken as it is, and refused with a tower off their way or beyond where they can be', () => {
        const s = between();
        expect(taken(s)).toBe(true);
        const [hit] = s.shots.struck[0];
        const { player } = s.state;
        const turned = (i: number) => {
          const { x, z } = middle(i);
          return Math.abs(Math.atan2(x - player.x, z - player.z) - player.yaw);
        };
        const gap = (i: number) => Math.hypot(middle(i).x - player.x, middle(i).z - player.z);
        const all = [...buildings.keys()].filter((i) => i !== hit);
        const aside = all.filter((i) => turned(i) > 0.7);
        expect(aside.length).toBeGreaterThan(0);
        for (const i of aside) expect(taken(instead(structuredClone(s), i)), `${i}`).toBe(false);
        // A moment after the shot none of them is among the towers yet.
        const early = structuredClone(s);
        for (const p of early.state.projectiles) Object.assign(p.pos, { x: player.x + 2, z: player.z });
        expect(gap(hit)).toBeGreaterThan(10);
        expect(taken(early)).toBe(false);
      });

      describe('of which the first has cracked a tower', () => {
        const opening: MatchSetup = {
          seed: 9, map: 'downtown', host: 'player', delay: 6,
          player: { vehicle: 'mangonel', shell: 'shell' }, computer: { vehicle: 'howitzer', shell: 'shell' },
        };
        const TOWER = 17;
        const fly = () => {
          const duel = createDuel({
            seed: 9, map: 'downtown', playerVehicle: 'mangonel', playerShell: 'shell', computerVehicle: 'howitzer', pvp: { computerShell: 'shell' },
          });
          duel.endMove('player');
          duel.setAim('player', 1.3, 0.2);
          duel.fire('player');
          for (let i = 0; i < 58; i++) duel.step(1 / 60, none);
          return duel;
        };
        const copyOf = (duel: ReturnType<typeof fly>) => JSON.parse(JSON.stringify(duel.save())) as Snapshot;
        const accepted = (s: Snapshot) => isTaken(s) && isCopyOf(s, opening, 'downtown');

        it('is refused without that tower among those that the throw has reached', () => {
          const s = copyOf(fly());
          expect([s.lost[TOWER], s.shots.struck]).toEqual([1, [[TOWER]]]);
          expect(accepted(s)).toBe(true);
          s.shots.struck = [[]];
          expect(accepted(s)).toBe(false);
          s.lostBefore[TOWER] = 1; // there was no turn before in which it could have been
          expect(accepted(s)).toBe(false);
          // Nor could the other side's shot, had it been a lance, for who knows that it was whole as the turn of that began.
          s.state.turnNumber = 3;
          const start = createDuel(duelOf(opening)).save();
          const whole: Snapshot = { ...start, state: { ...start.state, turnNumber: 2, turn: 'computer' } };
          expect(isCopyOf(s, opening, 'downtown', undefined, whole)).toBe(true);
          s.state.computerShell = 'lance';
          expect(isCopyOf(s, { ...opening, computer: { vehicle: 'howitzer', shell: 'lance' } }, 'downtown', undefined, whole)).toBe(false);
        });

        it('is refused with a loss in an earlier turn that the two had agreed not to have been', () => {
          const s = copyOf(fly());
          const honest = structuredClone(s);
          s.shots.struck = [[]];
          s.lostBefore[TOWER] = 1;
          for (const t of [s, honest]) t.state.turnNumber = 7;
          const none = s.lost.map(() => 0);
          const start = createDuel(duelOf(opening)).save();
          const damages = (turnNumber: number, lost = none, spent = false): Snapshot => (
            { ...start, state: { ...start.state, turnNumber, phase: spent ? 'over' : 'move' }, lost, lostBefore: none });
          const one = none.map((_, i) => (i === TOWER ? 1 : 0));
          const since = (t: Snapshot, then: Snapshot) => isCopyOf(t, opening, 'downtown', undefined, then);
          expect([since(s, damages(5)), since(s, damages(6)), since(s, damages(6, one)), since(s, damages(6, one, true))]).toEqual([true, true, true, true]);
          expect([since(s, damages(7)), since(s, damages(7, one)), since(s, damages(6, none, true)), since(s, damages(8))]).toEqual([false, false, false, false]);
          expect([since(honest, damages(7)), since(honest, damages(7, one)), since(honest, damages(6, none, true)), since(honest, damages(5))]).toEqual([true, true, true, true]);
          expect([since(honest, damages(7, one.map((n, i) => (i === 0 ? 1 : n)))), since(honest, damages(6, one)), since(honest, damages(7, none, true))]).toEqual([false, false, false]);
        });

        it('is refused by a guest that has agreed on the start of the turn, and taken as it is', () => {
          const matches: Lockstep[] = [];
          for (const role of ['host', 'guest'] as const) {
            const other = matches.length === 0 ? 1 : 0;
            matches.push(new Lockstep(role, 1, opening, (m) => void waiting.push([other, m])));
          }
          const waiting: [number, SyncMessage][] = [];
          const [host, guest] = matches;
          const both = () => {
            for (const match of matches) match.step(1 / 60, { x: 0, z: 0 });
            for (const [to, m] of waiting.splice(0)) matches[to].receive(structuredClone(m));
          };
          const shot = (match: Lockstep, yaw: number, pitch: number) => {
            for (let i = 0; match.state.turn !== 'player' || match.state.phase !== 'move'; i++) {
              if (i > 3000) throw new Error('no turn');
              both();
            }
            match.endMove();
            match.setAim(yaw, pitch);
            match.fire();
          };
          const { state } = host.rules;
          const away = Math.PI; // off the map, at no building
          shot(host, away, 0.3);
          shot(guest, away, 0.3);
          shot(host, 1.3, 0.2);
          for (let i = 0; host.rules.save().lost[TOWER] === 0; i++) {
            if (i > 300) throw new Error('no hit');
            both();
          }
          expect([state.turnNumber, state.phase, host.mismatches]).toEqual([3, 'flight', 0]);
          const honest = JSON.parse(JSON.stringify(host.rules.save())) as Snapshot;
          expect(honest.shots.struck).toEqual([[TOWER]]);
          const forged = structuredClone(honest);
          forged.shots.struck = [[]];
          forged.lostBefore[TOWER] = 1;
          expect(isTaken(forged) && isCopyOf(forged, opening, 'downtown')).toBe(true); // nothing in it is wrong by itself
          guest.receive({ t: 'hash', m: 1, n: guest.ticks, h: 1, e: 0 });
          const snap = (s: Snapshot) => guest.receive({ t: 'snap', m: 1, n: host.ticks, e: 1, s });
          expect([snap(forged), guest.repairs]).toEqual([false, 0]);
          expect([snap(honest), guest.repairs]).toEqual([true, 1]);
          // Nor does an honest host go back behind what both have agreed on.
          guest.receive({ t: 'hash', m: 1, n: guest.ticks, h: 1, e: 1 });
          expect(guest.receive({ t: 'snap', m: 1, n: host.ticks - 1, e: 2, s: honest })).toBe(false);
          expect(guest.receive({ t: 'snap', m: 1, n: host.ticks, e: 2, s: honest })).toBe(true);
        });
      });

      it('is refused when all of them still fly', () => {
        const duel = createDuel({ ...config, playerShell: 'shell' });
        duel.endMove('player');
        duel.setAim('player', between().state.player.yaw, 0.3);
        duel.fire('player');
        const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
        s.lost = between().lost;
        expect(taken(s)).toBe(false);
        expect(taken(old(s))).toBe(true);
        s.lostBefore = between().lostBefore;
        s.shots.struck = between().shots.struck;
        expect(taken(s)).toBe(false);
      });
    });

    it('is taken after every step of matches full of shells, boulders and 1910s', () => {
      const vehicles = ['mangonel', 'trebuchet', 'mangonel', 'abrams', 'runner'] as const;
      const shells = ['shell', 'boulder', 'bomb1910'] as const;
      const maps = ['downtown', 'railway', 'warehouse', 'highway', 'tokyo', 'battlefield', 'farm'] as const;
      const stages = [0, 0, 0, 0];
      let dugAfterBite = 0;
      let flying = 0;
      let repaired = 0;
      const tampered: Record<string, { all: number; possible: number; undone: number }> = {};
      for (let seed = 1; seed <= 28; seed++) {
        const dice = mulberry32(seed + 500);
        const any = <T>(of: readonly T[]) => of[Math.floor(dice() * of.length)];
        const match: MatchSetup = {
          seed, map: maps[seed % maps.length], host: 'player', delay: 6,
          player: { vehicle: any(vehicles), shell: any(shells) }, computer: { vehicle: any(vehicles), shell: any(shells) },
        };
        const duel = createDuel({
          seed, map: match.map, playerVehicle: match.player.vehicle, playerShell: match.player.shell,
          computerVehicle: match.computer.vehicle, pvp: { computerShell: match.computer.shell },
        });
        const { state } = duel;
        const world = mapOf(match);
        const ways = () => ({ x: dice() * 2 - 1, z: dice() * 2 - 1 });
        /** The match at the last few moments at which the two would have compared it, and all that was done. */
        const known = [{ tick: 0, match: structuredClone(duel.save()) }];
        const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
        const luck = mulberry32(seed + 900); // not the dice, so that the matches stay as they are
        let steps = 0;
        let drives = { player: ways(), computer: ways() };
        let acts = 0;
        for (let turn = 0; state.phase !== 'over' && state.turnNumber <= 16;) {
          if (state.turnNumber !== turn) {
            turn = state.turnNumber;
            drives = { player: ways(), computer: ways() };
            acts = 40 * dice();
          }
          duel.step(1 / 60, drives);
          for (const side of ['player', 'computer'] as const) inputs[side].set(steps, { drive: [drives[side].x, drives[side].z] });
          if (state.phase === 'move' && --acts < 0) {
            const { turn: me } = state;
            const foe = state[otherSide(me)];
            const shell = any(shells);
            duel.changeShell(me, shell);
            duel.endMove(me);
            const yaw = Math.atan2(foe.x - state[me].x, foe.z - state[me].z);
            const aim = boundAim(yaw + (dice() - 0.5) * 0.8, 0.02 + dice() * 0.4);
            duel.setAim(me, ...aim);
            duel.fire(me);
            inputs[me].get(steps)!.acts = [{ shell }, 'endMove', { aim }, 'fire'];
          }
          const s = duel.save();
          if (++steps % 60 === 0) known.unshift({ tick: steps, match: structuredClone(s) });
          const then = known[steps % Math.min(4, known.length)];
          if (!isTaken(s) || !isCopyOf(s, match, match.map!, world, steps % 10 ? then.match : undefined)) {
            throw new Error(`refused, seed ${seed}, turn ${turn}: ${JSON.stringify({ ...s, terrain: null })}`);
          }
          const midThrow = s.shots.struck.flat().length > 0;
          if (midThrow) flying++;
          if (luck() > (midThrow ? 0.007 : 0.0007)) continue;
          // A guest with what it would have here: the last match that both had alike, and the inputs.
          const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
          Object.assign(guest, { tick: steps, agreed: then, inputs, repairDue: true });
          const takes = (t: Snapshot) => isTaken(t) && guest.receive({ t: 'snap', m: 1, n: steps, e: 1, s: structuredClone(t) });
          const honest = JSON.stringify(s);
          for (const [kind, tamper] of Object.entries(TAMPERS)) {
            const t = JSON.parse(honest) as Snapshot;
            tamper(t, world, luck);
            // The rules and the inputs lead to one match alone, so any other one is out of reach.
            if (JSON.stringify(t) === honest) continue;
            const count = (tampered[kind] ??= { all: 0, possible: 0, undone: 0 });
            count.all++;
            if (isTaken(t) && isCopyOf(t, match, match.map!, world, then.match)) count.possible++;
            if (isTaken(t) && isCopyOf(t, match, match.map!, world, s)) count.undone++;
            if (takes(t)) throw new Error(`taken with ${kind}, seed ${seed}, tick ${steps}`);
          }
          if (!takes(JSON.parse(honest) as Snapshot)) throw new Error(`an honest repair refused, seed ${seed}, tick ${steps}`);
          repaired++;
        }
        const { lost } = duel.save();
        for (const points of lost) stages[points]++;
        world.buildings.forEach((b, i) => {
          if (lost[i] === 2 && b.cells.some((c) => state.terrain.crater[c])) dugAfterBite++;
        });
      }
      // The matches have come to everything that there is to check.
      for (const n of [...stages, dugAfterBite, flying]) expect(n).toBeGreaterThan(3);
      expect(repaired).toBeGreaterThan(50);
      for (const kind of Object.keys(TAMPERS)) expect(tampered[kind]?.all, kind).toBeGreaterThan(5);
      // Nothing of what is known to be gone comes back, even for one who knows nothing of the inputs.
      for (const kind of ['move a bite', 'a bite of radius 3', 'restore a column', 'raise a crater', 'fill a crater', 'other points as the turn began', 'a fuel tank again', 'a fuel tank somewhere']) {
        expect(tampered[kind].undone, kind).toBe(0);
      }
    }, 900_000);
  });

  it.each<[VehicleId, ShellId, boolean]>([
    ['mangonel', 'shell', true], ['trebuchet', 'boulder', false], ['mangonel', 'lance', false], ['trebuchet', 'bomb1910', false],
    ['mangonel', 'bomb1910', false],
  ])('by what a %s has in the air of a %s, once one of them has come down: %s', (playerVehicle, playerShell, can) => {
    const { copy } = hitOnce();
    const duel = createDuel({ ...config, playerVehicle, playerShell });
    duel.endMove('player');
    duel.fire('player');
    const flying = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
    flying.lost = copy.lost;
    expect(isTaken(old(flying))).toBe(true);
    flying.lostBefore[at] = 1;
    flying.lost[at] = Math.min(3, 1 + pointsTaken(playerVehicle, playerShell));
    if (flying.lost[at] === 3) flying.collapsed = [at];
    flying.shots.struck[0].push(at);
    expect(isTaken(flying)).toBe(false); // nothing has come down
    if (flying.shots.payloads.length > 1) {
      flying.state.projectiles.pop();
      flying.shots.payloads.pop();
    }
    expect(isTaken(flying)).toBe(can);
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
    watchTicks(match, () => {
      if (++reckoned > 10_000) throw new Error('ticks without end');
    });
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
    expect(snap(150, 2)).toBe(false); // nobody can have reckoned as far without the inputs of the guest
    expect(snap(105, 2)).toBe(true);
    match.step(1 / 60, still);
    const inputs = sent.flatMap((m) => (m.t === 'in' ? m.i : []));
    expect(inputs.length).toBeGreaterThan(3);
    expect(inputs.length).toBeLessThan(20);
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
    expect(told).toEqual(['aim 20', 'back 0', 'aim 20']);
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
    ['the points of no building', (s) => (s.lost = [])],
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
    ['a gun turned beyond its range', ({ state }) => (state.computer.pitch = 1.6)],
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
    oldField();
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
  }, 120_000);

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

  it('is taken with a fire that a Molotov in the air has lit, and refused when only one of the two says so', () => {
    const still = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
    let [lit, dark, split] = [0, 0, 0];
    for (const computerVehicle of ['tiger2', 'runner'] as const) {
      for (let seed = 1; seed <= 8; seed++) {
        const duel = createDuel({
          seed, map: 'battlefield', playerVehicle: 'mangonel', playerShell: 'molotov', computerVehicle, pvp: { computerShell: 'shell' },
        });
        const { player, computer, terrain } = duel.state;
        terrain.height.fill(3);
        player.y = computer.y = 3;
        if (computerVehicle === 'runner') computer.hp = 100;
        const { yaw, pitch } = exactAim(player, computer, 'molotov', terrain);
        duel.endMove('player');
        duel.setAim('player', yaw, pitch);
        duel.fire('player');
        for (let i = 0; duel.state.phase === 'flight'; i++) {
          if (i > 2400) throw new Error('a shot does not come down');
          duel.step(1 / 60, still);
          const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
          expect(isTaken(s), `${computerVehicle} ${seed}`).toBe(true);
          const [sides] = s.shots.throws;
          if (!sides || s.state.phase === 'over') continue;
          if (s.state.computer.id === 'runnerBike') split++;
          if (s.state.computer.burnTurnsLeft === BURN_TURNS) {
            lit++;
            s.shots.throws = [sides.filter((side) => side !== 'computer')];
          } else if (!sides.includes('computer') && s.state.computer.id !== 'runnerBike') {
            dark++;
            s.shots.throws = [[...sides, 'computer']];
          } else continue;
          expect(isTaken(s), `${computerVehicle} ${seed}`).toBe(false);
        }
      }
    }
    for (const n of [lit, dark, split]) expect(n).toBeGreaterThan(5);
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
      seed: 3, map: 'forest', host: 'player', delay: 6, player: { vehicle: 'runner', shell: 'shell' }, computer: { vehicle: 'abrams', shell: 'lance' },
    };
    const duel = createDuel({
      seed: 3, map: 'forest', playerVehicle: 'runner', playerShell: 'shell', computerVehicle: 'abrams', pvp: { computerShell: 'lance' },
    });
    const fits = (change: (state: Snapshot['state']) => void) => {
      const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
      change(s.state);
      return isCopyOf(s, setup, 'forest');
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
      const world = mapOf(randomSetup(seed));
      const check = (match: Lockstep) => {
        copies++;
        const s = JSON.parse(JSON.stringify(match.rules.save())) as Snapshot;
        if (!isTaken(s) || !isCopyOf(s, randomSetup(seed), match.state.map, world)) throw new Error(`refused, seed ${seed}: ${JSON.stringify({ ...s, terrain: null })}`);
      };
      const { matches } = play(randomSetup(seed), [steady(1000 / 60), steady(1000 / 60)], {}, ([host]) => {
        if (frame++ % 9 === 0) check(host);
      });
      check(matches[0]);
    }
    expect(copies).toBeGreaterThan(1000);
  }, 480_000);

  it('tells another protocol from rubbish', () => {
    expect(readMessage({ v: PROTOCOL + 1, t: 'whatever' })).toBe('version');
    // A build from before the copy of the match changed its shape.
    expect(readMessage({ v: 1, t: 'hello', build: 'x' })).toBe('version');
  });
});
