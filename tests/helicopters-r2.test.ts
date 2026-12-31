// More of the helicopters of the Airport: that what is shown and reckoned of a shot that passes close by one is what the match makes of it, where
// they come and where their wrecks lie on ground that has been fought over, and what hell makes of one over itself.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, MUZZLE_SPEED, type Helicopter, type MatchState, type ShellId, type Side, type SimEvent, type Vec3, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { duelOf, isCopyOf, mapOf, type MatchSetup, PROTOCOL, readMessage, type SyncMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot, VEHICLES } from '../src/sim';
import { direction, launchPoint, scale, solvePitch, traceBeam, traceTicks } from '../src/sim/ballistics';
import { isUnderHull } from '../src/sim/collapse';
import type { Aim } from '../src/sim/computer';
import type { Arena } from '../src/sim/damage';
import { WIDEST_RADIUS } from '../src/sim/footing';
import { bombCells, crushedBy, HOVER, HOVER_TOP, noHelicopters, placesOf, restsUnder, runHelicopters, under, wreckCells, wreckPlacesOf, WRECK_REACH, WRECK_TOP } from '../src/sim/helicopters';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { PELLET_PITCH_SPREAD, PELLET_YAW_SPREAD, traceBomb } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { cellAt, digCrater, generateMap, middleOf, standing, startsOf } from '../src/sim/terrain';
import * as trig from '../src/sim/trig';
import { distanceToCell, refreshVehicle } from '../src/sim/vehicle';
import { flyFirst, IDLE, listen, ofType, runUntil, stepWhile, throwOnto } from './helpers';
import { cellOf } from './range';
import { SELECTABLE } from './script';
import { copyOf, put } from './tamper';

