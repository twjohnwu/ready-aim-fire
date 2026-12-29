// Still more of the helicopters of the Airport: that a wreck leaves everybody the ways that its own hull drives, also along the edges between the
// cells, that a bomb brings one down when it gets there, and what the last dodge of hell and the check of a copy make of them.
import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W, GRAVITY, MUZZLE_SPEED, type Helicopter, type MatchState, type ShellId, type SimEvent, type VehicleId, type VehicleState } from '../src/contract';
import { duelOf, isCopyOf, mapOf, type MatchSetup, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot, VEHICLES } from '../src/sim';
import { direction, flightAt, launchPoint, scale, traceTicks } from '../src/sim/ballistics';
import { crushedBy, HOVER, HOVER_TOP, helicopterOn, noHelicopters, placesOf, restsUnder, wreckCells, wreckPlacesOf, WRECK_REACH, WRECK_TOP } from '../src/sim/helicopters';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { mayHaveSplit, PELLET_PITCH_SPREAD, PELLET_YAW_SPREAD, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { packTerrain } from '../src/sim/snapshot';
import { type Drive, Tactician } from '../src/sim/tactics';
import { cellAt, digCrater, generateMap, middleOf } from '../src/sim/terrain';
import { drive, refreshVehicle } from '../src/sim/vehicle';
import { LOOKS_MAX } from '../src/sim/wreckplace';
import { drivenFrom, isFree, shutOff } from './driven';
import { bestOf, IDLE, msLimit, ofType, slowestStep, stepWhile, throwAt, throwOnto } from './helpers';
import { cellOf } from './range';
import { SELECTABLE } from './script';
import { copyOf, put } from './tamper';

const STILL = { player: IDLE, computer: IDLE };
const TICK = 1 / 60;
const AIRPORT = generateMap('airport', mulberry32(1));

const setupOf = (player: VehicleId, computer: VehicleId, shell: ShellId, seed = 1): MatchSetup => ({
  seed, map: 'airport', host: 'player', delay: 6, player: { vehicle: player, shell }, computer: { vehicle: computer, shell },
});
const match = (player: VehicleId = 'howitzer', computer: VehicleId = 'howitzer', shell: ShellId = 'shell', seed = 1): Duel => createDuel(duelOf(setupOf(player, computer, shell, seed)));
const alone = (state: MatchState, ...cells: number[]) => {
  state.helicopters = { ...noHelicopters(), wrecks: state.helicopters!.wrecks, up: cells.map((cell) => ({ cell, bomb: null })), next: null };
  state.salvos = [];
};
const above = (cell: number) => ({ ...middleOf(cell), y: HOVER_TOP + 0.05, vel: { x: 0, y: -3, z: 0 } });
const place = (state: MatchState, v: VehicleState, at: { x: number; z: number }) => {
  Object.assign(v, at);
  refreshVehicle(v, state.terrain);
};
const wallIn = ({ terrain: { height, kind } }: MatchState) => (x0: number, x1: number, z0: number, z1: number) => {
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) [height[cellOf(x, z)], kind[cellOf(x, z)]] = [OPEN_GROUND + 3, Block.Brick];
};
const heal = (state: MatchState) => {
  for (const side of ['player', 'computer'] as const) state[side].hp = state[side].maxHp;
};

/** The shots in the air of this match, to be flown ahead. */
function flightOf(duel: Duel): Projectiles {
  const world = generateMap('airport', mulberry32(1));
  const shots = new Projectiles({ state: duel.state, world: { ...world, terrain: duel.state.terrain }, rng: mulberry32(1), emit: () => {} }, world.buildings, 1);
  shots.load(structuredClone(duel.save().shots));
  return shots;
}

