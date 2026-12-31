// Two devices over one drawbridge: what a copy says of its schedule and its boats, what in that is refused, and a repair while it is open.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, type DriveInput, type ShellId, type SimEvent, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage } from '../src/net/protocol';
import { createDuel, type Duel, type Snapshot } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { isOpen } from '../src/sim/drawbridge';
import { holdsSword } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { middleOf } from '../src/sim/terrain';
import { IDLE, listen, ofType, stepWhile, throwOnto } from './helpers';
import { BOAT_ROWS, cellOf, drawbridge, guns, line, ON_LOW, RANGE, range } from './range';
import { copyOf, put } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const OPENS = 9; // see drawbridge.test.ts
const setupOf = (player: [VehicleId, ShellId] = ['howitzer', 'shell'], computer: [VehicleId, ShellId] = ['howitzer', 'shell'], seed = 1): MatchSetup => ({
  seed, map: RANGE, host: 'player', delay: 6,
  player: { vehicle: player[0], shell: player[1] }, computer: { vehicle: computer[0], shell: computer[1] },
});
const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;

/** Ends the turn with a shot at nothing, or without one. */
function next(duel: Duel): SimEvent[] {
  const { state } = duel;
  const { turnNumber } = state;
  const events: SimEvent[] = [];
  if (state.phase === 'move') {
    duel.endMove(state.turn);
    duel.setAim(state.turn, Math.PI, 0.3);
    if (!duel.fire(state.turn)) duel.passTurn(state.turn);
  }
  stepWhile(() => state.turnNumber === turnNumber && state.phase !== 'over', () => events.push(...duel.step(1 / 60, STILL)));
  return events;
}
function until(duel: Duel, turn: number): Duel {
  while (duel.state.turnNumber < turn) {
    if (duel.state.phase === 'over') throw new Error(`the match is over before turn ${turn}`);
    next(duel);
  }
  return duel;
}

/** A sword on every cell on which a vehicle could come to rest that slides off the bridge: it has nowhere to go. */
function fillWithSwords({ state }: Duel): void {
  const deck = new Set(state.spans!.flatMap(({ cells }) => cells));
  const taken = new Set(state.obstacles.map(({ cell }) => cell));
  const free = [...state.terrain.height.keys()]
    .filter((cell) => !deck.has(cell) && !taken.has(cell) && state.terrain.kind[cell] !== Block.Water && holdsSword({ terrain: state.terrain, ground: GROUND }, middleOf(cell)));
  state.obstacles = [...state.obstacles, ...free.map((cell) => ({ kind: 'sword' as const, cell }))].sort((a, b) => a.cell - b.cell);
}
const GROUND = new Uint8Array(64 * 40).fill(3);

/** A match at the beginning of this turn, after `set`, and an earlier copy of it, made after `early`. */
function at(turn: number, { set = () => {}, early = () => {}, then = turn - 1, laid = {} }: { set?: (duel: Duel) => void; early?: (duel: Duel) => void; then?: number; laid?: Parameters<typeof drawbridge>[0] } = {}) {
  range([], undefined, [cellOf(46, 17)], [], Block.Wood, (b) => (drawbridge(laid)(b), b.scenery.push({ kind: 'bush', cell: cellOf(44, 15) })));
  const setup = setupOf();
  const duel = createDuel(duelOf(setup));
  until(duel, then);
  early(duel);
  const before = copyOf(duel);
  until(duel, turn);
  set(duel);
  const world = mapOf(setup);
  const takes = (change: (s: Snapshot) => void = () => {}, known?: Snapshot) => {
    const s = copyOf(duel);
    change(s);
    return isRead(s) && isCopyOf(s, setup, RANGE, world, known);
  };
  return { duel, before, takes, now: copyOf(duel), world };
}
const hit = (rows: readonly [number, number]) => [{ x: 46, y: 5, z: rows[0] + 3.5 }];
const place = (n: number) => {
  const [first, last] = BOAT_ROWS[n];
  return Array.from({ length: last - first + 1 }, (_, i) => [cellOf(45, first + i), cellOf(46, first + i)]).flat();
};

const ONE = { boat: { lane: [45, 46], from: 2, to: 36, points: 1 } } as const;