afterEach(() => vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const SHELLS: readonly ShellId[] = ['lance', 'boulder', 'rooster', 'shell', 'beam', 'bomb1910', 'molotov', 'mjolnir', 'sword'];

const setupOf = (player: VehicleId, computer: VehicleId, shell: ShellId, seed: number): MatchSetup => ({
  seed, map: 'airport', host: 'player', delay: 6, player: { vehicle: player, shell }, computer: { vehicle: computer, shell },
});
const match = (player: VehicleId = 'howitzer', computer: VehicleId = 'howitzer', shell: ShellId = 'shell', seed = 1): Duel => createDuel(duelOf(setupOf(player, computer, shell, seed)));
const upIn = ({ helicopters }: Pick<MatchState, 'helicopters'>): readonly Helicopter[] => helicopters!.up;
const wrecksIn = ({ helicopters }: Pick<MatchState, 'helicopters'>) => helicopters!.wrecks;
const alone = (state: MatchState, ...cells: number[]) => {
  state.helicopters = { ...noHelicopters(), wrecks: state.helicopters!.wrecks, up: cells.map((cell) => ({ cell, bomb: null })), next: null };
  state.salvos = [];
};
const above = (cell: number) => ({ ...middleOf(cell), y: HOVER_TOP + 0.05, vel: { x: 0, y: -3, z: 0 } });
const place = (state: MatchState, side: Side, at: { x: number; z: number }) => {
  Object.assign(state[side], at);
  refreshVehicle(state[side], state.terrain);
};
const pickBy = (dice: () => number) => <T>(of: readonly T[]): T => of[Math.floor(dice() * of.length)];
/** Ends the turn with a shot at nothing; nobody loses anything. */
function next(duel: Duel): SimEvent[] {
  const { state } = duel;
  const { turnNumber, turn } = state;
  const events: SimEvent[] = [];
  state.quietTurns = 0;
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
const until = (duel: Duel, turn: number): void => {
  while (duel.state.turnNumber < turn) next(duel);
};

describe('a shot that passes close by a helicopter', () => {
  const AT = cellOf(34, 23);
  const { x: X, z: Z } = middleOf(AT);
  const isOnIt = ({ x, y, z }: Vec3): boolean => (
    Math.abs(x - X) < 1.5 + 1e-6 && Math.abs(z - Z) < 2.5 + 1e-6 && y > HOVER - 1e-6 && y < HOVER_TOP + 1e-6
  );

  /** A match before the shot of this vehicle, to be begun again and again. */
  function range(vehicle: VehicleId, shell: ShellId) {
    const duel = match(vehicle, 'howitzer', shell);
    const { state } = duel;
    alone(state, AT);
    duel.endMove('player');
    const from = copyOf(duel);
    const me = state.player;
    const angles = (to: Vec3, high: boolean): Aim => ({
      yaw: Math.atan2(to.x - me.x, to.z - me.z),
      pitch: shell === 'beam' ? Math.atan2(to.y - me.y - VEHICLES[me.id].pivot[1], Math.hypot(to.x - me.x, to.z - me.z)) : solvePitch(me, to, high),
    });
    const preview = ({ yaw, pitch }: Aim) => {
      duel.setAim('player', yaw, pitch);
      return duel.preview('player');
    };
    /** Where the first one of the throw ends, a beam where it does. */
    const live = ({ yaw, pitch }: Aim): { place: Vec3; isDown: boolean } => {
      duel.load(structuredClone(from));
      duel.setAim('player', yaw, pitch);
      if (!duel.fire('player')) throw new Error('no shot');
      if (shell !== 'beam') {
        const { place: at } = flyFirst(state, () => duel.step(1 / 60, STILL));
        duel.load(structuredClone(from));
        return { place: at, isDown: isOnIt(at) };
      }
      const [{ to }] = ofType(duel.step(1 / 60, STILL), 'beam');
      const isDown = upIn(state).length === 0;
      duel.load(structuredClone(from));
      return { place: to, isDown };
    };
    return { angles, preview, live };
  }

  it.each(SHELLS)('ends with %s where the line of aim does, to the last digit: 240 at the edges of its box', (shell) => {
    const seen = { on: 0, off: 0 };
    const dice = mulberry32(SHELLS.indexOf(shell) + 1);
    for (const vehicle of ['trebuchet', 'howitzer'] as const) {
      const { angles, preview, live } = range(vehicle, shell);
      const ends = (aim: Aim) => isOnIt(preview(aim).points.at(-1)!);
      for (let n = 0; n < 20; n++) {
        const high = shell !== 'beam' && shell !== 'bomb1910' && n % 2 === 1; // that one goes off before it is back down
        // From an aim that hits its middle to one that passes well beside, over or under it: somewhere between them is the edge.
        let hit = angles({ x: X, y: HOVER + 1, z: Z }, high);
        const [across, up] = [(dice() - 0.5) * 12, (dice() - 0.5) * 8];
        let miss = angles({ x: X, y: HOVER + 1 + (Math.abs(up) < 2 ? 3 * Math.sign(up) : up), z: Z + (n % 4 < 2 ? across : 6 * Math.sign(across)) }, high);
        if (!ends(hit)) throw new Error(`${vehicle} ${n}: not even its middle`);
        if (ends(miss)) miss = { ...hit, yaw: hit.yaw + 0.5 };
        const between = (share: number): Aim => ({ yaw: hit.yaw + (miss.yaw - hit.yaw) * share, pitch: hit.pitch + (miss.pitch - hit.pitch) * share });
        for (let i = 0; i < 44; i++) {
          const middle = between(0.5);
          if (ends(middle)) hit = middle;
          else miss = middle;
        }
        for (const [aim, off] of [[hit, 0], [miss, 0], [hit, -3e-6], [miss, 3e-6], [hit, 2e-5], [miss, -2e-5]] as const) {
          const one = { yaw: aim.yaw, pitch: aim.pitch + off };
          const { points, landing } = preview(one);
          const { place: at, isDown } = live(one);
          const say = `${vehicle} ${n}: ${one.yaw} ${one.pitch}`;
          expect(isOnIt(points.at(-1)!), say).toBe(isDown);
          seen[isDown ? 'on' : 'off'] += 1;
          if (!isDown && !landing) continue;
          const shown = landing ?? points.at(-1)!;
          expect(Math.hypot(shown.x - at.x, shown.y - at.y, shown.z - at.z), say).toBeLessThan(1e-9);
        }
      }
    }
    expect(seen.on + seen.off).toBe(240);
    expect(Math.min(seen.on, seen.off)).toBeGreaterThan(60);
  }, 120_000);

  it('is on the very same side of it as a 1910 bomb and as a shell, which fly alike', () => {
    const [shell, bomb] = (['shell', 'bomb1910'] as const).map((one) => range('trebuchet', one));
    let checked = 0;
    for (let n = 0; n < 12; n++) {
      const yaw = shell.angles({ x: X, y: 0, z: Z - 2 + n / 3 }, false).yaw;
      let [low, over] = [shell.angles({ x: X, y: HOVER + 1, z: Z }, false).pitch, shell.angles({ x: X, y: HOVER_TOP + 2, z: Z }, false).pitch];
      for (let i = 0; i < 40; i++) {
        const middle = (low + over) / 2;
        if (shell.live({ yaw, pitch: middle }).isDown) low = middle;
        else over = middle;
      }
      for (const off of [0, 1e-7, 5e-7, 1e-6, 2e-6, 4e-6, 6e-6]) {
        const aim = { yaw, pitch: over + off };
        expect(bomb.live(aim).isDown, `${n}: ${off}`).toBe(shell.live(aim).isDown);
        checked += 1;
      }
    }
    expect(checked).toBe(84);
  }, 60_000);

  it('has its line drawn all the way to it for any vehicle, and else half of it as ever', () => {
    for (const shell of SHELLS) {
      const { angles, preview } = range('howitzer', shell);
      const at = preview(angles({ x: X, y: HOVER + 1, z: Z }, false));
      expect([shell, isOnIt(at.points.at(-1)!), at.landing]).toEqual([shell, true, null]);
      const beside = preview(angles({ x: X, y: HOVER + 1, z: Z + 8 }, false));
      const { points } = beside;
      if (shell !== 'beam') expect(points.at(-1)!.y, shell).toBeGreaterThan(OPEN_GROUND + 3); // up in the air still
      expect(beside.landing).toBeNull();
    }
  });
});

describe('a helicopter that comes to ground that has been fought over', () => {
  const PLACES = placesOf(generateMap('airport', mulberry32(1)));
  /** Craters on all that is under any place, but for those under the places that are `left`. */
  function dig({ state }: Pick<Duel, 'state'>, places: readonly number[], left: readonly number[]): void {
    const spared = new Set(left.flatMap(under));
    const { height, kind, crater } = state.terrain;
    for (const cell of places.flatMap(under)) if (!spared.has(cell)) [height[cell], kind[cell], crater[cell]] = [OPEN_GROUND - 1, Block.Scorched, 1];
    for (const side of ['player', 'computer'] as const) refreshVehicle(state[side], state.terrain);
  }
  const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;

  it('hovers over none of its craters and none of its wrecks', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const duel = match('howitzer', 'howitzer', 'shell', seed);
      const { state } = duel;
      const dice = mulberry32(seed);
      const left = Array.from({ length: 12 }, () => pickBy(dice)(PLACES));
      dig(duel, PLACES, left);
      const lying = left[0];
      for (const cell of wreckCells(lying)) [state.terrain.height[cell], state.terrain.kind[cell]] = [WRECK_TOP, Block.Brick];
      alone(state);
      state.helicopters = { up: [], wrecks: [{ from: lying, at: lying, turn: 1, lost: 0, before: 0 }], next: 3 };
      const { height, crater } = structuredClone(state.terrain);
      until(duel, 3);
      const [{ cell }] = upIn(state);
      for (const one of under(cell)) expect([height[one], crater[one]], `seed ${seed}`).toEqual([OPEN_GROUND, 0]);
    }
  });

  it('changes its place on hell only for one that is clear, and stays when there is none', () => {
    const seen = { moved: 0, stayed: 0 };
    for (let seed = 1; seed <= 40; seed++) {
      const { state } = createSim({ playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', map: 'airport', seed, difficulty: 'hell' });
      const pick = pickBy(mulberry32(seed));
      const world = generateMap('airport', mulberry32(seed));
      const places = placesOf(world);
      const left = seed % 4 === 0 ? [] : Array.from({ length: 6 }, () => pick(places));
      const at = pick(places);
      alone(state, at);
      dig({ state }, places, left);
      const { height, crater } = state.terrain;
      state.turnNumber = 7;
      runHelicopters({ state, world: { ...world, terrain: state.terrain }, rng: mulberry32(seed), emit: () => {} } as Arena);
      const [{ cell }] = upIn(state);
      if (cell === at) seen.stayed += 1;
      else {
        seen.moved += 1;
        for (const one of under(cell)) expect([height[one], crater[one]], `seed ${seed}`).toEqual([OPEN_GROUND, 0]);
      }
    }
    expect(seen).toEqual({ moved: 30, stayed: 10 });
  });

  it('comes a round later as long as there is no place for it, and a copy of that is taken, but not of one that had a place', () => {
    const setup = setupOf('howitzer', 'howitzer', 'shell', 1);
    const world = mapOf(setup);
    const duel = match();
    const { state } = duel;
    const free = cellOf(38, 24);
    alone(state);
    state.helicopters = { up: [], wrecks: [], next: 3 };
    dig(duel, PLACES, []);
    until(duel, 2);
    const then = copyOf(duel);
    for (const [turn, due] of [[3, 5], [4, 5], [5, 7], [9, 11]]) {
      until(duel, turn);
      expect([turn, upIn(state), state.helicopters!.next]).toEqual([turn, [], due]);
      const s = copyOf(duel);
      expect([isRead(s), isCopyOf(s, setup, 'airport', world, then)], `turn ${turn}`).toEqual([true, true]);
      for (const other of [due - 1, due + 1, due + 2, null]) {
        s.state.helicopters!.next = other;
        expect(isCopyOf(s, setup, 'airport', world, then), `turn ${turn}, ${other}`).toBe(false);
      }
    }
    // With a single place left it comes there. One that has it wait all the same is no copy, nor is one that has it over a crater.
    const { height, kind, crater } = state.terrain;
    for (const cell of under(free)) [height[cell], kind[cell], crater[cell]] = [OPEN_GROUND, world.terrain.kind[cell], 0];
    const before = copyOf(duel);
    until(duel, 11);
    expect([upIn(state).map(({ cell }) => cell), state.helicopters!.next]).toEqual([[free], 15]);
    const s = copyOf(duel);
    expect(isCopyOf(s, setup, 'airport', world, before)).toBe(true);
    const waiting = structuredClone(s);
    waiting.state.helicopters = { up: [], wrecks: [], next: 13 };
    waiting.state.salvos = [];
    expect(isCopyOf(waiting, setup, 'airport', world, before)).toBe(false);
    const overCrater = structuredClone(s);
    const beside = free + 1;
    expect([PLACES.includes(beside), under(beside).some((cell) => crater[cell] === 1)]).toEqual([true, true]);
    const [salvo] = overCrater.state.salvos;
    const bomb = bombCells(world, world.barrages![0], beside, salvo.lands)[0];
    overCrater.state.helicopters = { ...overCrater.state.helicopters!, up: [{ cell: beside, bomb }] };
    salvo.cells = [bomb];
    expect(isCopyOf(overCrater, setup, 'airport', world, before)).toBe(false);
    // It is refused for that crater alone: without it in either of them it is taken.
    const clear = structuredClone([overCrater, before]);
    for (const one of clear) {
      for (const cell of under(beside)) {
        put(one, 'height', [cell], OPEN_GROUND);
        put(one, 'kind', [cell], world.terrain.kind[cell]);
        put(one, 'crater', [cell], 0);
      }
    }
    expect(isCopyOf(clear[0], setup, 'airport', world, clear[1])).toBe(true);
    // The third one waits while the two before it leave no room.
    alone(state, free);
    state.helicopters = { ...state.helicopters!, up: [{ cell: free, bomb: null }], next: 13 };
    const alike = copyOf(duel);
    alike.state.helicopters!.up = upIn(s.state);
    alike.state.salvos = s.state.salvos;
    duel.load(structuredClone(alike));
    until(duel, 13);
    expect([upIn(state).length, state.helicopters!.next]).toEqual([1, 15]);
    expect(isCopyOf(copyOf(duel), setup, 'airport', world, alike)).toBe(true);
  });

  it('is not taken for one that waits when the ground is clear', () => {
    const setup = setupOf('howitzer', 'howitzer', 'shell', 1);
    const world = mapOf(setup);
    const duel = match();
    until(duel, 4);
    const then = copyOf(duel);
    until(duel, 5);
    const s = copyOf(duel);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(true);
    const gone = upIn(s.state)[1];
    s.state.helicopters = { ...s.state.helicopters!, up: upIn(s.state).slice(0, 1), next: 7 };
    s.state.salvos[0].cells = s.state.salvos[0].cells.filter((cell) => cell !== gone.bomb);
    expect([isCopyOf(s, setup, 'airport', world, then), isCopyOf(s, setup, 'airport', world)]).toEqual([false, false]);
  });

  /** The few places that are left on this field, so that one comes at once, one waits and one finds none at all. */
  const spots = (seed: number): number[] => {
    const dice = mulberry32(seed * 7);
    return Array.from({ length: seed % 4 }, () => pickBy(dice)(PLACES)).flatMap((cell) => PLACES.filter((one) => Math.abs((one % MAP_W) - (cell % MAP_W)) < 3 && Math.abs(one - cell) < 3 * MAP_W));
  };

  it('is taken by the other device at every moment of 24 matches on such ground', () => {
    const seen = { waited: 0, came: 0, down: 0, nowhere: 0 };
    for (let seed = 1; seed <= 24; seed++) {
      const dice = mulberry32(seed);
      const pick = pickBy(dice);
      const setup = setupOf(pick(SELECTABLE), pick(SELECTABLE), pick(SHELLS), seed);
      const world = mapOf(setup);
      const duel = createDuel(duelOf(setup));
      const { state } = duel;
      alone(state);
      state.helicopters = { up: [], wrecks: [], next: 3 };
      dig(duel, placesOf(world), spots(seed).filter((cell) => placesOf(world).includes(cell)));
      const known: Snapshot[] = [];
      for (let step = 0; state.turnNumber < 24 && state.phase !== 'over'; step++) {
        const { turn, phase } = state;
        for (const side of ['player', 'computer'] as const) if (state[side].id !== 'runner' && state[side].id !== 'runnerBike') state[side].hp = state[side].maxHp;
        if (phase === 'aim' || (phase === 'move' && dice() < 0.05)) {
          duel.endMove(turn);
          if (dice() < 0.5) duel.changeShell(turn, pick(SHELLS));
          const up = upIn(state);
          const { x, z } = middleOf(up.length > 0 && dice() < 0.6 ? pick(up).cell : cellAt(dice() * MAP_W, dice() * MAP_D));
          duel.setAim(turn, Math.atan2(x - state[turn].x, z - state[turn].z), solvePitch(state[turn], { x, y: HOVER + 1, z }, dice() < 0.4));
          if (!duel.fire(turn)) duel.passTurn(turn);
        }
        const { turnNumber, helicopters: was } = state;
        const events = duel.step(1 / 60, STILL);
        const downs = ofType(events, 'helicopterDown');
        seen.down += downs.length;
        seen.nowhere += downs.filter(({ at }) => at === null).length;
        seen.came += ofType(events, 'helicopterArrived').length;
        if (state.turnNumber !== turnNumber && was!.next === state.turnNumber && ofType(events, 'helicopterArrived').length === 0) seen.waited += 1;
        if (step % 41 && downs.length === 0 && known.length > 0) continue;
        const s = copyOf(duel);
        const isWhole = isRead(s); // whatever is known, the first of a match too
        if (!isWhole) throw new Error(`not read, seed ${seed}, step ${step}`);
        for (const then of known) if (!isCopyOf(s, setup, 'airport', world, then)) throw new Error(`refused, seed ${seed}, step ${step}: ${JSON.stringify({ ...s, terrain: null })}`);
        known.unshift(s);
        known.splice(5);
      }
    }
    expect(Object.entries(seen).filter(([, n]) => n < 5), JSON.stringify(seen)).toEqual([]);
  }, 180_000);

  it('comes to the same on two devices of 12 matches on such ground, with a repair in each', () => {
    let waited = 0;
    let repairs = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const waiting: [to: number, m: SyncMessage][] = [];
      const dice = mulberry32(seed);
      const pick = pickBy(dice);
      const setup = setupOf(pick(SELECTABLE), pick(SELECTABLE), pick(SHELLS), seed);
      const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, setup, (m) => void waiting.push([1 - i, structuredClone(m)])));
      const places = placesOf(mapOf(setup));
      for (const { rules } of [host, guest]) {
        alone(rules.state);
        rules.state.helicopters = { up: [], wrecks: [], next: 3 };
        dig(rules, places, spots(seed).filter((cell) => places.includes(cell)));
      }
      const told = [host, guest].map(listen);
      const { state } = host.rules;
      let broken = false;
      for (let i = 0; state.turnNumber < 14 && state.phase !== 'over'; i++) {
        if (i > 60_000) throw new Error('no end');
        const mine = state.turn === 'player' ? host : guest;
        if (state.phase === 'aim' || (state.phase === 'move' && dice() < 0.05)) {
          mine.endMove();
          const up = upIn(state);
          const { x, z } = middleOf(up.length > 0 ? pick(up).cell : cellOf(20, 20));
          mine.setAim(Math.atan2(x - state[state.turn].x, z - state[state.turn].z), solvePitch(state[state.turn], { x, y: HOVER + 1, z }, dice() < 0.4));
          if (!mine.fire()) mine.passTurn();
        }
        const { turnNumber, helicopters: was } = state;
        host.step(1 / 60, IDLE);
        guest.step(1 / 60, IDLE);
        if (state.turnNumber > turnNumber && was!.next === state.turnNumber && state.helicopters!.next === state.turnNumber + 2) waited += 1;
        for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
        if (!broken && guest.rules.state.turnNumber >= 4 && guest.rules.state.turn === 'computer' && guest.rules.state.phase === 'flight') {
          guest.rules.state.player.hp -= 1;
          broken = true;
        }
      }
      for (let i = 0; i < 120; i++) {
        host.step(1 / 60, IDLE);
        guest.step(1 / 60, IDLE);
        for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
      }
      expect([seed, guest.repairs]).toEqual([seed, broken ? 1 : 0]);
      repairs += guest.repairs;
      expect(guest.rules.hash(), `seed ${seed}`).toBe(host.rules.hash());
      const [mine, theirs] = told.map((of) => of().filter(({ type }) => type.startsWith('helicopter')));
      expect(theirs, `seed ${seed}`).toEqual(mine);
    }
    expect(waited).toBeGreaterThan(5);
    expect(repairs).toBeGreaterThan(8);
  }, 120_000);
});

