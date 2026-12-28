// Two devices over the ship of one match: what a copy has of its stages, what in it is refused, and a repair at each of them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, PITCH_MAX, PITCH_MIN, type DriveInput, type ShellId, type Side, type SimEvent, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage, type TickInput } from '../src/net/protocol';
import { createDuel, type Duel, type Snapshot } from '../src/sim';
import { solvePitch } from '../src/sim/ballistics';
import type { Builder } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { exactAim } from '../src/sim/computer';
import type { Starts } from '../src/sim/terrain';
import { IDLE, listen, ofType, repeatTick, stepWhile, throwAt, throwOnto } from './helpers';
import {
  CARGO_TOP, cellOf, CRATES, DROPPED, guns, HEAP_TOP, HEAPS, RANGE, range, ROOF_CELLS, SHIP, ship, sign, SIGN_CELLS, swordOnTank, UNDER, UNDER_CARGO, WRECK_TOP,
} from './range';
import { at, copyOf, DROP_TAMPERS, put } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const setupOf = (player: [VehicleId, ShellId] = ['howitzer', 'shell'], computer: [VehicleId, ShellId] = ['howitzer', 'shell'], seed = 1): MatchSetup => ({
  seed, map: RANGE, host: 'player', delay: 6,
  player: { vehicle: player[0], shell: player[1] }, computer: { vehicle: computer[0], shell: computer[1] },
});
const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
const TOP = { ...UNDER, y: SHIP.top + 0.6 };
const LOW = { ...UNDER, y: WRECK_TOP + 0.6 };
const TANK = cellOf(33, 30);
const FAR = { x: 50.5, z: 8.5 };
const [CARRIER, STACK, HEAP] = [1, 2, 4];
/** The same without tanks, and with heaps so high that nobody gets onto one over the rubble of what stands beside it. */
const HIGH_HEAP = HEAP_TOP + 2;
const highHeaps = (b: Builder): void => {
  ship({ tanks: [] })(b);
  for (const heap of b.dormants.slice(-HEAPS.length)) heap.height = HIGH_HEAP;
};
/** The points lost by the house, the ship, its two stacks and the two heaps. */
const lossesOf = (ship: number, stack = 0) => [0, ship, stack, 0, 0, 0];

