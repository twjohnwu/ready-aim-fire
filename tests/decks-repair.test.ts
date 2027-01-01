// Two devices over the decks of one match: the level of a vehicle in a copy, what of it is refused, and a repair as a deck falls.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, PITCH_MAX, PITCH_MIN, type DriveInput, type ShellId, type Side, type SimEvent, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage, type TickInput } from '../src/net/protocol';
import { createDuel, type Duel, type Snapshot, VEHICLES as VEHICLE_DATA } from '../src/sim';
import { solvePitch } from '../src/sim/ballistics';
import type { Builder } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { drive, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, listen, ofType, repeatTick, stepWhile, throwAt, throwOnto } from './helpers';
import { cellOf, DECK, guns, HILL_STARTS, hills, ON_DECK, ON_PIECE, ON_RIVER, PIECES, RANGE, range, river, SHORT, shortDeck, traffic } from './range';
import { copyOf, DECK_TAMPERS } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const setupOf = (player: [VehicleId, ShellId] = ['howitzer', 'shell'], computer: [VehicleId, ShellId] = ['howitzer', 'shell'], seed = 1): MatchSetup => ({
  seed, map: RANGE, host: 'player', delay: 6,
  player: { vehicle: player[0], shell: player[1] }, computer: { vehicle: computer[0], shell: computer[1] },
});
const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
const TOP = { ...ON_DECK[0], y: DECK.top + 0.6 };
/** On the first deck, and on the ground under it. */
const [HELD, LOW] = [cellOf(21, 25), cellOf(23, 27)];
const laid = (style = {}) => hills(style, (b: Builder, one: number, two: number) => {
  traffic(b, one, two);
  b.scenery.push({ kind: 'fence', cell: cellOf(20, 28) }, { kind: 'fence', cell: cellOf(24, 24) });
  b.hold(one, [HELD, cellOf(20, 28)]);
});
const FIRST = 1; // the house is before it
const place = (duel: Duel, side: Side, isUp: boolean, i: 0 | 1 = 0) => {
  const v = duel.state[side];
  delete v.deck;
  Object.assign(v, ON_DECK[i], isUp ? { deck: FIRST + i, y: DECK.top } : { y: 3 });
  refreshVehicle(v, duel.state.terrain);
};

/** The same road in three pieces, of which the one in the middle, with a car on it, hangs by the two others. `points`: what those have, where the middle has more. */
const inThree = (points?: number) => hills({}, (b: Builder) => {
  b.slabs.splice(0);
  const [first, middle] = PIECES.map(([x0, x1], i) => b.slab(x0, x1, DECK.z0, DECK.z1, { kind: Block.Road, deck: true, ...(points && { points: i === 1 ? 9 : points }) }));
  b.on(middle, 24, 25, 24, 24, { kind: Block.Metal, height: 10 });
  b.hold(first, [HELD]);
});

