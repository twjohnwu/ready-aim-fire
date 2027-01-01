import { describe, expect, it } from 'vitest';
import { type MatchState, type ShellId, type Side, type SimEvent } from '../src/contract';
import { Lockstep, REPAIR_PAUSE, REPAIRS_MAX } from '../src/net/lockstep';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage, type TickInput } from '../src/net/protocol';
import { createDuel, createSim, type Snapshot } from '../src/sim';
import { otherSide } from '../src/sim/damage';
import { hitPart } from '../src/sim/hit';
import { mulberry32 } from '../src/sim/rng';
import * as trig from '../src/sim/trig';
import { randomSetup, recordTicks, watchTicks } from './duelists';
import { expectAlike, play, restoreMocksAfterEach, steady, type Device } from './lockstep-kit';
import { cellOf, guns, line, RANGE, range } from './range';
import { TRAIN_TAMPERS } from './tamper';

restoreMocksAfterEach();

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
  }, 300_000);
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
      const by = 'by' in e && e.by && e.by !== 'field' ? { by: otherSide(e.by) } : {};
      if (e.type === 'impact') return { ...e, ...(e.struck && { struck: otherSide(e.struck) }), ...by };
      return 'side' in e ? { ...e, side: otherSide(e.side), ...by } : e;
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