describe('a wreck', () => {
  /** Where a hull of this radius gets to from a cell, reckoned anew: as pathExists() has it. */
  function reachOf({ terrain }: MatchState, from: number, r: number): Set<number> {
    const fits = standing(terrain, r);
    const reached = new Set([from]);
    for (const cell of reached) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const [x, z] = [(cell % MAP_W) + dx, Math.floor(cell / MAP_W) + dz];
        const to = z * MAP_W + x;
        if (x < 0 || x >= MAP_W || z < 0 || z >= MAP_D || reached.has(to) || terrain.height[to] > terrain.height[cell] + 1 || !fits(x, z)) continue;
        reached.add(to);
      }
    }
    return reached;
  }
  const STARTS = Object.values(startsOf(generateMap('airport', mulberry32(1)))).map(({ x, z }) => cellAt(x, z));
  /** Everybody who counts, with room for the widest hull. What each still gets to with its own, step by step, see helicopters-r3.test.ts. */
  const whoIn = (state: MatchState): [cell: number, r: number][] => [
    ...STARTS.map((cell): [number, number] => [cell, WIDEST_RADIUS]),
    ...[state.player, state.computer].map((v): [number, number] => [cellAt(v.x, v.z), WIDEST_RADIUS]),
  ];
  /** Where each of those gets to, with the ground as it is. */
  const look = (state: MatchState) => {
    const height = state.terrain.height.slice();
    return whoIn(state).map(([cell, r]) => ({ cell, r, height, reached: reachOf(state, cell, r) }));
  };
  /** Whom a wreck on these cells has shut in: who does not get any more to where the hull still fits, but for where that is over the wreck, or gets nowhere. */
  const shutIn = (state: MatchState, before: ReturnType<typeof look>, wreck: readonly number[]): string[] => before.flatMap(({ cell, r, height, reached }) => {
    const [now, fits] = [reachOf(state, cell, r), standing(state.terrain, r)];
    const isOver = (one: number) => wreck.some((own) => distanceToCell(middleOf(one).x, middleOf(one).z, own % MAP_W, Math.floor(own / MAP_W)) < r);
    if (isOver(cell)) return []; // so wide a hull is not there: how the one that is gets off, helicopters-r3.test.ts tells
    const lost = [...reached].filter((one) => one !== cell && !now.has(one) && !isOver(one) && state.terrain.height[one] === height[one] && fits(one % MAP_W, Math.floor(one / MAP_W)));
    return lost.length > 0 || (reached.size > 1 && now.size === 1) ? [`${cell} with ${r}: ${lost.length} of ${reached.size}`] : [];
  });

  /** A field after a long fight: craters, and here and there a wall or a ditch too deep to get over, with both somewhere on it. */
  function fought(seed: number, dice: () => number): Duel {
    const pick = pickBy(dice);
    const duel = match(pick(SELECTABLE), pick(SELECTABLE), 'shell', seed);
    const { state } = duel;
    const world = generateMap('airport', mulberry32(seed));
    alone(state);
    for (let i = 0; i < 4 + dice() * 14; i++) {
      const [x, z] = [dice() * MAP_W, dice() * MAP_D];
      if (dice() < 0.5) digCrater({ ...world, terrain: state.terrain }, x, z, dice() < 0.5, undefined, undefined, OPEN_GROUND);
      else {
        const [wide, deep] = dice() < 0.5 ? [1, 4 + dice() * 16] : [4 + dice() * 16, 1];
        const isWall = dice() < 0.5;
        for (let cz = Math.floor(z); cz < Math.min(MAP_D, z + deep); cz++) {
          for (let cx = Math.floor(x); cx < Math.min(MAP_W, x + wide); cx++) {
            const cell = cz * MAP_W + cx;
            if (state.terrain.height[cell] !== OPEN_GROUND) continue;
            if (isWall) [state.terrain.height[cell], state.terrain.kind[cell]] = [OPEN_GROUND + 3, Block.Brick];
            else [state.terrain.height[cell], state.terrain.kind[cell], state.terrain.crater[cell]] = [OPEN_GROUND - 2, Block.Scorched, 1];
          }
        }
      }
    }
    for (const side of ['player', 'computer'] as const) {
      const fits = standing(state.terrain, VEHICLES[state[side].id].radius);
      for (let i = 0; i < 200; i++) {
        const cell = cellAt(dice() * MAP_W, dice() * MAP_D);
        if (!fits(cell % MAP_W, Math.floor(cell / MAP_W))) continue;
        const { x, z } = middleOf(cell);
        place(state, side, { x: x + dice() * 0.9 - 0.45, z: z + dice() * 0.9 - 0.45 });
        break;
      }
    }
    return duel;
  }

  it('lies in 240 kills on such fields near by where it shuts nobody in, never in a crater, and on the same one on both devices', () => {
    const seen = { straight: 0, beside: 0, none: 0, spared: 0, fifth: 0, givenUp: 0 };
    const passed = { all: 0, doubtful: 0 }; // places nearer by; who drives along the edges between cells may need more than the middles of them tell of
    for (let seed = 1; seed <= 40; seed++) {
      const dice = mulberry32(seed * 11);
      const duel = fought(seed, dice);
      const { state } = duel;
      const places = placesOf(generateMap('airport', mulberry32(seed)));
      const other = match(state.player.id, state.computer.id, 'shell', seed);
      for (let n = 0; n < 6; n++) {
        const who = pickBy(dice)([state.player, state.computer]);
        const near = places.filter((cell) => trig.hypot(middleOf(cell).x - who.x, middleOf(cell).z - who.z) < 7);
        const from = pickBy(dice)(dice() < 0.7 && near.length > 0 ? near : places);
        alone(state, from);
        const before = look(state);
        const { height, crater } = structuredClone(state.terrain);
        const taken = new Set(wrecksIn(state).flatMap(({ at }) => (at === null ? [] : wreckCells(at))));
        const vehicles = [{ ...state.player }, { ...state.computer }];
        other.load(copyOf(duel));
        const [events] = [duel, other].map((one) => {
          for (const side of ['player', 'computer'] as const) one.state[side].hp = one.state[side].maxHp;
          return throwOnto(one, state.turn, [above(from)]);
        });
        expect(other.hash(), `seed ${seed}, ${n}`).toBe(duel.hash());
        const [{ at, cells }] = ofType(events, 'helicopterDown');
        const after = new Set(cells);
        for (const cell of cells) expect([height[cell], crater[cell], taken.has(cell)], `seed ${seed}, ${n}`).toEqual([OPEN_GROUND, 0, false]);
        // It stands there now with nothing else changed but that: who gets where is looked at with it, and with it on each place nearer by.
        const isRight = (cell: number | null) => {
          const now = { ...state, terrain: { ...state.terrain, height: height.slice() } };
          for (const one of cell === null ? [] : wreckCells(cell)) now.terrain.height[one] = WRECK_TOP;
          return shutIn(now, before, cell === null ? [] : wreckCells(cell));
        };
        expect(isRight(at), `seed ${seed}, ${n}`).toEqual([]);
        const gap = (cell: number) => ((cell % MAP_W) - (from % MAP_W)) ** 2 + (Math.floor(cell / MAP_W) - Math.floor(from / MAP_W)) ** 2;
        const nearer = wreckPlacesOf(mapOf(setupOf('howitzer', 'howitzer', 'shell', seed))).filter((cell) => gap(cell) <= WRECK_REACH ** 2 && (at === null || gap(cell) < gap(at) || (gap(cell) === gap(at) && cell < at)))
          .filter((cell) => wreckCells(cell).every((one) => height[one] === OPEN_GROUND && !crater[one] && !taken.has(one) && !isUnderHull(vehicles, one)));
        // A search that is given up has told of none of them.
        const isGivenUp = at === null && restsUnder({ ...mapOf(setupOf('howitzer', 'howitzer', 'shell', seed)), terrain: state.terrain }, state.helicopters!.wrecks.slice(0, -1), from, Infinity)(vehicles) !== null;
        if (!isGivenUp) {
          passed.all += nearer.length;
          passed.doubtful += nearer.filter((cell) => isRight(cell).length === 0).length;
        } else seen.givenUp += 1;
        seen[at === from ? 'straight' : at === null ? 'none' : 'beside'] += 1;
        if (nearer.length > 0) seen.spared += 1;
        if (at !== null && nearer.length >= 4) seen.fifth += 1;
        expect(after.size).toBe(at === null ? 0 : 10);
        until(duel, state.turnNumber + 1);
      }
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3), JSON.stringify(seen)).toEqual([]);
    expect(passed.doubtful / passed.all, JSON.stringify(passed)).toBeLessThan(0.5);
  }, 180_000);

  it('fills no crater under where its helicopter hovered', () => {
    const duel = match();
    const { state } = duel;
    const from = cellOf(38, 24);
    alone(state, from);
    const dug = [from, from + 1];
    for (const cell of dug) [state.terrain.height[cell], state.terrain.kind[cell], state.terrain.crater[cell]] = [OPEN_GROUND - 1, Block.Scorched, 1];
    throwOnto(duel, 'player', [above(from)]);
    expect(dug.map((cell) => [state.terrain.height[cell], state.terrain.crater[cell]])).toEqual([[OPEN_GROUND - 1, 1], [OPEN_GROUND - 1, 1]]);
    const { at } = wrecksIn(state)[0];
    expect(at).not.toBeNull();
    expect(wreckCells(at!).filter((cell) => state.terrain.crater[cell])).toEqual([]);
  });

  it('leaves a vehicle its only way out, also when that led to the other one no more', () => {
    const duel = match('howitzer', 'howitzer');
    const { state } = duel;
    const wall = (x0: number, x1: number, z0: number, z1: number) => {
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) [state.terrain.height[cellOf(x, z)], state.terrain.kind[cellOf(x, z)]] = [OPEN_GROUND + 3, Block.Brick];
    };
    // The field is cut in two between them. The player is in a yard whose one gate is under the helicopter.
    wall(44, 44, 0, MAP_D - 1);
    wall(12, 21, 13, 13);
    wall(12, 21, 27, 27);
    wall(12, 12, 13, 27);
    wall(21, 21, 13, 14);
    wall(21, 21, 20, 27);
    place(state, 'player', { x: 16.5, z: 20.5 });
    const gate = cellOf(22, 17);
    expect(placesOf(generateMap('airport', mulberry32(1)))).toContain(gate);
    alone(state, gate);
    const before = look(state);
    const own = before[2].reached.size;
    expect(own).toBeGreaterThan(200); // it gets out
    throwOnto(duel, 'player', [above(gate)]);
    const [{ at }] = wrecksIn(state);
    expect(at).not.toBeNull();
    expect(shutIn(state, before, wreckCells(at!))).toEqual([]);
  });
});

