// The helicopters of the Airport: when they come and where, what they drop, how one is shot down and what is left of it, what the
// computers make of them, and a match that has some on two devices.
import { describe, expect, it, vi } from 'vitest';
import { Block, type Difficulty, type Helicopter, type MatchState, type ShellId, type Side, type SimEvent, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { duelOf, isCopyOf, mapOf, type MatchSetup, PROTOCOL, readMessage, type SyncMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot, VEHICLES } from '../src/sim';
import { solvePitch } from '../src/sim/ballistics';
import { runningIn, targetsOf } from '../src/sim/barrage';
import { distanceTo } from '../src/sim/bite';
import { isUnderHull } from '../src/sim/collapse';
import { exactAim } from '../src/sim/computer';
import { otherSide } from '../src/sim/damage';
import {
  APART, BOMB_REACH, bombCells, drawBombs, dropsLeft, HELICOPTERS_MAX, helicopterOn, HOVER, HOVER_TOP, noHelicopters, placesOf, wreckCells, WRECK_POINTS, WRECK_REACH, WRECK_TOP,
} from '../src/sim/helicopters';
import { NEAR_PLAYER } from '../src/sim/maps/airport';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { cellAt, generateMap, middleOf, nearStart, startsConnected } from '../src/sim/terrain';
import { Tactician } from '../src/sim/tactics';
import { refreshVehicle } from '../src/sim/vehicle';
import { bestOf, IDLE, listen, msLimit, ofType, stepWhile, throwAt, throwOnto, worked } from './helpers';
import { cellOf } from './range';
import { SELECTABLE } from './script';
import { copyOf, put } from './tamper';

const STILL = { player: IDLE, computer: IDLE };
const SHELLS: readonly ShellId[] = ['lance', 'boulder', 'rooster', 'shell', 'beam', 'bomb1910', 'molotov', 'mjolnir', 'sword'];
/** On the runway, with room for a helicopter and its wreck on every seed. */
const OVER = cellOf(14, 20);

const setupOf = (player: VehicleId = 'howitzer', computer: VehicleId = 'howitzer', shell: ShellId = 'shell', seed = 1): MatchSetup => ({
  seed, map: 'airport', host: 'player', delay: 6, player: { vehicle: player, shell }, computer: { vehicle: computer, shell },
});
const match = (...of: Parameters<typeof setupOf>): Duel => createDuel(duelOf(setupOf(...of)));
const upIn = ({ helicopters }: MatchState): readonly Helicopter[] => helicopters!.up;
const wrecksIn = ({ helicopters }: MatchState) => helicopters!.wrecks;
const gap = (a: number, b: number): number => distanceTo(a, [middleOf(b).x, middleOf(b).z]);

/** Ends the turn with a shot at nothing. */
function next(duel: Duel): SimEvent[] {
  const { state } = duel;
  const { turnNumber, turn } = state;
  const events: SimEvent[] = [];
  if (state.phase === 'move') duel.endMove(turn);
  if (state.phase === 'aim') {
    duel.setAim(turn, turn === 'player' ? -Math.PI / 2 : Math.PI / 2, 0.6);
    if (!duel.fire(turn)) duel.passTurn(turn);
  }
  stepWhile(() => state.turnNumber === turnNumber && state.phase !== 'over', () => {
    for (const side of ['player', 'computer'] as const) state[side].hp = state[side].maxHp;
    events.push(...duel.step(1 / 60, STILL));
  });
  return events;
}
function until(duel: Duel, turn: number): SimEvent[] {
  const events: SimEvent[] = [];
  while (duel.state.turnNumber < turn) {
    if (duel.state.phase === 'over') throw new Error(`the match is over before turn ${turn}`);
    duel.state.quietTurns = 0;
    events.push(...next(duel));
  }
  return events;
}
/** Only this one hovers, and nothing is on its way. */
function alone(state: MatchState, cell = OVER, bomb: number | null = null): void {
  state.helicopters = { ...noHelicopters(), up: [{ cell, bomb }], next: null };
  state.salvos = bomb === null ? [] : [{ barrage: 'bombs', cells: [bomb], lands: state.turnNumber + 2, hidden: false }];
}
/** One tick before a shell that falls straight down on the helicopter over this cell. */
const above = (cell = OVER) => ({ ...middleOf(cell), y: HOVER_TOP + 0.05, vel: { x: 0, y: -3, z: 0 } });
const place = (duel: Pick<Duel, 'state'>, side: Side, cell: number) => {
  Object.assign(duel.state[side], middleOf(cell));
  refreshVehicle(duel.state[side], duel.state.terrain);
};
/** The angles from this side to the middle of a helicopter, flat or high. */
const aimAt = ({ state }: Duel, side: Side, cell: number, high = false): [yaw: number, pitch: number] => {
  const { x, z } = middleOf(cell);
  return [Math.atan2(x - state[side].x, z - state[side].z), solvePitch(state[side], { x, y: HOVER + 1, z }, high)];
};

describe('the helicopters', () => {
  it('come one at the start and one more every 2 rounds until there are 3, each over open ground, apart, and near no start', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const duel = match('howitzer', 'howitzer', 'shell', seed);
      const { state } = duel;
      const world = generateMap('airport', mulberry32(seed));
      const places = new Set(placesOf(world));
      const came: number[] = [];
      for (let turn = 1; turn <= 14; turn++) {
        until(duel, turn);
        came.push(upIn(state).length);
        for (const [i, { cell }] of upIn(state).entries()) {
          expect(places.has(cell)).toBe(true);
          expect(nearStart(world, middleOf(cell).x, middleOf(cell).z, 5)).toBe(false);
          for (const other of upIn(state).slice(0, i)) expect(gap(cell, other.cell)).toBeGreaterThanOrEqual(APART);
        }
      }
      expect(came, `seed ${seed}`).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3]);
      expect(state.helicopters!.next).toBeNull();
    }
  }, 60_000);

  it('have places enough for every seed, with nothing built or lying under any of them', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const world = generateMap('airport', mulberry32(seed));
      const places = placesOf(world);
      expect(places.length, `seed ${seed}`).toBeGreaterThan(400);
      expect(places, `seed ${seed}`).toContain(OVER);
      for (const cell of places) for (const one of wreckCells(cell)) if (world.terrain.height[one] !== OPEN_GROUND || world.fuel.includes(one)) throw new Error(`seed ${seed}: ${cell}`);
      // Wherever two others are there is a place for a third.
      const dice = mulberry32(seed);
      const pick = () => places[Math.floor(dice() * places.length)];
      for (let i = 0; i < 20; i++) {
        const [a, b] = [pick(), pick()];
        expect(places.some((cell) => gap(cell, a) >= APART && gap(cell, b) >= APART)).toBe(true);
      }
    }
  }, 60_000);

  it('drop one bomb each every round, within 5 blocks of themselves, none near a start in the first 2 rounds', () => {
    const drops = new Set<number>();
    for (let seed = 1; seed <= 12; seed++) {
      const duel = match('howitzer', 'howitzer', 'shell', seed);
      const { state } = duel;
      const world = mapOf(setupOf('howitzer', 'howitzer', 'shell', seed));
      for (let turn = 1; turn <= 13; turn += 2) {
        until(duel, turn);
        const [salvo, ...more] = state.salvos;
        expect(more).toEqual([]);
        expect(salvo).toMatchObject({ lands: turn + 2, hidden: false });
        expect(salvo.cells).toEqual(upIn(state).map(({ bomb }) => bomb!).sort((a, b) => a - b));
        for (const { cell, bomb } of upIn(state)) {
          expect(gap(cell, bomb!)).toBeLessThanOrEqual(BOMB_REACH);
          if (salvo.lands <= 4) expect(nearStart(world, middleOf(bomb!).x, middleOf(bomb!).z, 5)).toBe(false);
        }
        drops.add(salvo.cells.length);
        const events = until(duel, turn + 2);
        expect(ofType(events, 'salvoLanded').map(({ cells }) => cells)).toEqual([salvo.cells]);
        expect(ofType(events, 'impact').filter(({ barrage }) => barrage === 'bombs').map(({ pos }) => cellOf(Math.floor(pos.x), Math.floor(pos.z)))).toEqual(salvo.cells);
      }
    }
    expect([...drops]).toEqual([1, 2, 3]);
  }, 60_000);

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('against %s: marked but on hell, where alone they change their places, every 3 rounds', (difficulty) => {
    for (let seed = 1; seed <= 3; seed++) {
      const sim = createSim({ playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', map: 'airport', seed, difficulty });
      const { state } = sim;
      const moves = new Map<number, number>();
      let checked = 0;
      for (let i = 0; state.turnNumber < 15 && i < 60_000; i++) {
        for (const side of ['player', 'computer'] as const) state[side].hp = state[side].maxHp;
        state.quietTurns = 0;
        if (state.turn === 'player' && state.phase === 'move') {
          sim.endMove();
          sim.setAim(-Math.PI / 2, 0.6);
          sim.fire();
        }
        const before = state.turnNumber;
        const was = upIn(state);
        const events = sim.step(1 / 60, IDLE);
        for (const { from, to } of ofType(events, 'helicopterMoved')) {
          expect(was.some(({ cell }) => cell === from)).toBe(true);
          expect(from).not.toBe(to);
          moves.set(state.turnNumber, (moves.get(state.turnNumber) ?? 0) + 1);
        }
        if (state.turnNumber > before) {
          for (const { hidden } of state.salvos) expect(hidden).toBe(difficulty === 'hell');
          expect(ofType(events, 'salvoAnnounced').length > 0).toBe(difficulty !== 'hell' && (before % 2 === 0 || state.turnNumber > before + 1)); // a lost turn passes at once
          if (difficulty === 'hell' && state.turn === 'player' && state.turnNumber > 1) expect(distanceTo(upIn(state)[0].bomb!, [state.player.x, state.player.z])).toBeLessThanOrEqual(NEAR_PLAYER);
          upIn(state).forEach(({ cell }, k) => upIn(state).slice(0, k).forEach((other) => expect(gap(cell, other.cell)).toBeGreaterThanOrEqual(APART)));
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(10);
      expect([...moves.keys()], `seed ${seed}`).toEqual(difficulty === 'hell' ? [7, 13] : []);
      if (difficulty === 'hell') expect(moves.get(7)).toBeGreaterThan(0);
    }
  }, 60_000);

  /** Drops in a match of its own for each seed: three helicopters and both vehicles anywhere, the vehicles far from each other. */
  function drops(of: { difficulty: Difficulty; pvp?: boolean }, turn = 11, aims = true, count = 250) {
    const world = generateMap('airport', mulberry32(1));
    return Array.from({ length: count }, (_, seed) => {
      const dice = mulberry32(seed + 1);
      const { state } = createSim({ playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', map: 'airport', seed: 1 });
      const any = (cells: readonly number[]) => cells[Math.floor(dice() * cells.length)];
      const places = placesOf(world);
      const up: Helicopter[] = [];
      while (up.length < 3) up.push({ cell: any(places.filter((cell) => up.every((other) => gap(cell, other.cell) >= APART))), bomb: null });
      place({ state }, 'player', any(places));
      place({ state }, 'computer', any(places.filter((cell) => distanceTo(cell, [state.player.x, state.player.z]) > 2 * NEAR_PLAYER + 1)));
      Object.assign(state, of, { helicopters: { up, wrecks: [], next: null } });
      const [barrage] = runningIn(world.barrages, state);
      const salvo = drawBombs(state, world, aims ? barrage : { ...barrage, nearPlayer: undefined }, turn, dice)!;
      return { salvo, bombs: upIn(state).map(({ bomb }) => bomb!), up, player: { ...state.player }, computer: { ...state.computer } };
    });
  }

  it('on hell drop the first bomb of a round within 8 blocks of the player, any cell there alike, and the others near themselves', () => {
    expect(NEAR_PLAYER).toBe(8);
    const all = drops({ difficulty: 'hell' });
    const from = ({ x, z }: { x: number; z: number }, cell: number) => distanceTo(cell, [x, z]);
    const offs = all.map(({ bombs, player }) => from(player, bombs[0]));
    expect(Math.max(...offs)).toBeLessThanOrEqual(NEAR_PLAYER);
    // Even over the disc: a quarter of it is within half its radius.
    const inner = offs.filter((off) => off <= NEAR_PLAYER / 2).length / offs.length;
    expect([inner > 0.15, inner < 0.35], `${inner}`).toEqual([true, true]);
    // It is never meant for the computer, which stands too far off to be in reach of one that is meant for the player.
    for (const { bombs, computer } of all) expect(from(computer, bombs[0])).toBeGreaterThan(NEAR_PLAYER);
    const others = all.flatMap(({ bombs, up }) => bombs.slice(1).map((bomb, i) => ({ bomb, by: up[i + 1].cell })));
    for (const { bomb, by } of others) expect(gap(by, bomb)).toBeLessThanOrEqual(BOMB_REACH);
    const parts = new Map<string, number>();
    for (const { bomb } of others) {
      const part = `${Math.floor((bomb % 64) / 16)} ${Math.floor(bomb / 64 / 20)}`;
      parts.set(part, (parts.get(part) ?? 0) + 1);
    }
    expect(parts.size).toBe(8);
    expect(Math.min(...parts.values())).toBeGreaterThan(others.length / 40);
    for (const { salvo, bombs } of all) expect(salvo).toEqual({ barrage: 'bombs', cells: [...bombs].sort((a, b) => a - b), lands: 13, hidden: true });
  });

  it('aim at nobody on easy, on hard and between two players', () => {
    for (const of of [{ difficulty: 'easy' }, { difficulty: 'hard' }, { difficulty: 'easy', pvp: true }, { difficulty: 'hell', pvp: true }] as const) {
      const all = drops(of, 11, true, 125); // each draw is compared exactly, so a mode that aims shows at once
      expect(all.map(({ bombs }) => bombs)).toEqual(drops(of, 11, false, 125).map(({ bombs }) => bombs));
      for (const { bombs, up } of all) bombs.forEach((bomb, i) => expect(gap(up[i].cell, bomb)).toBeLessThanOrEqual(BOMB_REACH));
    }
  }, 180_000);

  it('on hell too spare the starts in the first round, whoever stands there', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const { state } = createSim({ playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', map: 'airport', seed, difficulty: 'hell' });
      const [{ bomb }] = upIn(state);
      const { x, z } = middleOf(bomb!);
      expect(nearStart(generateMap('airport', mulberry32(seed)), x, z, 5)).toBe(false);
    }
  });

  it('are on no other map', () => {
    for (const map of ['battlefield', 'farm', 'shanghai'] as const) {
      expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map, seed: 1 }).state).not.toHaveProperty('helicopters');
    }
  });
});

describe('a helicopter that is hit', () => {
  it.each(SHELLS)('comes down by one hit with %s, on a flat arc and on a high one, and the shot is spent on it', (shell) => {
    // A beam has no arc, and the fuse of a bomb of 1910 is shorter than its high one.
    for (const high of shell === 'beam' || shell === 'bomb1910' ? [false] : [false, true]) {
      const duel = match('howitzer', 'howitzer', shell);
      const { state } = duel;
      alone(state, cellOf(38, 24));
      duel.endMove('player');
      const { x, z } = middleOf(cellOf(38, 24));
      const { pivot } = VEHICLES.howitzer;
      const straight = Math.atan2(HOVER + 1 - state.player.y - pivot[1], Math.hypot(x - state.player.x, z - state.player.z));
      const [yaw, pitch] = aimAt(duel, 'player', cellOf(38, 24), high);
      duel.setAim('player', yaw, shell === 'beam' ? straight : pitch);
      const events: SimEvent[] = [];
      expect(duel.fire('player')).toBe(true);
      stepWhile(() => upIn(state).length > 0, () => events.push(...duel.step(1 / 60, STILL)));
      events.push(...duel.step(1 / 60, STILL));
      expect(upIn(state)).toEqual([]);
      expect(ofType(events, 'helicopterDown')).toMatchObject([{ from: cellOf(38, 24) }]);
      expect(gap(wrecksIn(state)[0].at!, cellOf(38, 24))).toBeLessThanOrEqual(WRECK_REACH);
      expect(ofType(events, 'damage')).toEqual([]);
      if (shell !== 'sword') expect(state.projectiles.filter(({ fragment }) => !fragment)).toEqual([]); // it splits into several in the air
      if (shell === 'beam') expect(ofType(events, 'beam')).toMatchObject([{ result: 'none' }]);
      else if (shell === 'bomb1910') expect(ofType(events, 'impact')).toEqual([]); // it does not go off
      else expect(ofType(events, 'impact')[0].pos.y).toBeGreaterThanOrEqual(HOVER);
    }
  });

  it('is missed by a shot that passes beside, over or under it, and by the fire of a bottle', () => {
    const duel = match();
    const { state } = duel;
    alone(state);
    const { x, z } = middleOf(OVER);
    const passes = (from: [number, number, number], to: [number, number, number]) => helicopterOn(state, ...([from, to].map(([px, y, pz]) => ({ x: px, y, z: pz })) as [never, never]));
    expect(passes([x - 5, HOVER + 1, z], [x + 5, HOVER + 1, z])).toMatchObject({ place: 0, pos: { x: x - 1.5 } });
    expect(passes([x, HOVER_TOP + 1, z], [x, HOVER, z])).toMatchObject({ pos: { y: HOVER_TOP } });
    expect(passes([x - 5, HOVER - 0.1, z], [x + 5, HOVER - 0.1, z])).toBeNull();
    expect(passes([x - 5, HOVER_TOP + 0.1, z], [x + 5, HOVER_TOP + 0.1, z])).toBeNull();
    expect(passes([x - 5, HOVER + 1, z + 2.6], [x + 5, HOVER + 1, z + 2.6])).toBeNull();
    throwAt(duel, 'player', [{ ...middleOf(OVER), y: HOVER + 1 }]);
    state.projectiles[0].fragment = true;
    state.projectiles[0].shell = 'molotov';
    duel.step(1 / 60, STILL);
    expect(upIn(state)).toHaveLength(1);
  });

  it('takes its bomb with it, and leaves those of the others', () => {
    const duel = match();
    const { state } = duel;
    const other = cellOf(38, 24);
    alone(state, OVER, OVER + 3);
    state.helicopters = { ...state.helicopters!, up: [...upIn(state), { cell: other, bomb: other + 2 }] };
    state.salvos = [{ ...state.salvos[0], cells: [OVER + 3, other + 2].sort((a, b) => a - b) }];
    throwOnto(duel, 'player', [above()]);
    expect(state.salvos.map(({ cells }) => cells)).toEqual([[other + 2]]);
    const events = until(duel, 3);
    expect(ofType(events, 'salvoLanded').map(({ cells }) => cells)).toEqual([[other + 2]]);
    alone(state, other, other + 2);
    throwOnto(duel, 'player', [above(other)]);
    expect(state.salvos).toEqual([]);
  });

  it('can come down together with another one by one throw, each with a wreck of its own', () => {
    const duel = match('mangonel');
    const { state } = duel;
    const other = cellOf(38, 24);
    alone(state);
    state.helicopters = { ...state.helicopters!, up: [...upIn(state), { cell: other, bomb: null }] };
    const events = throwOnto(duel, 'player', [above(), above(other)]);
    expect(ofType(events, 'helicopterDown').map(({ from, at }) => [from, at])).toEqual([[OVER, OVER], [other, other]]);
    expect(state.helicopters).toMatchObject({ up: [], next: 5 });
  });

  it.each([[1, 5], [2, 5], [9, 13], [10, 13]])('in turn %i has another come with turn %i, 2 rounds later', (turn, comes) => {
    const duel = match();
    const { state } = duel;
    until(duel, turn);
    state.helicopters = { ...state.helicopters!, next: null };
    throwOnto(duel, state.turn, [above(upIn(state)[0].cell)]);
    const left = upIn(state).length;
    expect(state.helicopters!.next).toBe(comes);
    until(duel, comes - 1);
    expect(upIn(state)).toHaveLength(left);
    until(duel, comes);
    expect(upIn(state)).toHaveLength(left + 1);
  });

  it('hurts who is under it as a hit with a shell does, whoever shot it down, and lands beside', () => {
    for (const [under, by] of [['computer', 'player'], ['player', 'player']] as const) {
      const duel = match();
      const { state } = duel;
      alone(state);
      place(duel, under, OVER);
      const { hp } = state[under];
      const events = throwOnto(duel, by, [above()]);
      expect(ofType(events, 'damage')).toMatchObject([{ side: under, amount: 1000, cause: 'fell' }]);
      expect(state[under].hp).toBe(Math.max(0, hp - 1000));
      const [{ from, at }] = wrecksIn(state);
      expect(from).toBe(OVER);
      expect(at).not.toBe(OVER);
      expect(gap(at!, OVER)).toBeLessThanOrEqual(WRECK_REACH);
      for (const cell of wreckCells(at!)) expect(isUnderHull([state.player, state.computer], cell)).toBe(false);
      expect(state[under].y).toBe(OPEN_GROUND);
    }
  });

  it('leaves a wreck that is cover with 3 points: each throw in reach takes them, no crater does, and then it is flat', () => {
    const duel = match();
    const { state } = duel;
    alone(state);
    throwOnto(duel, 'player', [above()]);
    const cells = wreckCells(OVER);
    const heights = () => new Set(cells.map((cell) => state.terrain.height[cell]));
    expect([heights(), new Set(cells.map((cell) => state.terrain.kind[cell]))]).toEqual([new Set([WRECK_TOP]), new Set([Block.Brick])]);
    const beside = { ...middleOf(OVER - 3), y: OPEN_GROUND + 0.2 };
    for (const left of [2, 1]) {
      until(duel, state.turnNumber + 1);
      alone2(state);
      const events = throwOnto(duel, state.turn, [beside]);
      expect(ofType(events, 'buildingHit').map((e) => e.cells)).toEqual([cells]);
      expect(wrecksIn(state)[0].lost).toBe(WRECK_POINTS - left);
      expect(heights()).toEqual(new Set([WRECK_TOP]));
    }
    until(duel, state.turnNumber + 1);
    alone2(state);
    const events = throwOnto(duel, state.turn, [beside]);
    expect(ofType(events, 'collapse').map((e) => e.cells)).toEqual([cells]);
    expect(wrecksIn(state)[0].lost).toBe(WRECK_POINTS);
    for (const cell of cells) expect([state.terrain.height[cell], state.terrain.kind[cell]]).toEqual([OPEN_GROUND, Block.Rubble]);
  });
  /** Nothing hovers, and nothing is on its way. */
  const alone2 = (state: MatchState) => {
    state.helicopters = { ...state.helicopters!, up: [], next: null };
    state.salvos = [];
  };

  it('leaves its wreck whole beside the great crater of a 1910 bomb, which takes all of its points', () => {
    const duel = match('howitzer', 'howitzer', 'bomb1910');
    const { state } = duel;
    alone(state);
    state.helicopters = { up: [], wrecks: [{ from: OVER, at: OVER, turn: 1, lost: 0, before: 0 }], next: null };
    for (const cell of wreckCells(OVER)) [state.terrain.height[cell], state.terrain.kind[cell]] = [WRECK_TOP, Block.Brick];
    throwOnto(duel, 'player', [{ ...middleOf(OVER - 5), y: OPEN_GROUND }]);
    expect(wrecksIn(state)[0].lost).toBe(WRECK_POINTS);
    for (const cell of wreckCells(OVER)) expect([state.terrain.height[cell], state.terrain.kind[cell], state.terrain.crater[cell]]).toEqual([OPEN_GROUND, Block.Rubble, 0]);
  });

  it('leaves no wreck where there is no room for one', () => {
    const duel = match();
    const { state } = duel;
    alone(state);
    const near = placesOf(generateMap('airport', mulberry32(1))).filter((cell) => gap(cell, OVER) <= WRECK_REACH);
    state.helicopters = { ...state.helicopters!, wrecks: near.map((at) => ({ from: at, at, turn: 1, lost: WRECK_POINTS, before: WRECK_POINTS })) };
    const before = state.terrain.height.slice();
    const events = throwOnto(duel, 'player', [above()]);
    expect(ofType(events, 'helicopterDown')).toEqual([{ type: 'helicopterDown', from: OVER, at: null, cells: [] }]);
    expect(wrecksIn(state).at(-1)).toMatchObject({ from: OVER, at: null });
    expect(state.terrain.height).toEqual(before);
  });

  it('shuts no way that was open with its wreck', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const duel = match('howitzer', 'howitzer', 'shell', seed);
      const { state } = duel;
      const world = generateMap('airport', mulberry32(seed));
      const places = placesOf(world);
      const dice = mulberry32(seed);
      for (let n = 0; n < 12; n++) {
        const cell = places[Math.floor(dice() * places.length)];
        state.helicopters = { ...state.helicopters!, up: [{ cell, bomb: null }], next: null };
        state.salvos = [];
        until(duel, state.turnNumber + 1);
        state.helicopters = { ...state.helicopters!, up: [{ cell, bomb: null }], next: null };
        state.salvos = [];
        const connected = startsConnected({ ...world, terrain: state.terrain });
        throwOnto(duel, state.turn, [above(cell)]);
        if (connected) expect(startsConnected({ ...world, terrain: state.terrain }), `seed ${seed}, ${n}`).toBe(true);
      }
      expect(wrecksIn(state)).toHaveLength(12);
      const lying = wrecksIn(state).flatMap(({ at }) => (at === null ? [] : wreckCells(at)));
      expect(new Set(lying).size).toBe(lying.length);
    }
  }, 60_000);

  it('ends the line of aim, where the full path is shown', () => {
    for (const shell of ['shell', 'beam', 'bomb1910'] as const) {
      const duel = match('trebuchet', 'howitzer', shell);
      const { state } = duel;
      alone(state, cellOf(38, 24));
      duel.endMove('player');
      const [yaw, pitch] = aimAt(duel, 'player', cellOf(38, 24));
      const { x, z } = middleOf(cellOf(38, 24));
      const straight = Math.atan2(HOVER + 1 - state.player.y - VEHICLES.trebuchet.pivot[1], Math.hypot(x - state.player.x, z - state.player.z));
      duel.setAim('player', yaw, shell === 'beam' ? straight : pitch);
      const { points, landing } = duel.preview('player');
      expect(landing!.y).toBeGreaterThanOrEqual(HOVER - 1e-6);
      expect(landing!.y).toBeLessThanOrEqual(HOVER_TOP + 1e-6);
      expect(points.at(-1)).toEqual(landing);
      const { helicopters } = state;
      state.helicopters = { ...helicopters!, up: [] };
      expect(duel.preview('player').landing).not.toEqual(landing);
      state.helicopters = helicopters;
      duel.fire('player');
      const events: SimEvent[] = [];
      stepWhile(() => upIn(state).length > 0, () => events.push(...duel.step(1 / 60, STILL)));
      if (shell !== 'shell') continue; // the others have no impact there
      const { pos } = ofType(events, 'impact')[0];
      expect(Math.hypot(pos.x - landing!.x, pos.y - landing!.y, pos.z - landing!.z)).toBeLessThan(1e-9); // where the match has it
    }
  });
});