describe('a wreck and the ways that a hull drives', () => {
  /** Drives there straight, as far as it gets, and tells where it is then. */
  function driven(state: MatchState, v: VehicleState, to: { x: number; z: number }): { x: number; z: number } {
    const one = { ...v, energy: 1000 };
    const far = { ...v, x: -1000 };
    for (let i = 0; i < 2000 && Math.hypot(to.x - one.x, to.z - one.z) > 0.05; i++) {
      if (drive(one, far, state.terrain, to.x - one.x, to.z - one.z, Math.min(TICK, Math.hypot(to.x - one.x, to.z - one.z) / one.speed)) === 0) break;
    }
    return { x: one.x, z: one.z };
  }

  it('leaves the widest hull the gate of four cells through which it drives only along the edge between two of them', () => {
    const duel = match('quarryback', 'howitzer');
    const { state } = duel;
    const wall = wallIn(state);
    wall(44, 44, 0, MAP_D - 1); // the field is cut in two between them
    wall(12, 21, 13, 13);
    wall(12, 21, 27, 27);
    wall(12, 12, 13, 27);
    wall(21, 21, 13, 14);
    wall(21, 21, 19, 27);
    place(state, state.player, { x: 16.5, z: 17 });
    const out = { x: 30, z: 17 };
    expect(driven(state, state.player, out).x).toBeGreaterThan(29.9);
    expect(driven(state, { ...state.player, z: 17.5 }, { x: 30, z: 17.5 }).x).toBeLessThan(21); // but not over the middle of either
    const [was, before] = [structuredClone(state.terrain), drivenFrom(state.player, state.terrain)];
    expect(before.reached.reduce((sum, one) => sum + one, 0)).toBeGreaterThan(30_000); // all of that side of the field
    alone(state, 0);
    const from = copyOf(duel);
    // One that comes down anywhere before that gate, right in the way of it or beside that.
    const gates = placesOf(AIRPORT).filter((cell) => cell % MAP_W >= 22 && cell % MAP_W <= 25 && cell >= 14 * MAP_W && cell < 21 * MAP_W);
    expect(gates.length).toBeGreaterThan(15);
    let givenUp = 0;
    for (const gate of gates) {
      duel.load(structuredClone(from));
      alone(state, gate);
      throwOnto(duel, 'player', [above(gate)]);
      const [{ at }] = state.helicopters!.wrecks;
      expect(shutOff(state.player, before, was, state.terrain), `${gate} at ${at}`).toBeNull();
      if (at !== null) continue;
      expect(restsUnder({ ...AIRPORT, terrain: was }, [], gate, Infinity)([state.player, state.computer])).not.toBeNull();
      givenUp += 1;
    }
    expect(givenUp).toBeLessThan(2); // of so many a search that takes too long is the exception
  });

  /** A field with yards whose gates are two to four cells wide, walls, ditches, blocks to climb and craters, and both of them mostly in or at a yard. */
  function fought(seed: number, dice: () => number): Duel {
    const pick = <T>(of: readonly T[]): T => of[Math.floor(dice() * of.length)];
    const int = (from: number, to: number) => from + Math.floor(dice() * (to - from + 1));
    const duel = match(pick(SELECTABLE), pick([...SELECTABLE, 'quarryback', 'tiger2']), 'shell', seed);
    const { state } = duel;
    const { height, kind, crater } = state.terrain;
    const world = { ...generateMap('airport', mulberry32(seed)), terrain: state.terrain };
    const put = (x0: number, x1: number, z0: number, z1: number, rise: number) => {
      for (let z = Math.max(0, z0); z <= Math.min(MAP_D - 1, z1); z++) {
        for (let x = Math.max(0, x0); x <= Math.min(MAP_W - 1, x1); x++) {
          const cell = z * MAP_W + x;
          if (height[cell] !== OPEN_GROUND) continue;
          [height[cell], kind[cell], crater[cell]] = [OPEN_GROUND + rise, rise > 0 ? Block.Brick : Block.Scorched, Number(rise < 0)];
        }
      }
    };
    const yards = [0, 1, 2].map(() => {
      const [x, z, wide, deep] = [int(2, 44), int(2, 24), int(6, 16), int(6, 13)];
      const gates = Array.from({ length: int(1, 2) }, () => ({ side: int(0, 3), at: int(1, 60), size: int(2, 4) }));
      for (let side = 0; side < 4; side++) {
        const length = side < 2 ? wide : deep;
        for (let k = 0; k <= length; k++) {
          const isGate = gates.some((gate) => {
            const first = 1 + (gate.at % Math.max(1, length - gate.size));
            return gate.side === side && k >= first && k < first + gate.size;
          });
          const [cx, cz] = side < 2 ? [x + k, z + side * deep] : [x + (side - 2) * wide, z + k];
          if (!isGate) put(cx, cx, cz, cz, 3);
        }
      }
      return { x: x + wide / 2, z: z + deep / 2 };
    });
    for (let left = int(3, 12); left > 0; left--) {
      const [what, x, z] = [dice(), int(1, 60), int(1, 36)];
      if (what < 0.5) digCrater(world, x + dice(), z + dice(), dice() < 0.5, undefined, undefined, OPEN_GROUND);
      else if (what < 0.8) dice() < 0.5 ? put(x, x, z, z + int(3, 14), -2) : put(x, x + int(3, 14), z, z, dice() < 0.5 ? 3 : -2);
      else put(x, x + int(0, 3), z, z + int(0, 3), int(1, 3));
    }
    for (const v of [state.player, state.computer]) {
      for (let i = 0; i < 300; i++) {
        const near = pick(yards);
        const at = dice() < 0.7 ? { x: near.x + dice() * 8 - 4, z: near.z + dice() * 8 - 4 } : { x: dice() * MAP_W, z: dice() * MAP_D };
        if (at.x < 2 || at.x > MAP_W - 2 || at.z < 2 || at.z > MAP_D - 2) continue;
        if (height[cellAt(at.x, at.z)] > OPEN_GROUND + 1 || !isFree({ ...v, ...at }, state.terrain)) continue;
        place(state, v, at);
        break;
      }
    }
    return duel;
  }

  it('shuts nobody off from anything, by the steps of driving themselves, in 252 kills on 42 such fields, and lies alike on both devices', () => {
    const seen = { straight: 0, beside: 0, none: 0 };
    let givenUp = 0;
    for (let seed = 1; seed <= 42; seed++) {
      const dice = mulberry32(seed * 13);
      const duel = fought(seed, dice);
      const { state } = duel;
      const other = match(state.player.id, state.computer.id, 'shell', seed);
      const map = generateMap('airport', mulberry32(seed));
      const places = placesOf(map);
      for (let n = 0; n < 6; n++) {
        const who = dice() < 0.5 ? state.player : state.computer;
        const clear = places.filter((cell) => state.terrain.height[cell] === OPEN_GROUND);
        const near = clear.filter((cell) => Math.hypot(middleOf(cell).x - who.x, middleOf(cell).z - who.z) < 8);
        const pool = dice() < 0.7 && near.length > 0 ? near : clear;
        const from = pool[Math.floor(dice() * pool.length)];
        alone(state, from);
        heal(state);
        other.load(copyOf(duel));
        const was = structuredClone(state.terrain);
        const before = [state.player, state.computer].map((v) => drivenFrom(v, was));
        const unbound = restsUnder({ ...map, terrain: was }, state.helicopters!.wrecks, from, Infinity)([state.player, state.computer]);
        for (const one of [duel, other]) throwOnto(one, state.turn, [above(from)]);
        expect(other.hash(), `seed ${seed}, ${n}`).toBe(duel.hash());
        const { at } = state.helicopters!.wrecks[n];
        for (const [i, v] of [state.player, state.computer].entries()) expect(shutOff(v, before[i], was, state.terrain), `seed ${seed}, ${n}: ${from} at ${at}`).toBeNull();
        if (at === null && unbound !== null) givenUp += 1;
        else expect(at, `seed ${seed}, ${n}`).toBe(unbound);
        seen[at === from ? 'straight' : at === null ? 'none' : 'beside'] += 1;
        const { turnNumber } = state;
        stepWhile(() => state.turnNumber === turnNumber, () => duel.step(TICK, STILL));
      }
    }
    expect(seen.straight + seen.beside + seen.none).toBe(252);
    expect(Math.min(seen.straight, seen.beside), JSON.stringify(seen)).toBeGreaterThan(15);
    expect(seen.none, JSON.stringify(seen)).toBeLessThan(100); // on such fields; it is not left out for a trifle
    expect(givenUp).toBeGreaterThan(3); // the search for a place took too long there, and there is none on both
  }, 240_000);

  /** What a search on this field needs to tell of a wreck: `most` for the answer that it gives with no bound. */
  function needed(seed: number) {
    const dice = mulberry32(seed * 13);
    const { state } = fought(seed, dice);
    const map = generateMap('airport', mulberry32(seed));
    const places = placesOf(map).filter((cell) => state.terrain.height[cell] === OPEN_GROUND);
    const from = places[Math.floor(dice() * places.length)];
    const world = { ...map, terrain: state.terrain };
    const both = [state.player, state.computer];
    const askedWith = (most: number) => restsUnder(world, [], from, most)(both);
    let [low, high] = [0, 1_000_000];
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (askedWith(middle) === null) low = middle;
      else high = middle;
    }
    return { world, from, both, askedWith, most: high };
  }

  it('is left out when any part of the search for its place takes one look more than there are, and lies in no other place for that', () => {
    const needs: number[] = [];
    for (let seed = 1; seed <= 24; seed++) {
      const { askedWith, most } = needed(seed);
      const at = askedWith(Infinity);
      if (at === null) continue;
      needs.push(most);
      expect([askedWith(most), askedWith(most - 1)], `seed ${seed}`).toEqual([at, null]);
      for (const share of [0.1, 0.5, 0.9, 0.99]) expect(askedWith(Math.floor(most * share)), `seed ${seed}`).toBeNull();
    }
    // All that it goes over counts: the land that hangs together, what the wreck takes, the ways around it, the pockets and the ledges.
    expect(needs).toEqual([
      12290, 9131, 9166, 4854, 10611, 41668, 5348, 5197, 11182, 11966, 5112, 11883, 10223, 3198, 26853, 48843, 11750, 27477, 3426, 17320, 3815, 10432, 2818,
    ]);
  }, 60_000);

  it('is found with as many looks, whatever the same search was asked before', () => {
    const seen = { found: 0, none: 0 };
    for (let seed = 1; seed <= 24; seed++) {
      const { world, from, both: [player, computer], most, askedWith } = needed(seed);
      if (askedWith(Infinity) === null) continue;
      const dice = mulberry32(seed);
      for (const bound of [most >> 2, most >> 1, most - 400, most, most + 400]) {
        const known = restsUnder(world, [], from, bound);
        for (let n = 0; n < 12; n++) {
          const [x, z] = [middleOf(from).x + dice() * 6 - 3, middleOf(from).z + dice() * 6 - 3];
          const there = { ...computer, x, z, y: world.terrain.height[cellAt(x, z)] };
          if (!isFree(there, world.terrain)) continue;
          const at = known([player, there]);
          expect(at, `seed ${seed}, ${bound}, ${n}`).toBe(restsUnder(world, [], from, bound)([player, there]));
          seen[at === null ? 'none' : 'found'] += 1;
        }
      }
    }
    expect(Math.min(seen.found, seen.none), JSON.stringify(seen)).toBeGreaterThan(50);
  }, 60_000);

  it('lies where only its own cells are free, with a tank in a corner that its tail leaves free', () => {
    const duel = match('howitzer', 'mortar');
    const { state } = duel;
    const from = cellOf(34, 22);
    expect(AIRPORT.fuel).toContain(cellOf(32, 20));
    expect(placesOf(AIRPORT)).not.toContain(cellOf(33, 22));
    place(state, state.computer, { x: 35.95, z: 22.5 });
    alone(state, from);
    const s = copyOf(duel);
    throwOnto(duel, 'player', [above(from)]);
    expect(state.helicopters!.wrecks).toMatchObject([{ from, at: cellOf(33, 22) }]);
    const setup = setupOf('howitzer', 'mortar', 'shell');
    expect([isCopyOf(copyOf(duel), setup, 'airport', mapOf(setup)), isCopyOf(copyOf(duel), setup, 'airport', mapOf(setup), s)]).toEqual([true, true]);
  });
});

