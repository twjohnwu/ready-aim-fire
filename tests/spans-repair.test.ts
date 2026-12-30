// Two devices over the bridges of one match: what of a span and of deep water is in a copy, what in it is refused, and a
// repair as one falls.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, type DriveInput, type ShellId, type SimEvent, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage } from '../src/net/protocol';
import { createDuel, type Duel, type Snapshot } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import type { Builder } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { isDrowned } from '../src/sim/span';
import { IDLE, listen, ofType, throwOnto } from './helpers';
import { cellOf, guns, line, ON_FIRM, ON_SPAN, RANGE, range, SPAN_ROWS, STRIP, strip } from './range';
import { copyOf, put } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const setupOf = (player: [VehicleId, ShellId] = ['howitzer', 'shell'], computer: [VehicleId, ShellId] = ['howitzer', 'shell'], seed = 1): MatchSetup => ({
  seed, map: RANGE, host: 'player', delay: 6,
  player: { vehicle: player[0], shell: player[1] }, computer: { vehicle: computer[0], shell: computer[1] },
});
const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
const EDGE = { x: 43.7, z: ON_SPAN.z };

describe('a copy of a match with bridges', () => {
  /** The match before the last throw, and after it; the first span has fallen by then, or has lost two points. */
  function played(throws: number, more: (b: Builder) => void = strip(), set: (duel: Duel) => void = () => {}) {
    range([], undefined, [cellOf(46, 26)], [], Block.Wood, more);
    const setup = setupOf();
    const duel = createDuel(duelOf(setup));
    set(duel);
    let before = copyOf(duel);
    for (let i = 0; i < throws; i++) {
      before = copyOf(duel);
      throwOnto(duel, i % 2 ? 'computer' : 'player', [{ x: 48.5, y: 3.6, z: ON_SPAN.z }]);
    }
    const world = mapOf(setup);
    const takes = (change: (s: Snapshot) => void = () => {}, then?: Snapshot) => {
      const s = copyOf(duel);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, world, then);
    };
    return { takes, duel, before, now: copyOf(duel), deck: world.spans![0].cells, firm: world.spans![1].cells };
  }
  const raise = (cells: readonly number[], points: number, kind = Block.Stone) => (s: Snapshot) => {
    s.spans[0] = points;
    put(s, 'height', cells, 3);
    put(s, 'kind', cells, kind);
  };

  it('is taken as it is, whole, damaged and fallen, whatever is known', () => {
    for (const throws of [0, 1, 2, 3]) {
      const { takes, before, now } = played(throws);
      expect([takes(), takes(() => {}, before), takes(() => {}, now)], `${throws}`).toEqual([true, true, true]);
      vi.restoreAllMocks();
    }
  });

  it('is taken with a vehicle that has drowned, and with one that has come ashore', () => {
    const drowned = played(1, strip({ points: 1 }), ({ state }) => Object.assign(state.computer, EDGE));
    expect(isDrowned(drowned.duel.state, drowned.duel.state.computer)).toBe(true);
    expect([drowned.takes(), drowned.takes(() => {}, drowned.before)]).toEqual([true, true]);
    vi.restoreAllMocks();
    const ashore = played(1, strip({ points: 1, deep: false }), ({ state }) => Object.assign(state.computer, EDGE));
    expect(ashore.duel.state.computer.x).toBeLessThan(STRIP.x0);
    expect([ashore.takes(), ashore.takes(() => {}, ashore.before)]).toEqual([true, true]);
  });

  it('is refused when a span has points again, or has lost what no throw took', () => {
    const { takes, now, before } = played(2);
    expect(now.spans).toEqual([2, 0]);
    for (const [spans, spansBefore] of [[[1, 0], [1, 0]], [[0, 0], [0, 0]]]) {
      expect(takes((s) => Object.assign(s, { spans, spansBefore }), now), `${spans}`).toBe(false);
    }
    expect(takes((s) => (s.spans[0] = 1))).toBe(true); // so it might be, for who knows nothing of the match
    expect(takes((s) => (s.spans[0] = 3))).toBe(false); // two at once, by a shell
    expect(takes((s) => (s.spansBefore[0] = 0), before)).toBe(false);
    expect(takes((s) => (s.spans[1] = s.spansBefore[1] = 1))).toBe(false); // the unbreakable one
    expect(takes((s) => s.spans.pop())).toBe(false);
    expect(takes((s) => (s.spans.push(0), s.spansBefore.push(0)))).toBe(false);
    expect(takes((s) => (s.spans[0] = s.spansBefore[0] = -1))).toBe(false);
    expect(takes((s) => (s.spans[0] = s.spansBefore[0] = 9))).toBe(false);
    expect(takes((s) => Object.assign(s.state, { spans: [] }))).toBe(false); // nor is any of the map's own in it
    expect(takes((s) => Object.assign(s.state, { deep: [] }))).toBe(false);
  });

  it('is refused when a fallen span stands again, or one falls without a cause', () => {
    const { takes, deck, now, before } = played(3);
    expect(now.spans).toEqual([3, 0]);
    expect(takes(raise(deck, 2), now)).toBe(false);
    expect(takes(raise(deck, 3))).toBe(false);
    expect(takes(raise(deck.slice(0, 1), 3))).toBe(false); // one cell of it
    expect(takes((s) => put(s, 'height', deck.slice(0, 1), 1))).toBe(false); // lower water
    expect(takes((s) => put(s, 'crater', deck.slice(0, 1), 1))).toBe(false);
    vi.restoreAllMocks();
    const whole = played(2);
    const fall = (cells: readonly number[], i: number, points: number) => (s: Snapshot) => {
      s.spans[i] = points;
      put(s, 'height', cells, 2);
      put(s, 'kind', cells, Block.Water);
    };
    expect(whole.takes(fall(whole.deck, 0, 2))).toBe(false); // with a point left
    expect(whole.takes(fall(whole.firm, 1, 0))).toBe(false);
    expect(whole.takes(fall(whole.firm, 1, 3))).toBe(false);
    expect(before.spans).toEqual([2, 0]);
  });

  it('is refused when water has become ground, or ground water, but for a span that fell', () => {
    const { takes, now } = played(3);
    const [wet, dry] = [cellOf(45, 20), cellOf(20, 30)];
    expect(takes((s) => (put(s, 'height', [wet], 3), put(s, 'kind', [wet], Block.Wood)), now)).toBe(false);
    expect(takes((s) => put(s, 'kind', [wet], Block.Rubble))).toBe(false);
    expect(takes((s) => (put(s, 'height', [dry], 2), put(s, 'kind', [dry], Block.Water)))).toBe(false);
  });

  it('is refused with a deck that is dug, and with anything on a span that is gone', () => {
    const { takes, deck, firm } = played(3);
    expect(takes((s) => (put(s, 'height', [firm[0]], 2), put(s, 'kind', [firm[0]], Block.Scorched), put(s, 'crater', [firm[0]], 1)))).toBe(false);
    expect(takes((s) => (s.state.obstacles = [{ kind: 'sword', cell: deck[3] }]))).toBe(false);
    expect(takes((s) => (s.state.fuel = [deck[3], ...s.state.fuel]))).toBe(false);
    expect(takes((s) => (s.state.scenery = [{ kind: 'bush', cell: deck[3] }]))).toBe(false);
  });

  it('is refused with a crater beside a deck that is deeper than the rules dig one there', () => {
    const { duel, before, takes, deck } = played(1);
    throwOnto(duel, 'computer', [{ x: STRIP.x0 - 1.5, y: 3.6, z: 20.5 }]);
    const now = copyOf(duel);
    const dig = (x: number, z: number, depth: number) => (s: Snapshot) => {
      put(s, 'height', [cellOf(x, z)], 3 - depth);
      put(s, 'kind', [cellOf(x, z)], Block.Scorched);
      put(s, 'crater', [cellOf(x, z)], 1);
    };
    expect(deck).toContain(cellOf(STRIP.x0, 10));
    for (const then of [undefined, before, now]) {
      expect([1, 2].map((depth) => takes(dig(STRIP.x0 - 1, 10, depth), then))).toEqual([true, false]);
      expect([1, 2].map((depth) => takes(dig(STRIP.x0 - 1, SPAN_ROWS[1] + 1, depth), then))).toEqual([true, false]); // at the corner of it
      expect([1, 2].map((depth) => takes(dig(STRIP.x0 - 2, 10, depth), then))).toEqual([true, true]);
    }
  });

  it('is refused with a vehicle on water, but for one that has drowned where a span was', () => {
    const { takes, duel } = played(3);
    expect(duel.state.phase).toBe('flight');
    for (const at of [{ x: 45.5, z: 20.5 }, ON_SPAN]) expect(takes((s) => Object.assign(s.state.player, at, { y: 2 }))).toBe(false);
    const lost = (at: { x: number; z: number }) => (s: Snapshot) => {
      Object.assign(s.state.computer, at, { y: 2, hp: 0 });
      Object.assign(s.state, { phase: 'over', winner: 'player' });
      s.hpLost = true;
    };
    expect(takes(lost(ON_SPAN))).toBe(true);
    expect(takes(lost({ x: 45.5, z: 20.5 }))).toBe(false);
  });
});

