// Two devices over the roof of one match: what of it is in a copy, what in it is refused, and a repair as it falls.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, PITCH_MAX, PITCH_MIN, type DriveInput, type ShellId, type Side, type SimEvent, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage, type TickInput } from '../src/net/protocol';
import { createDuel, type Duel, type Snapshot } from '../src/sim';
import { solvePitch } from '../src/sim/ballistics';
import { BURNING_TURNS } from '../src/sim/burning';
import { mulberry32 } from '../src/sim/rng';
import type { Builder } from '../src/sim/maps/builder';
import type { Starts } from '../src/sim/terrain';
import { IDLE, listen, ofType, repeatTick, stepWhile, throwAt, throwOnto } from './helpers';
import { cellOf, guns, RANGE, range, ROOF, ROOF_CELLS, roof, UNDER } from './range';
import { at, copyOf, put, ROOF_TAMPERS } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const setupOf = (player: [VehicleId, ShellId] = ['howitzer', 'shell'], computer: [VehicleId, ShellId] = ['howitzer', 'shell'], seed = 1): MatchSetup => ({
  seed, map: RANGE, host: 'player', delay: 6,
  player: { vehicle: player[0], shell: player[1] }, computer: { vehicle: computer[0], shell: computer[1] },
});
const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
const TOP = { ...UNDER, y: ROOF.top + 0.6 };
const TANK = cellOf(20, 25);
const BUSH = cellOf(25, 27);
const laid = (style = {}) => (b: Builder) => {
  roof(style)(b);
  b.scenery.push({ kind: 'bush', cell: BUSH });
};

function stepUntilTurn(duel: Duel, turnNumber: number): void {
  stepWhile(() => duel.state.turnNumber < turnNumber, () => void duel.step(1 / 60, { player: IDLE, computer: IDLE }), 'no such turn');
}