describe('a 1910 bomb that is stepped by less than a tick', () => {
  const AT = cellOf(34, 23);
  const { x: X, z: Z } = middleOf(AT);

  /** A bomb right over a helicopter that hovers over the other one: `after` tells how long it takes to get to it. */
  function falling(rise: number) {
    const duel = match('trebuchet', 'howitzer', 'bomb1910');
    const { state } = duel;
    alone(state, AT);
    place(state, state.computer, { x: X, z: Z });
    throwAt(duel, 'player', [{ x: X, y: HOVER_TOP + rise, z: Z, vel: { x: 0, y: -3, z: 0 } }], 0);
    const from = copyOf(duel);
    const after = (dt: number) => {
      const one = match('trebuchet', 'howitzer', 'bomb1910');
      one.load(structuredClone(from));
      let steps = 0;
      stepWhile(() => one.state.helicopters!.up.length > 0, () => {
        one.step(dt, STILL);
        steps += 1;
      });
      return steps * dt;
    };
    return { duel, state, after };
  }

  it('brings a helicopter down in the step in which it gets there, and not in one before', () => {
    for (const rise of [0.01, 0.02, 0.03, 0.045, 0.06, 0.08]) {
      const { after } = falling(rise);
      const [soonest, latest] = [rise / (3 + 2 * GRAVITY * TICK), rise / 3]; // it falls ever faster, in two ticks at most
      for (const parts of [1, 2, 3, 4, 7, 64]) {
        const took = after(TICK / parts);
        expect(took, `${rise}, 1/${parts}`).toBeGreaterThan(soonest);
        expect(took, `${rise}, 1/${parts}`).toBeLessThan(latest + TICK / parts + 1e-9);
      }
    }
  });

  it('does not harm who is out from under it by then, and flies on when the helicopter is gone by then', () => {
    const [rise, quarter] = [0.045, TICK / 4];
    const steps = Math.ceil(rise / 3 / quarter); // in the last of them it gets there
    expect(steps).toBe(4);
    for (const isAway of [false, true]) {
      const { duel, state } = falling(rise);
      const { hp } = state.computer;
      for (let i = 1; i < steps; i++) duel.step(quarter, STILL);
      expect([state.helicopters!.up.length, state.computer.hp]).toEqual([1, hp]);
      // The tick in which it gets there is yet to be made: a copy says so, and is taken.
      const s = copyOf(duel);
      s.state.helicopters = { ...s.state.helicopters!, up: [{ cell: AT, bomb: AT }], next: 5 }; // as it is when the first one alone has come
      s.state.salvos = [{ barrage: 'bombs', cells: [AT], lands: 3, hidden: false }];
      expect(s.shots.payloads[0].track!.ahead).toBeCloseTo((1 - steps) * quarter, 9);
      expect(readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s })).not.toBeNull();
      expect(isCopyOf(s, setupOf('trebuchet', 'howitzer', 'bomb1910'), 'airport')).toBe(true);
      if (isAway) place(state, state.computer, { x: X + 9, z: Z });
      const events = duel.step(quarter, STILL);
      expect(ofType(events, 'helicopterDown')).toHaveLength(1);
      expect(state.computer.hp < hp).toBe(!isAway);
    }
    const { duel, state } = falling(rise);
    for (let i = 1; i < steps; i++) duel.step(quarter, STILL);
    alone(state);
    const events = duel.step(quarter, STILL);
    expect([ofType(events, 'helicopterDown').length, state.projectiles.length]).toEqual([0, 1]);
  });

  it('is spent on one without going off, also with its fuse lit, and leaves a shell of sudden death that is aimed at the same cell', () => {
    for (const isLit of [false, true]) {
      const { duel, state } = falling(0.02);
      const hovering = state.helicopters!.up[0];
      hovering.bomb = hovering.cell;
      const airport = { barrage: 'bombs', cells: [hovering.cell], lands: state.turnNumber + 2, hidden: false };
      state.salvos = [airport, { barrage: 'suddenDeath', cells: Array(5).fill(hovering.cell) as number[], lands: state.turnNumber + 2, hidden: false, aimed: true }];
      if (isLit) {
        const s = copyOf(duel);
        s.state.projectiles[0].fuse = 1;
        Object.assign(s.shots.payloads[0].track!.body, { fuse: 1, lit: true });
        duel.load(s);
      }
      const ground = [...state.terrain.height];
      const { hp } = state.player;
      const told = flightOf(duel).forecast(TICK).impacts;
      const events: SimEvent[] = [];
      stepWhile(() => state.projectiles.length > 0, () => events.push(...duel.step(TICK, STILL)));
      expect(ofType(events, 'helicopterDown'), `${isLit}`).toHaveLength(1);
      expect(ofType(events, 'impact'), `${isLit}`).toEqual([]); // nothing to see, to hear or to dodge
      expect(told, `${isLit}`).toEqual([]);
      const wreck = new Set(wreckCells(state.helicopters!.wrecks[0].at ?? 0));
      expect(state.terrain.height.every((high, cell) => wreck.has(cell) || high === ground[cell]), `${isLit}`).toBe(true); // no crater
      expect(ofType(events, 'damage').map(({ side, cause }) => [side, cause]), `${isLit}`).toEqual([['computer', 'fell']]);
      expect(state.player.hp).toBe(hp);
      expect(state.salvos.filter(({ aimed }) => aimed).map(({ cells }) => cells.length)).toEqual([5]);
      expect(state.salvos.filter(({ aimed }) => !aimed).flatMap(({ cells }) => cells)).toEqual([]);
    }
  });

  it.each([['rests', 0, 0], ['rolls', 2.5, 0], ['rolls off its edge', 0, 6]] as const)('one that %s where a wreck comes down is lifted onto that, and its fuse burns on, as every forecast has it', (_, vx, vz) => {
    const duel = match('mangonel', 'howitzer', 'bomb1910');
    const { state } = duel;
    alone(state, AT);
    place(state, state.computer, { x: X + 14, z: Z });
    const [low, over] = [{ x: X, y: OPEN_GROUND, z: Z }, { x: X, y: HOVER_TOP + 0.3, z: Z }];
    throwAt(duel, 'player', [low, { ...over, vel: { x: 0, y: -3, z: 0 } }], 1);
    const s = copyOf(duel);
    s.state.projectiles.length = s.shots.payloads.length = 2;
    Object.assign(s.state.projectiles[0], { rolling: true, fuse: 2, vel: { x: vx, y: 0, z: vz } });
    Object.assign(s.shots.payloads[0].track!.body, { rolling: true, fuse: 2, vel: { x: vx, y: 0, z: vz } });
    duel.load(s);
    const round = (step: number, { x, y, z }: { x: number; y: number; z: number }) => [step, x, y, z].map((n) => n.toFixed(6)).join(' ');
    const [seen, rehearsed] = [flightOf(duel).forecast(TICK), flightOf(duel).rehearse('computer', 'lance', { yaw: Math.PI / 2, pitch: 0.2 }, TICK)!];
    const [bomb] = state.projectiles;
    const live: string[] = [];
    let [step, wasUp] = [0, false];
    stepWhile(() => state.projectiles.length > 0, () => {
      const { fuse, pos: { y } } = bomb;
      const events = duel.step(TICK, STILL);
      for (const { pos, shell } of ofType(events, 'impact')) if (shell === 'bomb1910') live.push(round(step, pos)); // it breaks a tank there too
      if (ofType(events, 'helicopterDown').length > 0) {
        wasUp = true;
        expect([y, bomb.pos.y, bomb.rolling]).toEqual([OPEN_GROUND, WRECK_TOP, true]);
        const copy = copyOf(duel);
        expect(copy.shots.payloads[0].track!.body.pos.y).toBe(WRECK_TOP);
        expect(isCopyOf(copy, setupOf('mangonel', 'howitzer', 'bomb1910'), 'airport')).toBe(true);
      }
      if (state.projectiles.includes(bomb)) expect(fuse - bomb.fuse).toBeCloseTo(TICK, 9);
      step += 1;
    });
    expect([wasUp, live.length]).toEqual([true, 1]);
    expect(live[0].split(' ')[2]).toBe((vz > 0 ? OPEN_GROUND : WRECK_TOP).toFixed(6));
    expect(seen.impacts.map(({ step: at, pos }) => round(at, pos))).toEqual(live);
    expect(rehearsed.impacts.filter(({ radius }) => radius > 0).map(({ step: at, pos }) => round(at, pos))).toEqual(live);
  });

  it('comes down for 240 aims at each of four steps where the line of aim ends', () => {
    const duel = match('trebuchet', 'howitzer', 'bomb1910');
    const { state } = duel;
    alone(state, AT);
    duel.endMove('player');
    const from = copyOf(duel);
    const dice = mulberry32(5);
    const seen = { on: 0, off: 0 };
    for (let n = 0; n < 240; n++) {
      duel.load(structuredClone(from));
      const yaw = Math.atan2(X - state.player.x, Z - state.player.z) + (dice() - 0.5) * 0.3;
      const pitch = 0.2 + dice() * 0.45;
      duel.setAim('player', yaw, pitch);
      const { points, landing } = duel.preview('player');
      const end = points.at(-1)!;
      const isOver = Math.abs(end.x - X) < 1.5 + 1e-6 && Math.abs(end.z - Z) < 2.5 + 1e-6 && end.y > HOVER - 1e-6 && end.y < HOVER_TOP + 1e-6;
      for (const dt of [TICK, TICK / 2, TICK / 4, 1 / 144]) {
        duel.load(structuredClone(from));
        duel.setAim('player', yaw, pitch);
        expect(duel.fire('player')).toBe(true);
        const events: SimEvent[] = [];
        stepWhile(() => state.projectiles.length > 0, () => events.push(...duel.step(dt, STILL)));
        const down = ofType(events, 'helicopterDown').length > 0;
        expect(down, `${n}: ${yaw} ${pitch}, ${dt}`).toBe(isOver);
        const [impact] = ofType(events, 'impact');
        if (down) expect(impact).toBeUndefined();
        else if (!impact) { // it has left the map without touching anything
          expect(landing!.y, `${n}: ${dt}`).toBeLessThan(0);
        } else if (landing) {
          const { pos } = impact;
          expect(Math.hypot(pos.x - landing.x, pos.y - landing.y, pos.z - landing.z), `${n}: ${dt}`).toBeLessThan(1e-6);
        }
      }
      seen[isOver ? 'on' : 'off'] += 1;
    }
    expect(Math.min(seen.on, seen.off), JSON.stringify(seen)).toBeGreaterThan(25);
  }, 120_000);
});

