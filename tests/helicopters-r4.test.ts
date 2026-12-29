// What the helicopters of the Airport do at the edges of their boxes and near a start, what hell makes of a shot that one of them takes, and
// how little a copy with too many wrecks costs.
import { describe, expect, it } from 'vitest';
import { type MatchState, MUZZLE_SPEED, type ShellId, type VehicleId, type VehicleState } from '../src/contract';
import { duelOf, isCopyOf, type MatchSetup, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot, VEHICLES } from '../src/sim';
import { direction, launchPoint, MAX_TIME, scale, traceTicks } from '../src/sim/ballistics';
import { isUnderHull } from '../src/sim/collapse';
import type { Aim } from '../src/sim/computer';
import { BLAST_RADIUS } from '../src/sim/damage';
import { HOVER_TOP, noHelicopters, placesOf, restsUnder, under, wreckCells, wreckPlacesOf } from '../src/sim/helicopters';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { cellAt, digCrater, generateMap, middleOf, nearStart, withinBlast } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { ofType, throwOnto } from './helpers';
import { cellOf } from './range';
import { SELECTABLE } from './script';
import { copyOf, put } from './tamper';

const AIRPORT = generateMap('airport', mulberry32(1));

const setup: MatchSetup = {
  seed: 1, map: 'airport', host: 'player', delay: 6, player: { vehicle: 'howitzer', shell: 'shell' }, computer: { vehicle: 'howitzer', shell: 'shell' },
};
const match = (): Duel => createDuel(duelOf(setup));
const alone = (state: MatchState, ...cells: number[]) => {
  state.helicopters = { ...noHelicopters(), up: cells.map((cell) => ({ cell, bomb: null })), next: null };
  state.salvos = [];
};
const above = (cell: number) => ({ ...middleOf(cell), y: HOVER_TOP + 0.05, vel: { x: 0, y: -3, z: 0 } });
const place = (state: MatchState, v: VehicleState, at: { x: number; z: number }) => {
  Object.assign(v, at);
  refreshVehicle(v, state.terrain);
};