describe('a copy of a match with a roof', () => {
  /** The match before the last throw and after it, each onto the roof. */
  function played(throws: number, style = {}, setup = setupOf(), set: (duel: Duel) => void = () => {}) {
    range([], undefined, [TANK], [], Block.Wood, laid(style));
    const duel = createDuel(duelOf(setup));
    set(duel);
    let before = copyOf(duel);
    for (let i = 0; i < throws; i++) {
      before = copyOf(duel);
      throwOnto(duel, i % 2 ? 'computer' : 'player', [TOP]);
    }
    const world = mapOf(setup);
    const takes = (change: (s: Snapshot) => void = () => {}, then?: Snapshot) => {
      const s = copyOf(duel);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, world, then);
    };
    return { takes, duel, before, now: copyOf(duel) };
  }
  const loss = (lost: number, lostBefore = lost) => (s: Snapshot) => {
    s.lost[1] = lost;
    s.lostBefore[1] = lostBefore;
  };
  const fall = (lost: number) => (s: Snapshot) => {
    s.lost[1] = lost;
    s.collapsed = [1];
    put(s, 'kind', ROOF_CELLS, Block.Rubble);
  };

  it('is taken as it is, whole, damaged and fallen, whatever is known, and has nothing of the roof but its points', () => {
    for (const throws of [0, 1, 2, 3]) {
      const { takes, before, now } = played(throws);
      expect([takes(), takes(() => {}, before), takes(() => {}, now)], `${throws}`).toEqual([true, true, true]);
      expect([now.lost, now.collapsed]).toEqual([[0, throws], throws === 3 ? [1] : []]);
      expect(Object.keys(now.terrain)).toEqual(['height', 'kind', 'crater']);
      vi.restoreAllMocks();
    }
  });

  it('is taken with as many points as the map gives it, and with no more', () => {
    for (const points of [1, 2, 6, 9]) {
      const { takes } = played(1, { points });
      expect(takes()).toBe(true);
      expect(takes(loss(points + 1)), `${points}`).toBe(false);
      vi.restoreAllMocks();
    }
  });

  it('is taken with who was crushed, and with a bike in place of a Kamikaze Tank', () => {
    const crushed = played(1, { points: 1 }, undefined, ({ state }) => Object.assign(state.computer, UNDER));
    expect([crushed.now.state.computer.hp, crushed.takes(), crushed.takes(() => {}, crushed.before)]).toEqual([0, true, true]);
    expect(crushed.takes((s) => (s.state.computer.hp = 1))).toBe(false); // the match is over by it
    vi.restoreAllMocks();
    const bike = played(1, { points: 1 }, setupOf(undefined, ['runner', 'shell']), ({ state }) => Object.assign(state.computer, UNDER));
    expect([bike.now.state.computer.id, bike.takes(), bike.takes(() => {}, bike.before)]).toEqual(['runnerBike', true, true]);
  });

  it('is refused when it has points again, or has lost what no throw took', () => {
    const { takes, now, before } = played(2);
    expect(now.lost).toEqual([0, 2]);
    expect(takes(loss(1), now)).toBe(false);
    expect(takes(loss(0), now)).toBe(false);
    expect(takes((s) => (s.lost[1] = 1))).toBe(true); // so it might be, for who knows nothing of the match
    expect(takes(fall(3))).toBe(false); // two at once, by a shell
    expect(takes((s) => (s.lostBefore[1] = 0), before)).toBe(false);
    for (const [lost, lostBefore] of [[-1, -1], [1.5, 1.5], [10, 10], [2, 3]]) expect(takes(loss(lost, lostBefore)), `${lost}`).toBe(false);
    expect(takes((s) => (s.lost.pop(), s.lostBefore.pop()))).toBe(false);
    expect(takes((s) => (s.lost.push(0), s.lostBefore.push(0)))).toBe(false);
  });

  it('is refused when it is down with points left, or up with none, or down in one place only', () => {
    const up = played(2);
    expect(up.takes((s) => void (s.collapsed = [1]))).toBe(false);
    expect(up.takes(fall(2))).toBe(false);
    expect(up.takes((s) => put(s, 'kind', [ROOF_CELLS[3]], Block.Rubble))).toBe(false); // rubble of nothing
    expect(up.takes((s) => put(s, 'height', [ROOF_CELLS[3]], 4))).toBe(false);
    vi.restoreAllMocks();
    const down = played(3);
    expect(down.takes((s) => void (s.collapsed = []))).toBe(false);
    expect(down.takes((s) => (s.lost[1] = 2, s.collapsed = []))).toBe(false); // it hangs again, over its own rubble
    expect(down.takes((s) => (put(s, 'height', [ROOF_CELLS[3]], 3), put(s, 'kind', [ROOF_CELLS[3]], Block.Wood)))).toBe(false);
    // Its rubble is flat, at the edge and inside of the footprint, whatever is known of the match.
    for (const cell of [ROOF_CELLS[3], ROOF_CELLS[13]]) {
      for (const height of [2, 3, 4, 5, 6]) {
        for (const then of [undefined, down.before, down.now]) {
          expect(down.takes((s) => put(s, 'height', [cell], height), then), `${cell} ${height}`).toBe(height === 3);
        }
      }
    }
  });

  it('is refused with a building among those that are down that the map does not have', () => {
    for (const throws of [0, 3]) {
      const { takes } = played(throws);
      for (const more of [2, 3, 700]) expect(takes((s) => void s.collapsed.push(more)), `${throws} ${more}`).toBe(false);
      vi.restoreAllMocks();
    }
  });

  /** A match in which the player aims, with its vehicle under the roof, and what it is once that has come down on it. */
  function buriedShooter(vehicle: VehicleId) {
    range([], undefined, [], [], Block.Wood, roof({ points: 1 }));
    const setup = setupOf([vehicle, 'shell']);
    const duel = createDuel(duelOf(setup));
    Object.assign(duel.state.player, UNDER);
    duel.endMove('player');
    const aimed = copyOf(duel);
    throwOnto(duel, 'player', [{ ...TOP, x: 19.5 }]);
    const now = copyOf(duel);
    const takes = (change: (s: Snapshot) => void = () => {}) => {
      const s = structuredClone(now);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, undefined, aimed);
    };
    return { now, aimed, takes };
  }

  it('is refused with a shooter that has outlived the roof which its own shot has dropped on it', () => {
    const dead = buriedShooter('howitzer');
    expect([dead.now.state.player.hp, dead.now.state.phase, dead.takes()]).toEqual([0, 'over', true]);
    expect(dead.takes(({ state }) => {
      Object.assign(state, { phase: 'flight', winner: null });
      state.player.hp = dead.aimed.state.player.hp;
    })).toBe(false);
    vi.restoreAllMocks();
    const split = buriedShooter('runner');
    expect([split.now.state.player.id, split.takes()]).toEqual(['runnerBike', true]);
    const raised = (cell: number) => split.takes((s) => put(s, 'height', [cell], 4));
    expect([raised(cellOf(23, 26)), raised(cellOf(22, 26)), raised(cellOf(20, 26))]).toEqual([false, false, false]); // neither under its hull nor beside it
    expect(split.takes(({ state }) => (state.player = structuredClone(split.aimed.state.player)))).toBe(false);
  });

  it('is refused with a crater, a sword, a fire or anything else that is new while the player only aims, and with a crater before its shot is down', () => {
    range([], undefined, [TANK], [], Block.Grass, laid());
    const setup = setupOf();
    const duel = createDuel(duelOf(setup));
    duel.endMove('player');
    const aimed = copyOf(duel);
    for (let i = 0; i < 30; i++) duel.step(1 / 60, { player: IDLE, computer: IDLE });
    duel.setAim('player', 1, 0.6);
    duel.changeShell('player', 'boulder');
    const takes = (change: (s: Snapshot) => void = () => {}) => {
      const s = copyOf(duel);
      change(s);
      return isRead(s) && isCopyOf(s, setup, RANGE, undefined, aimed);
    };
    const cell = cellOf(23, 26);
    const dig = (s: Snapshot) => (put(s, 'height', [cell], 2), put(s, 'kind', [cell], Block.Scorched), put(s, 'crater', [cell], 1));
    expect([takes(), takes((s) => (s.state.player.yaw = 2))]).toEqual([true, true]);
    expect(takes(dig)).toBe(false);
    expect(takes((s) => (s.state.obstacles = [{ kind: 'sword', cell }]))).toBe(false);
    expect(takes((s) => (s.state.fuel = [], s.state.burning = [{ cell, until: 3 }]))).toBe(false);
    expect(takes((s) => (s.state.fuel = []))).toBe(false);
    expect(takes((s) => (s.state.scenery = []))).toBe(false);
    expect(takes((s) => (s.state.computer.x += 1))).toBe(false);
    duel.fire('player');
    duel.step(1 / 60, { player: IDLE, computer: IDLE });
    expect([duel.state.projectiles.length, takes(), takes(dig)]).toEqual([1, true, false]); // still in the air
    Object.assign(duel.state.projectiles[0], { pos: { x: 23.5, y: 3.1, z: 26.5 }, vel: { x: 0, y: -15, z: 0 } });
    duel.step(1 / 60, { player: IDLE, computer: IDLE });
    expect([duel.state.projectiles.length, duel.state.terrain.crater[cell], takes()]).toEqual([0, 1, true]);
  });

  it('is refused with a sword or a fire of a throw of which nothing has come down yet, and taken with those of one that has', () => {
    for (const shell of ['sword', 'molotov'] as const) {
      range([], undefined, [], [], Block.Grass, roof());
      const setup = setupOf(['howitzer', shell]);
      const [duel, world] = [createDuel(duelOf(setup)), mapOf(setup)];
      duel.endMove('player');
      const aimed = copyOf(duel);
      throwAt(duel, 'player', [{ ...UNDER, y: 6.9 }]);
      const cell = cellOf(23, 26);
      const { turnNumber } = duel.state;
      const takes = (change: (s: Snapshot) => void = () => {}) => {
        const s = copyOf(duel);
        change(s);
        return isRead(s) && isCopyOf(s, setup, RANGE, world, aimed);
      };
      const forge = (s: Snapshot) => {
        if (shell === 'sword') s.state.obstacles = [{ kind: 'sword', cell }];
        else s.state.burning = [{ cell, until: turnNumber + BURNING_TURNS, by: 'player' }];
      };
      for (let i = 0; i < 300 && duel.state.projectiles.length > 0; i++) {
        duel.step(1 / 60, { player: IDLE, computer: IDLE });
        const { obstacles, burning, projectiles } = duel.state;
        expect(takes(), `${shell} ${i}`).toBe(true);
        if (projectiles.length === 0) break;
        if (obstacles.length + burning.length === 0) expect(takes(forge), `${shell} ${i}`).toBe(false);
      }
      expect(duel.state.obstacles.length + duel.state.burning.length).toBeGreaterThan(0);
      vi.restoreAllMocks();
    }
  });

  it('is refused with a sword under a roof that is too low for one', () => {
    for (const [bottom, isTaken] of [[4, false], [5, true]] as const) {
      const { takes } = played(1, { points: 9, bottom, top: 8 }, setupOf(['howitzer', 'sword']));
      expect([takes(), takes((s) => (s.state.obstacles = [...s.state.obstacles, { kind: 'sword', cell: cellOf(23, 26) }]))], `${bottom}`).toEqual([true, isTaken]);
      vi.restoreAllMocks();
    }
  });

  it('is refused with a point that a salvo took off a roof far below the one that it landed on, and taken with one off a roof beside where it came through', () => {
    const NEAR = [cellOf(28, 25), cellOf(28, 27)];
    const landed = (points: number, seed: number, bottom = 4) => {
      range([guns(NEAR)], undefined, [], [], Block.Wood, (b) => {
        roof({ bottom, top: bottom + 1 })(b);
        b.slab(28, 32, ROOF.z0, ROOF.z1, { kind: Block.Metal, bottom: 14, top: 15, points });
      });
      const setup = setupOf(undefined, undefined, seed);
      const duel = createDuel(duelOf(setup));
      for (const side of ['player', 'computer'] as const) throwOnto(duel, side, []);
      const before = copyOf(duel); // both throws are down, so what is lost from here on is by the salvo
      stepUntilTurn(duel, 3);
      const [now, world] = [copyOf(duel), mapOf(setup)];
      const takes = (change: (s: Snapshot) => void = () => {}) => {
        const s = structuredClone(now);
        change(s);
        return isRead(s) && isCopyOf(s, setup, RANGE, world, before);
      };
      vi.restoreAllMocks();
      return { now, takes };
    };
    const { now, takes } = landed(9, 1);
    expect([now.lost, now.lostBefore, takes()]).toEqual([[0, 0, 1], [0, 0, 1], true]);
    expect(takes((s) => (s.lost[1] = s.lostBefore[1] = 1))).toBe(false);
    let reached = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const through = landed(1, seed);
      expect(through.takes(), `${seed} ${through.now.lost}`).toBe(true);
      reached += through.now.lost[1];
    }
    expect(reached).toBeGreaterThan(0);
    // One a block higher is out of reach of the ground, and the rubble that lay there, before a crater was dug in it, was no higher.
    for (let seed = 1; seed <= 20; seed++) {
      const beside = landed(1, seed, 5);
      expect([beside.now.lost, beside.takes(), beside.takes((s) => (s.lost[1] = s.lostBefore[1] = 1))], `${seed}`).toEqual([[0, 0, 1], true, false]);
    }
  });

  it('is taken with a tank under a roof beside which the big tree of the map has been felled, and refused with one in the open there', () => {
    const [tree, open, edge] = [cellOf(17, 26), cellOf(16, 25), cellOf(18, 26)];
    range([], undefined, [open, edge], [], Block.Wood, (b) => {
      roof({ bottom: 9, top: 10 })(b);
      b.fill(17, 17, 26, 26, 12, Block.Leaf);
      b.bigTree = tree;
    });
    const setup = setupOf();
    const duel = createDuel(duelOf(setup));
    const before = copyOf(duel);
    throwOnto(duel, 'player', [{ x: 16.5, y: 7, z: 26.5, vel: { x: 15, y: 0, z: 0 } }]);
    const now = copyOf(duel);
    expect(now.state.fuel).toEqual([edge]);
    const takes = (fuel: number[], then?: Snapshot) => {
      const s = structuredClone(now);
      s.state.fuel = fuel;
      return isRead(s) && isCopyOf(s, setup, RANGE, undefined, then);
    };
    for (const then of [undefined, before]) expect([takes([edge], then), takes([open, edge], then)]).toEqual([true, false]);
  });

  it('is refused with a tank or a bush where it fell, and with anything of the map\'s own in it', () => {
    const { takes, before } = played(3);
    expect(takes((s) => (s.state.fuel = [TANK]), before)).toBe(false);
    expect(takes((s) => (s.state.fuel = [TANK]))).toBe(false);
    expect(takes((s) => (s.state.scenery = [{ kind: 'bush', cell: BUSH }]))).toBe(false);
    const roofed = { bottom: [], top: [], slabs: [] };
    expect(takes((s) => Object.assign(s.terrain, { roof: roofed }))).toBe(false);
    expect(takes((s) => Object.assign(s.state, { roof: roofed }))).toBe(false);
    expect(takes((s) => Object.assign(s, { slabs: [] }))).toBe(false);
  });

  it('is refused with a sword that has outlived the fall of a roof by the throw of this turn, and taken with one thrown after a salvo dropped it', () => {
    range([], undefined, [], [], Block.Wood, roof({ points: 1 }));
    const setup = setupOf();
    const duel = createDuel(duelOf(setup));
    const cell = cellOf(23, 26);
    duel.state.obstacles = [{ kind: 'sword', cell }];
    duel.endMove('player');
    const aimed = copyOf(duel);
    throwOnto(duel, 'player', [{ ...TOP, x: 19.5 }]);
    const now = copyOf(duel);
    expect([now.lost, now.state.obstacles, isCopyOf(now, setup, RANGE, undefined, aimed)]).toEqual([[0, 1], [], true]);
    const kept = structuredClone(now);
    kept.state.obstacles = [{ kind: 'sword', cell }];
    expect(isRead(kept)).toBe(true);
    expect(isCopyOf(kept, setup, RANGE, undefined, aimed)).toBe(false);
    vi.restoreAllMocks();

    range([guns([cellOf(20, 26)])], undefined, [], [], Block.Wood, roof({ points: 1 }));
    const late = setupOf(['howitzer', 'sword']);
    const other = createDuel(duelOf(late));
    const first = copyOf(other);
    for (const side of ['player', 'computer'] as const) throwOnto(other, side, []);
    throwOnto(other, 'player', [{ ...UNDER, y: 5.5 }]);
    const after = copyOf(other);
    expect([after.state.turnNumber, after.lost, after.lostBefore]).toEqual([3, [0, 1], [0, 1]]);
    expect(after.state.obstacles.some(({ cell: of }) => ROOF_CELLS.includes(of))).toBe(true);
    for (const then of [undefined, first]) expect(isRead(after) && isCopyOf(after, late, RANGE, undefined, then)).toBe(true);
  });

  it('is taken with a fireball that falls from the highest roof that a bottle gets to, and with none that is faster than any can be', () => {
    range([], undefined, [], [], Block.Wood, roof({ bottom: 104, top: 105 }));
    const setup = setupOf(['howitzer', 'molotov']);
    const duel = createDuel(duelOf(setup));
    throwAt(duel, 'player', [{ x: 18.05, y: 105.2, z: 24.05 }]);
    let fastest = 0;
    let last: Snapshot | null = null;
    for (let i = 0; i < 300 && (i === 0 || duel.state.projectiles.length > 0); i++) {
      duel.step(1 / 60, { player: IDLE, computer: IDLE });
      const s = copyOf(duel);
      const speeds = s.state.projectiles.map(({ vel }) => vel.y);
      if (Math.min(...speeds) < fastest) [fastest, last] = [Math.min(...speeds), s];
      expect(isRead(s) && isCopyOf(s, setup, RANGE), `${i} ${speeds}`).toBe(true);
    }
    expect(fastest).toBeLessThan(-110);
    for (const [y, isTaken] of [[-220, true], [-230, false], [101, false]] as const) {
      const s = structuredClone(last!);
      s.state.projectiles[0].vel.y = y;
      expect(isRead(s), `${y}`).toBe(isTaken);
    }
  });

  it('is taken with a crater under it, before and after it falls, and refused with one filled up by the rubble', () => {
    const cell = cellOf(21, 26);
    const { takes, duel } = played(0, { points: 2 });
    throwOnto(duel, 'player', [{ ...UNDER, x: 21.5, y: 3.6 }]);
    throwOnto(duel, 'computer', [TOP]);
    expect(duel.state.terrain.crater[cell]).toBe(1);
    expect(takes()).toBe(true);
    const hanging = copyOf(duel);
    throwOnto(duel, 'player', [TOP]);
    expect([duel.state.terrain.roof!.slabs.length, duel.state.terrain.crater[cell], takes(), takes(() => {}, hanging)]).toEqual([0, 1, true, true]);
    expect(takes((s) => (put(s, 'height', [cell], 3), put(s, 'kind', [cell], Block.Rubble), put(s, 'crater', [cell], 0)), hanging)).toBe(false);
  });

  it('tells which it has reached while more of a throw is in the air', () => {
    const setup = setupOf(['mangonel', 'shell']);
    range([], undefined, [], [], Block.Wood, laid());
    const duel = createDuel(duelOf(setup));
    Object.assign(duel.state.player, { x: 38.5, z: 26.5 });
    duel.endMove('player');
    duel.setAim('player', -Math.PI / 2, solvePitch(duel.state.player, { ...UNDER, y: ROOF.top }, false));
    duel.fire('player');
    for (let i = 0; i < 600 && duel.save().lost[1] === 0; i++) duel.step(1 / 60, { player: IDLE, computer: IDLE });
    const s = copyOf(duel);
    expect([s.lost, s.shots.struck, s.state.projectiles.length > 0]).toEqual([[0, 1], [[1]], true]);
    const takes = (change: (copy: Snapshot) => void) => {
      const copy = structuredClone(s);
      change(copy);
      return isRead(copy) && isCopyOf(copy, setup, RANGE);
    };
    expect(takes(() => {})).toBe(true);
    expect(takes((copy) => (copy.shots.struck = [[]]))).toBe(false);
    expect(takes((copy) => (copy.shots.struck = [[0, 1]]))).toBe(false);
    expect(takes((copy) => (copy.state.player.yaw = Math.PI / 2))).toBe(false); // it has never been over there
  });
});