describe('hell and a shot that brings one down over it', () => {
  /** Hell in a yard below a helicopter which the first pellet brings down, with those after it still in the air over the yard. */
  function scene(seed: number, shell: ShellId = 'shell', slants = false) {
    const dice = mulberry32(seed * 17);
    const int = (from: number, to: number) => from + Math.floor(dice() * (to - from + 1));
    const computerVehicle = (['howitzer', 'quarryback', 'abrams', 'trebuchet'] as const)[seed % 4];
    const { state } = createSim({ playerVehicle: 'mangonel', computerVehicle, playerShell: shell, map: 'airport', seed: 1, difficulty: 'hell' });
    const at = cellOf(38, 20 + int(0, 3));
    const { x, z } = middleOf(at);
    const { computer, player } = state;
    Object.assign(computer, { x: x + (dice() - 0.5) * 3, z: z + (dice() - 0.5) * 4 });
    const wall = wallIn(state);
    const [west, east, north, south] = [38 - int(4, 8), 38 + int(4, 8), 21 - int(5, 8), 22 + int(4, 8)];
    for (const side of [west, east]) wall(side, side, north, south);
    for (const side of [north, south]) wall(west, east, side, side);
    refreshVehicle(computer, state.terrain);
    Object.assign(state, { turn: 'player', phase: 'flight', obstacles: [], fuel: [] });
    alone(state, at);
    const events: SimEvent[] = [];
    const world = { ...AIRPORT, terrain: state.terrain };
    const shots = new Projectiles({ state, world, rng: () => 0.999, emit: (event) => events.push(event) }, AIRPORT.buildings, 1);
    player.pitch = 1;
    shots.fire(player, shell);
    dice();
    state.projectiles.forEach((p, i) => {
      if (i === 0) [p.pos, p.vel] = [{ x, y: HOVER_TOP + 0.05 + int(2, 25) * 0.1, z }, { x: 0, y: -3, z: 0 }];
      else if (slants) {
        const [time, yaw, pace] = [0.5 + dice() * 1.2, dice() * 6.283, 4 + dice() * 14];
        const [toX, toZ, down] = [x + (dice() - 0.5) * 7, z + (dice() - 0.5) * 7, 2 + dice() * 6];
        const [vx, vz] = [Math.sin(yaw) * pace, Math.cos(yaw) * pace];
        [p.pos, p.vel] = [{ x: toX - vx * time, y: OPEN_GROUND + 1 + down * time + GRAVITY * time * time, z: toZ - vz * time }, { x: vx, y: -down, z: vz }];
      } else [p.pos, p.vel] = [{ x: x + (dice() - 0.5) * 9, z: z + (dice() - 0.5) * 9, y: 30 + dice() * 22 }, { x: 0, y: 0, z: 0 }];
    });
    const plan = (): Drive | null => new Tactician('hell', state, mulberry32(1), AIRPORT.ground, []).evasion(null, (held, wrecks) => shots.forecast(TICK, held, wrecks));
    /** What comes of it when it drives like this. */
    const fly = (way: Drive | null): SimEvent[] => {
      let left = way?.distance ?? 0;
      while (state.projectiles.length > 0) {
        if (way && left > 1e-9) {
          const moved = drive(computer, player, state.terrain, way.x, way.z, Math.min(TICK, left / computer.speed));
          left = moved > 0 ? left - moved : 0;
        }
        shots.step(TICK);
      }
      return events;
    };
    return { state, shots, plan, fly };
  }

  it('reckons with the wreck where it lies when the hull is where it drives to: no way out that it takes leads into harm', () => {
    let taken = 0;
    for (const seed of [...Array.from({ length: 130 }, (_, i) => i + 1), 188, 204, 235, 252]) {
      const { plan, fly } = scene(seed);
      const way = plan();
      if (!way) continue;
      taken += 1;
      expect(ofType(fly(way), 'damage').filter(({ side }) => side === 'computer'), `scene ${seed}`).toEqual([]);
    }
    expect(taken).toBeGreaterThan(15);
  }, 60_000);

  it('drives no farther than to where its hull has the wreck lie in the way of a lance that would hit it beside that', () => {
    const plans = [8190, 9695, 11422].map((seed) => {
      const { plan, fly } = scene(seed, 'lance', true);
      const way = plan();
      expect(ofType(fly(way), 'damage').filter(({ side }) => side === 'computer'), `scene ${seed}`).toEqual([]);
      return way?.distance;
    });
    expect(plans).toEqual([2.5, 3, 3]);
  });

  it('is told for any place of its hull where the wreck comes to lie, as it does when the hull is there', () => {
    const lying = new Set<number | null>();
    for (let n = 0; n < 40; n++) {
      const { state, shots, fly } = scene(2);
      const dice = mulberry32(n + 1);
      const [wreck] = shots.forecast(TICK).wrecks;
      const there = { ...state.computer };
      place(state, there, { x: there.x + dice() * 5 - 2.5, z: there.z + dice() * 5 - 2.5 });
      if (!isFree(there, state.terrain)) continue;
      const told = wreck.rest(there);
      place(state, state.computer, there);
      const [{ at }] = ofType(fly(null), 'helicopterDown');
      expect(told, `${n}`).toBe(at);
      lying.add(at);
    }
    expect(lying.size).toBeGreaterThan(3);
  });

  it('lets a Mangonel shoot past one over itself when all pellets pass a sword beside the muzzle, which one that left it at its own angle would not', () => {
    const { state } = createSim({ playerVehicle: 'howitzer', computerVehicle: 'mangonel', playerShell: 'shell', map: 'airport', seed: 1, difficulty: 'hell' });
    const { computer, player, terrain } = state;
    const over = 1399;
    alone(state, over);
    Object.assign(computer, { x: 57.192548350198194, z: 20.730240902863443 });
    state.obstacles = [{ kind: 'sword', cell: 1401 }];
    expect(crushedBy(over, [computer])).toHaveLength(1);
    const aim = { yaw: -0.20838357109332423, pitch: 1.1824673338327558 };
    const isHit = (of: typeof aim, by: typeof aim) => traceTicks(
      launchPoint({ ...computer, ...by }, player, terrain, state.obstacles), scale(direction(of.yaw, of.pitch), MUZZLE_SPEED), player, 1.5, state, false,
    ).over !== undefined;
    const pellets = Array.from({ length: 49 }, (_, i) => ({ yaw: aim.yaw + ((i % 7) / 3 - 1) * PELLET_YAW_SPREAD, pitch: aim.pitch + (Math.floor(i / 7) / 3 - 1) * PELLET_PITCH_SPREAD }));
    expect([pellets.some((one) => isHit(one, aim)), pellets.some((one) => isHit(one, one))]).toEqual([false, true]);
    expect(new Tactician('hell', state, mulberry32(3), AIRPORT.ground, []).mayFire('shell', aim)).toBe(true);
  });

  it('takes less than 20 ms for a dodge from under it, with the wreck to be looked for past places where it may not lie, and for a step with three down on a field of craters', () => {
    const scenes = [40, 47, 96, 158, 262, 270].map((seed) => scene(seed));
    for (const [i, { plan }] of scenes.entries()) {
      const dodge = () => {
        const start = performance.now();
        plan();
        return performance.now() - start;
      };
      expect(bestOf(msLimit(20), dodge, 20), `scene ${i}`).toBeLessThan(msLimit(20));
    }

    const replay = () => {
      const times: number[] = [];
      for (let seed = 1; seed <= 4; seed++) {
        const duel = match('mangonel', 'quarryback', 'shell', seed);
        const { state } = duel;
        const dice = mulberry32(seed);
        const world = { ...generateMap('airport', mulberry32(seed)), terrain: state.terrain };
        for (let i = 0; i < 25; i++) digCrater(world, dice() * MAP_W, dice() * MAP_D, true, undefined, undefined, OPEN_GROUND);
        for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
        const places = placesOf(world).filter((cell) => wreckCells(cell).some((one) => state.terrain.crater[one]));
        const up = [0, 1, 2].map((i) => places[Math.floor(((i + dice()) * places.length) / 3)]);
        alone(state, ...up);
        throwAt(duel, 'player', up.map(above));
        for (let i = 0; i < 4; i++) {
          const start = performance.now();
          duel.step(TICK, STILL);
          times.push(performance.now() - start);
        }
        expect(state.helicopters!.wrecks).toHaveLength(3);
      }
      return times;
    };
    expect(slowestStep(msLimit(20), replay, 20)).toBeLessThan(msLimit(20));
  }, 60_000);

  it('is told of a slow step in every replay, though it is another one each time', () => {
    let n = 0;
    const replay = () => {
      const slow = n++ % 3;
      return [0, 1, 2].map((step) => (step === slow ? 50 : 1));
    };
    expect(slowestStep(20, replay, 3)).toBe(50);
    expect(slowestStep(20, () => (n++ < 5 ? replay() : [2, 3]), 5)).toBe(3); // one that is quick all the way will do
  });
});