describe('a helicopter that comes down', () => {
  it('hurts a hull that is under no more than a corner of it, where its wreck has no cell', () => {
    const at = cellOf(14, 20);
    expect(placesOf(AIRPORT)).toContain(at);
    const { x, z } = middleOf(at);
    const { radius } = VEHICLES.howitzer;
    for (const [dx, dz] of [[-1, -1], [1, -1]]) {
      for (const [over, isHurt] of [[0.1, true], [-0.05, false]] as const) {
        const duel = match();
        const { state } = duel;
        alone(state, at);
        place(state, state.computer, { x: x + dx * (1.5 + radius - over), z: z + dz * 2 });
        expect(wreckCells(at).some((cell) => isUnderHull([state.computer], cell))).toBe(false);
        const then = copyOf(duel);
        const events = throwOnto(duel, 'player', [above(at)]);
        expect(ofType(events, 'helicopterDown')).toMatchObject([{ from: at }]);
        expect(ofType(events, 'damage').map(({ side, cause }) => [side, cause]), `${dx} ${dz} ${over}`).toEqual(isHurt ? [['computer', 'fell']] : []);
        expect(isCopyOf(copyOf(duel), setup, 'airport', AIRPORT, then), `${dx} ${dz} ${over}`).toBe(true);
      }
    }
  });

  it('leaves its wreck near a start when that is the nearest place, and the other device takes it', () => {
    const near = (cell: number) => nearStart(AIRPORT, middleOf(cell).x, middleOf(cell).z, 5);
    expect(placesOf(AIRPORT).filter(near)).toEqual([]); // none hovers there
    expect(wreckPlacesOf(AIRPORT).filter(near).length).toBeGreaterThan(10);
    let checked = 0;
    for (const from of placesOf(AIRPORT)) {
      if (!nearStart(AIRPORT, middleOf(from).x, middleOf(from).z, 7)) continue;
      const duel = match();
      const { state } = duel;
      alone(state, from);
      for (const [side, x] of [['player', 32], ['computer', 34]] as const) place(state, state[side], { x: x + 0.5, z: 1.5 + (side === 'player' ? 0 : 36) });
      digCrater({ ...AIRPORT, terrain: state.terrain }, middleOf(from).x, middleOf(from).z, false);
      const at = restsUnder({ ...AIRPORT, terrain: state.terrain }, [], from)([state.player, state.computer]);
      if (at === null || !near(at)) continue;
      const then = copyOf(duel);
      const events = throwOnto(duel, 'player', [above(from)]);
      expect(ofType(events, 'helicopterDown')).toMatchObject([{ from, at }]);
      expect(isCopyOf(copyOf(duel), setup, 'airport', AIRPORT, then), `${from} at ${at}`).toBe(true);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(3);
  });
});

describe('hell and a shot at something else that a helicopter takes', () => {
  interface Inner {
    aimAtTank(direct: number): { aim: Aim } | null;
    bestDirect(now: object, beam: boolean, hits: boolean): number;
    tryOut(): { inShock: { player: boolean; computer: boolean }; pieces: number[] };
    intended(shell: ShellId): { aim: Aim };
    expected(shell: ShellId, now: object): number;
    isSpent(shell: ShellId): boolean;
    trials: object;
  }
  const brainOf = (state: MatchState) => {
    const brain = new Tactician('hell', state, mulberry32(3), AIRPORT.ground, []);
    return { brain, inner: brain as unknown as Inner };
  };
  const facing = (id: VehicleId = 'howitzer'): MatchState => {
    const { state } = createSim({ playerVehicle: 'howitzer', computerVehicle: id, playerShell: 'shell', map: 'airport', seed: 1, difficulty: 'hell' });
    Object.assign(state, { turn: 'computer', turnNumber: 8, salvos: [] });
    return state;
  };
  /** How a shot at these angles flies in the match. */
  const flown = (state: MatchState, aim: Aim, isSword = false) => {
    const { computer, player, terrain, obstacles } = state;
    return traceTicks(launchPoint({ ...computer, ...aim }, player, terrain, obstacles), scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), player, MAX_TIME, state, isSword);
  };

  it('aims at no fuel tank by an arc that a helicopter is in the way of', () => {
    const state = facing();
    const tank = cellOf(5, 31); // what is built before it leaves only the high arc
    state.fuel = [tank];
    place(state, state.player, { x: 7.5, z: 31.5 });
    const seen = { taken: 0, free: 0 };
    for (let x = 3; x <= 13; x++) {
      for (let z = 28; z <= 35; z++) {
        alone(state, cellOf(x, z));
        const found = brainOf(state).inner.aimAtTank(0);
        state.helicopters!.up = [];
        const open = brainOf(state).inner.aimAtTank(0);
        alone(state, cellOf(x, z));
        expect(open).not.toBeNull();
        seen[flown(state, open!.aim).over ? 'taken' : 'free'] += 1;
        if (!found) continue;
        const { over, pos } = flown(state, found.aim);
        expect(over, `${x} ${z}`).toBeUndefined();
        expect(withinBlast({ terrain: state.terrain, ground: AIRPORT.ground }, [tank], pos, BLAST_RADIUS.shell)).toEqual([tank]);
      }
    }
    expect(Math.min(seen.taken, seen.free), JSON.stringify(seen)).toBeGreaterThan(3);
  });

  /** Each vehicle with a helicopter beside it, and whether that is in the way of the arc by which it would shoot at the player. */
  function* beside() {
    for (const id of SELECTABLE) {
      for (let dx = -5; dx <= -2; dx++) {
        for (let dz = -3; dz <= 3; dz++) {
          const state = facing(id);
          const { computer, player } = state;
          // What stands between them leaves only the high arc.
          for (let z = 5; z < 35; z++) state.terrain.height[cellOf(34, z)] = OPEN_GROUND + 9;
          state.beamCooldown.computer = 1;
          player.hp = 5000;
          const at = cellAt(computer.x + dx, computer.z + dz);
          alone(state, at);
          state.helicopters!.up = [{ cell: at, bomb: at }];
          const { brain, inner } = brainOf(state);
          yield { say: `${id} ${dx} ${dz}`, state, at, brain, inner, over: flown(state, inner.intended('mjolnir').aim).over };
        }
      }
    }
  }
  const now = { hp: 5000, beamCooldown: 1, shields: null, burnStacks: 0, burnTurnsLeft: 0, open: 1, wet: false };

  it('expects nothing of a hammer and a sword that never get to the player', () => {
    const seen = { taken: 0, free: 0 };
    for (const { say, state, inner, over } of beside()) {
      const { inShock, pieces } = inner.tryOut();
      seen[over ? 'taken' : 'free'] += 1;
      if (over) expect([inShock.player, pieces], say).toEqual([false, []]);
      else expect(inShock.player, say).toBe(true);
      expect(state.helicopters!.up, say).toHaveLength(1); // a trial changes nothing
      expect(state.helicopters!.wrecks, say).toEqual([]);
    }
    expect(Math.min(seen.taken, seen.free), JSON.stringify(seen)).toBeGreaterThan(10);
  });

  it('counts no shot at the player that one beside it takes, and shoots that one down rather than fire into it', () => {
    const seen = { taken: 0, free: 0, down: 0 };
    for (const { say, state, at, brain, inner, over } of beside()) {
      inner.trials = inner.tryOut();
      const direct = inner.bestDirect(now, false, true);
      seen[over ? 'taken' : 'free'] += 1;
      const lance = inner.expected('lance', now); // which flies as the hammer does
      if (!over) {
        expect(direct, say).toBeGreaterThanOrEqual(lance);
        continue;
      }
      // The 1910 shell alone flies lower.
      expect(direct, say).toBe(inner.isSpent('bomb1910') ? 0 : inner.expected('bomb1910', now));
      expect(direct, say).toBeLessThan(lance);
      const shell = brain.chooseShell();
      const aim = (brain as unknown as { onArc: { aim: Aim } | null }).onArc?.aim;
      const { x, z } = middleOf(at);
      if (shell === 'shell' && aim && Math.abs(Math.sin(aim.yaw - Math.atan2(x - state.computer.x, z - state.computer.z))) < 1e-9) seen.down += 1; // right at its middle
    }
    expect(Math.min(seen.taken, seen.free), JSON.stringify(seen)).toBeGreaterThan(10);
    expect(seen.down).toBeGreaterThan(5);
  });
});