describe('a copy of a match with decks', () => {
  function played(throws: number, set: (duel: Duel) => void = () => {}, computer: VehicleId = 'howitzer') {
    range([], HILL_STARTS, [HELD, LOW], [], Block.Wood, laid());
    const setup = setupOf(undefined, [computer, 'shell']);
    const duel = createDuel(duelOf(setup));
    set(duel);
    let before = copyOf(duel);
    for (let i = 0; i < throws; i++) {
      throwAt(duel, i % 2 ? 'computer' : 'player', [{ ...TOP, x: 21.4, z: 24.5 }]);
      before = copyOf(duel);
      stepWhile(() => duel.state.projectiles.length > 0, () => void duel.step(1 / 60, { player: IDLE, computer: IDLE }));
    }
    const world = mapOf(setup);
    const takes = (change: (s: Snapshot) => void = () => {}, then?: Snapshot) => {
      const s = copyOf(duel);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, world, then);
    };
    return { takes, duel, before };
  }
  const FAR = (duel: Duel) => {
    Object.assign(duel.state.player, { x: 24.5, z: 35.5, y: 3 });
    refreshVehicle(duel.state.player, duel.state.terrain);
  };

  it('is taken with who is on one and with who is under it, before and after it falls', () => {
    for (const isUp of [true, false]) {
      for (const throws of [0, 1, 2, 3]) {
        const { takes, before, duel } = played(throws, (of) => (FAR(of), place(of, 'computer', isUp)));
        expect([isUp, throws, takes(), takes(undefined, before)]).toEqual([isUp, throws, true, true]);
        if (throws === 3) expect(duel.save().collapsed).toEqual([FIRST]);
        vi.restoreAllMocks();
      }
    }
    const { takes, duel } = played(3, (of) => (FAR(of), place(of, 'computer', false)), 'runner');
    expect([duel.state.computer.id, takes()]).toEqual(['runnerBike', true]);
  });

  it('is refused with a level that is not possible there', () => {
    const { takes } = played(1, (of) => (FAR(of), place(of, 'computer', true)));
    const set = (more: object) => (s: Snapshot) => void Object.assign(s.state.computer, more);
    expect(takes()).toBe(true);
    for (const more of [{ y: 3 }, { y: 7 }, { deck: 2 }, { deck: 0 }, { deck: 99 }, { deck: -1 }, { deck: 1.5 }, { x: 25.5 }, { x: 18.5 }, { z: 22.4 }]) expect([more, takes(set(more))]).toEqual([more, false]);
    expect(takes((s) => void delete s.state.computer.deck)).toBe(false); // at the height of the deck without being on it
    expect(takes((s) => void Object.assign(s.state.player, { deck: 1 }))).toBe(false);
    // In the truck on the second one.
    expect(takes(set({ deck: 2, x: 27, z: 28.2 }))).toBe(false);
    expect(takes(set({ deck: 2, x: 27, z: 26.5 }))).toBe(true);
  });

  it('is refused with a level on a map without decks', () => {
    range([]);
    const setup = setupOf();
    const s = copyOf(createDuel(duelOf(setup)));
    expect(isRead(s) && isCopyOf(s, setup, RANGE)).toBe(true);
    s.state.player.deck = 0;
    expect(isRead(s) && isCopyOf(s, setup, RANGE)).toBe(false);
  });

  it('is refused with who is still on one that has fallen, or has come down unhurt, or for less', () => {
    const { takes, before, duel } = played(3, (of) => place(of, 'player', true));
    const { player } = duel.state;
    expect([player.y, player.deck, takes(undefined, before)]).toEqual([3, undefined, true]);
    expect(takes((s) => void Object.assign(s.state.player, { deck: 1, y: 8 }), before)).toBe(false);
    for (const lost of [0, 1, 1999]) expect([lost, takes((s) => void (s.state.player.hp = before.state.player.hp - lost), before)]).toEqual([lost, false]);
  });

  it('is refused with a rider that could not drive who has come down unhurt, though it was not its turn', () => {
    const { takes, before, duel } = played(3, (of) => (FAR(of), place(of, 'computer', true), void (of.state.computer.energy = 0)));
    const { computer } = duel.state;
    expect([before.state.turn, before.state.computer.energy, computer.y, takes(undefined, before)]).toEqual(['player', 0, 3, true]);
    for (const lost of [0, 1, 1999]) expect([lost, takes((s) => void (s.state.computer.hp = before.state.computer.hp - lost), before)]).toEqual([lost, false]);
  });

  it('is refused with one that has come down unhurt, or for less, as a bridge fell that it was not on', () => {
    range([], HILL_STARTS, [HELD, LOW], [], Block.Wood, (b) => (laid()(b), river(b)));
    const setup = setupOf(['mangonel', 'bomb1910']);
    const duel = createDuel(duelOf(setup));
    FAR(duel);
    place(duel, 'computer', true);
    duel.state.computer.energy = 0;
    const more = structuredClone(duel.save());
    more.lost[FIRST] = more.lostBefore[FIRST] = 2;
    duel.load(more);
    throwAt(duel, 'player', [{ x: 19.4, z: 24.5, y: TOP.y }, { ...ON_RIVER, y: 3.6 }]);
    const before = copyOf(duel);
    stepWhile(() => duel.state.projectiles.length > 0, () => void duel.step(1 / 60, { player: IDLE, computer: IDLE }));
    const takes = (hp?: number) => {
      const s = copyOf(duel);
      if (hp !== undefined) s.state.computer.hp = hp;
      return isRead(s) && isCopyOf(s, setup, RANGE, mapOf(setup), before);
    };
    const { computer, spans } = duel.state;
    expect([spans![0].lost, computer.y, takes()]).toEqual([2, 3, true]);
    for (const lost of [0, 1, 1999]) expect([lost, takes(before.state.computer.hp - lost)]).toEqual([lost, false]);
  });

  it('is taken with who was lost with its deck, as there was no room for it on the ground', () => {
    for (const vehicle of ['howitzer', 'runner'] as const) {
      const { takes, before } = played(3, (of) => (FAR(of), place(of, 'computer', true)), vehicle);
      const lost = (s: Snapshot) => {
        Object.assign(s.state.computer, { ...ON_DECK[0], y: 3, hp: 0 });
        Object.assign(s.state, { phase: 'over', winner: 'player' });
        expect(s.shots.fires).toEqual({ computer: 'player' });
        delete s.shots.fires; // a wreck has none
      };
      expect(takes(lost, before), vehicle).toBe(true);
      vi.restoreAllMocks();
    }
  });

  it('is taken with a piece down that no way led off any more, and refused with that still there', () => {
    range([], HILL_STARTS, [HELD], [], Block.Wood, inThree());
    const setup = setupOf();
    const duel = createDuel(duelOf(setup));
    const world = mapOf(setup);
    FAR(duel);
    Object.assign(duel.state.computer, { x: 40.5, z: 26.5 });
    for (let i = 0; i < 6; i++) throwOnto(duel, i % 2 ? 'computer' : 'player', [{ x: i < 3 ? 20.4 : 29.6, z: 26.5, y: TOP.y }]);
    const takes = (change: (s: Snapshot) => void = () => {}) => {
      const s = copyOf(duel);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, world);
    };
    const { lost, collapsed } = duel.save();
    expect([collapsed, lost.slice(FIRST), takes()]).toEqual([[1, 2, 3, 4], [3, 0, 3, 0], true]);
    expect(takes((s) => DECK_TAMPERS['an unsupported piece still standing'](s, world, () => 0))).toBe(false);
    expect(takes((s) => void Object.assign(s.state.computer, { ...ON_PIECE[1], y: DECK.top, deck: 2 }))).toBe(false);
  });

  it('is taken with what has points of its own hit more often than others can be, and refused with more than those', () => {
    const [HOUSE8, TRUCK5] = [0, 3]; // before the house of the range, and after that and the deck
    range([], HILL_STARTS, [], [], Block.Wood, (b) => (b.fill(48, 50, 4, 6, 8, Block.Brick, { points: 8 }), shortDeck()(b), b.slabs.forEach((slab) => void (slab.points = 9)), b.on(0, 23, 24, 24, 24, { kind: Block.Metal, height: 10, points: 5 })));
    const setup = setupOf();
    const duel = createDuel(duelOf(setup));
    const world = mapOf(setup);
    const takes = (change: (s: Snapshot) => void = () => {}) => {
      const s = copyOf(duel);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, world);
    };
    for (let i = 0; i < 10; i++) throwOnto(duel, i % 2 ? 'computer' : 'player', [i < 6 ? { x: 47.4, z: 5.5, y: 3.6 } : { x: 24, z: 24.5, y: 10.6 }]);
    const { lost, collapsed } = duel.save();
    expect([lost[HOUSE8], lost[TRUCK5], collapsed.includes(HOUSE8), collapsed.includes(TRUCK5), takes()]).toEqual([6, 4, false, false, true]);
    expect([takes((s) => void (s.lost[HOUSE8] = 9)), takes((s) => void (s.lost[TRUCK5] = 6))]).toEqual([false, false]);
  });

  it('is refused with a shooter that has left its deck without a fall, or got onto it', () => {
    const { takes, before } = played(1, (of) => place(of, 'player', true));
    expect(takes(undefined, before)).toBe(true);
    expect(takes((s) => (delete s.state.player.deck, void (s.state.player.y = 3)), before)).toBe(false);
    vi.restoreAllMocks();
    const low = played(1, (of) => place(of, 'player', false));
    expect(low.takes((s) => void Object.assign(s.state.player, { deck: 1, y: 8 }), low.before)).toBe(false);
  });

  it('is refused with what stands on one that hangs gone with another, or with that gone as well', () => {
    const { takes, duel, before } = played(3, FAR);
    throwOnto(duel, 'computer', [{ x: 27, z: 25.5, y: TOP.y }]);
    expect(takes(undefined, before)).toBe(true);
    const gone = (...places: number[]) => (s: Snapshot) => void (s.collapsed = places);
    expect([takes(gone(1)), takes(gone(1, 3)), takes(gone(1, 3, 4)), takes(gone())]).toEqual([true, false, false, false]);
    expect(takes((s) => (s.lost[2] = s.lostBefore[2] = 3, gone(1, 2, 3, 4)(s), s.state.fuel = []))).toBe(false); // with no rubble there
  });

  it('is refused with a car or a truck left of a deck that has fallen, or hit since', () => {
    const { takes, duel } = played(0, FAR);
    const throwIt = (side: Side) => throwAt(duel, side, [{ ...TOP, x: 28.4, z: 26.5 }]);
    const land = () => stepWhile(() => duel.state.projectiles.length > 0, () => void duel.step(1 / 60, { player: IDLE, computer: IDLE }));
    for (const side of ['player', 'computer', 'player'] as const) (throwIt(side), land());
    const [deck, car, truck] = [FIRST + 1, FIRST + 2, FIRST + 3];
    const fell = copyOf(duel);
    expect([fell.collapsed, takes()]).toEqual([[deck, car, truck], true]);
    const gone = (...places: number[]) => (s: Snapshot) => void (s.collapsed = places);
    expect([takes(gone(deck)), takes(gone(deck, car)), takes(gone(deck, truck))]).toEqual([false, false, false]);
    throwAt(duel, 'computer', [{ x: 60, z: 20, y: 3.2 }]);
    land();
    throwAt(duel, 'player', [{ x: 60, z: 20, y: 3.2 }]);
    land();
    const hit = (s: Snapshot) => void (s.lost[car] = s.lostBefore[car] = fell.lost[car] + 1);
    expect([takes(undefined, fell), takes(hit, fell)]).toEqual([true, false]);
  });

  it('is refused with a hull over a rail of a short deck, but where it can be as it gets onto that', () => {
    range([], HILL_STARTS, [], [], Block.Wood, shortDeck());
    const setup = setupOf();
    const world = mapOf(setup);
    const duel = createDuel(duelOf(setup));
    const { computer: v, player, terrain } = duel.state;
    const takes = () => {
      const s = copyOf(duel);
      return isRead(s) && isCopyOf(s, setup, RANGE, world);
    };
    const at = (x: number, z: number) => (Object.assign(v, { x, z, y: DECK.top, deck: v.deck ?? FIRST }), takes());
    const { radius } = VEHICLE_DATA.howitzer;
    const middle = (SHORT.x0 + SHORT.x1 + 1) / 2;
    expect([at(middle, 26.5), at(middle, DECK.z0 + radius), at(middle, DECK.z1 + 1 - radius)]).toEqual([true, true, true]);
    for (let x = SHORT.x0 + 0.9; x < SHORT.x1 + 0.2; x += 0.2) expect([x, at(x, DECK.z0 + radius - 0.6), at(x, DECK.z1 + 1 - radius + 0.6)]).toEqual([x, false, false]);
    expect([at(SHORT.x0 + 0.05, DECK.z0 + 0.5), at(SHORT.x1 + 0.95, DECK.z1 + 0.5)]).toEqual([true, true]);
    // And taken with whoever drives onto it, from beside it too, by any way that the match lets it take.
    let [on, over] = [0, 0];
    const dice = mulberry32(5);
    for (const id of Object.keys(VEHICLE_DATA) as VehicleId[]) {
      if (id === 'runnerBike') continue; // no match begins with one, and it is no wider than what it comes from
      const own = createDuel(duelOf({ ...setup, computer: { vehicle: id, shell: 'shell' } })).state.computer;
      for (let run = 0; run < 12; run++) {
        const isWest = run % 2 === 0;
        Object.assign(v, own, { x: isWest ? SHORT.x0 - 1.5 : SHORT.x1 + 2.5, z: 22.5 + dice() * 8, y: 8 });
        delete v.deck;
        let way = { x: isWest ? 1 : -1, z: 0 };
        for (let tick = 0; tick < 90; tick++) {
          if (tick % 10 === 9) way = { x: (isWest ? 1 : -1) * (0.2 + dice()), z: dice() * 2 - 1 };
          drive(v, player, terrain, way.x, way.z, 1 / 60);
          if (v.deck === undefined) continue;
          on++;
          const isOver = v.z < DECK.z0 + VEHICLE_DATA[id].radius || v.z > DECK.z1 + 1 - VEHICLE_DATA[id].radius;
          if (isOver) over++;
          if (tick % 3 && !isOver) continue;
          const s = copyOf(duel);
          const match = { ...setup, computer: { vehicle: id, shell: 'shell' as const } };
          if (!isRead(s) || !isCopyOf(s, match, RANGE, world)) throw new Error(`refused: ${id} at ${v.x}, ${v.z}`);
        }
      }
    }
    expect([on > 1000, over > 200], `${on} ${over}`).toEqual([true, true]);
  }, 60_000);

  it('is taken with a crater, a fire or rubble under what a deck holds, and refused with that once it is down', () => {
    const { takes, duel } = played(0, FAR);
    expect([takes(), duel.state.fuel]).toEqual([true, [HELD, LOW]]);
    throwOnto(duel, 'player', [{ x: 21.5, z: 25.5, y: 3.6 }]);
    expect([duel.state.terrain.crater[HELD], duel.state.fuel, takes()]).toEqual([1, [HELD, LOW], true]);
    const down = played(3, FAR);
    expect([down.duel.state.fuel, down.takes()]).toEqual([[], true]);
    expect(down.takes((s) => void (s.state.fuel = [HELD]))).toBe(false);
  });
});