describe('hell and a helicopter near itself', () => {
  const brainOf = (state: MatchState, seed = 3) => new Tactician('hell', state, mulberry32(seed), generateMap('airport', mulberry32(1)).ground, []);
  const facing = (id: VehicleId): MatchState => {
    const { state } = createSim({ playerVehicle: 'howitzer', computerVehicle: id, playerShell: 'shell', map: 'airport', seed: 1, difficulty: 'hell' });
    state.turn = 'computer';
    state.salvos = [];
    return state;
  };

  it('never brings one down on itself, by any pellet, when it aims at the player over a wall', () => {
    const seen = { over: 0, high: 0 };
    for (const id of SELECTABLE) {
      for (let n = 0; n < 24; n++) {
        const dice = mulberry32(n * 31 + 7);
        const state = facing(id);
        state.turnNumber = 8;
        const { computer, player, terrain } = state;
        // What stands between them leaves only the high arcs, which lead up past what hovers on that side of it.
        if (n % 4) for (let z = 10; z < 30; z++) terrain.height[cellOf(34, z)] = OPEN_GROUND + 9;
        const at = cellAt(computer.x - 3 + Math.floor(dice() * 5), computer.z - 2 + Math.floor(dice() * 5));
        alone(state, at);
        if (crushedBy(at, [computer]).length === 0) continue;
        const brain = brainOf(state, n);
        const shell = brain.chooseShell();
        const aim = brain.aim(shell);
        if (!brain.mayFire(shell, aim)) continue;
        seen.over += 1;
        if (aim.pitch > 1) seen.high += 1;
        const isSpread = id === 'mangonel' && shell !== 'beam';
        for (let k = 0; k < (isSpread ? 200 : 1); k++) {
          const one = isSpread ? { yaw: aim.yaw + (dice() * 2 - 1) * PELLET_YAW_SPREAD, pitch: aim.pitch + (dice() * 2 - 1) * PELLET_PITCH_SPREAD } : aim;
          const from = launchPoint({ ...computer, ...aim }, player, terrain, shell === 'beam' ? [] : state.obstacles);
          const dir = direction(one.yaw, one.pitch);
          const over = shell === 'beam' ? traceBeam(from, dir, terrain, player, state).over
            : shell === 'bomb1910' ? traceBomb(from, scale(dir, MUZZLE_SPEED), player, state).over
              : traceTicks(from, scale(dir, MUZZLE_SPEED), player, 30, state, shell === 'sword').over;
          expect(over ?? null, `${id} ${n} ${shell} ${JSON.stringify(aim)}`).toBeNull();
        }
      }
    }
    expect(seen.over).toBeGreaterThan(60);
  }, 60_000);

  it('lets no pellet of a Mangonel graze one over itself that its middle flies past', () => {
    const { state } = createSim({ playerVehicle: 'howitzer', computerVehicle: 'mangonel', playerShell: 'shell', map: 'airport', seed: 1, difficulty: 'hell' });
    const { computer, player, terrain } = state;
    const at = cellAt(computer.x - 2, computer.z);
    alone(state, at);
    expect(crushedBy(at, [computer])).toHaveLength(1);
    const brain = brainOf(state);
    const comesTo = (aim: Aim, yaw: number, pitch: number): boolean => {
      const from = launchPoint({ ...computer, ...aim }, player, terrain, state.obstacles);
      return traceTicks(from, scale(direction(aim.yaw + yaw, aim.pitch + pitch), MUZZLE_SPEED), player, 30, state, false).over !== undefined;
    };
    const seen = { near: 0, free: 0 };
    for (let k = 0; k < 200; k++) {
      const aim = { yaw: -Math.PI / 2 + ((k % 10) - 4.5) * 0.04, pitch: 0.7 + Math.floor(k / 10) * 0.035 };
      const isMiddle = comesTo(aim, 0, 0);
      const isAny = Array.from({ length: 121 }, (_, i) => comesTo(aim, ((i % 11) / 5 - 1) * PELLET_YAW_SPREAD, (Math.floor(i / 11) / 5 - 1) * PELLET_PITCH_SPREAD)).some(Boolean);
      if (isAny) expect(brain.mayFire('shell', aim), JSON.stringify(aim)).toBe(false);
      if (isAny && !isMiddle) seen.near += 1;
      if (brain.mayFire('shell', aim)) seen.free += 1;
    }
    expect(Math.min(seen.near, seen.free), JSON.stringify(seen)).toBeGreaterThan(5);
  });

  it('reckons with no more than it has left for each number of bombs that can hit', () => {
    const state = facing('howitzer');
    const { computer, player } = state;
    const at = cellAt(computer.x - 5, computer.z);
    alone(state, at);
    state.helicopters = { ...state.helicopters!, up: [{ cell: at, bomb: at }] };
    state.fuel = []; // to keep one from the player would be worth more than its 10 HP
    [state.turnNumber, computer.hp, player.hp] = [6, 20, 10]; // one bomb is still to come from there, and hits it one time in some
    const brain = brainOf(state);
    const aim = brain.aim(brain.chooseShell());
    const from = launchPoint({ ...computer, ...aim }, player, state.terrain);
    expect(traceTicks(from, scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), player, 30, state, false)).toMatchObject({ hit: 'vehicle' });
  });

  it('tries its shells out once for a choice, also when it leaves the helicopter alone', () => {
    const state = facing('howitzer');
    const at = cellAt(state.computer.x - 4, state.computer.z);
    alone(state, at);
    state.turnNumber = 8;
    state.helicopters = { ...state.helicopters!, up: [{ cell: at, bomb: at }] };
    const asked = vi.spyOn(Tactician.prototype as unknown as { intended(shell: ShellId): unknown }, 'intended');
    brainOf(state).chooseShell();
    expect(asked.mock.calls.filter(([shell]) => shell === 'mjolnir')).toHaveLength(1);
  });

  it('stays where the hull is just clear of one that comes down, and is hurt nowhere it stays', () => {
    let [stayed, drove] = [0, 0];
    for (const id of ['howitzer', 'mangonel', 'abrams'] as const) {
      const { radius } = VEHICLES[id];
      for (const [gap, isClearOf] of [[0.02, true], [0.2, true], [0.45, true], [-0.05, false], [-0.6, false]] as const) {
        const sim = createSim({ playerVehicle: 'trebuchet', computerVehicle: id, playerShell: 'lance', map: 'airport', seed: 1, difficulty: 'hell' });
        const { state } = sim;
        const at = cellOf(38, 20);
        alone(state, at);
        const { computer, player } = state;
        place(state, 'computer', { x: middleOf(at).x + 1.5 + radius + gap, z: middleOf(at).z });
        const { x, z } = { ...computer };
        expect(crushedBy(at, [computer]).length === 0).toBe(isClearOf);
        sim.endMove();
        const goal = middleOf(at);
        sim.setAim(Math.atan2(goal.x - player.x, goal.z - player.z), solvePitch(player, { ...goal, y: HOVER + 1 }, false));
        sim.fire();
        const events = runUntil(sim, () => state.projectiles.length === 0);
        expect(ofType(events, 'helicopterDown')).toHaveLength(1);
        expect(ofType(events, 'damage'), `${id} ${gap}`).toEqual([]);
        const isStill = computer.x === x && computer.z === z;
        expect(isStill, `${id} ${gap}`).toBe(isClearOf);
        if (isStill) stayed += 1;
        else drove += 1;
      }
    }
    expect([stayed, drove]).toEqual([9, 6]);
  });
});