describe('a copy with a thousand wrecks', () => {
  it('is refused before each of them is held against the others', () => {
    const duel = match();
    const { state } = duel;
    const then = copyOf(duel);
    const s: Snapshot = copyOf(duel);
    const [first, ...others] = [state.helicopters!.up[0].cell, cellOf(20, 20), cellOf(44, 20)];
    const wrecks = Array.from({ length: 1000 }, (_, i) => ({ from: i === 0 ? first : others[i % 2], at: null, turn: 1 + 4 * i, lost: 0, before: 0 }));
    Object.assign(s.state, { turnNumber: 4001, salvos: [], helicopters: { up: [], wrecks, next: 4001 } });
    // Of all places three small groups are left, one of them near no wreck: it takes longest to tell that nobody keeps all of those.
    const kept = new Set([others[0], others[1], cellOf(32, 30)].flatMap((cell) => [cell, cell + 1].flatMap(under)));
    put(s, 'crater', placesOf(AIRPORT).flatMap(under).filter((cell) => !kept.has(cell)), 1);
    expect(readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) })).not.toBeNull(); // each for itself could be
    let reads = 0;
    const counted = wrecks.map((wreck) => new Proxy(wreck, {
      get: (of, key) => {
        if (++reads > 10_000) throw new Error('10000 looks at 1000 wrecks');
        return Reflect.get(of, key) as unknown;
      },
    }));
    s.state.helicopters = { ...s.state.helicopters!, wrecks: counted };
    expect(isCopyOf(s, setup, 'airport', AIRPORT, then)).toBe(false);
    expect(isCopyOf(s, setup, 'airport', AIRPORT)).toBe(false);
    expect(reads).toBeLessThan(1000);
  });
});