describe('a copy of a match with a drawbridge', () => {
  it('says all of it, and a match that takes it goes on alike', () => {
    const { duel } = at(OPENS + 1, { set: (d) => throwOnto(d, 'computer', hit(BOAT_ROWS[1])) });
    const s = copyOf(duel);
    expect([s.state.passage, s.nextOpening, s.boatBefore]).toEqual([
      { openings: [{ opens: OPENS, hidden: false }], boat: { cells: place(1), lost: 1 }, sunk: 0 }, 15, 0,
    ]);
    expect(Object.keys(s.state)).not.toContain('drawbridge');
    const other = createDuel(duelOf(setupOf()));
    other.load(copyOf(duel));
    expect(other.hash()).toBe(duel.hash());
    for (let i = 0; i < 12; i++) expect(next(other)).toEqual(next(duel));
    expect(other.hash()).toBe(duel.hash());
    other.state.passage!.sunk += 1;
    expect(other.hash()).not.toBe(duel.hash());
  });

  it('is taken at every turn of an opening and around it, by who knows the beginning or an earlier turn', () => {
    for (let turn = 6; turn <= 18; turn++) {
      const { takes, before, now } = at(turn, { then: Math.max(1, turn - (turn % 5)) });
      expect([takes(), takes(() => {}, before), takes(() => {}, now)], `${turn}`).toEqual([true, true, true]);
      vi.restoreAllMocks();
    }
  });

  it('is refused when it is open off its schedule, or closed on it', () => {
    const open = at(OPENS);
    const shut = at(OPENS - 1);
    expect(shut.takes((s) => Object.assign(s, { terrain: open.now.terrain }))).toBe(false);
    expect(shut.takes((s) => (s.terrain = open.now.terrain, s.state.passage = { ...open.now.state.passage!, openings: [{ opens: 7, hidden: false }] }))).toBe(false);
    expect(open.takes((s) => Object.assign(s, { terrain: shut.now.terrain }))).toBe(false);
    expect(open.takes((s) => (s.terrain = shut.now.terrain, Object.assign(s.state.passage!, { openings: [], boat: null })))).toBe(false);
    for (const { takes, now } of [open, shut]) {
      const change = (more: object) => (s: Snapshot) => void Object.assign(s.state.passage!, more);
      expect(takes(change({ openings: [{ opens: OPENS - 2, hidden: false }] }))).toBe(false);
      expect(takes(change({ openings: [{ opens: OPENS + 2, hidden: false }] }))).toBe(false);
      expect(takes(change({ openings: [{ opens: OPENS, hidden: true }] }))).toBe(false);
      expect(takes(change({ openings: [...now.state.passage!.openings, { opens: OPENS + 2, hidden: false }] }))).toBe(false);
      for (const nextOpening of [13, 17, 14, null]) expect(takes((s) => (s.nextOpening = nextOpening)), `${nextOpening}`).toBe(false);
    }
  });

  it('is refused with an opening too soon after the last draw that was known, when the opening of that is over', () => {
    const { takes, now } = at(OPENS);
    const known = at(OPENS - 3).now;
    expect(known.nextOpening).toBe(OPENS - 2);
    /** As it is when this one begins, drawn with the next one after it. */
    const later = (opens: number) => (s: Snapshot) => {
      Object.assign(s, { terrain: now.terrain, nextOpening: opens + 6 });
      Object.assign(s.state, { turnNumber: opens, passage: { ...now.state.passage!, openings: [{ opens, hidden: false }] } });
    };
    expect(takes(later(OPENS), known)).toBe(true);
    expect(takes(later(OPENS + 8), known)).toBe(true);
    for (const opens of [OPENS + 2, OPENS + 4, OPENS + 6, OPENS + 10]) expect(takes(later(opens), known), `${opens}`).toBe(false);
    // Nor is the next one drawn too soon, once it is closed again.
    const closed = at(OPENS + 4);
    expect(closed.now.nextOpening).toBe(OPENS + 6);
    for (const nextOpening of [OPENS + 8, OPENS + 10]) expect(closed.takes((s) => (s.nextOpening = nextOpening), known), `${nextOpening}`).toBe(false);
  });

  it('is refused without these records, and with them where there is no such bridge', () => {
    const { takes, now } = at(OPENS);
    expect(takes((s) => delete s.state.passage)).toBe(false);
    expect(takes((s) => delete s.nextOpening)).toBe(false);
    expect(takes((s) => delete s.boatBefore)).toBe(false);
    expect(takes((s) => Object.assign(s.state, { drawbridge: {} }))).toBe(false);
    vi.restoreAllMocks();
    const quiet = at(OPENS, { laid: { modes: { hell: 'marked' } } });
    expect(quiet.takes()).toBe(true);
    expect(quiet.takes((s) => (s.state.passage = now.state.passage))).toBe(false);
    expect(quiet.takes((s) => (s.nextOpening = 15))).toBe(false);
    expect(quiet.takes((s) => (s.boatBefore = 0))).toBe(false);
  });

  it('is refused with a boat somewhere else, with points again, or that has lost what no throw took', () => {
    const { takes, now, before } = at(OPENS + 2, { then: OPENS + 1, set: (d) => throwOnto(d, 'player', hit(BOAT_ROWS[2])) });
    expect(now.state.passage!.boat!.lost).toBe(1);
    const boat = (more: object) => (s: Snapshot) => void Object.assign(s.state.passage!.boat!, more);
    expect(takes(boat({ lost: 0 }), now)).toBe(false);
    expect(takes(boat({ lost: 2 }))).toBe(false);
    expect(takes((s) => (boat({ lost: 2 })(s), s.boatBefore = 1), now)).toBe(false);
    expect(takes(boat({ lost: 9 }))).toBe(false);
    expect(takes((s) => (s.boatBefore = 2))).toBe(false);
    const moved = (n: number, more: object = {}) => (s: Snapshot) => {
      put(s, 'height', place(2), 2);
      put(s, 'kind', place(2), Block.Water);
      if (!('lost' in more)) put(s, 'height', place(n), 4), put(s, 'kind', place(n), Block.Metal);
      boat({ cells: place(n), ...more })(s);
    };
    expect(takes(moved(2))).toBe(true);
    for (const n of [0, 1, 3]) expect(takes(moved(n)), `${n}`).toBe(false);
    expect(takes((s) => (s.state.passage!.boat = null))).toBe(false);
    expect(takes((s) => put(s, 'height', place(2).slice(0, 1), 5))).toBe(false);
  });

  it('is refused with a boat that has sunk where it was before it was last known to be afloat', () => {
    const { duel, before, takes } = at(OPENS + 2, { then: OPENS + 1, laid: ONE });
    duel.load(structuredClone(before));
    const afloat = copyOf(duel);
    throwOnto(duel, 'computer', hit(BOAT_ROWS[1]));
    until(duel, OPENS + 2);
    expect(duel.state.passage!.boat).toEqual({ cells: place(1), lost: 1 });
    const sunkAt = (n: number) => (s: Snapshot) => void Object.assign(s.state.passage!.boat!, { cells: place(n) });
    expect(takes(() => {}, afloat)).toBe(true);
    expect([0, 2, 3].map((n) => takes(sunkAt(n), afloat))).toEqual([false, false, false]);
    expect(takes(sunkAt(0))).toBe(true); // so it might be, for who knows nothing of the match
  });

  it('is refused with a count of sunk boats that is lower, or higher than the openings let it be', () => {
    const { takes, now, before } = at(OPENS, { laid: ONE, set: (d) => throwOnto(d, 'player', hit(BOAT_ROWS[0])) });
    expect(now.state.passage!.sunk).toBe(1);
    expect([takes(), takes(() => {}, before), takes(() => {}, now)]).toEqual([true, true, true]);
    const sunk = (n: number) => (s: Snapshot) => void (s.state.passage!.sunk = n);
    for (const n of [0, 2, 3, 4, -1]) expect([takes(sunk(n)), takes(sunk(n), before), takes(sunk(n), now)], `${n}`).toEqual([false, false, false]);
    vi.restoreAllMocks();
    const later = at(OPENS + 6, { then: OPENS + 5, laid: ONE, set: () => {} });
    expect(later.takes(sunk(1))).toBe(true); // for who does not know better
    expect(later.takes(sunk(1), later.before)).toBe(false);
    expect(later.takes(sunk(2))).toBe(false);
    vi.restoreAllMocks();
    const once = at(OPENS + 5, { then: OPENS + 5, laid: ONE, set: () => {} });
    once.duel.state.passage!.sunk = 1;
    const known = copyOf(once.duel);
    expect([once.takes(() => {}, known), once.takes(sunk(0), known)]).toEqual([true, false]);
  });

  it('is refused when the opening in which the third boat has sunk is over before its time', () => {
    const { duel, takes, before } = at(OPENS, { laid: ONE, early: ({ state }) => (state.passage!.sunk = 2) });
    throwOnto(duel, 'player', hit(BOAT_ROWS[0]));
    const known = [copyOf(duel)];
    expect(known[0].state.passage).toMatchObject({ sunk: 3, openings: [{ opens: OPENS }] });
    const shut = (s: Snapshot) => void (s.terrain = before.terrain, Object.assign(s.state.passage!, { openings: [], boat: null }), s.boatBefore = 0);
    for (const turn of [OPENS, OPENS + 1, OPENS + 3]) {
      until(duel, turn);
      for (const then of known) expect([takes(() => {}, then), takes(shut, then)], `${turn}`).toEqual([true, false]);
      known.push(copyOf(duel));
    }
    until(duel, OPENS + 4);
    for (const then of known) expect(takes(() => {}, then)).toBe(true);
  });

  it('is refused with a boat sunk in an opening after the last throw that could have sunk it', () => {
    for (const points of [1, 3]) {
      const { duel, takes } = at(OPENS + 3, { laid: { boat: { ...ONE.boat, points } }, early: ({ state }) => (state.passage!.sunk = 2) });
      const { state } = duel;
      const known = { move: copyOf(duel) } as Record<'move' | 'last' | 'flight' | 'spent', Snapshot>;
      state.computerChangesLeft = 0; // it has the Shell for good, which takes one point
      known.last = copyOf(duel);
      duel.endMove('computer');
      duel.setAim('computer', Math.PI, 0.3);
      duel.fire('computer');
      known.flight = copyOf(duel);
      stepWhile(() => state.projectiles.length > 0, () => duel.step(1 / 60, STILL));
      known.spent = copyOf(duel);
      until(duel, OPENS + 4);
      expect([state.passage!.sunk, state.passage!.boat]).toEqual([2, null]);
      const third = (s: Snapshot) => void (s.nextOpening = null, Object.assign(s.state.passage!, { sunk: 3, openings: [] }));
      const swapped = (s: Snapshot) => void (third(s), Object.assign(s.state, { computerShell: 'bomb1910', computerChangesLeft: 4 }));
      for (const then of Object.values(known)) expect(takes(() => {}, then)).toBe(true);
      expect([known.spent, known.flight, known.last, known.move].map((then) => takes(third, then)), `${points} points`)
        .toEqual([false, points === 1, points === 1, points === 1]);
      expect(takes(swapped, known.move), `${points} points`).toBe(true); // before the shot it may have changed to a 1910
      vi.restoreAllMocks();
    }
  });

  it('is refused with a scheduled opening left out: one sequence of draws has to have both the openings and the next draw', () => {
    const LAID = { rounds: [4, 6] } as const;
    const known = at(6, { then: 5, laid: LAID }).now;
    known.nextOpening = 7; // the one after it comes as turn 15, 17 or 19 begins
    vi.restoreAllMocks();
    const { takes } = at(17, { then: 1, laid: LAID, set: ({ state }) => (state.passage!.openings = [], state.passage!.boat = null) });
    vi.restoreAllMocks();
    const shut = at(6, { laid: LAID }).now.terrain;
    const told = (nextOpening: number, more: object = {}) => takes((s) => void (
      Object.assign(s, { nextOpening, terrain: shut, boatBefore: 0 }), Object.assign(s.state.passage!, { openings: [], ...more })
    ), known);
    expect(told(19)).toBe(true);
    for (const next of [21, 23, 25, 27, 29]) expect(told(next), `${next}`).toBe(false);
    const comes = { openings: [{ opens: 19, hidden: false }] };
    expect([23, 25, 27, 29, 31].map((next) => told(next, comes))).toEqual([false, true, true, true, false]);
  });

  describe('and what the throws since the last one known can have done to its boat', () => {
    type Loaded = readonly [ShellId, left: number];
    const load = (...[player, computer]: readonly [Loaded, Loaded]) => ({ state }: Duel) => void Object.assign(state, {
      playerShell: player[0], shellChangesLeft: player[1], computerShell: computer[0], computerChangesLeft: computer[1],
    });
    /** A copy as turn `now` begins with the boat sunk at its place of turn OPENS + `n`, known as the bridge opened. */
    function sunkBy(points: number, n: number, then: readonly [Loaded, Loaded], now = then, turn = OPENS + 2) {
      const { takes, before } = at(turn, { then: OPENS, laid: { boat: { ...ONE.boat, points } }, early: load(...then), set: load(...now) });
      const done = [takes(() => {}, before), takes((s) => {
        put(s, 'height', place(turn - OPENS), 2);
        put(s, 'kind', place(turn - OPENS), Block.Water);
        Object.assign(s, { boatBefore: points });
        Object.assign(s.state.passage!, { boat: { cells: place(n), lost: points }, sunk: 1 });
      }, before)];
      vi.restoreAllMocks();
      return done;
    }
    const [BEAM, SHELL, BOMB]: Loaded[] = [['beam', 0], ['shell', 0], ['bomb1910', 0]];

    it('is refused with one sunk when no throw could, or not by the turn in which it did', () => {
      expect(sunkBy(1, 1, [BEAM, BEAM])).toEqual([true, false]);
      expect(sunkBy(1, 0, [BEAM, BEAM])).toEqual([true, false]);
      expect([sunkBy(1, 0, [SHELL, BEAM]), sunkBy(1, 1, [SHELL, BEAM])]).toEqual([[true, true], [true, false]]); // the first turn is the player's
      expect([sunkBy(1, 0, [BEAM, SHELL]), sunkBy(1, 1, [BEAM, SHELL])]).toEqual([[true, false], [true, true]]);
      expect([sunkBy(2, 0, [SHELL, SHELL]), sunkBy(2, 1, [SHELL, SHELL])]).toEqual([[true, false], [true, true]]);
      expect([sunkBy(3, 1, [SHELL, SHELL]), sunkBy(3, 1, [SHELL, BOMB])]).toEqual([[true, false], [true, true]]);
    });

    it('goes by the shells that the sides can have changed to', () => {
      expect(sunkBy(1, 1, [BEAM, ['beam', 4]])).toEqual([true, false]); // it has never changed
      expect(sunkBy(1, 1, [BEAM, ['beam', 4]], [BEAM, ['shell', 3]])).toEqual([true, true]);
      expect(sunkBy(1, 1, [BEAM, ['beam', 4]], [BEAM, ['beam', 2]])).toEqual([true, false]); // it still has the one that it threw
      // The player threw, and may have changed again since.
      expect(sunkBy(3, 0, [['beam', 4], BEAM], [['beam', 2], BEAM])).toEqual([true, true]);
      expect(sunkBy(3, 0, [['beam', 4], BEAM], [['shell', 3], BEAM])).toEqual([true, false]);
    });

    it('is refused with one more sunk in an opening that has come and gone', () => {
      for (const [shells, isTaken] of [[[BEAM, BEAM], false], [[SHELL, BEAM], true], [[BEAM, SHELL], true]] as const) {
        const { takes, before } = at(OPENS + 5, { then: OPENS - 1, laid: ONE, early: load(...shells) });
        expect([takes(() => {}, before), takes((s) => (s.state.passage!.sunk = 1), before)]).toEqual([true, isTaken]);
        vi.restoreAllMocks();
      }
    });

    it('is taken with one that a salvo can have sunk, and refused where none comes down on it', () => {
      for (const [cell, isTaken] of [[cellOf(45, 22), true], [cellOf(45, 13), false], [cellOf(20, 13), false]] as const) {
        range([guns([cell])], undefined, [], [], Block.Wood, drawbridge(ONE));
        const setup = setupOf();
        const duel = until(createDuel(duelOf(setup)), OPENS);
        load(BEAM, BEAM)(duel);
        const known = copyOf(duel);
        const s = copyOf(until(duel, OPENS + 2));
        expect(isCopyOf(s, setup, RANGE, undefined, known)).toBe(true);
        put(s, 'height', place(2), 2);
        put(s, 'kind', place(2), Block.Water);
        Object.assign(s, { boatBefore: 1 });
        Object.assign(s.state.passage!, { boat: { cells: place(2), lost: 1 }, sunk: 1 });
        expect(isCopyOf(s, setup, RANGE, undefined, known), `${cell}`).toBe(isTaken);
        vi.restoreAllMocks();
      }
    });
  });

  describe('of which an opening was skipped', () => {
    const crowded = (turn: number, then = OPENS - 1) => at(turn, { then: OPENS - 1, early: (duel) => {
      Object.assign(duel.state.player, ON_LOW);
      fillWithSwords(duel);
      until(duel, then);
    } });
    const skip = (skipped: number | null, more: object = {}) => (s: Snapshot) => void (s.skipped = skipped, Object.assign(s.state.passage!, more));

    it('says so, is taken from then on, and goes on alike', () => {
      for (const turn of [OPENS, OPENS + 1, OPENS + 5, OPENS + 6, OPENS + 8, OPENS + 11, OPENS + 13]) {
        const { duel, takes, before, now } = crowded(turn);
        expect([now.skipped, now.state.passage!.sunk], `${turn}`).toEqual([OPENS, 0]);
        if (turn < OPENS + 6) expect(now.state.passage).toEqual({ openings: [], boat: null, sunk: 0 });
        expect([takes(), takes(() => {}, before), takes(() => {}, now)], `${turn}`).toEqual([true, true, true]);
        const other = createDuel(duelOf(setupOf()));
        other.load(copyOf(duel));
        expect(other.hash()).toBe(duel.hash());
        expect(next(other)).toEqual(next(duel));
        expect(other.hash()).toBe(duel.hash());
        Object.assign(other, other.load({ ...copyOf(duel), skipped: null }));
        expect(other.hash()).not.toBe(duel.hash());
        vi.restoreAllMocks();
      }
    });

    it('is refused without saying so, off the schedule, and with that opening or a boat of it', () => {
      for (const turn of [OPENS, OPENS + 1, OPENS + 5]) {
        const { takes, before, now } = crowded(turn);
        for (const then of [before, now]) {
          for (const skipped of [null, OPENS - 2, OPENS - 1, OPENS + 1, OPENS + 2, OPENS + 8]) expect(takes(skip(skipped), then), `${turn}: ${skipped}`).toBe(false);
          expect(takes(skip(OPENS, { sunk: 1 }), then), `${turn}`).toBe(false);
        }
        expect(takes((s) => delete s.skipped)).toBe(false);
        expect(takes(skip(OPENS, { openings: [{ opens: OPENS, hidden: false }] }), before)).toBe(false);
        vi.restoreAllMocks();
      }
    });

    it('is refused when nobody was on the bridge, or who was on it had somewhere to go', () => {
      const shut = (from: Snapshot) => (s: Snapshot) => void (
        s.terrain = from.terrain, s.state.fuel = from.state.fuel, s.state.scenery = from.state.scenery, skip(OPENS, { openings: [], boat: null })(s)
      );
      const empty = at(OPENS);
      expect([empty.takes(shut(empty.before)), empty.takes(shut(empty.before), empty.before)]).toEqual([false, false]);
      vi.restoreAllMocks();
      const free = at(OPENS, { early: ({ state }) => Object.assign(state.player, ON_LOW) });
      expect(free.now.skipped).toBe(null);
      const stays = (s: Snapshot) => (shut(free.before)(s), Object.assign(s.state.player, free.before.state.player));
      expect(free.takes(stays, free.before)).toBe(false);
      expect(free.takes(stays)).toBe(true); // what was alight a turn before is not known then; the reckoning finds it out
    });
  });

  it('is refused with a vehicle, a tank or anything else on the part that is open', () => {
    const { takes, before, now } = at(OPENS);
    for (const spot of [ON_LOW, { x: 43.5, z: 16.5 }, { x: 45.5, z: 4.5 }]) {
      for (const side of ['player', 'computer'] as const) {
        for (const y of [2, 3, 4, 6]) expect(takes((s) => Object.assign(s.state[side], spot, { y })), `${side} ${spot.x}`).toBe(false);
      }
    }
    expect([before.state.fuel.length, now.state.fuel.length]).toEqual([1, 0]);
    const [tank, bush] = [before.state.fuel, before.state.scenery];
    expect(takes((s) => (s.state.fuel = tank))).toBe(false);
    expect(takes((s) => (s.state.scenery = bush))).toBe(false);
    expect(takes((s) => (s.state.obstacles = [{ kind: 'sword', cell: cellOf(44, 16) }]))).toBe(false);
    vi.restoreAllMocks();
    const after = at(OPENS + 4, { then: OPENS - 1 });
    expect(after.takes((s) => (s.state.fuel = tank), after.before)).toBe(false);
    expect(after.takes((s) => (s.state.scenery = bush), after.before)).toBe(false);
  });

  it('is refused when it has just closed and a half has lost points to a throw made while that was raised', () => {
    const CLOSES = OPENS + 4;
    const cracked = (s: Snapshot) => void (s.spans[0] = s.spansBefore[0] = 1);
    for (const then of [OPENS, CLOSES - 1]) {
      const { takes, before } = at(CLOSES, { then });
      expect([takes(() => {}, before), takes(cracked, before)], `${then}`).toEqual([true, false]);
      vi.restoreAllMocks();
    }
    // The throw of the turn before it opened may have done it, and that of the turn as which it has closed.
    const early = at(CLOSES, { then: OPENS - 1 });
    expect(early.takes(cracked, early.before)).toBe(true);
    vi.restoreAllMocks();
    const late = at(CLOSES, { then: CLOSES - 1, set: (d) => throwOnto(d, 'player', [{ x: 43.5, y: 3.6, z: 16.5 }]) });
    expect([late.now.spans[0], late.takes(() => {}, late.before)]).toEqual([1, true]);
    until(late.duel, CLOSES + 1);
    expect([late.takes(() => {}, late.before), late.takes(() => {}, late.now)]).toEqual([true, true]);
  });

  it('is taken when a salvo has struck a half as it closed, and refused with more off it than that took', () => {
    range([guns([cellOf(43, 16)], { rounds: [3, 3] })], undefined, [], [], Block.Wood, drawbridge());
    const setup = setupOf();
    const duel = createDuel(duelOf(setup));
    const known: Snapshot[] = [];
    // Salvos land as turns 7, 13, 19 begin: the second one with the bridge just closed.
    for (const turn of [OPENS, OPENS + 2, OPENS + 3, OPENS + 4]) known.push(copyOf(until(duel, turn)));
    const s = known.pop()!;
    expect([known[0].spans[0], s.spans[0]]).toEqual([1, 2]);
    for (const then of known) {
      const takes = (lost: number) => {
        const copy = structuredClone(s);
        copy.spans[0] = copy.spansBefore[0] = lost;
        return isRead(copy) && isCopyOf(copy, setup, RANGE, undefined, then);
      };
      expect([takes(1), takes(2)], `${then.state.turnNumber}`).toEqual([true, true]);
    }
    duel.load(structuredClone(known[2]));
    expect(isCopyOf({ ...structuredClone(s), spans: [3, 0], spansBefore: [3, 0] }, setup, RANGE, undefined, known[2])).toBe(false);
  });

  it('is refused when a raised half has lost points, and with a half that has fallen back in its place', () => {
    const { takes } = at(OPENS, { set: (d) => throwOnto(d, 'player', [{ x: 43.5, y: 7, z: 16.5 }]) });
    expect(takes()).toBe(true);
    expect(takes((s) => (s.spans[0] = 1))).toBe(false);
    vi.restoreAllMocks();
    const fallen = at(OPENS + 4, { laid: { points: 1 }, then: 1, set: (d) => throwOnto(d, 'player', [{ x: 43.5, y: 3.6, z: 16.5 }]) });
    expect([fallen.now.spans, fallen.takes()]).toEqual([[1, 0], true]);
    expect(fallen.takes((s) => (put(s, 'height', [cellOf(44, 16)], 3), put(s, 'kind', [cellOf(44, 16)], Block.Stone)))).toBe(false);
  });
});