describe('the computers and the helicopters', () => {
  /** A computer of this level behind nothing, with a helicopter beside it; how much of the player is left tells what a shot at that is worth. */
  function chosen(
    difficulty: 'hard' | 'hell', cell: number, hp: number, turn = 8,
    { up = [{ cell, bomb: cell }], stood, stands = stood }: { up?: Helicopter[]; stood?: number; stands?: number } = {},
  ) {
    const sim = createSim({ playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', map: 'airport', seed: 1, difficulty });
    const { state } = sim;
    state.turn = 'computer';
    state.turnNumber = turn;
    state.salvos = [];
    state.helicopters = { ...noHelicopters(), up, next: null };
    state.player.hp = hp;
    const world = generateMap('airport', mulberry32(1));
    const tactician = new Tactician(difficulty, state, mulberry32(3), world.ground, []);
    if (stood !== undefined) {
      // The bombs were drawn as the turn before this one began, with the player there; now it is somewhere else.
      place(sim, 'player', stood);
      state.turnNumber = turn - 1;
      tactician.noteBombs(world, world.barrages![0]);
      state.turnNumber = turn;
      place(sim, 'player', stands!);
    }
    const shell = tactician.chooseShell();
    return { state, shell, aim: tactician.aim(shell) };
  }
  const BESIDE = cellOf(53, 20);

  it('lets hell decide a turn in less than 20 ms with three of them right beside and over it', () => {
    const slowest = () => {
      let most = 0;
      for (const [i, computerVehicle] of SELECTABLE.entries()) {
        for (const [dx, dz] of [[-4, 0], [-2, 1], [0, 0]]) {
          const { state } = createSim({ playerVehicle: SELECTABLE[(i * 2) % SELECTABLE.length], computerVehicle, playerShell: 'shell', map: 'airport', seed: i + 1, difficulty: 'hell' });
          state.turn = 'computer';
          state.turnNumber = 8;
          const at = cellAt(state.computer.x + dx, state.computer.z + dz);
          state.helicopters = { ...noHelicopters(), up: [at, at - 8 * 64, at + 8 * 64].map((cell) => ({ cell, bomb: cell })), next: null };
          const tactician = new Tactician('hell', state, mulberry32(i), generateMap('airport', mulberry32(i + 1)).ground, []);
          const start = worked();
          tactician.planDrive();
          tactician.aim(tactician.chooseShell());
          most = Math.max(most, worked() - start);
        }
      }
      return most;
    };
    expect(bestOf(msLimit(20), slowest, 20)).toBeLessThan(msLimit(20));
  }, 60_000);

  const isAtIt = ({ state, aim }: ReturnType<typeof chosen>, cell: number) => {
    const { x, z } = middleOf(cell);
    const { computer } = state;
    const yaw = Math.atan2(x - computer.x, z - computer.z);
    return Math.abs(Math.atan2(Math.sin(aim.yaw - yaw), Math.cos(aim.yaw - yaw))) < 0.1
      && [false, true].some((high) => Math.abs(solvePitch(computer, { x, y: HOVER + 1, z }, high) - aim.pitch) < 0.05);
  };

  it('has hell shoot one that hovers near itself when that is worth more than its shot at the player, and nobody else', () => {
    expect(isAtIt(chosen('hell', BESIDE, 20), BESIDE)).toBe(true);
    expect(isAtIt(chosen('hell', BESIDE, 5000), BESIDE)).toBe(false); // a shot at the player is worth more
    expect(isAtIt(chosen('hell', cellOf(48, 20), 20), cellOf(48, 20))).toBe(false); // too far off to hurt it
    expect(isAtIt(chosen('hard', BESIDE, 20), BESIDE)).toBe(false);
  });

  it('has hell reckon with the bomb of the first one near where the player was as it was drawn, and with those of the others near themselves', () => {
    const FAR = cellOf(14, 20);
    const near = cellOf(56, 26);
    const isShot = (...of: Parameters<typeof chosen>) => isAtIt(chosen(...of), BESIDE);
    for (const hp of [1, 5, 20]) {
      // In turn 6 only the bomb on its way is left before all of them move.
      expect(isShot('hell', BESIDE, hp, 6, { stood: FAR }), `${hp}`).toBe(false);
      expect(isShot('hell', BESIDE, hp, 6, { stood: near }), `${hp}`).toBe(true);
      expect(isShot('hell', BESIDE, hp, 6, { stood: near, stands: FAR }), `${hp}`).toBe(true);
      expect(isShot('hell', BESIDE, hp, 6, { stood: FAR, stands: near }), `${hp}`).toBe(false);
      // Those that it has yet to drop go by where the player is now.
      expect(isShot('hell', BESIDE, hp, 8, { stood: FAR }), `${hp}`).toBe(false);
      expect(isShot('hell', BESIDE, hp, 8, { stood: FAR, stands: near }), `${hp}`).toBe(true);
      expect(isShot('hell', BESIDE, hp, 6, { stood: FAR, up: [{ cell: FAR, bomb: near }, { cell: BESIDE, bomb: BESIDE }] }), `${hp}`).toBe(true);
    }
    // Nor does it know where that bomb comes down.
    for (const bomb of [FAR, near, BESIDE, 0]) expect(isShot('hell', BESIDE, 20, 6, { stood: FAR, up: [{ cell: BESIDE, bomb }] }), `${bomb}`).toBe(false);
    for (const bomb of [FAR, near, BESIDE, 0]) expect(isShot('hell', BESIDE, 20, 6, { stood: near, up: [{ cell: BESIDE, bomb }] }), `${bomb}`).toBe(true);
  });

  it('tells it of each draw where the player is then', () => {
    const noted: [turn: number, x: number, z: number][] = [];
    const { noteBombs } = Tactician.prototype;
    const spy = vi.spyOn(Tactician.prototype, 'noteBombs').mockImplementation(function (this: Tactician, ...of) {
      const { state } = this as unknown as { state: MatchState };
      noted.push([state.turnNumber, state.player.x, state.player.z]);
      noteBombs.apply(this, of);
    });
    try {
      const sim = createSim({ playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', map: 'airport', seed: 1, difficulty: 'hell' });
      const { state } = sim;
      const stood: typeof noted = [[1, state.player.x, state.player.z]];
      for (let i = 0; state.turnNumber < 6 && i < 60_000; i++) {
        for (const side of ['player', 'computer'] as const) state[side].hp = state[side].maxHp;
        const drives = state.turn === 'player' && state.phase === 'move';
        const before = state.turnNumber;
        sim.step(1 / 60, { x: 0, z: drives ? 0.5 : 0 });
        if (state.turnNumber > before && state.turnNumber % 2 === 1) stood.push([state.turnNumber, state.player.x, state.player.z]);
        if (drives && i % 60 === 59) {
          sim.endMove();
          sim.setAim(-Math.PI / 2, 0.6);
          sim.fire();
        }
      }
      expect(noted.map(([turn]) => turn)).toEqual([1, 3, 5]);
      expect(noted).toEqual(stood);
    } finally {
      spy.mockRestore();
    }
  });

  it('knows how many bombs one has yet to drop from its place before all of them move', () => {
    expect([2, 4, 6, 8].map((turn) => dropsLeft({ cell: 0, bomb: 1 }, turn))).toEqual([3, 2, 1, 3]);
    expect(dropsLeft({ cell: 0, bomb: null }, 6)).toBe(0);
  });
});

describe('a copy of a match with helicopters', () => {
  const setup = setupOf();
  const world = mapOf(setup);
  const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
  const takes = (s: Snapshot, then?: Snapshot) => isRead(s) && isCopyOf(s, setup, 'airport', world, then);
  type Loose = { up: { cell: number; bomb: number | null }[]; wrecks: { from: number; at: number | null; turn: number; lost: number; before: number }[]; next: number | null };
  const forged = (duel: Duel, change: (of: Loose, s: Snapshot) => void): Snapshot => {
    const s = copyOf(duel);
    change(s.state.helicopters as unknown as Loose, s);
    return s;
  };
  /** Turn 11, all three there and one of them shot down in turn 10. */
  function played() {
    const duel = match();
    until(duel, 10);
    const then = copyOf(duel);
    const { crater } = duel.state.terrain;
    const one = upIn(duel.state).find(({ cell }) => wreckCells(cell).every((under) => !crater[under]))!; // so that its wreck lies under it
    throwOnto(duel, 'computer', [above(one.cell)]);
    const down = copyOf(duel);
    until(duel, 11);
    return { duel, then, down };
  }

  it('is taken, and goes on alike', () => {
    const { duel, then, down } = played();
    expect(wrecksIn(duel.state)).toHaveLength(1);
    expect(upIn(duel.state)).toHaveLength(2);
    const s = copyOf(duel);
    expect([takes(then), takes(down), takes(down, then), takes(s), takes(s, then), takes(s, down)]).toEqual(Array(6).fill(true));
    const other = match();
    other.load(copyOf(duel));
    expect(other.hash()).toBe(duel.hash());
    for (let i = 0; i < 6; i++) {
      expect(next(other)).toEqual(next(duel));
      expect(other.hash()).toBe(duel.hash());
    }
  });

  it('is refused with a helicopter where none can be, near another one, or that has moved', () => {
    const { duel, then } = played();
    const [one, two] = upIn(duel.state);
    const near = (cell: number) => bombCells(world, world.barrages![0], cell, 13);
    const moveTo = (cell: number) => forged(duel, (of, s) => {
      of.up[0] = { cell, bomb: near(cell)[0] };
      s.state.salvos[0].cells = of.up.map(({ bomb }) => bomb!).sort((a, b) => a - b);
    });
    const places = new Set(placesOf(world));
    const built = world.buildings[0].cells[0];
    const beside = [...places].find((cell) => gap(cell, two.cell) < APART && cell !== two.cell)!;
    const free = [...places].find((cell) => gap(cell, two.cell) >= APART && gap(cell, one.cell) >= APART)!;
    expect(takes(moveTo(one.cell))).toBe(true);
    expect([takes(moveTo(built)), takes(moveTo(cellOf(6, 19))), takes(moveTo(beside))]).toEqual([false, false, false]);
    expect([takes(moveTo(free)), takes(moveTo(free), then)]).toEqual([true, false]); // only who knew where it was can tell
  });

  it('is refused with one too many or too few, or with the next one due at another time', () => {
    const { duel, then } = played();
    const add = (n: number) => forged(duel, (of, s) => {
      for (const cell of placesOf(world)) {
        if (of.up.length >= n) break;
        if (of.up.every((other) => gap(cell, other.cell) >= APART)) of.up.push({ cell, bomb: bombCells(world, world.barrages![0], cell, 13).at(-1)! });
      }
      s.state.salvos[0].cells = of.up.map(({ bomb }) => bomb!).sort((a, b) => a - b);
    });
    const few = forged(duel, (of, s) => {
      of.up.pop();
      s.state.salvos[0].cells = of.up.map(({ bomb }) => bomb!);
    });
    expect([takes(add(3)), takes(add(4)), isRead(add(4)), takes(few), takes(few, then)]).toEqual([false, false, false, false, false]);
    for (const due of [null, 11, 15, 1e6]) expect(takes(forged(duel, (of) => (of.next = due))), `${due}`).toBe(false);
  });

  it('is refused with a bomb farther than 5 blocks from its helicopter, or one that is not in the salvo', () => {
    const { duel, then } = played();
    const [{ cell, bomb }] = upIn(duel.state);
    const bombAt = (to: number) => forged(duel, (of, s) => {
      of.up[0].bomb = to;
      s.state.salvos[0].cells = of.up.map((one) => one.bomb!).sort((a, b) => a - b);
    });
    const far = targetsOf(world, world.barrages![0], 13).find((at) => gap(at, cell) > BOMB_REACH && gap(at, cell) <= BOMB_REACH + 1)!;
    const other = bombCells(world, world.barrages![0], cell, 13).find((at) => at !== bomb && at !== upIn(duel.state)[1].bomb)!;
    expect([takes(bombAt(bomb!)), takes(bombAt(far)), takes(bombAt(other)), takes(bombAt(other), copyOf(duel))]).toEqual([true, false, true, false]);
    expect(takes(forged(duel, (_, s) => (s.state.salvos[0].cells = [bomb!])))).toBe(false);
    expect(takes(forged(duel, (_, s) => (s.state.salvos = [])))).toBe(false);
    expect(takes(forged(duel, (of) => (of.up[0].bomb = null)))).toBe(false);
    expect(then.state.salvos).toHaveLength(1);
  });

  it('is refused with a wreck without a kill, or without its wreck', () => {
    const { duel, then, down } = played();
    const stand = (s: Snapshot, at: number) => {
      put(s, 'height', wreckCells(at), WRECK_TOP);
      put(s, 'kind', wreckCells(at), Block.Brick);
      put(s, 'crater', wreckCells(at), 0);
    };
    const { cell } = upIn(duel.state)[0];
    const one = { from: cell, at: cell, turn: 10, lost: 0, before: 0 };
    // One that hovers still, and one that nobody ever saw.
    expect(takes(forged(duel, (of, s) => (of.wrecks.push(one), stand(s, cell))))).toBe(false);
    // Who knows the beginning alone cannot tell this from one that was shot down in the turn before the one in which another one was. But one
    // Shell does not bring down two, and in this turn nothing has come down yet.
    const downIn = (turn: number) => forged(duel, (of, s) => {
      of.wrecks.splice(turn < 10 ? 0 : 1, 0, { ...one, turn });
      of.up.shift();
      s.state.salvos[0].cells = of.up.map(({ bomb }) => bomb!);
      stand(s, cell);
    });
    expect([takes(downIn(9)), takes(downIn(10)), takes(downIn(11))]).toEqual([true, false, false]);
    expect(takes(forged(duel, (of) => (of.wrecks = [])))).toBe(false);
    expect(takes(forged(duel, (of) => (of.wrecks[0].turn = 9)), then)).toBe(false);
    expect(takes(forged(duel, (of) => (of.wrecks[0].from += 1)), down)).toBe(false);
  });

  it('is refused with a wreck too far off, in pieces, or with other points than it can have', () => {
    const { duel, down } = played();
    const { at } = wrecksIn(duel.state)[0];
    expect(takes(forged(duel, (_, s) => put(s, 'height', [wreckCells(at!)[3]], OPEN_GROUND)))).toBe(false);
    expect(takes(forged(duel, (_, s) => put(s, 'kind', [wreckCells(at!)[3]], Block.Metal)))).toBe(false);
    expect(takes(forged(duel, (of) => (of.wrecks[0].at = null)))).toBe(false);
    expect(takes(forged(duel, (of) => (of.wrecks[0].lost = 1)))).toBe(false); // this turn's throw is still to come
    expect(takes(forged(duel, (of) => (of.wrecks[0].lost = 3)))).toBe(false); // and it stands
    expect(takes(forged(duel, (of) => (Object.assign(of.wrecks[0], { lost: 2, before: 2 }))), down)).toBe(false);
    const far = placesOf(world).find((cell) => gap(cell, wrecksIn(duel.state)[0].from) > WRECK_REACH + 3)!;
    expect(takes(forged(duel, (of, s) => {
      put(s, 'height', wreckCells(at!), OPEN_GROUND);
      for (const cell of wreckCells(at!)) put(s, 'kind', [cell], world.terrain.kind[cell]);
      put(s, 'height', wreckCells(far), WRECK_TOP);
      put(s, 'kind', wreckCells(far), Block.Brick);
      of.wrecks[0].at = far;
    }))).toBe(false);
  });

  it('is refused without any on this map, and with some on another one', () => {
    const { duel } = played();
    expect(takes(forged(duel, (_, s) => delete s.state.helicopters))).toBe(false);
    const other: MatchSetup = { ...setup, map: 'battlefield' };
    const s = copyOf(createDuel(duelOf(other)));
    expect(isCopyOf(s, other, 'battlefield')).toBe(true);
    s.state.helicopters = noHelicopters();
    expect(isCopyOf(s, other, 'battlefield')).toBe(false);
  });
});

describe('matches with helicopters on two devices', () => {
  const pickBy = (dice: () => number) => <T>(of: readonly T[]): T => of[Math.floor(dice() * of.length)];

  it('are taken at every moment, by who knows the beginning alone and by who knew an earlier one', () => {
    const seen = { down: 0, crushed: 0, hit: 0, gone: 0, beside: 0, over: 0 };
    for (let seed = 1; seed <= 32; seed++) {
      const dice = mulberry32(seed);
      const pick = pickBy(dice);
      const setup = setupOf(seed % 3 ? pick(SELECTABLE) : 'mangonel', pick(SELECTABLE), pick(SHELLS), seed);
      const world = mapOf(setup);
      const duel = createDuel(duelOf(setup));
      const { state } = duel;
      const known: Snapshot[] = [];
      let ways = STILL;
      for (let step = 0; state.turnNumber < 22 && state.phase !== 'over'; step++) {
        const { turn, phase } = state;
        const lasts = seed % 4 !== 0;
        if (lasts) for (const side of ['player', 'computer'] as const) if (state[side].id !== 'runner') state[side].hp = Math.max(state[side].hp, VEHICLES[state[side].id].maxHp);
        if (phase === 'aim' || (phase === 'move' && dice() < 0.02)) {
          duel.endMove(turn);
          if (dice() < 0.5) duel.changeShell(turn, pick(SHELLS));
          const up = upIn(state);
          const { yaw, pitch } = exactAim(state[turn], state[otherSide(turn)], state.playerShell, state.terrain);
          const standing = wrecksIn(state).filter(({ at, lost }) => at !== null && lost < 3);
          const goal = dice() < 0.5 && standing.length > 0 ? pick(standing).at! : null;
          if (goal !== null) {
            const { x, z } = middleOf(goal);
            duel.setAim(turn, Math.atan2(x - state[turn].x, z - state[turn].z), solvePitch(state[turn], { x, y: OPEN_GROUND + 1, z }, dice() < 0.5));
          } else duel.setAim(turn, ...(up.length > 0 && dice() < 0.7 ? aimAt(duel, turn, pick(up).cell, dice() < 0.4) : [yaw, pitch] as const));
          if (!duel.fire(turn)) duel.passTurn(turn);
        }
        if (step % 40 === 0) ways = { player: { x: dice() - 0.5, z: dice() - 0.5 }, computer: { x: dice() - 0.5, z: dice() - 0.5 } };
        const events = duel.step(1 / 60, ways);
        const downs = ofType(events, 'helicopterDown');
        seen.down += downs.length;
        seen.beside += downs.filter(({ from, at }) => at !== null && from !== at).length;
        seen.crushed += ofType(events, 'damage').filter(({ cause }) => cause === 'fell').length;
        const cells = new Set(wrecksIn(state).flatMap(({ at }) => (at === null ? [] : wreckCells(at))));
        seen.hit += ofType(events, 'buildingHit').filter((e) => cells.has(e.cells[0])).length;
        seen.gone += ofType(events, 'collapse').filter((e) => cells.has(e.cells[0])).length;
        if (upIn(state).length > HELICOPTERS_MAX) throw new Error('too many');
        if (step % 23 && downs.length === 0) continue;
        const s = copyOf(duel);
        const isWhole = readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null; // whatever is known
        for (const then of [undefined, ...known]) {
          if (!isWhole || !isCopyOf(s, setup, 'airport', world, then)) {
            throw new Error(`refused, seed ${seed}, step ${step}: ${JSON.stringify({ ...s, terrain: null })} THEN ${JSON.stringify({ ...then, terrain: null })}`);
          }
        }
        known.unshift(s);
        known.splice(6);
      }
      if (state.phase === 'over') {
        seen.over++;
        expect(isCopyOf(copyOf(duel), setup, 'airport', world, known[0]), `seed ${seed}`).toBe(true);
      }
    }
    expect(Object.entries(seen).filter(([, n]) => n < 1), JSON.stringify(seen)).toEqual([]);
    expect(seen.down).toBeGreaterThan(20);
  }, 480_000);

  /** Both devices of one match, whose sides shoot at the helicopters; the guest comes to differ in the first shot of its own from this turn on. */
  function both(seed: number, breaks: number | null) {
    const waiting: [to: number, m: SyncMessage][] = [];
    const copies: Snapshot[] = [];
    const dice = mulberry32(seed);
    const pick = pickBy(dice);
    const setup = setupOf(pick(SELECTABLE), pick(SELECTABLE), pick(SHELLS), seed);
    const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, setup, (m) => {
      waiting.push([1 - i, structuredClone(m)]);
      if (m.t === 'snap') copies.push(m.s);
    }));
    const told = [host, guest].map(listen);
    const { state } = host.rules;
    let broken = breaks === null;
    const wander = () => ({ x: dice() - 0.5, z: dice() - 0.5 });
    let ways = [wander(), wander()];
    for (let i = 0; state.turnNumber < 14 && state.phase !== 'over'; i++) {
      if (i > 60_000) throw new Error('no end');
      const mine = state.turn === 'player' ? host : guest;
      if (state.phase === 'aim' || (state.phase === 'move' && dice() < 0.02)) {
        mine.endMove();
        const up = upIn(state);
        // Each device has itself as 'player'; the yaw is that of the field all the same.
        const [yaw, pitch] = up.length > 0 && dice() < 0.4 ? aimAt(host.rules, state.turn, pick(up).cell) : [dice() * 6 - 3, 1];
        mine.setAim(yaw, pitch);
        if (!mine.fire()) mine.passTurn();
      }
      if (i % 40 === 0) ways = [wander(), wander()];
      host.step(1 / 60, ways[0]);
      guest.step(1 / 60, ways[1]);
      for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
      if (!broken && breaks !== null && guest.rules.state.turnNumber >= breaks && guest.rules.state.turn === 'computer' && guest.rules.state.phase === 'flight') {
        guest.rules.state.player.hp -= 1;
        broken = true;
      }
    }
    for (let i = 0; i < 120; i++) {
      host.step(1 / 60, IDLE);
      guest.step(1 / 60, IDLE);
      for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
    }
    return { host, guest, copies, isBroken: broken && breaks !== null, told: told.map((of) => of()) };
  }

  it('come to the same, with a repair while they hover and without one', () => {
    let down = 0;
    let hovering = 0;
    for (let seed = 1; seed <= 12; seed++) {
      for (const breaks of [null, 2, 4]) {
        const { host, guest, copies, isBroken, told } = both(seed, breaks);
        expect([seed, breaks, guest.repairs, copies.length]).toEqual([seed, breaks, ...(isBroken ? [1, 1] : [0, 0])]);
        hovering += copies.filter(({ state }) => state.helicopters!.up.length > 0).length;
        expect(guest.rules.hash(), `${seed}`).toBe(host.rules.hash());
        const [mine, theirs] = told.map((events) => events.filter(({ type }) => type.startsWith('helicopter')));
        expect(theirs, `${seed}`).toEqual(mine);
        down += ofType(told[0], 'helicopterDown').length;
      }
    }
    expect(down).toBeGreaterThan(5);
    expect(hovering).toBeGreaterThan(3);
  }, 120_000);
});