describe('a copy of a match with the ship', () => {
  /** The match after so many throws onto it by turns, that copy, and the one before the last throw. */
  function played(throws: number, setup = setupOf(), more = ship(), ready: (duel: Duel) => void = ({ state }) => void Object.assign(state.player, FAR)) {
    range([], undefined, [TANK], [], Block.Wood, more);
    const duel = createDuel(duelOf(setup));
    ready(duel);
    let before = copyOf(duel);
    for (let i = 0; i < throws; i++) {
      before = copyOf(duel);
      throwOnto(duel, i % 2 ? 'computer' : 'player', [i < 2 ? TOP : LOW]);
    }
    const world = mapOf(setup);
    const takes = (change: (s: Snapshot) => void = () => {}, then?: Snapshot) => {
      const s = copyOf(duel);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, world, then);
    };
    vi.restoreAllMocks();
    return { takes, duel, before, now: copyOf(duel) };
  }
  const both = ({ takes, before }: ReturnType<typeof played>, change: (s: Snapshot) => void) => [takes(change), takes(change, before)];

  it('is taken as it is at every stage, whatever is known, and has nothing of the stages but the points', () => {
    for (const throws of [0, 1, 2, 3]) {
      const { takes, before, now } = played(throws);
      expect([takes(), takes(() => {}, before), takes(() => {}, now)], `${throws}`).toEqual([true, true, true]);
      expect([now.lost, now.collapsed]).toEqual([lossesOf(throws), throws === 3 ? [CARRIER] : []]);
      expect(Object.keys(now.terrain)).toEqual(['height', 'kind', 'crater']);
    }
  });

  it('is taken over several stages at once, by a 1910 and by who knows only the start', () => {
    const setup = setupOf(['howitzer', 'bomb1910']);
    const all = played(1, setup, ship(), ({ state }) => (Object.assign(state.player, FAR), Object.assign(state.computer, UNDER)));
    expect([all.now.lost[CARRIER], all.now.state.computer.hp, all.takes(), all.takes(() => {}, all.before)]).toEqual([3, 0, true, true]);
    for (const throws of [2, 3]) {
      const later = played(throws);
      expect(later.takes(() => {}, played(0).now), `${throws}`).toBe(true);
    }
    // Two stages in one turn, by a shell that takes one point.
    const two = played(2);
    expect(two.takes(() => {}, { ...two.before, lost: lossesOf(0) })).toBe(false);
  });

  it('is taken with all that a stage lets stand or none of it, and refused with one stack of two or a part of one, whatever is known', () => {
    const held = played(1, setupOf(), ship(), ({ state }) => (Object.assign(state.player, FAR), Object.assign(state.computer, UNDER_CARGO[0])));
    expect(CRATES.flat().every((cell) => at(held.now, 'height', cell) === 3)).toBe(true);
    expect([held.takes(), held.takes(() => {}, held.before)]).toEqual([true, true]);
    const flat = (cells: readonly number[]) => (s: Snapshot) => (put(s, 'height', cells, 3), put(s, 'kind', cells, Block.Rubble));
    for (const [throws, cells, ones] of [[1, CRATES.flat(), CRATES], [2, ROOF_CELLS, []], [3, HEAPS.flat(), HEAPS]] as const) {
      const one = played(throws);
      // That none of it has risen is for the reckoning to refuse: a hull may have kept it down, for all that is known without the drives.
      expect(both(one, flat(cells)), `${throws}`).toEqual([true, true]);
      expect(one.takes(flat(cells), one.now), `${throws}`).toBe(false); // nothing has come down since
      for (const some of [...ones, cells.slice(0, 1), cells.slice(1), cells.slice(0, cells.length / 2 - 1)]) expect(both(one, flat(some)), `${throws} ${some.length}`).toEqual([false, false]);
    }
    // But where it is known where both were: the one that shoots, and one that cannot drive. A Kamikaze Tank holds the wreck down as its bike.
    /** The last of so many throws, of which the copy that is known is from after it was fired; the one who has it stand where it is told. */
    const fired = (throws: number, id: VehicleId, at: { x: number; z: number }) => {
      const one = played(throws - 1, setupOf(undefined, [id, 'shell']));
      range([], undefined, [TANK], [], Block.Wood, ship());
      const shooter = throws % 2 ? 'player' : 'computer';
      stepWhile(() => one.duel.state.turn !== shooter || one.duel.state.phase !== 'move', () => void one.duel.step(1 / 60, { player: IDLE, computer: IDLE }));
      Object.assign(one.duel.state.player, FAR, { energy: 0 });
      Object.assign(one.duel.state.computer, at, { energy: 0 });
      throwAt(one.duel, shooter, [throws < 3 ? TOP : LOW]);
      const before = copyOf(one.duel);
      stepWhile(() => one.duel.state.projectiles.length > 0, () => void one.duel.step(1 / 60, { player: IDLE, computer: IDLE }));
      vi.restoreAllMocks();
      return { ...one, before, now: copyOf(one.duel) };
    };
    for (const [throws, cells] of [[1, CRATES.flat()], [2, ROOF_CELLS], [3, HEAPS.flat()]] as const) {
      const far = fired(throws, 'howitzer', { x: 8.5, z: 8.5 });
      expect([far.takes(() => {}, far.before), ...both(far, flat(cells))], `${throws}`).toEqual([true, true, false]);
      const near = fired(throws, 'howitzer', { x: 16.9, z: 26.5 }); // beside it, so that its hull would be over that
      expect(near.takes(() => {}, near.before), `${throws}`).toBe(true);
    }
    for (const id of ['howitzer', 'runner'] as const) {
      const under = fired(2, id, UNDER);
      const isFlat = ROOF_CELLS.every((cell) => at(under.now, 'height', cell) === 3);
      expect([id, isFlat, under.takes(() => {}, under.before), under.takes(flat(ROOF_CELLS), under.before)]).toEqual([id, id === 'runner', true, id === 'runner']);
    }
    const up = (cells: readonly number[]) => (s: Snapshot) => (put(s, 'height', cells, CARGO_TOP), put(s, 'kind', cells, Block.Wood));
    for (const cells of [CRATES[0].slice(0, 2), ...CRATES]) expect(both(held, up(cells))).toEqual([false, false]);
    expect(both(held, (s) => void (s.lost[STACK] = 1))).toEqual([false, false]); // what never stood loses no points
  });

  it('is refused with the ship still there once the heaps have taken its place, and with a heap that has lost more or less than its points say', () => {
    const wreck = (cells: readonly number[]) => (s: Snapshot) => (put(s, 'height', cells, WRECK_TOP), put(s, 'kind', cells, Block.Metal));
    const down = played(3);
    expect(HEAPS.map((cells) => [at(down.now, 'height', cells[0]), at(down.now, 'kind', cells[0])])).toEqual([[HEAP_TOP, Block.Rubble], [HEAP_TOP, Block.Rubble]]);
    for (const cells of [ROOF_CELLS, HEAPS[0], ROOF_CELLS.filter((cell) => !HEAPS.flat().includes(cell))]) expect(both(down, wreck(cells))).toEqual([false, false]);
    // A heap is hit three times, and then a crater is dug beside it and where it was.
    const { duel, takes } = down;
    range([], undefined, [TANK], [], Block.Wood, ship());
    const seen: number[] = [];
    for (const [i, x] of [17.2, 17.2, 18.6, 17.2, 19.5].entries()) {
      const before = copyOf(duel);
      throwOnto(duel, i % 2 ? 'player' : 'computer', [{ x, y: 3.6, z: 26.5 }]);
      seen.push(copyOf(duel).lost[HEAP]);
      expect([takes(), takes(() => {}, before), takes(() => {}, down.now)], `${i}`).toEqual([true, true, true]);
      if (i > 2) continue;
      for (const lost of i > 0 ? [i, i + 2] : [2]) expect(takes((s) => void (s.lost[HEAP] = lost), before), `${i} ${lost}`).toBe(false);
    }
    expect(seen).toEqual([1, 2, 3, 3, 3]);
    expect(HEAPS[0].some((cell) => at(copyOf(duel), 'crater', cell) === 1)).toBe(true);
  });

  it('is taken with who has driven onto a heap over what lies beside it, and refused with who is inside of one', () => {
    const inside = (s: Snapshot) => void Object.assign(s.state.computer, { x: 19.5, z: 26.5, y: HIGH_HEAP });
    const down = played(3, setupOf(), highHeaps);
    expect(both(down, inside)).toEqual([false, false]);
    const stepped = played(3, setupOf(), (b) => (highHeaps(b), b.fill(16, 17, 25, 27, 7, Block.Wood))); // nobody gets onto that, but down from it, for all that the copy tells
    expect(both(stepped, inside)).toEqual([true, true]);
    const pile = played(3); // one that has come down is driven over
    range([], undefined, [TANK], [], Block.Wood, ship());
    for (const [side, x] of [['computer', 17.2], ['player', 17.2], ['computer', 18.6]] as const) throwOnto(pile.duel, side, [{ x, y: 3.6, z: 26.5 }]);
    expect(copyOf(pile.duel).lost[HEAP]).toBe(3);
    const left = copyOf(pile.duel);
    const level = Math.max(...HEAPS[0].map((of) => at(left, 'height', of)));
    const cell = HEAPS[0].find((of) => at(left, 'height', of) === level)!;
    expect(pile.takes((s) => void Object.assign(s.state.computer, { x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5, y: level }))).toBe(true);
  });

  it('is taken when a tank has not come down as something was in its way, which is still there', () => {
    const bush = (b: Builder) => (ship()(b), void b.scenery.push({ kind: 'bush', cell: DROPPED[0] }));
    for (const isIn of [true, false]) { // with the hull over the cell, but not so far that it breaks the bush
      const one = played(1, setupOf(), bush, ({ state }) => (Object.assign(state.player, FAR), isIn && Object.assign(state.computer, { x: 14.95, z: 26.5 })));
      expect(one.now.state.scenery.map(({ cell }) => cell)).toEqual([DROPPED[0]]);
      expect([one.now.state.fuel, one.takes(), one.takes(() => {}, one.before)]).toEqual([[DROPPED[1], TANK], true, true]);
      // It is one or the other.
      expect(both(one, (s) => void (s.state.fuel = [...DROPPED, TANK]))).toEqual([false, false]);
    }
  });

  it('is taken when a stage breaks a sword on the bare ground where nothing of it had risen', () => {
    const more = (b: Builder) => { // the first stage lets a block stand beside what hangs, and the second one clears it away
      const slab = b.slab(20, 27, 24, 28, { kind: Block.Metal, bottom: 7, top: 11 });
      const block = b.dormant(16, 17, 25, 26, { kind: Block.Wood, height: 6 });
      b.drop([{ stands: [block] }, { clears: [block] }, { falls: [slab] }]);
    };
    const cell = cellOf(16, 25);
    const one = played(1, setupOf(), more, ({ state }) => (Object.assign(state.player, FAR), Object.assign(state.computer, { x: 18.5, z: 26.5 })));
    expect(at(one.now, 'height', cell)).toBe(3);
    range([], undefined, [TANK], [], Block.Wood, more);
    one.duel.state.obstacles = [{ kind: 'sword', cell }];
    const before = copyOf(one.duel);
    throwOnto(one.duel, 'computer', [TOP]);
    expect([one.duel.state.obstacles, one.takes(), one.takes(() => {}, before)]).toEqual([[], true, true]);
  });

  it('is refused with a stage more or less than its points say, or points that no throw took', () => {
    for (const throws of [1, 2]) {
      const one = played(throws);
      for (const lost of [throws - 1, throws + 1]) {
        expect(both(one, (s) => void (s.lost[CARRIER] = lost)), `${throws} ${lost}`).toEqual([false, false]);
        expect(both(one, (s) => void (s.lost[CARRIER] = s.lostBefore[CARRIER] = lost)), `${throws} ${lost}`).toEqual([false, false]);
      }
      expect(both(one, (s) => void (s.collapsed = [CARRIER]))).toEqual([false, false]);
    }
    const down = played(3);
    expect(both(down, (s) => void (s.collapsed = []))).toEqual([false, false]);
    for (const lost of [2, 4, 1.5, -1]) expect(both(down, (s) => void (s.lost[CARRIER] = lost)), `${lost}`).toEqual([false, false]);
  });

  it('is refused with a stack of another height or kind, or before its stage, or after it', () => {
    const stack = (height: number, kind: Block) => (s: Snapshot) => (put(s, 'height', CRATES[0], height), put(s, 'kind', CRATES[0], kind), put(s, 'crater', CRATES[0], 0));
    const up = played(1);
    expect(both(up, stack(CARGO_TOP, Block.Wood))).toEqual([true, true]);
    for (const height of [2, 4, 5, 7, 8]) expect(both(up, stack(height, Block.Wood)), `${height}`).toEqual([false, false]);
    for (const kind of [Block.Metal, Block.Stone, Block.Rubble, Block.Grass, Block.Scorched]) expect(both(up, stack(CARGO_TOP, kind)), `${kind}`).toEqual([false, false]);
    for (const throws of [0, 2, 3]) expect(both(played(throws), stack(CARGO_TOP, Block.Wood)), `${throws}`).toEqual([false, false]);
    const wreck = (height: number, kind: Block) => (s: Snapshot) => (put(s, 'height', [ROOF_CELLS[14]], height), put(s, 'kind', [ROOF_CELLS[14]], kind));
    for (const height of [4, 6, 8, 11]) expect(both(played(2), wreck(height, Block.Metal)), `${height}`).toEqual([false, false]);
    for (const throws of [0, 1, 3]) expect(both(played(throws), wreck(WRECK_TOP, Block.Metal)), `${throws}`).toEqual([false, false]);
    for (const height of [2, 4, 5]) expect(both(played(3), wreck(height, Block.Rubble)), `${height}`).toEqual([false, false]);
  });

  it('is refused with a stack that has lost points before it stood, or that lies there with none lost', () => {
    expect(both(played(0), (s) => void (s.lost[STACK] = 1))).toEqual([false, false]);
    const down = (s: Snapshot) => void (s.lost[STACK] = 3, s.collapsed = [STACK], put(s, 'height', CRATES[0], 3), put(s, 'kind', CRATES[0], Block.Rubble));
    expect(both(played(0), down)).toEqual([false, false]);
    expect(played(1).takes(down, played(1).now)).toBe(false);
    // One that stands and is hit is as any other.
    const { duel, takes } = played(1);
    range([], undefined, [TANK], [], Block.Wood, ship());
    const hits = [[20, 22.6], [20, 22.6], [18.4, 26.6]].map(([x, z]) => ({ x, y: 3.6, z }));
    for (const [i, side] of (['computer', 'player', 'computer'] as const).entries()) {
      const before = copyOf(duel);
      throwOnto(duel, side, [hits[i]]);
      expect([takes(), takes(() => {}, before)]).toEqual([true, true]);
    }
    expect([copyOf(duel).lost, copyOf(duel).collapsed]).toEqual([lossesOf(1, 3), [STACK]]);
    const before = copyOf(duel);
    throwOnto(duel, 'player', [TOP]); // which crushes the rubble of it
    expect([takes(), takes(() => {}, before), copyOf(duel).lost]).toEqual([true, true, lossesOf(2, 3)]);
  });

  it('is refused with a tank before the stage that lets it fall, on another cell, or once the ship lies on it', () => {
    const fuel = (...cells: number[]) => (s: Snapshot) => void (s.state.fuel = [...cells].sort((a, b) => a - b));
    const [beside, below] = DROPPED;
    const hanging = played(0);
    expect(hanging.now.state.fuel).toEqual([TANK]);
    for (const cell of DROPPED) expect(both(hanging, fuel(TANK, cell))).toEqual([false, false]);
    const first = played(1);
    expect(first.now.state.fuel).toEqual([...DROPPED, TANK]);
    expect(both(first, fuel(TANK, beside + 1, below))).toEqual([false, false]);
    expect(both(first, fuel(TANK, beside, below, cellOf(34, 34)))).toEqual([false, false]);
    const second = played(2);
    expect(second.now.state.fuel).toEqual([beside, TANK]);
    expect(both(second, fuel(TANK, beside, below))).toEqual([false, false]);
    // A hull kept its cell free of it: no tank is there, nor may there be one later on.
    const kept = played(1, setupOf(), ship(), ({ state }) => (Object.assign(state.player, FAR), Object.assign(state.computer, { x: 16.5, z: 26.5 })));
    expect([kept.now.state.fuel, kept.takes(), kept.takes(() => {}, kept.before)]).toEqual([[below, TANK], true, true]);
    expect(kept.takes(fuel(TANK, beside, below), kept.now)).toBe(false);
  });

  it('is taken with a wreck that a heap has lifted, which nobody alive could have come onto', () => {
    const places = { player: { x: 26, z: 25.4 }, computer: { x: 21.6, z: 26.9 } };
    const one = played(1, setupOf(['howitzer', 'bomb1910']), ship(), ({ state }) => void (Object.assign(state.player, places.player), Object.assign(state.computer, places.computer)));
    const { player, computer, winner } = one.now.state;
    expect([player.hp, player.y, computer.hp, winner]).toEqual([0, HEAP_TOP, 0, 'player']);
    expect([one.takes(), one.takes(() => {}, one.before)]).toEqual([true, true]);
    const down = played(3);
    expect(both(down, (s) => void Object.assign(s.state.computer, { x: 26, z: 25.4, y: HEAP_TOP }))).toEqual([false, false]);
  });

  it('is taken with the sword that has let a block rise where it struck, which stands in none', () => {
    const more = (b: Builder) => {
      const wreck = b.dormant(18, 27, 24, 28, { kind: Block.Rubble, height: 5, wreck: true });
      const slab = b.slab(18, 27, 24, 28, { kind: Block.Metal, top: SHIP.top });
      b.drop([{ falls: [slab], stands: [wreck] }, { any: true, clears: [wreck], stands: [b.dormant(18, 27, 24, 28, { kind: Block.Metal, height: 6 })] }]);
    };
    const one = played(1, setupOf(['howitzer', 'shell'], ['howitzer', 'sword']), more);
    range([], undefined, [TANK], [], Block.Wood, more);
    const before = copyOf(one.duel);
    throwOnto(one.duel, 'computer', [{ ...UNDER, y: 5.6 }]);
    const s = copyOf(one.duel);
    expect([s.lost[CARRIER], at(s, 'height', cellOf(23, 26)), s.state.obstacles, one.takes(), one.takes(() => {}, before)]).toEqual([2, 6, [], true, true]);
  });

  it('is refused with one of a stage flat when the other one has been hit or shot down, which had to stand for that', () => {
    const { duel, takes } = played(1);
    range([], undefined, [TANK], [], Block.Wood, ship());
    const flat = (s: Snapshot) => (put(s, 'height', CRATES[1], 3), put(s, 'kind', CRATES[1], Block.Rubble));
    for (const [i, side] of (['computer', 'player', 'computer'] as const).entries()) {
      throwOnto(duel, side, [{ x: i < 2 ? 20 : 18.4, y: 3.6, z: i < 2 ? 22.6 : 26.6 }]);
      expect([copyOf(duel).lost[STACK], takes(), takes(flat)], `${i}`).toEqual([i + 1, true, false]);
    }
  });

  it('is taken with the fuel tank that a sword has let fall where it struck, and refused with that sword on it or on one of the map as well', () => {
    const cell = cellOf(18, 26);
    const one = played(1, setupOf(['howitzer', 'shell'], ['howitzer', 'sword']), swordOnTank([cell]));
    range([], undefined, [TANK], [], Block.Wood, swordOnTank([cell]));
    const before = copyOf(one.duel);
    throwOnto(one.duel, 'computer', [{ x: 18.5, y: 5.6, z: 26.5 }]);
    expect([copyOf(one.duel).lost[CARRIER], one.duel.state.fuel, one.takes(), one.takes(() => {}, before)]).toEqual([2, [cell, TANK], true, true]);
    const { obstacles } = one.duel.state;
    for (const on of [cell, TANK]) { // of the stage, and of the map
      expect(one.takes((s) => void (s.state.obstacles = [...obstacles, { kind: 'sword' as const, cell: on }].sort((a, b) => a.cell - b.cell)), before), `${on}`).toBe(false);
    }
  });

  it('is refused with a point more once no slab hangs and nothing stands of it that a shot could strike', () => {
    // The hull that kept the wreck down is out of the way by then, so that the heaps could rise.
    const one = played(2, setupOf(), ship(), ({ state }) => (Object.assign(state.player, FAR), Object.assign(state.computer, { x: 17.2, z: 26.5 })));
    expect([one.now.lost[CARRIER], ROOF_CELLS.every((cell) => at(one.now, 'height', cell) === 3), one.takes(() => {}, one.now)]).toEqual([2, true, true]);
    range([], undefined, [TANK], [], Block.Wood, ship());
    throwOnto(one.duel, 'player', [{ x: 23, y: 3.6, z: 32.5 }]); // a shell beside it, which could have been one onto it
    const more = (s: Snapshot) => {
      Object.assign(s, { lost: lossesOf(3), collapsed: [CARRIER] });
      for (const cells of HEAPS) put(s, 'height', cells, HEAP_TOP);
    };
    expect([one.takes(() => {}, one.now), one.takes(more, one.now)]).toEqual([true, false]);
    expect(one.takes(more, one.before)).toBe(true); // who did not see that it has not risen leaves it to the reckoning
  });

  it('is refused with who is on a heap by way of something that has yet to rise, or was gone before that', () => {
    const inside = (s: Snapshot) => void Object.assign(s.state.computer, { x: 19.5, z: 26.5, y: HIGH_HEAP });
    /** Something higher beside the first heap, of a table of its own: a slab far off lets it stand, and then clears it away. */
    const step = (b: Builder) => {
      highHeaps(b);
      const one = b.dormant(16, 17, 25, 27, { kind: Block.Wood, height: 9 });
      b.drop([{ stands: [one] }, { clears: [one] }, { falls: [b.slab(44, 47, 30, 33, { kind: Block.Metal, bottom: 7, top: 11 })] }]);
    };
    const other = { x: 45.5, y: 11.6, z: 31.5 };
    /** The throws one after the other, 0 onto the ship and 1 onto the other one, with the copy that is known from after so many of them. */
    const after = (throws: readonly number[], known: number) => {
      const one = played(0, setupOf(), step);
      range([], undefined, [TANK], [], Block.Wood, step);
      const copies = [copyOf(one.duel)];
      let ships = 0;
      for (const [i, on] of throws.entries()) {
        throwOnto(one.duel, i % 2 ? 'computer' : 'player', [on ? other : ships++ < 2 ? TOP : LOW]);
        copies.push(copyOf(one.duel));
      }
      expect([one.takes(), one.takes(() => {}, copies[known])], `${throws}`).toEqual([true, true]);
      return one.takes(inside, copies[known]);
    };
    expect(after([0, 0, 0], 2)).toBe(false); // it has not risen yet
    expect(after([1, 0, 0, 0], 3)).toBe(true); // it was there first, and is
    expect(after([0, 0, 0, 1], 3)).toBe(true); // it came later
    expect(after([1, 1, 0, 0, 0], 4)).toBe(false); // it was gone by then
    expect(after([1, 0, 0, 0, 1], 3)).toBe(true); // and here only after that
  });

  it('is refused with a shooter that has lost less than what it has let fall on itself does', () => {
    const under = (throws: number, place: { x: number; z: number }) => {
      const one = played(throws - 1);
      range([], undefined, [TANK], [], Block.Wood, ship());
      const side = throws % 2 ? 'player' : 'computer';
      stepWhile(() => one.duel.state.turn !== side || one.duel.state.phase !== 'move', () => void one.duel.step(1 / 60, { player: IDLE, computer: IDLE }));
      Object.assign(one.duel.state[side], place);
      one.duel.endMove(side);
      const before = copyOf(one.duel);
      throwOnto(one.duel, side, [throws === 1 ? { ...TOP, x: 27 } : TOP]);
      const s = copyOf(one.duel);
      return { v: s.state[side], takes: (hp: number) => one.takes((copy) => void (copy.state[side].hp = hp), before) };
    };
    const { v, takes } = under(1, UNDER_CARGO[0]);
    const { hp, maxHp } = v;
    expect([maxHp - hp, takes(hp)]).toEqual([1000, true]);
    expect([takes(maxHp), takes(maxHp - 999), takes(hp + 1)]).toEqual([false, false, false]);
    const dead = under(2, UNDER);
    expect([dead.v.hp, dead.takes(0), dead.takes(1), dead.takes(maxHp)]).toEqual([0, true, false, false]);
  });

  it('and so under the higher one of two that fall together', () => {
    const more = (b: Builder) => {
      b.land(25, 27, 24, 28, 7, Block.Wood);
      b.drop([{ harm: 900, falls: [[18, 21, 6], [25, 27, 11]].map(([x0, x1, bottom]) => b.slab(x0, x1, 24, 28, { kind: Block.Metal, bottom })) }]);
    };
    const one = played(0, setupOf(), more);
    range([], undefined, [TANK], [], Block.Wood, more);
    const { state } = one.duel;
    Object.assign(state.player, { x: 26.5, z: 26.5, y: 7 });
    one.duel.endMove('player');
    const before = copyOf(one.duel);
    throwOnto(one.duel, 'player', [{ x: 19, y: 7.6, z: 26.5 }]);
    const { hp, maxHp } = state.player;
    const takes = (left: number) => one.takes((s) => void (s.state.player.hp = left), before);
    expect([maxHp - hp, takes(hp), takes(maxHp)]).toEqual([900, true, false]);
  });

  it('holds for what any shot brings down: a lance takes one point off a sign, and none off the ship', () => {
    const setup = setupOf(['howitzer', 'lance']);
    const one = played(1, setup, sign());
    expect([one.now.lost, one.takes(), one.takes(() => {}, one.before)]).toEqual([[0, 1, 0], true, true]);
    expect(SIGN_CELLS.every((cell) => at(one.now, 'height', cell) === 5)).toBe(true);
    const none = played(1, setup);
    expect([none.now.lost, none.takes()]).toEqual([lossesOf(0), true]);
    expect(both(none, (s) => void (s.lost[CARRIER] = 1))).toEqual([false, false]);
    const beam = played(0, setupOf(['howitzer', 'beam']), sign());
    expect(both(beam, (s) => void (s.lost[CARRIER] = 1))).toEqual([false, false]);
  });
});