describe('a shot that comes to one from below at the top of its arc', () => {
  const AT = cellOf(34, 23);
  const { x: X, z: Z } = middleOf(AT);

  it('comes to it by steps of any length alike', () => {
    const sky = { helicopters: { ...noHelicopters(), up: [{ cell: AT, bomb: null }] } };
    const dice = mulberry32(7);
    const seen = { on: 0, off: 0, grazing: 0 };
    /** Where it comes to it, followed by steps of so many seconds. */
    const metBy = (from: typeof start, vel: typeof start, step: number) => {
      for (let i = 0; i * step < 3; i++) {
        const [before, after] = [flightAt(from, vel, i * step), flightAt(from, vel, (i + 1) * step)];
        const met = helicopterOn(sky, before, after, { vel: { ...vel, y: vel.y - GRAVITY * i * step }, used: step });
        if (met) return { pos: met.pos, time: (i + met.share) * step };
      }
      return null;
    };
    const start = { x: 0, y: 0, z: 0 };
    for (let n = 0; n < 3000; n++) {
      const top = n % 3 === 0 ? HOVER + dice() * 4 - 1 : HOVER + (dice() - 0.3) * 10 ** -(1 + Math.floor(dice() * 4));
      const pace = 2 + dice() * 16;
      const yaw = dice() * 2 * Math.PI;
      const up = 2 + dice() * 10; // as fast it rises at first
      const vel = { x: pace * Math.sin(yaw), y: up, z: pace * Math.cos(yaw) };
      const time = up / GRAVITY + dice() * 0.2 - 0.1;
      const from = { x: X + dice() * 4 - 2 - vel.x * time, y: top - (up * up) / (2 * GRAVITY), z: Z + dice() * 6 - 3 - vel.z * time };
      const exact = metBy(from, vel, 3);
      for (const step of [1 / 240, 1 / 144, TICK, 0.05, 0.11, 0.4]) {
        const met = metBy(from, vel, step);
        expect(met === null, `${n}: ${step}`).toBe(exact === null);
        if (met) for (const axis of ['x', 'y', 'z'] as const) expect(met.pos[axis], `${n}: ${step}`).toBeCloseTo(exact!.pos[axis], 5);
      }
      seen[exact ? 'on' : 'off'] += 1;
      if (exact && top - HOVER < 1e-3) seen.grazing += 1;
    }
    expect(Math.min(seen.on, seen.off, seen.grazing), JSON.stringify(seen)).toBeGreaterThan(200);
  });

  it.each([['shell', 'howitzer'], ['bomb1910', 'trebuchet'], ['sword', 'howitzer'], ['molotov', 'howitzer']] as const)(
    'comes down for each of 160 aims with %s at every step where the line of aim ends, most of them only just as high as its underside', (shell, id) => {
      const duel = match(id, 'howitzer', shell);
      const { state } = duel;
      alone(state, AT);
      duel.endMove('player');
      const { player } = state;
      const topOf = (yaw: number, pitch: number) => {
        const from = launchPoint({ ...player, yaw, pitch }, state.computer, state.terrain, state.obstacles);
        const vel = scale(direction(yaw, pitch), MUZZLE_SPEED);
        return flightAt(from, vel, vel.y / GRAVITY);
      };
      const pitchFor = (yaw: number, height: number) => {
        let [low, high] = [0, 1.3];
        for (let i = 0; i < 60; i++) {
          const middle = (low + high) / 2;
          if (topOf(yaw, middle).y < height) low = middle;
          else high = middle;
        }
        return (low + high) / 2;
      };
      const dice = mulberry32(11);
      // From where the top of an arc that just gets there is right at it.
      const yawTo = Math.PI / 2;
      const { x, z } = topOf(yawTo, pitchFor(yawTo, HOVER));
      place(state, player, { x: player.x + X - x, z: player.z + Z - z });
      const from = copyOf(duel);
      const seen = { on: 0, off: 0, wrong: 0 };
      for (let n = 0; n < 160; n++) {
        duel.load(structuredClone(from));
        const yaw = yawTo + (dice() - 0.5) * 0.2;
        const height = n % 4 === 0 ? HOVER + dice() * 3 - 1 : HOVER + (dice() - 0.25) * 10 ** -(2 + Math.floor(dice() * 4));
        const pitch = pitchFor(yaw, height);
        duel.setAim('player', yaw, pitch);
        const end = duel.preview('player').points.at(-1)!;
        const isOver = Math.abs(end.x - X) < 1.5 + 1e-6 && Math.abs(end.z - Z) < 2.5 + 1e-6 && end.y > HOVER - 1e-6 && end.y < HOVER_TOP + 1e-6;
        for (const dt of [TICK, TICK / 2, TICK / 3, 1 / 144, 1 / 240]) {
          duel.load(structuredClone(from));
          duel.setAim('player', yaw, pitch);
          expect(duel.fire('player')).toBe(true);
          const events: SimEvent[] = [];
          stepWhile(() => state.projectiles.some(({ fragment }) => !fragment) && ofType(events, 'split').length === 0, () => events.push(...duel.step(dt, STILL)));
          if (ofType(events, 'helicopterDown').length > 0 !== isOver) seen.wrong += 1;
        }
        seen[isOver ? 'on' : 'off'] += 1;
      }
      expect(seen.wrong).toBe(0);
      expect(Math.min(seen.on, seen.off), JSON.stringify(seen)).toBeGreaterThan(25);
    }, 120_000,
  );
});