describe('matches with a roof', () => {
  const STARTS: Starts = { first: { x: 12.5, z: 26.5 }, second: { x: 34.5, z: 27.5 } };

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
        const shell = (['shell', 'boulder', 'bomb1910', 'molotov', 'sword'] as const)[Math.floor(dice() * 5)];
        const goal = dice() < 0.6 ? { x: 20 + dice() * 6, y: ROOF.top, z: 25 + dice() * 3 } : foe;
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
    range(seed % 3 ? [] : [guns([cellOf(20, 26), cellOf(24, 25), cellOf(26, 30)])], STARTS, [TANK, cellOf(23, 27)], [], Block.Grass, laid({ points: 1 + (seed % 4) }));
    return setupOf([pick(), 'shell'], [pick(), 'shell'], seed);
  }

  it('are taken at every step, and none that was tampered with; a second device comes to the same', () => {
    const seen = { fell: 0, hit: 0, crushed: 0, transform: 0 };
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
        const isNew = lost[1] !== told;
        told = lost[1];
        if (!isNew && tick % 7 && tick % 60) return;
        const s = copyOf(duel);
        if (tick % 60 === 0) known.unshift({ tick, match: s });
        const then = known[tick % Math.min(5, known.length)];
        if (!isRead(s) || !isCopyOf(s, match, RANGE, world) || !isCopyOf(s, match, RANGE, world, then.match)) {
          throw new Error(`refused, seed ${seed}, tick ${tick}, from ${then.tick}: ${JSON.stringify({ ...s, terrain: null })}`);
        }
        if (!other && lost[1] > 0) (other = createDuel(duelOf(match))).load(structuredClone(s)); // from here on a copy goes along
        if (!isNew && luck() > 0.03) return;
        const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
        Object.assign(guest, { tick, agreed: then, inputs, repairDue: true });
        const takes = (t: Snapshot) => isRead(t) && guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(t) });
        const honest = JSON.stringify(s);
        for (const [kind, tamper] of Object.entries(ROOF_TAMPERS)) {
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
      seen.fell += ofType(events, 'slabFell').length;
      seen.hit += ofType(events, 'slabHit').length;
      seen.crushed += ofType(events, 'damage').filter(({ cause }) => cause === 'crushed').length;
      seen.transform += ofType(events, 'transform').length;
      vi.restoreAllMocks();
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3)).toEqual([]);
    expect(Object.keys(ROOF_TAMPERS).filter((kind) => !(tampered[kind]?.all > 3))).toEqual([]);
    for (const kind of ['a roof with a point more', 'one that is down, or up again, by the list alone', 'one that has fallen on nothing', 'rubble that is piled up', 'rubble under one that hangs, or none under one that fell']) {
      expect(tampered[kind].undone, kind).toBe(0); // told by the copy itself, with nothing reckoned again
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

  /** The host brings the roof down on the guest; the guest's match is made to differ `late` ticks after the fall, or before it. */
  function broken(vehicle: VehicleId, late: number | null, wait = 0) {
    range([], undefined, [TANK], [], Block.Wood, laid({ points: 1 }));
    const { host, guest, both, told } = pairOf(setupOf(undefined, [vehicle, 'shell']));
    for (const { rules } of [host, guest]) Object.assign(rules.state.computer, UNDER), Object.assign(rules.state.player, { x: 45.5, z: 26.5 });
    both(90 + wait);
    const { state } = host.rules;
    host.endMove();
    host.setAim(-Math.PI / 2, solvePitch(state.player, { x: 24.5, y: ROOF.top, z: 26.5 }, false));
    host.fire();
    for (let i = 0; host.rules.save().lost[1] === 0; i++) {
      if (i > 900) throw new Error('the roof hangs');
      if (late !== null && late < 0 && state.projectiles.length > 0) (guest.rules.state.player.hp -= 1), late = null;
      both();
    }
    const fell = host.ticks;
    if (late !== null) both(late), (guest.rules.state.player.hp -= 1);
    both(200);
    return { host, guest, fell, told: told.map((of) => of()) };
  }

  it.each<[VehicleId]>([['howitzer'], ['runner']])('come to the same on both devices, %s under it, with a repair in the step of the fall, one after it, and none', (vehicle) => {
    const plain = broken(vehicle, null);
    expect([plain.guest.repairs, plain.guest.rules.hash()]).toEqual([0, plain.host.rules.hash()]);
    vi.restoreAllMocks();
    // Matches are compared every 60 ticks: so long a wait puts the fall on such a tick.
    const same = broken(vehicle, -1, 60 - (plain.fell % 60));
    expect(same.fell % 60).toBe(0);
    vi.restoreAllMocks();
    for (const { host, guest, told } of [plain, same, ...(vehicle === 'runner' ? [broken(vehicle, 3)] : [])]) {
      if (guest !== plain.guest) expect(guest.repairs).toBe(1);
      expect(guest.rules.hash()).toBe(host.rules.hash());
      const [here, there] = [host, guest].map(({ rules: { state } }) => state.terrain.roof!);
      expect(there).toEqual(here);
      expect([here.slabs.length, here.top.some(Boolean)]).toEqual([0, false]);
      expect(told.map((events) => ofType(events, 'slabFell').length)).toEqual([1, 1]);
      const cues = told.map((events) => events.map(({ type }) => type).filter((type) => ['terrainChanged', 'slabFell', 'fuelBroken', 'sceneryBroken', 'damage', 'transform', 'over'].includes(type)));
      expect(cues[1]).toEqual(cues[0]);
      expect(cues[1]).toEqual(expect.arrayContaining(['slabFell', 'damage', vehicle === 'runner' ? 'transform' : 'over']));
      const { computer, winner } = guest.rules.state;
      expect([computer.id, computer.hp > 0, winner]).toEqual(vehicle === 'runner' ? ['runnerBike', true, null] : ['howitzer', false, 'player']);
    }
  });

  it('a guest that has gone wrong while it hangs damaged gets its points and its roof from the copy', () => {
    range([], undefined, [], [], Block.Wood, laid());
    const { host, guest, both } = pairOf(setupOf());
    for (const { rules } of [host, guest]) Object.assign(rules.state.player, { x: 45.5, z: 26.5 });
    both(90);
    host.endMove();
    host.setAim(-Math.PI / 2, solvePitch(host.rules.state.player, { x: 24.5, y: ROOF.top, z: 26.5 }, false));
    host.fire();
    both(20);
    guest.rules.state.player.hp -= 1;
    both(300);
    expect([guest.repairs, guest.rules.hash()]).toEqual([1, host.rules.hash()]);
    expect(guest.state.terrain.roof!.slabs.map(({ left }) => left)).toEqual([2]);
    expect(at(copyOf(guest.rules), 'height', cellOf(23, 26))).toBe(3);
  });
});