describe('a copy after a beam', () => {
  it('has one helicopter down by it, and not another one as well', () => {
    const setup = setupOf('howitzer', 'howitzer', 'beam', 1);
    const world = mapOf(setup);
    const duel = createDuel(duelOf(setup));
    const { state } = duel;
    until(duel, 9);
    expect(upIn(state)).toHaveLength(3);
    const then = copyOf(duel);
    duel.endMove('player');
    const { player } = state;
    const { x, z } = middleOf(upIn(state)[0].cell);
    duel.setAim('player', Math.atan2(x - player.x, z - player.z), Math.atan2(HOVER + 1 - player.y - VEHICLES.howitzer.pivot[1], Math.hypot(x - player.x, z - player.z)));
    expect(duel.fire('player')).toBe(true);
    duel.step(1 / 60, STILL);
    expect(wrecksIn(state)).toHaveLength(1);
    const s = copyOf(duel);
    expect([isCopyOf(s, setup, 'airport', world), isCopyOf(s, setup, 'airport', world, then)]).toEqual([true, true]);
    const [gone, ...left] = upIn(s.state);
    s.state.helicopters = { ...s.state.helicopters!, up: left, wrecks: [...wrecksIn(s.state), { from: gone.cell, at: null, turn: 9, lost: 0, before: 0 }] };
    s.state.salvos[0].cells = s.state.salvos[0].cells.filter((cell) => cell !== gone.bomb);
    expect([isCopyOf(s, setup, 'airport', world), isCopyOf(s, setup, 'airport', world, then)]).toEqual([false, false]);
  });
});