describe('matches with a drawbridge', () => {
  it('are taken at every step, by who knows the beginning alone and by who knew an earlier moment', () => {
    const VEHICLES: VehicleId[] = ['mangonel', 'howitzer', 'runner', 'trebuchet', 'abrams'];
    const SHELLS: ShellId[] = ['shell', 'bomb1910', 'boulder', 'sword', 'molotov'];
    const seen = { opened: 0, closed: 0, slid: 0, hit: 0, sunk: 0, ended: 0, ranOn: 0, skipped: 0, skippedByTrain: 0, fell: 0, fuel: 0, harmed: 0 };
    // A track over the whole map leaves nowhere to slide to when its train comes as the bridge opens.
    const TRACKS = [[line({ lanes: [15, 17] })], [line({ lanes: [0, 39], rounds: [1, 2] })]];
    for (let seed = 1; seed <= 48; seed++) {
      const dice = mulberry32(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(dice() * of.length)];
      const rounds = pick([[2, 2], [2, 3], [3, 4]] as const);
      range(seed % 4 ? [] : [guns([cellOf(45, 5), cellOf(47, 15), cellOf(45, 14)])], undefined, [cellOf(44, 15), cellOf(41, 16), cellOf(43, 14), cellOf(48, 18)], TRACKS[seed % 5] ?? [], Block.Grass, (b) => {
        drawbridge({ deep: seed % 3 === 0, points: 2 + (seed % 3), kind: Block.Grass, rounds, boat: { lane: [45, 46], from: 2, to: 36, points: 1 + (seed % 3) } })(b);
        b.scenery.push({ kind: 'bush', cell: cellOf(45, 18) }, { kind: 'sheep', cell: cellOf(44, 14) }, { kind: 'cow', cell: cellOf(47, 17) }, { kind: 'fence', cell: cellOf(41, 15) });
      });
      const setup = setupOf([pick(VEHICLES), pick(SHELLS)], [pick(VEHICLES), pick(SHELLS)], seed);
      const duel = createDuel(duelOf(setup));
      const world = mapOf(setup);
      const { state } = duel;
      Object.assign(state.player, { x: 38.5 + dice() * 3, z: 16.5 });
      Object.assign(state.computer, { x: 50.5 + dice() * 3, z: 16.5 });
      const known: Snapshot[] = [copyOf(duel)];
      let [last, ended, isFull] = [0, false, false];
      for (let step = 1; step <= 5000 && state.phase !== 'over'; step++) {
        // Each heads for the bridge, so that it is met there.
        const drive = (x: number) => ({ x: Math.sign(45.8 - x) * Number(dice() < 0.7), z: Math.round(dice() * 2 - 1) * 0.3 });
        for (const v of [state.player, state.computer]) if (dice() < 0.01) v.hp = v.maxHp, v.energy = 100;
        const events: SimEvent[] = duel.step(1 / 60, { player: drive(state.player.x), computer: drive(state.computer.x) });
        const { skipped = null } = ofType(events, 'phase').some(({ phase }) => phase === 'move') ? duel.save() : {};
        if (skipped !== null && skipped > last) {
          last = skipped;
          seen.skipped++;
          if (!isFull) seen.skippedByTrain++;
        }
        if (ofType(events, 'phase').length > 0 && ended && isOpen(state)) seen.ranOn++;
        ended ||= state.passage!.sunk === 3;
        // The turn before one opens, on some maps, all that is free around the bridge is taken.
        if (seed % 4 === 2 && !isFull && ofType(events, 'phase').some(({ phase }) => phase === 'aim') && state.passage!.openings.some(({ opens }) => opens === state.turnNumber + 1) && state.spans!.every(({ points, lost }) => lost < points)) {
          Object.assign(state.player, ON_LOW, { y: 3 });
          fillWithSwords(duel);
          isFull = true;
          known.splice(0, known.length, copyOf(duel));
        }
        seen.opened += ofType(events, 'bridgeOpened').length;
        seen.closed += ofType(events, 'bridgeClosed').length;
        seen.slid += ofType(events, 'slid').length;
        seen.hit += ofType(events, 'boatHit').length;
        seen.sunk += ofType(events, 'boatSunk').length;
        seen.ended += ofType(events, 'boatSunk').filter(({ sunk }) => sunk === 3).length;
        seen.fell += ofType(events, 'spanFell').length;
        seen.fuel += ofType(events, 'fuelLost').length;
        if (ofType(events, 'bridgeOpened').length > 0) seen.harmed += ofType(events, 'sceneryBroken').length;
        if (state.phase === 'move' && dice() < 0.03) {
          const { turn } = state;
          duel.endMove(turn);
          const boat = state.passage!.boat;
          const goal = boat && dice() < 0.7 ? { x: 46, z: Math.floor(pick(boat.cells) / 64) + 0.5 } : { x: 42 + dice() * 8, z: 14 + dice() * 5 };
          const foe = { ...state[turn === 'player' ? 'computer' : 'player'], ...goal, y: 3 };
          const { yaw, pitch } = exactAim(state[turn], foe, turn === 'player' ? state.playerShell : state.computerShell, state.terrain);
          duel.setAim(turn, yaw, pitch);
          duel.fire(turn);
        }
        if (step % 60 === 0) known.unshift(copyOf(duel));
        // Those swords have done what they were for: so many take their time in every check.
        if (isFull && last === state.turnNumber && state.phase === 'flight') state.obstacles = state.obstacles.filter(({ kind }) => kind !== 'sword');
        if (events.length === 0 && step % 9) continue;
        const s = copyOf(duel);
        const then = known[Math.min(known.length - 1, [0, 1, 2, 4, 9, 20][step % 6])];
        if (!isRead(s) || !isCopyOf(s, setup, RANGE, world) || !isCopyOf(s, setup, RANGE, world, then)) {
          throw new Error(`refused, seed ${seed}, step ${step}: ${[isRead(s), isCopyOf(s, setup, RANGE, world), isCopyOf(s, setup, RANGE, world, then)]} ${JSON.stringify({ ...s, terrain: null })} THEN ${JSON.stringify({ ...then, terrain: null })}`);
        }
      }
      vi.restoreAllMocks();
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3), JSON.stringify(seen)).toEqual([]);
  }, 240_000);

  it('are taken with boats that are shot at by sides that change their shells', () => {
    const seen = { hit: 0, sunk: 0, gone: 0, swaps: 0 };
    for (let seed = 1; seed <= 24; seed++) {
      const dice = mulberry32(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(dice() * of.length)];
      range(seed % 3 ? [] : [guns([cellOf(45, 5), cellOf(46, 23)], { rounds: [1, 2] })], undefined, [], [], Block.Wood, drawbridge({ rounds: [2, 4], boat: { ...ONE.boat, points: 1 + (seed % 4) } }));
      const setup = setupOf([pick(['mangonel', 'howitzer'] as const), 'beam'], ['howitzer', 'shell'], seed);
      const duel = createDuel(duelOf(setup));
      const world = mapOf(setup);
      const { state } = duel;
      const known: Snapshot[] = [copyOf(duel)];
      const check = () => {
        const s = copyOf(duel);
        const isWhole = isRead(s); // whatever is known
        for (const then of [undefined, ...known]) {
          if (!isWhole || !isCopyOf(s, setup, RANGE, world, then)) throw new Error(`refused, seed ${seed}: ${JSON.stringify({ ...s, terrain: null })} THEN ${JSON.stringify({ ...then, terrain: null })}`);
        }
        known.unshift(s);
        known.splice(24);
      };
      while (state.turnNumber < 26 && state.phase !== 'over') {
        const { turn, turnNumber } = state;
        Object.assign(state, { quietTurns: 0 });
        for (let n = Math.floor(dice() * 3); n > 0; n--) if (duel.changeShell(turn, pick(['shell', 'bomb1910', 'beam', 'boulder', 'lance'] as const))) seen.swaps++;
        check();
        const { boat } = state.passage!;
        const [first] = boat?.cells ?? [];
        const events: SimEvent[] = [];
        const shell = turn === 'player' ? state.playerShell : state.computerShell;
        if (first !== undefined && dice() < 0.8 && !(shell === 'beam' && state.beamCooldown[turn] > 0)) {
          events.push(...throwOnto(duel, turn, [{ x: 46, y: 5, z: Math.floor(first / 64) + 3.5 }]));
          check();
        }
        stepWhile(() => state.turnNumber === turnNumber && state.phase === 'flight', () => events.push(...duel.step(1 / 60, STILL)));
        if (state.turnNumber === turnNumber) events.push(...next(duel));
        seen.hit += ofType(events, 'boatHit').length;
        seen.sunk += ofType(events, 'boatSunk').length;
        seen.gone += ofType(events, 'bridgeClosed').length;
      }
      check();
      vi.restoreAllMocks();
    }
    expect(Object.entries(seen).filter(([, n]) => n < 10), JSON.stringify(seen)).toEqual([]);
  }, 60_000);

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

  /** Through two openings: the guest slides off in the first, whose boat the host sinks, and comes to differ `late` turns after that opens. With `isFull` it has nowhere to slide to. */
  function played(late: number | null, isFull = false) {
    range([], undefined, [], [], Block.Wood, drawbridge({ rounds: [4, 4], boat: { lane: [45, 46], from: 2, to: 36, points: 1 } }));
    const { host, guest, both, told } = pairOf(setupOf());
    const { state } = host.rules;
    let broken = late === null;
    const shots = new Set<number>();
    for (let i = 0; state.turnNumber < OPENS + 13; i++) {
      if (i > 40_000 || state.phase === 'over') throw new Error('no second opening');
      const { turnNumber, turn, phase } = state;
      if (turnNumber === OPENS - 1 && phase === 'move' && !shots.has(turnNumber)) {
        for (const { rules } of [host, guest]) Object.assign(rules.state.computer, ON_LOW);
      }
      if (isFull && turnNumber === OPENS - 1 && phase === 'flight' && state.projectiles.length === 0 && state.obstacles.length === 0) { // after the last shot before it
        for (const { rules } of [host, guest]) fillWithSwords(rules);
      }
      const match = turn === 'player' ? host : guest;
      if (phase === 'move' && !shots.has(turnNumber)) {
        shots.add(turnNumber);
        match.endMove();
        const boat = turn === 'player' && turnNumber === OPENS + 2;
        const aim = boat
          ? exactAim(state.player, { ...state.computer, x: 46, y: 3.2, z: 22.5 }, 'shell', state.terrain) : { yaw: turn === 'player' ? Math.PI : 0, pitch: 0.3 };
        match.setAim(aim.yaw, aim.pitch);
        match.fire();
      }
      both();
      if (!broken && guest.rules.state.turnNumber === OPENS + late! && guest.rules.state.phase === 'flight') {
        guest.rules.state.player.hp -= 1;
        broken = true;
      }
    }
    both(120);
    return { host, guest, told: told.map((of) => of()) };
  }
  /** The bridge and its boats, and whose slide it was, by the sides of the rules: what the guest is told of, in what order. */
  const cuesOf = (events: SimEvent[], isGuest: boolean) => events.flatMap((e) => (
    e.type === 'slid' ? [`slid ${isGuest === (e.side === 'player') ? 'computer' : 'player'}`] : /^(bridge|boat)/.test(e.type) ? [JSON.stringify(e)] : []
  ));

  it('come to the same on both devices through two openings, with a repair while it is open and without one', () => {
    for (const late of [null, 0, 1, 2]) {
      const { host, guest, told } = played(late);
      const types = ['bridgeOpened', 'bridgeClosed', 'slid', 'boatSunk'];
      expect(told[0].map(({ type }) => type).filter((type) => types.includes(type)), `${late}`)
        .toEqual(['bridgeOpened', 'slid', 'boatSunk', 'bridgeClosed', 'bridgeOpened', 'bridgeClosed']);
      expect(cuesOf(told[1], true), `${late}, the guest`).toEqual(cuesOf(told[0], false));
      expect(guest.repairs, `${late}`).toBe(late === null ? 0 : 1);
      expect(guest.rules.hash()).toBe(host.rules.hash());
      expect(guest.rules.state.passage).toEqual(host.rules.state.passage);
      expect(host.rules.state.passage!.sunk).toBe(1);
      vi.restoreAllMocks();
    }
  }, 60_000);

  it('come to the same when the first opening is skipped, with a repair after it and without one', () => {
    for (const late of [null, 0, 1, 2]) {
      const { host, guest, told } = played(late, true);
      expect(told[0].map(({ type }) => type).filter((type) => ['bridgeOpened', 'bridgeClosed', 'slid', 'boatSunk'].includes(type)), `${late}`)
        .toEqual(['bridgeOpened', 'slid', 'bridgeClosed']); // the next one, by when the shots have made room
      expect(cuesOf(told[1], true), `${late}, the guest`).toEqual(cuesOf(told[0], false));
      expect(told.map((events) => ofType(events, 'bridgeSkipped').length), `${late}`).toEqual([1, 1]);
      expect(guest.repairs, `${late}`).toBe(late === null ? 0 : 1);
      expect([host, guest].map(({ rules }) => rules.save().skipped)).toEqual([OPENS, OPENS]);
      expect(guest.rules.hash()).toBe(host.rules.hash());
      vi.restoreAllMocks();
    }
  }, 120_000);

  it('the guest is told of the slide as of its own', () => {
    const { told } = played(null);
    expect([ofType(told[0], 'slid')[0].side, ofType(told[1], 'slid')[0].side]).toEqual(['computer', 'player']);
  });
});