describe('matches with the ship', () => {
  const STARTS: Starts = { first: { x: 8.5, z: 26.5 }, second: { x: 36.5, z: 27.5 } };
  const VEHICLES: VehicleId[] = ['mangonel', 'howitzer', 'runner', 'trebuchet', 'abrams'];
  const SHELLS = ['shell', 'boulder', 'bomb1910', 'molotov', 'sword', 'lance', 'mjolnir', 'rooster', 'beam'] as const;

  /** Two humans who drive about under it and shoot at each other and at it; `each` is told after every tick. */
  function fight(match: MatchSetup, each: (duel: Duel, tick: number, inputs: Record<Side, Map<number, TickInput>>) => void): SimEvent[] {
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    const dice = mulberry32(match.seed + 77);
    const events: SimEvent[] = [];
    const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
    const towards = ({ x, z }: { x: number; z: number }): DriveInput => ({ x: Math.sign(UNDER.x - x) + dice() - 0.5, z: Math.sign(UNDER.z - z) * 0.3 + dice() - 0.5 });
    let ways = { player: towards(state.player), computer: towards(state.computer) };
    for (let tick = 0; state.phase !== 'over' && state.turnNumber < 14;) {
      if (tick > 20_000) throw new Error('no end');
      if (tick % 25 === 0) ways = { player: towards(state.player), computer: towards(state.computer) };
      events.push(...duel.step(1 / 60, ways));
      for (const side of ['player', 'computer'] as const) inputs[side].set(tick, { drive: [ways[side].x, ways[side].z] });
      if (state.phase === 'move' && dice() < 0.02) {
        const { turn } = state;
        const [me, foe] = [state[turn], state[turn === 'player' ? 'computer' : 'player']];
        const shell = SHELLS[Math.floor(dice() * SHELLS.length)];
        const top = state.terrain.roof!.slabs.length ? SHIP.top : WRECK_TOP;
        const goal = dice() < 0.6 ? { x: 20 + dice() * 6, y: top, z: 25 + dice() * 3 } : foe;
        const pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, solvePitch(me, goal, dice() < 0.5)));
        const aim = boundAim(Math.atan2(goal.x - me.x, goal.z - me.z), pitch);
        duel.changeShell(turn, shell);
        duel.endMove(turn);
        duel.setAim(turn, ...aim);
        const isFired = duel.fire(turn);
        if (!isFired) duel.passTurn(turn); // the beam cools down, and it has no other shell left
        inputs[turn].get(tick)!.acts = [{ shell }, 'endMove', { aim }, isFired ? 'fire' : 'pass'];
      }
      each(duel, ++tick, inputs);
    }
    return events;
  }

  function matchOf(seed: number): MatchSetup {
    const dice = mulberry32(seed);
    const pick = () => VEHICLES[Math.floor(dice() * VEHICLES.length)];
    const more: (b: Builder) => void = seed % 4 === 3 ? sign(seed % 8 === 3 ? 'kill' : 700) : ship({}, { points: 1 + Number(seed % 4 === 2) });
    range(seed % 3 ? [] : [guns([cellOf(20, 26), cellOf(24, 25), cellOf(26, 30)])], STARTS, [TANK, cellOf(30, 23)], [], Block.Grass, (b) => {
      more(b);
      b.scenery.push({ kind: 'bush', cell: cellOf(25, 26) });
      if (seed % 5 === 0) b.scenery.push({ kind: 'bush', cell: DROPPED[0] }); // on which no tank then comes down
    });
    return setupOf([pick(), 'shell'], [pick(), 'shell'], seed);
  }

  it('are taken at every step, and none that was tampered with; a second device comes to the same', () => {
    const seen = { stage1: 0, stage2: 0, stage3: 0, fell: 0, crushed: 0, transform: 0, fuelDropped: 0, any: 0 };
    const tampered: Record<string, { all: number; undone: number }> = {};
    for (let seed = 1; seed <= 24; seed++) {
      const match = matchOf(seed);
      const world = mapOf(match);
      const luck = mulberry32(seed + 900);
      const known: { tick: number; match: Snapshot }[] = [{ tick: 0, match: copyOf(createDuel(duelOf(match))) }];
      let other: Duel | null = null;
      let told = 0;
      const events = fight(match, (duel, tick, inputs) => {
        if (other) {
          repeatTick(other, inputs, tick - 1);
          if (other.hash() !== duel.hash()) throw new Error(`gone another way, seed ${seed}, tick ${tick}`);
        }
        const { lost } = duel.save();
        const isNew = lost[CARRIER] !== told;
        told = lost[CARRIER];
        if (!isNew && tick % 7 && tick % 60) return;
        const s = copyOf(duel);
        if (tick % 60 === 0) known.unshift({ tick, match: s });
        const then = known[tick % Math.min(5, known.length)];
        const why = [isRead(s), isCopyOf(s, match, RANGE, world), isCopyOf(s, match, RANGE, world, then.match)];
        if (why.includes(false)) throw new Error(`refused ${why}, seed ${seed}, tick ${tick}, from ${then.tick}: ${JSON.stringify({ ...s, terrain: null })}`);
        if (isNew) (other = createDuel(duelOf(match))).load(structuredClone(s)); // from each stage on a copy goes along
        if (!isNew && luck() > 0.012) return;
        const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
        Object.assign(guest, { tick, agreed: then, inputs, repairDue: true });
        const takes = (t: Snapshot) => isRead(t) && guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(t) });
        const honest = JSON.stringify(s);
        for (const [kind, tamper] of Object.entries(DROP_TAMPERS)) {
          const t = JSON.parse(honest) as Snapshot;
          tamper(t, world, luck);
          if (JSON.stringify(t) === honest) continue;
          const tally = (tampered[kind] ??= { all: 0, undone: 0 });
          tally.all++;
          if (isRead(t) && isCopyOf(t, match, RANGE, world, s)) tally.undone++;
          if (takes(t)) throw new Error(`taken with ${kind}, seed ${seed}, tick ${tick}`);
        }
        if (!takes(JSON.parse(honest) as Snapshot)) throw new Error(`an honest repair refused, seed ${seed}, tick ${tick}`);
      });
      for (const { stage, stages } of ofType(events, 'dropStage')) {
        seen[`stage${stage as 1 | 2 | 3}`]++;
        if (stages === 1) seen.any++;
      }
      seen.fell += ofType(events, 'damage').filter(({ cause }) => cause === 'fell').length;
      seen.crushed += ofType(events, 'damage').filter(({ cause }) => cause === 'crushed').length;
      seen.transform += ofType(events, 'transform').length;
      seen.fuelDropped += ofType(events, 'fuelDropped').length;
      vi.restoreAllMocks();
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3)).toEqual([]);
    expect(Object.keys(DROP_TAMPERS).filter((kind) => !(tampered[kind]?.all > 3))).toEqual([]);
    for (const kind of [
      'a stage that has come on nothing', 'a stage that is taken back', 'one that is down, or up again, by the list alone', 'a stack where none stands', 'a cell of a stack that is higher',
      'a cell of a stack that is lower', 'a cell of a stack of another kind', 'a stack that was hit before it stood', 'a tank of a stage more', 'a tank that no stage lets fall there',
      'half a dormant standing', 'one dormant of a stage standing, another flat', 'a replaced dormant still standing',
    ]) {
      expect([kind, tampered[kind].undone]).toEqual([kind, 0]); // told by the copy itself, with nothing reckoned again
    }
  }, 120_000);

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

  /**
   * The host brings on the stage after so many, with the guest under it or inside of what stands there; the guest's match is made to
   * differ `late` ticks after it, or before it, or not at all.
   */
  function broken(stages: number, vehicle: VehicleId, shell: ShellId, late: number | null, wait = 0) {
    range([], undefined, [TANK], [], Block.Wood, ship());
    const setup = setupOf(['howitzer', shell], [vehicle, 'shell']);
    const ready = createDuel(duelOf(setup));
    Object.assign(ready.state.player, { x: 45.5, z: 26.5 });
    Object.assign(ready.state.computer, { x: 8.5, z: 36.5 });
    for (let i = 0; i < stages; i++) {
      ready.state.playerShell = 'shell';
      throwOnto(ready, i % 2 ? 'computer' : 'player', [i < 2 ? TOP : LOW]);
    }
    if (stages % 2) throwOnto(ready, 'computer', []);
    stepWhile(() => ready.state.turn !== 'player' || ready.state.phase !== 'move', () => void ready.step(1 / 60, { player: IDLE, computer: IDLE }));
    ready.state.playerShell = shell;
    Object.assign(ready.state.computer, stages === 0 ? UNDER_CARGO[1] : stages === 1 ? UNDER : { x: 15.5, z: 26.5 });
    const start = copyOf(ready);
    const { host, guest, both, told } = pairOf(setup);
    for (const { rules } of [host, guest]) rules.load(structuredClone(start));
    both(90 + wait);
    const { state } = host.rules;
    host.endMove();
    const goal = { x: 24.5, y: stages < 2 ? SHIP.top : WRECK_TOP, z: 26.5 };
    const under = exactAim(state.player, state.computer, 'bomb1910', state.terrain, state.obstacles); // so that the bomb rolls in under it
    if (shell === 'bomb1910') host.setAim(under.yaw, under.pitch);
    else host.setAim(-Math.PI / 2, solvePitch(state.player, goal, false));
    host.fire();
    for (let i = 0; host.rules.save().lost[CARRIER] === stages; i++) {
      if (i > 900) throw new Error('it hangs');
      if (late !== null && late < 0 && state.projectiles.length > 0) (guest.rules.state.player.hp -= 1), late = null;
      both();
    }
    const fell = host.ticks;
    if (late !== null) both(late), (guest.rules.state.player.hp -= 1);
    both(200);
    vi.restoreAllMocks();
    return { host, guest, fell, told: told.map((of) => of()) };
  }

  it.each<[number, VehicleId, ShellId, number[]]>([
    [0, 'howitzer', 'shell', [1]], [0, 'runner', 'shell', [1]], [1, 'howitzer', 'shell', [2]], [1, 'runner', 'shell', [2]], [2, 'howitzer', 'shell', [3]],
    [0, 'howitzer', 'bomb1910', [1, 2, 3]], [0, 'runner', 'bomb1910', [1, 2, 3]], [1, 'runner', 'bomb1910', [2, 3]],
  ])('come to the same on both devices after %i stages, %s under it, by a %s, with a repair in the step of the fall, one after it, and none', (stages, vehicle, shell, wanted) => {
    const plain = broken(stages, vehicle, shell, null);
    expect([plain.guest.repairs, plain.guest.rules.hash()]).toEqual([0, plain.host.rules.hash()]);
    const isOver = plain.host.rules.state.phase === 'over';
    // Matches are compared every 60 ticks: so long a wait puts the fall on such a tick.
    const same = broken(stages, vehicle, shell, -1, 60 - (plain.fell % 60));
    expect(same.fell % 60).toBe(0);
    for (const { host, guest, told } of [plain, same, ...(isOver ? [] : [broken(stages, vehicle, shell, 3)])]) {
      if (guest !== plain.guest) expect(guest.repairs).toBe(1);
      expect(guest.rules.hash()).toBe(host.rules.hash());
      const [here, there] = [host, guest].map(({ rules: { state } }) => state.terrain);
      expect(there.roof).toEqual(here.roof);
      expect(there.height).toEqual(here.height);
      expect(there.roof!.drops![0].stage).toBe(wanted.at(-1));
      expect(told.map((events) => ofType(events, 'dropStage').map(({ stage }) => stage))).toEqual([wanted, wanted]);
      const cues = told.map((events) => events.map(({ type }) => type).filter((type) => [
        'terrainChanged', 'dropStage', 'slabFell', 'fuelDropped', 'fuelBroken', 'damage', 'transform', 'over',
      ].includes(type)));
      expect(cues[1]).toEqual(cues[0]);
    }
    if (isOver) expect(plain.host.rules.state.winner).toBe('player');
  });

  it('is on every device of the same height, on every cell, and has not risen where the bike that is left was under it', () => {
    const { host, guest } = broken(1, 'runner', 'shell', null);
    const { computer, terrain } = guest.rules.state;
    expect(computer.id).toBe('runnerBike');
    expect(terrain.height[Math.floor(computer.z) * MAP_W + Math.floor(computer.x)]).toBe(3);
    expect(terrain.height).toEqual(host.rules.state.terrain.height);
    expect(ROOF_CELLS.every((cell) => terrain.height[cell] === 3 && terrain.kind[cell] === Block.Rubble)).toBe(true);
  });
});