describe('a copy that tells of helicopters what cannot be', () => {
  const FREE = cellOf(38, 24);
  const under = (cell: number) => [-2, -1, 0, 1, 2].flatMap((dz) => [-1, 0, 1].map((dx) => cell + dz * MAP_W + dx));
  /** Craters under every place but one, so that whoever is due comes there or not at all. */
  const digAll = ({ state }: Duel) => {
    const { height, kind, crater } = state.terrain;
    const spared = new Set(under(FREE));
    for (const cell of placesOf(AIRPORT).flatMap(under)) if (!spared.has(cell)) [height[cell], kind[cell], crater[cell]] = [OPEN_GROUND - 1, Block.Scorched, 1];
    for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
  };
  const toTurn = (duel: Duel, turn: number) => {
    const { state } = duel;
    while (state.turnNumber < turn) {
      const { turnNumber, turn: side } = state;
      state.quietTurns = 0;
      if (state.phase === 'move') duel.endMove(side);
      if (state.phase === 'aim') {
        duel.setAim(side, side === 'player' ? -Math.PI / 2 : Math.PI / 2, 0.6);
        if (!duel.fire(side)) duel.passTurn(side);
      }
      stepWhile(() => state.turnNumber === turnNumber, () => {
        heal(state);
        duel.step(TICK, STILL);
      });
    }
  };
  const set = (s: Snapshot, cells: readonly number[], height: number, kind: Block, crater = 0) => {
    put(s, 'height', cells, height);
    put(s, 'kind', cells, kind);
    put(s, 'crater', cells, crater);
  };

  it('has none wait for a wreck that was gone as the turn began', () => {
    const setup = setupOf('howitzer', 'howitzer', 'shell');
    const world = mapOf(setup);
    const duel = match();
    const { state } = duel;
    digAll(duel);
    toTurn(duel, 4);
    for (const cell of wreckCells(FREE)) [state.terrain.height[cell], state.terrain.kind[cell]] = [WRECK_TOP, Block.Brick];
    alone(state);
    state.helicopters = { up: [], wrecks: [{ from: FREE, at: FREE, turn: 1, lost: 2, before: 2 }], next: 5 };
    const then = copyOf(duel);
    toTurn(duel, 5);
    const s = copyOf(duel);
    expect([s.state.helicopters!.up.length, s.state.helicopters!.next]).toEqual([0, 7]);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(true);
    Object.assign(s.state.helicopters!.wrecks[0], { lost: 3, before: 3 });
    set(s, wreckCells(FREE), OPEN_GROUND, Block.Rubble);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(false);
    // With a crater there it had to wait all the same.
    const dug = under(FREE).filter((cell) => !wreckCells(FREE).includes(cell)).slice(0, 1);
    for (const one of [then, s]) set(one, dug, OPEN_GROUND - 1, Block.Scorched, 1);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(true);
  });

  it('has none wait for a crater that was dug after it was due', () => {
    const setup = setupOf('howitzer', 'howitzer', 'shell');
    const world = mapOf(setup);
    const duel = match();
    const { state } = duel;
    digAll(duel);
    const { height, kind, crater } = state.terrain;
    const spot = { ...middleOf(FREE), y: OPEN_GROUND + 1, vel: { x: 0, y: -3, z: 0 } };
    toTurn(duel, 4);
    alone(state);
    state.helicopters = { up: [], wrecks: [], next: 5 };
    const [was, kindWas] = [height[FREE], kind[FREE]];
    [height[FREE], kind[FREE], crater[FREE]] = [OPEN_GROUND - 1, Block.Scorched, 1];
    throwOnto(duel, 'computer', []);
    const then = copyOf(duel); // that turn's shot has come down
    toTurn(duel, 5);
    throwOnto(duel, 'player', [spot]);
    const s = copyOf(duel);
    expect([s.state.helicopters!.up.length, s.state.helicopters!.next]).toEqual([0, 7]);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(true);
    set(then, [FREE], was, kindWas);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(false);
  });

  /** All three there as the turn of a Mangonel begins, and what it throws. */
  function three(shell: ShellId, seed: number) {
    const setup = setupOf('mangonel', 'howitzer', shell, seed);
    const duel = match('mangonel', 'howitzer', shell, seed);
    toTurn(duel, 11);
    return { setup, duel, world: mapOf(setup), then: copyOf(duel) };
  }
  /** Clear ground near by for a wreck. */
  const spotBy = (s: Snapshot, near: number): number | undefined => {
    const flat = packTerrain(AIRPORT.terrain);
    const isClear = (cell: number) => s.terrain.height[cell] === flat.height[FREE] && s.terrain.crater[cell] === flat.crater[FREE];
    const { x, z } = middleOf(near);
    return wreckPlacesOf(AIRPORT).find((cell) => Math.hypot(middleOf(cell).x - x, middleOf(cell).z - z) <= WRECK_REACH && wreckCells(cell).every(isClear));
  };
  /** Has this one down as well, on ground near by that is clear. */
  const bringDown = (s: Snapshot, from: number, near = from) => {
    const { state } = s;
    const of = state.helicopters!;
    const at = spotBy(s, near)!;
    expect(at).toBeDefined();
    set(s, wreckCells(at), WRECK_TOP, Block.Brick);
    const bomb = of.up.find(({ cell }) => cell === from)?.bomb;
    state.helicopters = { ...of, up: of.up.filter(({ cell }) => cell !== from), wrecks: [...of.wrecks, { from, at, turn: state.turnNumber, lost: 0, before: 0 }], next: of.next ?? state.turnNumber + 4 };
    for (const salvo of state.salvos) salvo.cells = salvo.cells.filter((cell) => cell !== bomb);
    state.salvos = state.salvos.filter(({ cells }) => cells.length > 0);
  };

  it('has one of them shot down twice', () => {
    let checked = 0;
    for (let seed = 1; seed <= 12 && checked < 2; seed++) {
      const { setup, duel, world } = three('shell', seed);
      const { state } = duel;
      const [a, b] = state.helicopters!.up;
      // Two there, and the third one comes as the next turn of the player begins.
      toTurn(duel, 12);
      const all = state.helicopters!.up as Helicopter[];
      expect(all).toHaveLength(3);
      const gone = all.find(({ cell }) => cell !== a.cell && cell !== b.cell)!;
      state.helicopters = { ...state.helicopters!, up: all.filter((one) => one !== gone), next: 13 };
      state.salvos = state.salvos.map((salvo) => ({ ...salvo, cells: salvo.cells.filter((cell) => cell !== gone.bomb) })).filter(({ cells }) => cells.length > 0);
      const then = copyOf(duel);
      toTurn(duel, 13);
      if (state.helicopters!.up.length < 3) continue;
      throwOnto(duel, 'player', []);
      const s = copyOf(duel);
      const [one, two, third] = s.state.helicopters!.up;
      if (spotBy(s, one.cell) === undefined || spotBy(s, third.cell) === undefined) continue;
      const [honest, twice] = [structuredClone(s), structuredClone(s)];
      bringDown(honest, one.cell);
      bringDown(honest, third.cell);
      expect([honest.state.helicopters!.up.map(({ cell }) => cell), isCopyOf(honest, setup, 'airport', world, then)], `seed ${seed}`).toEqual([[two.cell], true]);
      bringDown(twice, one.cell);
      if (spotBy(twice, one.cell) === undefined) continue; // there is no room for two
      bringDown(twice, third.cell, one.cell);
      (twice.state.helicopters!.wrecks.at(-1) as { from: number }).from = one.cell;
      expect(isCopyOf(twice, setup, 'airport', world, then), `seed ${seed}`).toBe(false);
      checked += 1;
    }
    expect(checked).toBe(2);
  });

  it('has more of them down than bottles of a throw have come down, by how many it threw', () => {
    let checked = 0;
    for (let seed = 1; seed <= 24 && checked < 2; seed++) {
      const { setup, duel, world, then } = three('molotov', seed);
      const { state } = duel;
      if (state.helicopters!.up.length < 3) continue;
      const [{ cell }] = state.helicopters!.up;
      throwAt(duel, 'player', [above(cell)]);
      if (state.projectiles.length !== 4) continue;
      stepWhile(() => state.helicopters!.up.length === 3, () => duel.step(TICK, STILL));
      expect(state.projectiles.filter(({ fragment }) => !fragment)).toHaveLength(3);
      const s = copyOf(duel);
      expect(isCopyOf(s, setup, 'airport', world, then), `seed ${seed}`).toBe(true);
      for (const { cell: other } of [...s.state.helicopters!.up]) bringDown(s, other);
      expect(isCopyOf(s, setup, 'airport', world, then), `seed ${seed}`).toBe(false);
      checked += 1;
    }
    expect(checked).toBe(2);
  });

  it('has one come over a wreck that stood as the turn began, and is gone by now', () => {
    const setup = setupOf('howitzer', 'howitzer', 'shell');
    const world = mapOf(setup);
    const duel = match();
    const { state } = duel;
    digAll(duel);
    toTurn(duel, 4);
    alone(state);
    state.helicopters = { up: [], wrecks: [{ from: FREE, at: FREE, turn: 1, lost: 3, before: 3 }], next: 5 };
    for (const cell of wreckCells(FREE)) state.terrain.kind[cell] = Block.Rubble;
    const then = copyOf(duel);
    toTurn(duel, 5);
    throwOnto(duel, 'player', []);
    const s = copyOf(duel);
    expect(s.state.helicopters!.up.map(({ cell }) => cell)).toEqual([FREE]);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(true);
    // It had a point left when that turn or the one before began: what was thrown last took it before the helicopter came, or only after that.
    Object.assign(then.state.helicopters!.wrecks[0], { lost: 2, before: 2 });
    set(then, wreckCells(FREE), WRECK_TOP, Block.Brick);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(true);
    Object.assign(s.state.helicopters!.wrecks[0], { before: 2 });
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(false);
  });

  it('has one come over a wreck of the turn before, which nobody knew of', () => {
    const setup = setupOf('howitzer', 'howitzer', 'shell');
    const world = mapOf(setup);
    const duel = match();
    const { state } = duel;
    digAll(duel);
    toTurn(duel, 4);
    const from = placesOf(AIRPORT).find((cell) => cell !== FREE && Math.hypot(middleOf(cell).x - middleOf(FREE).x, middleOf(cell).z - middleOf(FREE).z) <= WRECK_REACH)!;
    alone(state, from);
    state.helicopters = { ...state.helicopters!, next: 5 };
    const then = copyOf(duel);
    state.helicopters = { up: [], wrecks: [{ from, at: null, turn: 4, lost: 0, before: 0 }], next: 5 }; // that turn's throw has brought it down
    toTurn(duel, 5);
    throwOnto(duel, 'player', []);
    const s = copyOf(duel);
    expect(s.state.helicopters!.up.map(({ cell }) => cell)).toEqual([FREE]);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(true);
    Object.assign(s.state.helicopters!.wrecks[0], { at: FREE });
    set(s, wreckCells(FREE), WRECK_TOP, Block.Brick);
    expect(isCopyOf(s, setup, 'airport', world, then)).toBe(false);
  });

  it('has none wait for a crater that only the throw of this turn can have dug, as the one before was of a shell that digs none', () => {
    for (const before of ['beam', 'shell'] as const) {
      const setup: MatchSetup = { ...setupOf('howitzer', 'howitzer', 'shell'), computer: { vehicle: 'howitzer', shell: before } };
      const world = mapOf(setup);
      const duel = createDuel(duelOf(setup));
      const { state } = duel;
      const { height, kind, crater } = state.terrain;
      digAll(duel);
      toTurn(duel, 4);
      alone(state);
      state.helicopters = { up: [], wrecks: [], next: 5 };
      duel.endMove('computer');
      expect(state.phase).toBe('aim');
      const then = copyOf(duel);
      const [was, kindWas] = [height[FREE], kind[FREE]];
      [height[FREE], kind[FREE], crater[FREE]] = [OPEN_GROUND - 1, Block.Scorched, 1];
      toTurn(duel, 5);
      throwOnto(duel, 'player', [{ ...middleOf(FREE), y: OPEN_GROUND + 1, vel: { x: 0, y: -3, z: 0 } }]);
      const s = copyOf(duel);
      expect([s.state.helicopters!.up.length, s.state.helicopters!.next]).toEqual([0, 7]);
      expect([was, kindWas]).not.toEqual([height[FREE], kind[FREE]]);
      expect(isCopyOf(s, setup, 'airport', world, then), before).toBe(before === 'shell');
    }
  });

  it('has more of them down than swords of a Mangonel are gone, before one of these can have split', () => {
    let checked = 0;
    for (let seed = 1; seed <= 24 && checked < 2; seed++) {
      const { setup, duel, world, then } = three('sword', seed);
      const { state } = duel;
      if (state.helicopters!.up.length < 3) continue;
      const { x, z } = middleOf(state.helicopters!.up[0].cell);
      duel.endMove('player');
      duel.setAim('player', -Math.PI / 2, 0.9);
      expect(duel.fire('player')).toBe(true);
      const count = state.projectiles.length;
      Object.assign(state.projectiles[0], { pos: { x, y: HOVER - 0.05, z }, vel: { x: 0, y: 8, z: 0 } });
      stepWhile(() => state.helicopters!.up.length === 3, () => duel.step(TICK, STILL));
      const whole = state.projectiles.length;
      expect(whole).toBe(count - 1);
      const s = copyOf(duel);
      expect(isCopyOf(s, setup, 'airport', world, then), `seed ${seed}`).toBe(true);
      for (const { cell } of [...s.state.helicopters!.up]) bringDown(s, cell);
      expect(isCopyOf(s, setup, 'airport', world, then), `seed ${seed}`).toBe(false);
      checked += 1;
    }
    expect(checked).toBe(2);
  });

  it('is told that a sword of a Mangonel may have split no later than the first one does, at whatever angle it is thrown', () => {
    for (let n = 0; n < 60; n++) {
      const duel = match('mangonel', 'howitzer', 'sword', 1 + (n % 12));
      const { state } = duel;
      alone(state);
      duel.endMove('player');
      const pitch = -0.2 + (n / 59) * 1.55;
      duel.setAim('player', -Math.PI / 2, pitch);
      expect(duel.fire('player')).toBe(true);
      if (pitch > 0.3) expect(mayHaveSplit(state.player, state.projectiles)).toBe(false);
      const dt = [TICK, 1 / 144, TICK / 3][n % 3];
      for (let i = 0; i < 400; i++) {
        const before = state.projectiles.map(({ pos, vel }) => ({ pos, vel }));
        const events = duel.step(dt, STILL);
        if (ofType(events, 'split').length === 0 && state.projectiles.length === before.length) continue;
        // Those that are still whole have flown for as long as the one that has just split.
        const whole = state.projectiles.filter(({ vel }) => before.some((one) => one.vel.x === vel.x && one.vel.z === vel.z && one.vel.y > vel.y && vel.y > 0));
        if (ofType(events, 'split').length > 0 && whole.length > 0) expect(mayHaveSplit(state.player, whole), `${n}: ${pitch}`).toBe(true);
        break;
      }
    }
  });
});
