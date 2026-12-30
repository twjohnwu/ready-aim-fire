// What the computer makes of fuel tanks: hard and hell drive by way of one that pays, hell burns one beside the player or takes it away
// from it, and easy looks at none.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAP_D, MAP_W } from '../src/contract';
import type { DriveInput, MatchState, Sim, SimEvent, VehicleState } from '../src/contract';
import { createDuel, createSim } from '../src/sim';
import { reaches } from '../src/sim/computer';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { createVehicle, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, land, ofType, stepWhile } from './helpers';
import { cellOf, RANGE, range } from './range';
import { playScript, SELECTABLE } from './script';

afterEach(() => void vi.restoreAllMocks());

const SMART = ['hard', 'hell'] as const;
const middle = (cell: number) => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });
const ground = new Uint8Array(MAP_W * MAP_D).fill(3);

/** On the range, as the turn of the computer is about to begin, which is at (50.5, 20.5), and the player far off at (10.5, 20.5). */
function scene(difficulty: 'easy' | 'hard' | 'hell', fuel: number[], more: (sim: Sim) => void = () => {}): Sim {
  range([], { first: { x: 10.5, z: 20.5 }, second: { x: 50.5, z: 20.5 } }, fuel);
  const sim = createSim({ playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', map: RANGE, seed: 2, difficulty });
  const { state } = sim;
  Object.assign(state.player, { x: 10.5, z: 20.5 });
  Object.assign(state.computer, { x: 50.5, z: 20.5, energy: 60 });
  more(sim);
  for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
  return sim;
}
const brainOf = ({ state }: Sim, mode: 'hard' | 'hell') => new Tactician(mode, state, mulberry32(3), ground);

/** The player shoots at nothing; plays on until the computer has driven. */
function driven(sim: Sim): SimEvent[] {
  const { state } = sim;
  const events: SimEvent[] = [];
  sim.endMove();
  sim.setAim(-Math.PI / 2, 0.3); // off the map
  sim.fire();
  stepWhile(() => state.turn === 'player' || state.phase === 'move', () => events.push(...sim.step(1 / 60, IDLE)), 'it does not stop', 3000);
  return events;
}
const wall = ({ terrain }: Sim['state'], x: number, z0: number, z1: number, high = 8) => {
  for (let z = z0; z <= z1; z++) terrain.height[cellOf(x, z)] = high;
};

describe('a way by a tank', () => {
  it.each(SMART)('%s fetches one near it, and has more energy for it', (mode) => {
    const tank = cellOf(50, 23);
    const sim = scene(mode, [tank]);
    expect(brainOf(scene(mode, []), mode).planDrive()).toBeNull(); // flat ground: nowhere is better
    const events = driven(sim);
    expect(ofType(events, 'fuelTaken').map(({ side, cell }) => [side, cell])).toEqual([['computer', tank]]);
    expect(sim.state.computer.energy).toBeGreaterThan(60);
  });

  it.each(SMART)('%s leaves one that costs more than it gives: too far off, or with hardly any room for it', (mode) => {
    expect(brainOf(scene(mode, [cellOf(50, 34)]), mode).planDrive()).toBeNull();
    expect(brainOf(scene(mode, [cellOf(50, 23)], ({ state }) => (state.computer.energy = 100)), mode).planDrive()).toBeNull();
  });

  it.each(SMART)('%s goes back behind its wall with it, and does not stop in the open', (mode) => {
    // It stands behind the end of a wall that hides nothing beside it; the tank lies so far out there that its hull has to follow.
    const tank = cellOf(50, 26);
    const sim = scene(mode, [tank], ({ state }) => wall(state, 47, 17, 22));
    const { computer } = sim.state;
    const plan = brainOf(sim, mode).planDrive();
    expect(plan?.then).toBeDefined();
    const from = { x: computer.x, z: computer.z };
    expect(ofType(driven(sim), 'fuelTaken')).toHaveLength(1);
    expect(Math.hypot(computer.x - from.x, computer.z - from.z)).toBeLessThan(0.4);
  });

  it.each(SMART)('%s goes only as far as it takes to touch one, also where its middle does not get to the cell', (mode) => {
    const tank = cellOf(50, 24);
    const fence = ({ state }: Sim) => void (state.terrain.height[cellOf(48, 25)] = state.terrain.height[cellOf(52, 25)] = 8); // it does not fit between them
    const sim = scene(mode, [tank], fence);
    const plan = brainOf(sim, mode).planDrive();
    expect([plan !== null, plan?.then]).toEqual([true, undefined]);
    expect(plan!.distance).toBeLessThan(2.2); // 4 to the middle of it, less the 1.85 that it is long ahead
    expect(ofType(driven(sim), 'fuelTaken').map(({ side, cell }) => [side, cell])).toEqual([['computer', tank]]);
    expect(sim.state.computer.z).toBeLessThan(22.7);
  });

  it.each(SMART)('%s goes to the same place as without one, by way of it', (mode) => {
    const inCrater = ({ state }: Sim) => void (state.terrain.crater[cellOf(50, 20)] = 1); // it wants to leave
    const bare = scene(mode, [], inCrater);
    driven(bare);
    const { x, z } = bare.state.computer;
    // A block and a half beside the middle of that way.
    const [dx, dz] = [x - 50.5, z - 20.5];
    const far = Math.hypot(dx, dz);
    expect(far).toBeGreaterThan(2);
    const tank = cellOf(Math.floor(50.5 + dx / 2 - (1.5 * dz) / far), Math.floor(20.5 + dz / 2 + (1.5 * dx) / far));
    const sim = scene(mode, [tank], inCrater);
    expect(ofType(driven(sim), 'fuelTaken')).toHaveLength(1);
    expect(sim.state.computer.energy).toBeGreaterThan(bare.state.computer.energy);
    expect(sim.state.terrain.crater[cellOf(Math.floor(sim.state.computer.x), Math.floor(sim.state.computer.z))]).toBe(0);
  });

  it.each(SMART)('%s does not stop for one while something threatens it, nor with a track broken', (mode) => {
    const tank = cellOf(50, 23);
    const flees = scene(mode, [tank], ({ state }) => void state.salvos.push({ barrage: 'guns', cells: [cellOf(50, 20)], lands: 4, hidden: false }));
    expect(brainOf(flees, mode).planDrive()?.then).toBeUndefined();
    for (const way of ['brokenDown', 'pushed'] as const) {
      expect(brainOf(scene(mode, [tank], ({ state }) => void (state.computer[way] = true)), mode).planDrive(), way).toBeNull();
    }
  });

  it.each(SMART)('%s leaves one that pays while the wall of a fountain stands, and fetches it when that is down', (mode) => {
    const tank = cellOf(50, 24);
    const taken = (isUp: boolean) => {
      const sim = createSim({ playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', map: 'dubai', seed: 2, difficulty: mode });
      const { state } = sim;
      Object.assign(state.computer, { x: 50.5, z: 21.5, energy: 60 });
      refreshVehicle(state.computer, state.terrain);
      state.fountain = isUp ? { begins: state.turnNumber + 1, hidden: false } : null;
      const events = driven(sim);
      expect(state.terrain.fountain !== undefined).toBe(isUp);
      return ofType(events, 'fuelTaken').map(({ side, cell }) => [side, cell]);
    };
    expect(taken(false)).toEqual([['computer', tank]]);
    expect(taken(true)).toEqual([]);
  });

  it.each(SMART)('%s goes for none across a salvo that is about to land on it', (mode) => {
    const tank = cellOf(50, 26);
    const sim = scene(mode, [tank], ({ state }) => {
      wall(state, 47, 17, 22);
      state.salvos.push({ barrage: 'guns', cells: [cellOf(50, 27)], lands: 4, hidden: false });
    });
    const plan = brainOf(sim, mode).planDrive();
    expect(plan === null || plan.then !== undefined).toBe(true); // it may pass there, but not stay
  });

  it('it reckons the way just as the match then goes, also round a corner that it slides on', () => {
    const dice = mulberry32(9);
    let slid = 0;
    let taken = 0;
    for (let i = 0; i < 60; i++) {
      const tanks = Array.from({ length: 12 }, () => cellOf(44 + Math.floor(dice() * 12), 14 + Math.floor(dice() * 12)));
      range([], { first: { x: 10.5, z: 20.5 }, second: { x: 50.5, z: 20.5 } }, tanks);
      const duel = createDuel({ seed: 2, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' } });
      duel.endMove('player');
      duel.setAim('player', -Math.PI / 2, 0.3);
      duel.fire('player');
      stepWhile(() => duel.state.turn === 'player', () => void duel.step(1 / 60, { player: IDLE, computer: IDLE }));
      const { state } = duel;
      Object.assign(state.computer, { x: 50.5, z: 20.5, energy: 60 });
      for (let n = 0; n < 6; n++) wall(state, 46 + Math.floor(dice() * 9), ...((z) => [z, z] as const)(16 + Math.floor(dice() * 9)));
      for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
      const angle = dice() * 2 * Math.PI;
      const way: DriveInput & { distance: number } = { x: Math.sin(angle), z: Math.cos(angle), distance: 5 };
      const run = { v: { ...state.computer }, fuel: [...state.fuel] };
      (new Tactician('hell', state, mulberry32(3), ground) as unknown as { follow(run: { v: VehicleState; fuel: number[] }, way: DriveInput & { distance: number }, longest: number): boolean }).follow(run, way, Infinity);
      const { computer } = state;
      for (let left = way.distance; left > 1e-6;) {
        const { x, z } = computer;
        duel.step(Math.min(1 / 60, left / computer.speed), { player: IDLE, computer: way });
        const moved = Math.hypot(computer.x - x, computer.z - z);
        if (moved === 0) break;
        left -= moved;
      }
      expect([run.fuel, run.v.energy.toFixed(6), run.v.x.toFixed(6), run.v.z.toFixed(6)], `way ${i}`).toEqual([state.fuel, computer.energy.toFixed(6), computer.x.toFixed(6), computer.z.toFixed(6)]);
      slid += Number(Math.abs((computer.x - 50.5) * way.z - (computer.z - 20.5) * way.x) > 0.1);
      taken += Number(state.fuel.length < new Set(tanks).size);
    }
    expect(slid).toBeGreaterThan(5);
    expect(taken).toBeGreaterThan(10);
  });

  it('easy looks at none', () => {
    const tanks = [cellOf(50, 23), cellOf(48, 20), cellOf(12, 23)];
    const [plan, shot] = [vi.spyOn(Tactician.prototype, 'planDrive'), vi.spyOn(Tactician.prototype, 'chooseShell')];
    driven(scene('easy', tanks));
    expect([plan.mock.calls.length, shot.mock.calls.length]).toEqual([0, 0]);
  });
});

describe('a shot at a tank', () => {
  const tank = cellOf(12, 22);
  /** The player is behind a wall that is too high for every arc, and `outside` before it. */
  const outside = cellOf(17, 20);
  const hidden = ({ state }: Sim) => {
    state.phase = 'aim';
    state.turn = 'computer';
    state.beamCooldown.computer = 1;
    for (let x = 13; x <= 15; x++) wall(state, x, 12, 28, 40);
  };
  const minds = (brain: Tactician) => brain as unknown as {
    aimAtTank(direct: number): { aim: { yaw: number; pitch: number } } | null; burnsBy(cell: number, v: VehicleState): number; gainsBy(cell: number, v: VehicleState): number;
  };

  it('hell burns one beside a player that no shot reaches; hard does not', () => {
    const aims = SMART.map((mode) => {
      const sim = scene(mode, [tank], (s) => {
        s.state.phase = 'aim';
        s.state.turn = 'computer';
        s.state.beamCooldown.computer = 1;
      });
      return minds(brainOf(sim, mode)).aimAtTank(0);
    });
    expect(aims[0]).toBeNull();
    const { yaw, pitch } = aims[1]!.aim;
    range([], { first: { x: 10.5, z: 20.5 }, second: { x: 50.5, z: 20.5 } }, [tank]);
    const duel = createDuel({ seed: 2, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    duel.endMove('player');
    duel.setAim('player', -Math.PI / 2, 0.3);
    duel.fire('player');
    stepWhile(() => duel.state.turn === 'player', () => void duel.step(1 / 60, { player: IDLE, computer: IDLE }));
    Object.assign(duel.state.player, { x: 10.5, z: 20.5 });
    Object.assign(duel.state.computer, { x: 50.5, z: 20.5 });
    duel.endMove('computer');
    duel.setAim('computer', yaw, pitch);
    duel.fire('computer');
    expect(ofType(land(duel), 'fuelBroken').map(({ cell }) => cell)).toEqual([tank]);
  });

  it('hell chooses it only when that is worth more than its best shot', () => {
    const chosen = (hide: boolean) => {
      const sim = scene('hell', [hide ? outside : tank], (s) => {
        s.state.beamCooldown.computer = 1;
        if (hide) hidden(s);
      });
      const brain = brainOf(sim, 'hell');
      const spy = vi.spyOn(minds(brain), 'aimAtTank');
      const shell = brain.chooseShell();
      return { shell, asked: spy.mock.calls.map(([direct]) => direct), found: spy.mock.results.map(({ value }) => value as unknown) };
    };
    const open = chosen(false);
    expect(open.asked[0]).toBeGreaterThan(500);
    expect(open.found).toEqual([null]);
    const hid = chosen(true);
    expect(hid.asked).toEqual([0]); // the house keeps the 1910 shell from opening the way
    expect(hid.found[0]).not.toBeNull();
    expect(hid.shell).toBe('shell');
  });

  it('reckons with the chance of the fire, with one that burns already, and with its own danger', () => {
    const sim = scene('hell', [tank]);
    const { player, computer } = sim.state;
    const brain = minds(brainOf(sim, 'hell'));
    const near = brain.burnsBy(tank, player);
    expect(near).toBeGreaterThan(200);
    expect(near).toBeLessThan(800); // one stack through four turns
    expect(brain.burnsBy(cellOf(18, 20), player)).toBeLessThan(near);
    expect(brain.burnsBy(cellOf(22, 20), player)).toBe(0);
    Object.assign(player, { burnStacks: 5, burnTurnsLeft: 4 }); // the most that there can be
    expect(brain.burnsBy(tank, player)).toBe(0);
    Object.assign(player, { burnStacks: 0, burnTurnsLeft: 0 });
    // Beside itself it burns none, whoever else is there.
    Object.assign(computer, { x: 14.5, z: 24.5 });
    refreshVehicle(computer, sim.state.terrain);
    expect(brain.aimAtTank(0)).toBeNull();
  });

  it('counts no fire that a jet puts out before it burns, and counts that where the jet ends in time', () => {
    const post = cellOf(10, 23);
    const set = (hydrants: NonNullable<MatchState['hydrants']>) => {
      const sim = scene('hell', [tank], ({ state }) => {
        state.beamCooldown.computer = 1;
        state.hydrants = hydrants;
        if (hydrants.jets.length > 0) state.terrain.jets = hydrants.jets.map(({ cell }) => cell);
      });
      const brain = minds(brainOf(sim, 'hell'));
      return [brain.burnsBy(tank, sim.state.player) > 0, brain.aimAtTank(100) !== null]; // for more than its energy
    };
    const { turnNumber } = scene('hell', [tank]).state;
    expect(set({ whole: [], jets: [] })).toEqual([true, true]);
    expect(set({ whole: [], jets: [{ cell: post, until: turnNumber + 1 }] })[0]).toBe(true);
    expect(set({ whole: [], jets: [{ cell: post, until: turnNumber + 2 }] })).toEqual([false, false]);
    expect(set({ whole: [cellOf(11, 22)], jets: [] })).toEqual([true, false]); // the very shot at the tank bursts that one
  });

  it('hell fires at a part of the player that sticks out rather than at a tank beside it', () => {
    const sim = scene('hell', [tank], ({ state }) => {
      state.phase = 'aim';
      state.turn = 'computer';
      state.beamCooldown.computer = 1;
      for (let x = 13; x <= 15; x++) wall(state, x, 12, 20, 40);
    });
    const { state } = sim;
    const brain = brainOf(sim, 'hell');
    expect(minds(brain).aimAtTank(0)).not.toBeNull();
    const shell = brain.chooseShell();
    expect(reaches(state.computer, brain.aim(shell), state.player, state.terrain, state.obstacles, shell)).toBe(true);
  });

  it('hell opens the way with the 1910 shell rather than burn a tank that is worth hardly more than its energy; where it cannot, it takes even that', () => {
    const chosen = (cell: number, id: 'abrams' | 'mangonel') => {
      const sim = scene('hell', [cell], ({ state }) => {
        Object.assign(state, { phase: 'aim', turn: 'computer' });
        state.beamCooldown.computer = 1;
        state.terrain.height.fill(3); // no house in the way of the 1910 shell
        for (let x = 13; x <= 15; x++) wall(state, x, 8, 23, 40); // the player gets out past the end of it
        Object.assign(state.computer, { ...createVehicle('computer', id, state.terrain), x: 50.5, z: 20.5 });
      });
      const brain = brainOf(sim, 'hell');
      return [Math.round(minds(brain).burnsBy(cell, sim.state.player)), minds(brain).gainsBy(cell, sim.state.player), minds(brain).aimAtTank(0) !== null, brain.chooseShell()];
    };
    const [out, beside] = [cellOf(17, 28), cellOf(10, 26)];
    expect(chosen(out, 'abrams')).toEqual([0, 100, true, 'bomb1910']);
    expect(chosen(out, 'mangonel')).toEqual([0, 100, true, 'shell']); // whose bombs are not counted on for that
    const near = chosen(beside, 'abrams');
    expect(near[0]).toBeGreaterThan(200);
    expect(near.slice(2)).toEqual([true, 'shell']);
  });

  it('denies the player one within a move of it, whatever energy that has, which is its secret, and none that it is as near to itself', () => {
    const far = cellOf(20, 20); // out of reach of the fire
    const sim = scene('hell', [far]);
    const { player } = sim.state;
    const brain = minds(brainOf(sim, 'hell'));
    const aim = brain.aimAtTank(0);
    expect(aim).not.toBeNull();
    for (const energy of [100, 99, 50, 5, 0]) {
      player.energy = energy;
      expect([brain.gainsBy(far, player), brain.aimAtTank(0)], `with ${energy}`).toEqual([100, aim]);
      expect(player.energy).toBe(energy);
    }
    expect(brain.aimAtTank(100)).toBeNull();
    expect([cellOf(23, 20), cellOf(26, 20)].map((cell) => brain.gainsBy(cell, player))).toEqual([100, 0]); // it only has to touch it
    // Of its own it knows how much it has.
    const { computer } = sim.state;
    const own = [100, 50, 5, 3].map((energy) => brain.gainsBy(cellOf(44, 20), Object.assign(computer, { energy })));
    expect(own).toEqual([0, 100, 100, 0]);
    for (const held of [{ pushed: true }, { paralysis: 'paralysed' }, { brokenDown: true }] as const) {
      const was = { pushed: player.pushed, paralysis: player.paralysis, brokenDown: player.brokenDown };
      expect(brain.gainsBy(far, Object.assign(player, held)), Object.keys(held)[0]).toBe(0);
      Object.assign(player, was);
    }
    expect(brain.gainsBy(far, player)).toBe(100);
    wall(sim.state, 15, 8, 33);
    expect([brain.gainsBy(far, player), brain.aimAtTank(0)]).toEqual([0, null]);
  });
});

describe('whole matches', () => {
  it.each(['downtown', 'beach', 'railway', 'airport'] as const)('on %s end with a winner, on every level', (map) => {
    let taken = 0;
    for (const difficulty of ['easy', 'hard', 'hell'] as const) {
      for (let seed = 1; seed <= 20; seed++) {
        const { sim, events } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map, seed, difficulty }, { x: Math.sin(seed), z: Math.cos(seed) });
        expect([sim.state.phase, sim.state.winner !== null], `${difficulty}, seed ${seed}`).toEqual(['over', true]);
        expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
        if (difficulty !== 'easy') taken += ofType(events, 'fuelTaken').filter(({ side }) => side === 'computer').length;
      }
    }
    expect(taken).toBeGreaterThan(0);
  }, 240_000);
});