describe('matches with bridges', () => {
  it('are taken at every step, by who knows the beginning alone and by who knew an earlier moment', () => {
    const VEHICLES: VehicleId[] = ['mangonel', 'howitzer', 'runner', 'trebuchet', 'abrams'];
    const SHELLS: ShellId[] = ['shell', 'bomb1910', 'boulder', 'shell'];
    const seen = { fell: 0, ashore: 0, drowned: 0, hit: 0 };
    for (let seed = 1; seed <= 48; seed++) {
      const dice = mulberry32(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(dice() * of.length)];
      const deep = seed % 3 === 0;
      range(seed % 4 ? [] : [guns([cellOf(45, 9), cellOf(47, 11)])], undefined, [cellOf(44, 9), cellOf(41, 10)], seed % 5 ? [] : [line({ lanes: [9, 11] })], Block.Grass, (b) => {
        strip({ deep, points: 1 + (seed % 4) })(b);
        b.fill(47, 48, 8, 8, 8, Block.Brick);
        b.scenery.push({ kind: 'bush', cell: cellOf(45, 12) }, { kind: 'fence', cell: cellOf(41, 11) });
      });
      const setup = setupOf([pick(VEHICLES), pick(SHELLS)], [pick(VEHICLES), pick(SHELLS)], seed);
      const duel = createDuel(duelOf(setup));
      const world = mapOf(setup);
      const { state } = duel;
      Object.assign(state.player, { x: 38.5 + dice() * 6, z: 10.5 });
      Object.assign(state.computer, { x: 47.5 + dice() * 4, z: 10.8 });
      const known: Snapshot[] = [copyOf(duel)];
      for (let step = 1; step <= 2600 && state.phase !== 'over'; step++) {
        const drive = () => ({ x: Math.round(dice() * 2 - 1), z: Math.round(dice() * 2 - 1) });
        const events: SimEvent[] = duel.step(1 / 60, { player: drive(), computer: drive() });
        seen.fell += ofType(events, 'spanFell').length;
        seen.hit += ofType(events, 'spanHit').length;
        seen.ashore += ofType(events, 'ashore').length;
        seen.drowned += ofType(events, 'damage').filter(({ cause }) => cause === 'drowned').length;
        if (state.phase === 'move' && dice() < 0.05) {
          const { turn } = state;
          duel.endMove(turn);
          const foe = { ...state[turn === 'player' ? 'computer' : 'player'], x: 43 + dice() * 6, z: 8 + dice() * 5, y: 3 };
          const { yaw, pitch } = exactAim(state[turn], foe, turn === 'player' ? state.playerShell : state.computerShell, state.terrain);
          duel.setAim(turn, yaw, pitch);
          duel.fire(turn);
        }
        if (step % 60 === 0) known.unshift(copyOf(duel));
        if (events.length === 0 && step % 5) continue;
        const s = copyOf(duel);
        const then = known[step % Math.min(4, known.length)];
        if (!isRead(s) || !isCopyOf(s, setup, RANGE, world) || !isCopyOf(s, setup, RANGE, world, then)) {
          throw new Error(`refused, seed ${seed}, step ${step}: ${[isRead(s), isCopyOf(s, setup, RANGE, world), isCopyOf(s, setup, RANGE, world, then)]} ${JSON.stringify({ ...s, terrain: null })}`);
        }
      }
      vi.restoreAllMocks();
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3)).toEqual([]);
  }, 180_000);

  /** Both devices of one match, each told at once what the other one sends. */
  function pairOf(setup: MatchSetup) {
    const waiting: [to: number, m: SyncMessage][] = [];
    const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, setup, (m) => void waiting.push([1 - i, structuredClone(m)])));
    const told = [host, guest].map(listen);
    const both = (n = 1, steer: DriveInput = IDLE) => {
      for (let i = 0; i < n; i++) {
        host.step(1 / 60, steer);
        guest.step(1 / 60, IDLE);
        for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
      }
    };
    return { host, guest, both, told };
  }

  /** The host breaks the span under the guest; the guest's match is made to differ `late` ticks after the fall, or before it. */
  function broken(deep: boolean, late: number | null, wait = 0) {
    range([], undefined, [cellOf(44, 12)], [], Block.Wood, strip({ deep, points: 1 }));
    const { host, guest, both, told } = pairOf(setupOf());
    for (const { rules } of [host, guest]) Object.assign(rules.state.computer, EDGE), Object.assign(rules.state.player, { x: 38.5, z: 14.5 });
    both(90 + wait);
    const { state } = host.rules;
    host.endMove();
    const { yaw, pitch } = exactAim(state.player, { ...state.computer, x: 47, y: 2, z: 11.5 }, 'shell', state.terrain);
    host.setAim(yaw, pitch);
    host.fire();
    const isDown = () => host.rules.save().spans[0] === 1;
    for (let i = 0; !isDown(); i++) {
      if (i > 900) throw new Error('the span stands');
      if (late !== null && late < 0 && state.projectiles.length > 0) (guest.rules.state.player.hp -= 1), late = null;
      both();
    }
    const fell = host.ticks;
    if (late !== null) both(late), (guest.rules.state.player.hp -= 1);
    both(200);
    return { host, guest, fell, told: told.map((of) => of()) };
  }

  it.each([[true], [false]])('come to the same on both devices, deep water %s, with a repair in the step of the fall, one after it, and none', (deep) => {
    const plain = broken(deep, null);
    expect([plain.guest.repairs, plain.guest.rules.hash()]).toEqual([0, plain.host.rules.hash()]);
    vi.restoreAllMocks();
    // Matches are compared every 60 ticks: so long a wait puts the fall on such a tick.
    const same = broken(deep, -1, 60 - (plain.fell % 60));
    expect(same.fell % 60).toBe(0);
    vi.restoreAllMocks();
    for (const { host, guest, told } of [plain, same, ...(deep ? [] : [broken(deep, 3)])]) {
      if (guest !== plain.guest) expect(guest.repairs).toBe(1);
      expect(guest.rules.hash()).toBe(host.rules.hash());
      expect([host.rules.save().spans, guest.rules.save().spans]).toEqual([[1, 0], [1, 0]]);
      expect(told.map((events) => ofType(events, 'spanFell').length)).toEqual([1, 1]);
      const cues = told.map((events) => events.map(({ type }) => type).filter((type) => ['spanHit', 'terrainChanged', 'spanFell', 'fuelBroken', 'ashore', 'damage', 'over'].includes(type)));
      expect(cues[1]).toEqual(cues[0]);
      expect(cues[1]).toEqual(expect.arrayContaining(deep ? ['spanFell', 'damage', 'over'] : ['spanFell', 'ashore']));
      const { computer, winner } = guest.rules.state;
      if (deep) expect([computer.hp, winner, isDrowned(guest.rules.state, computer)]).toEqual([0, 'player', true]);
      else expect([computer.hp > 0, winner, guest.rules.state.terrain.kind[cellOf(Math.floor(computer.x), Math.floor(computer.z))]]).toEqual([true, null, Block.Wood]);
    }
  });

  it('the guest is told of it as its own side, and sees the same span', () => {
    range([], undefined, [], [], Block.Wood, strip({ points: 1 }));
    const { host, guest } = pairOf(setupOf());
    expect(guest.state.spans).toBe(guest.rules.state.spans);
    expect(guest.state.deep).toEqual(host.state.deep);
    expect(ON_FIRM.x).toBeGreaterThan(STRIP.x0);
  });
});