describe('matches with decks', () => {
  /** Two humans, each on its way over the decks or down to the road under them, who shoot at each other and at the decks. */
  function fight(match: MatchSetup, each: (duel: Duel, tick: number, inputs: Record<Side, Map<number, TickInput>>) => void): SimEvent[] {
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    const dice = mulberry32(match.seed + 77);
    const events: SimEvent[] = [];
    const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
    const goesUp = { player: dice() < 0.5, computer: dice() < 0.5 };
    const towards = (side: Side): DriveInput => {
      const { x, z, y } = state[side];
      const isIn = x > 21.5 && x < 28.5;
      const goal = goesUp[side] ? { x: 24.8, z: 26.5 } : y > 3 && z < 38 ? { x, z: 39 } : isIn ? { x: 25, z: 26.5 } : { x: 25, z: 37.5 };
      return { x: Math.sign(goal.x - x) + dice() * 0.6 - 0.3, z: Math.max(-1, Math.min(1, goal.z - z)) + dice() * 0.6 - 0.3 };
    };
    let ways = { player: towards('player'), computer: towards('computer') };
    for (let tick = 0; state.phase !== 'over' && state.turnNumber < 14;) {
      if (tick > 20_000) throw new Error('no end');
      if (tick % 15 === 0) ways = { player: towards('player'), computer: towards('computer') };
      events.push(...duel.step(1 / 60, ways));
      for (const side of ['player', 'computer'] as const) inputs[side].set(tick, { drive: [ways[side].x, ways[side].z] });
      if (state.phase === 'move' && dice() < 0.008) {
        const { turn } = state;
        const [me, foe] = [state[turn], state[turn === 'player' ? 'computer' : 'player']];
        const shell = (['shell', 'boulder', 'bomb1910', 'molotov', 'sword'] as const)[Math.floor(dice() * 5)];
        const goal = dice() < 0.7 ? { x: 20 + dice() * 9, y: DECK.top, z: 24 + dice() * 4 } : foe;
        const pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, solvePitch(me, goal, dice() < 0.5)));
        const aim = boundAim(Math.atan2(goal.x - me.x, goal.z - me.z), pitch);
        duel.changeShell(turn, shell);
        duel.endMove(turn);
        duel.setAim(turn, ...aim);
        duel.fire(turn);
        inputs[turn].get(tick)!.acts = [{ shell }, 'endMove', { aim }, 'fire'];
      }
      each(duel, ++tick, inputs);
    }
    return events;
  }
  const VEHICLES: VehicleId[] = ['mangonel', 'howitzer', 'runner', 'trebuchet', 'abrams'];
  function matchOf(seed: number): MatchSetup {
    const dice = mulberry32(seed);
    const pick = () => VEHICLES[Math.floor(dice() * VEHICLES.length)];
    range(seed % 3 ? [] : [guns([cellOf(20, 26), cellOf(27, 28), cellOf(26, 31)])], HILL_STARTS, [HELD, LOW], [], Block.Grass, (b) => ((seed % 4 === 3 ? inThree(1) : laid({ points: 1 + (seed % 3) }))(b), river(b)));
    return setupOf([pick(), 'shell'], [pick(), 'shell'], seed);
  }

  it('are taken at every step, and none that was tampered with; a second device comes to the same', () => {
    const seen = { up: 0, under: 0, fell: 0, dropped: 0, crushed: 0, rode: 0 };
    const tampered: Record<string, { all: number; undone: number }> = {};
    for (let seed = 1; seed <= 11; seed++) {
      const match = matchOf(seed);
      const world = mapOf(match);
      const luck = mulberry32(seed + 900);
      const known: { tick: number; match: Snapshot }[] = [{ tick: 0, match: copyOf(createDuel(duelOf(match))) }];
      let other: Duel | null = null;
      let told = '';
      const events = fight(match, (duel, tick, inputs) => {
        if (other) {
          repeatTick(other, inputs, tick - 1);
          if (other.hash() !== duel.hash()) throw new Error(`gone another way, seed ${seed}, tick ${tick}`);
        }
        const { player, computer } = duel.state;
        for (const v of [player, computer]) {
          if (v.deck !== undefined) seen.up++;
          else if (v.y === 3 && v.x > 20 && v.x < 30 && v.z > 24 && v.z < 29) seen.under++;
        }
        const is = JSON.stringify([duel.save().lost, player.deck, computer.deck]);
        const isNew = is !== told;
        told = is;
        if (!isNew && tick % 7 && tick % 60) return;
        const s = copyOf(duel);
        if (tick % 60 === 0) known.unshift({ tick, match: s });
        const then = known[tick % Math.min(5, known.length)];
        if (!isRead(s) || !isCopyOf(s, match, RANGE, world) || !isCopyOf(s, match, RANGE, world, then.match)) {
          throw new Error(`refused, seed ${seed}, tick ${tick}, from ${then.tick}: ${JSON.stringify({ ...s, terrain: null })}`);
        }
        if (!other && (player.deck ?? computer.deck) !== undefined) (other = createDuel(duelOf(match))).load(structuredClone(s)); // from here on a copy goes along
        if (!isNew && luck() > 0.03) return;
        const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
        Object.assign(guest, { tick, agreed: then, inputs, repairDue: true });
        // What a guest asks first, which would build the map again for each of them.
        const takes = (t: Snapshot) => isRead(t) && isCopyOf(t, match, RANGE, world, then.match) && guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(t) });
        const honest = JSON.stringify(s);
        for (const [kind, tamper] of Object.entries(DECK_TAMPERS)) {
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
      seen.fell += ofType(events, 'slabFell').filter(({ deckOf }) => deckOf !== undefined).length;
      seen.rode += ofType(events, 'slabFell').filter(({ rides }) => rides).length;
      seen.dropped += ofType(events, 'droppedOff').length;
      seen.crushed += ofType(events, 'damage').filter(({ cause }) => cause === 'crushed').length;
      vi.restoreAllMocks();
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3), JSON.stringify(seen)).toEqual([]);
    expect(Object.keys(DECK_TAMPERS).filter((kind) => !(tampered[kind]?.all > 3)), JSON.stringify(tampered)).toEqual([]);
    for (const [kind, { undone }] of Object.entries(tampered)) {
      if (!['a vehicle on the deck that it is under, or under the one that it is on', 'a deck with a point less'].includes(kind)) expect([kind, undone]).toEqual([kind, 0]); // told by the copy itself, with nothing reckoned again
    }
  }, 480_000);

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

  /** Who is where as the host brings the first deck down: on it, under it, or both, the guest on it. */
  type Case = 'on' | 'under' | 'both';
  function broken(who: Case, vehicle: VehicleId, late: number | null, wait = 0) {
    range([], HILL_STARTS, [HELD, LOW], [], Block.Wood, laid({ points: 1 }));
    const { host, guest, both, told } = pairOf(setupOf(['trebuchet', 'shell'], [vehicle, 'shell']));
    for (const duel of [host.rules, guest.rules]) {
      place(duel, 'computer', who !== 'under');
      if (who === 'both') place(duel, 'player', false);
      else Object.assign(duel.state.player, { x: 37.5, z: 26.5 });
    }
    const goesWrong = () => guest.rules.state[who === 'both' ? 'computer' : 'player']; // who is left of the two
    both(90 + wait);
    const { state } = host.rules;
    host.endMove();
    if (who === 'both') host.setAim(0, 1.2); // up against its underside
    else host.setAim(-Math.PI / 2, solvePitch(state.player, { x: 24.4, y: DECK.top, z: 26.5 }, false));
    host.fire();
    for (let i = 0; host.rules.save().lost[FIRST] === 0; i++) {
      if (i > 900) throw new Error('the deck hangs');
      if (late !== null && late < 0 && state.projectiles.length > 0) (goesWrong().hp -= 1), late = null;
      both();
    }
    const fell = host.ticks;
    if (late !== null) both(late), (goesWrong().hp -= 1);
    both(200);
    return { host, guest, fell, told: told.map((of) => of()) };
  }

  it.each<[Case, VehicleId]>([
    ['on', 'howitzer'], ['on', 'runner'], ['under', 'howitzer'], ['under', 'runner'], ['both', 'howitzer'],
  ])('come to the same on both devices with who is %s as it falls, %s, with a repair in the step of the fall, one after it, and none', (who, vehicle) => {
    const plain = broken(who, vehicle, null);
    expect([plain.guest.repairs, plain.guest.rules.hash()]).toEqual([0, plain.host.rules.hash()]);
    vi.restoreAllMocks();
    const same = broken(who, vehicle, -1, 60 - (plain.fell % 60)); // matches are compared every 60 ticks: this puts the fall on such a tick
    expect(same.fell % 60).toBe(0);
    vi.restoreAllMocks();
    const isOver = plain.host.rules.state.phase === 'over';
    for (const { host, guest, told } of [plain, same, ...(isOver ? [] : [broken(who, vehicle, 3)])]) {
      if (guest !== plain.guest) expect(guest.repairs).toBe(1);
      expect(guest.rules.hash()).toBe(host.rules.hash());
      const [here, there] = [host, guest].map(({ rules: { state } }) => state.terrain.roof!);
      expect(there).toEqual(here);
      const cues = told.map((events) => events.map(({ type }) => type).filter((type) => ['terrainChanged', 'slabFell', 'droppedOff', 'damage', 'transform', 'over'].includes(type)));
      expect(cues[1]).toEqual(cues[0]);
      expect(cues[1].filter((type) => type === 'droppedOff').length).toBe(who === 'under' ? 0 : 1);
      const { computer, player, winner } = guest.rules.state;
      expect(['deck' in computer, computer.y]).toEqual([false, 3]);
      if (who === 'both') expect([winner, player.hp]).toEqual(['computer', 0]);
      if (who === 'under') expect([winner, computer.id]).toEqual(vehicle === 'runner' ? [null, 'runnerBike'] : ['player', vehicle]);
      vi.restoreAllMocks();
    }
  });
});
