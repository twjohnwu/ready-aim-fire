import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAP_D, MAP_W } from '../src/contract';
import type { ShellId, Sim, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { createSim, VEHICLES } from '../src/sim';
import { solvePitch } from '../src/sim/ballistics';
import { exactAim } from '../src/sim/computer';
import type { Aim } from '../src/sim/computer';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { MAP_IDS } from '../src/sim/terrain';
import { drive, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, msLimit, ofType, rig, runUntil } from './helpers';
import { digest, SELECTABLE } from './script';

afterEach(() => vi.restoreAllMocks());

const gap = ({ player, computer }: Sim['state']) => Math.hypot(player.x - computer.x, player.z - computer.z);

/** On flat open ground, with no roll that goes the computer's way. */
function face(playerShell: ShellId, blocks: number, computerVehicle: VehicleId = 'abrams', change: (sim: Sim) => void = () => {}): Sim {
  const { sim } = rig('trebuchet', computerVehicle, playerShell, { difficulty: 'hell' });
  const { player, computer, terrain } = sim.state;
  terrain.crater.fill(0);
  Object.assign(player, { x: 10.5, z: 20.5 });
  Object.assign(computer, { x: 10.5 + blocks, z: 20.5 });
  change(sim);
  for (const v of [player, computer]) refreshVehicle(v, terrain);
  return sim;
}

/** The player's shot at these angles, and what it costs the computer in energy and in HP. */
function take(sim: Sim, aim: Aim): { spent: number; harmed: boolean; events: SimEvent[]; stayed: boolean } {
  const { computer, projectiles } = sim.state;
  const { x, z, energy } = computer;
  sim.endMove();
  sim.setAim(aim.yaw, aim.pitch);
  sim.fire();
  const events = [...sim.step(0, IDLE), ...runUntil(sim, () => sim.state.phase !== 'flight' || projectiles.length === 0)];
  return {
    spent: energy - computer.energy, stayed: computer.x === x && computer.z === z, events,
    harmed: ofType(events, 'damage').some((e) => e.side === 'computer' && e.cause !== 'burn'),
  };
}

/** The same shot at a computer that cannot move, for what would have happened. */
const standing = (make: () => Sim, aim: Aim) => {
  const sim = make();
  sim.state.computer.energy = 0;
  return take(sim, aim);
};

/** Angles from the player to a point beside the computer. */
function beside({ state: { player, computer } }: Sim, aside: number, high: boolean, height = 0): Aim {
  const goal = { x: computer.x, y: computer.y + height, z: computer.z + aside };
  return { yaw: Math.atan2(goal.x - player.x, goal.z - player.z), pitch: solvePitch(player, goal, high) };
}

describe('hell dodges only what would hurt it', () => {
  const SHELLS: ShellId[] = ['shell', 'boulder', 'lance', 'rooster', 'bomb1910'];

  it.each(SHELLS)('%s: stays when it misses, and is out of the way when it does not', (shell) => {
    const make = () => face(shell, 30);
    let [missed, dodged] = [0, 0];
    for (const high of [false, true]) {
      for (let aside = -12; aside <= 12; aside += 0.75) {
        const aim = beside(make(), aside, high, 0.8);
        const say = `${aside} ${high}`;
        const now = take(make(), aim);
        if (standing(make, aim).harmed) {
          dodged += 1;
          expect([now.harmed, now.spent > 0], say).toEqual([false, true]);
        } else {
          missed += 1;
          expect([now.stayed, now.spent], say).toEqual([true, 0]);
        }
      }
    }
    expect(missed).toBeGreaterThan(5);
    expect(dodged).toBeGreaterThan(2);
  });

  it('drives no farther than out of the blast', () => {
    const make = () => face('shell', 30);
    let cases = 0;
    for (const aside of [-3, -2.5, -2, 2, 2.5, 3]) {
      const aim = beside(make(), aside, true);
      const { harmed, events } = standing(make, aim);
      const { computer } = make().state;
      const [{ pos, on }] = ofType(events, 'impact');
      if (!harmed || on !== 'ground') continue;
      cases += 1;
      const least = VEHICLES.abrams.radius + 2 - Math.hypot(pos.x - computer.x, pos.z - computer.z);
      const { spent } = take(make(), aim);
      expect(spent, `${aside}`).toBeGreaterThanOrEqual(least);
      expect(spent, `${aside}`).toBeLessThan(least + 0.6); // the margin, and the grain of the search
    }
    expect(cases).toBeGreaterThan(3);
  });

  it('steps aside from a shell without a blast by about half its own width', () => {
    const { spent, harmed } = take(face('lance', 30), beside(face('lance', 30), 0, false, 0.8));
    expect(harmed).toBe(false);
    expect(spent).toBeGreaterThan(0.5);
    expect(spent).toBeLessThan(2.5);
  });

  it('reckons with lost wheels and with a crater', () => {
    const make = () => face('shell', 30, 'abrams', ({ state: { computer, terrain } }) => {
      computer.wheelsHit = computer.wheelsHit.map((_, i) => i % 2 === 0);
      terrain.crater.fill(1);
    });
    for (const aside of [-1, 0, 1]) {
      const aim = beside(make(), aside, true);
      expect(standing(make, aim).harmed).toBe(true);
      const { harmed, spent } = take(make(), aim);
      expect([harmed, spent > 0], `${aside}`).toEqual([false, true]);
    }
  });

  const ringed = (sim: Sim) => {
    const { terrain, computer } = sim.state;
    for (let i = 0; i < terrain.height.length; i++) {
      const away = Math.hypot((i % MAP_W) + 0.5 - computer.x, Math.floor(i / MAP_W) + 0.5 - computer.z);
      if (away > 2.3 && away < 4) terrain.height[i] = 6;
    }
  };
  const straight = ({ state }: Sim) => exactAim(state.player, state.computer, state.playerShell, state.terrain);
  it.each([
    ['a shot at point-blank range', () => face('shell', 4.5), straight],
    ['the beam', () => face('beam', 30), straight],
    ['a shot too close to get away with the energy left', () => face('shell', 30, 'abrams', (sim) => (sim.state.computer.energy = 1)), straight],
    ['a shot when it is boxed in', () => face('shell', 30, 'abrams', ringed), (sim: Sim) => beside(sim, 0, true)],
    ['a shot when only the energy for the dodge skill is left', () => face('shell', 30, 'mortar', (sim) => (sim.state.computer.energy = 16)), straight],
  ])('spends nothing on %s', (_, make, aimed) => {
    const aim = aimed(make());
    // Hurt all the same: with the energy it has, so that the mortar's skill has its (failed) roll as well.
    const { harmed, spent, stayed } = take(make(), aim);
    expect({ harmed, spent, stayed }).toEqual({ harmed: true, spent: 0, stayed: true });
  });

  it('changes nothing in the match by looking ahead, and uses no roll', () => {
    for (const shell of [...SHELLS, 'molotov'] as ShellId[]) {
      const seeded = mulberry32(5);
      let rolls = 0;
      const sim = createMatch({
        playerVehicle: 'mangonel', computerVehicle: 'abrams', playerShell: shell, seed: 5, map: 'city', difficulty: 'hell',
      }, () => (rolls++, seeded()));
      const { evasion } = Tactician.prototype;
      const seen: unknown[] = [];
      vi.spyOn(Tactician.prototype, 'evasion').mockImplementation(function (this: Tactician, ...args) {
        const look = () => JSON.stringify([rolls, sim.state, ...Object.values(sim.state.terrain).map((layer) => [...layer])]);
        const before = look();
        const result = evasion.apply(this, args);
        seen.push(look() === before);
        return result;
      });
      sim.endMove();
      const aim = exactAim(sim.state.player, sim.state.computer, shell, sim.state.terrain);
      sim.setAim(aim.yaw, aim.pitch);
      sim.fire();
      expect(seen, shell).toEqual([true]);
      vi.restoreAllMocks();
    }
  });
});

describe('hell keeps its distance', () => {
  /** The player shoots at the sky; then the computer's own turn up to its shot. */
  function turn(sim: Sim): VehicleState {
    const { state } = sim;
    sim.endMove();
    sim.setAim(-Math.PI / 2, 1.3);
    sim.fire();
    runUntil(sim, () => state.turn === 'computer' && state.phase === 'aim');
    return state.computer;
  }

  it('backs away to 6 blocks from a player beside it, and no farther than that takes', () => {
    for (const vehicle of ['abrams', 'howitzer', 'tiger2'] as const) {
      const sim = face('shell', 4, vehicle);
      const plan = new Tactician('hell', sim.state, () => 0.5).retreat();
      expect(plan!.distance, vehicle).toBeGreaterThan(1.9);
      expect(plan!.distance, vehicle).toBeLessThan(2.6);
      turn(sim);
      expect(gap(sim.state), vehicle).toBeGreaterThanOrEqual(6);
    }
  });

  it('does so out of a corner too, and stays on the map', () => {
    for (const [x, z, px, pz] of [[2, 2, 5, 5], [62, 38, 59, 35], [2, 20, 6, 20], [30, 2, 30, 6]]) {
      const sim = face('shell', 30, 'abrams', ({ state }) => {
        Object.assign(state.computer, { x, z });
        Object.assign(state.player, { x: px, z: pz });
      });
      const v = turn(sim);
      expect(gap(sim.state), `${x} ${z}`).toBeGreaterThanOrEqual(6);
      const r = VEHICLES.abrams.radius;
      expect(v.x >= r && v.x <= MAP_W - r && v.z >= r && v.z <= MAP_D - r).toBe(true);
    }
  });

  it('goes behind cover when that is about as near', () => {
    const plan = (walled: boolean) => {
      const { state } = face('shell', 5, 'mortar', (sim) => {
        for (const v of [sim.state.player, sim.state.computer]) v.z = 19.7;
        if (walled) sim.state.terrain.height[20 * MAP_W + 13] = 9;
      });
      return new Tactician('hell', state, () => 0.5).retreat()!;
    };
    expect(Math.abs(plan(false).z)).toBeLessThan(0.01); // straight away
    expect(plan(true).z).toBeGreaterThan(0.1);
    expect(plan(true).distance).toBeLessThan(plan(false).distance + 1);
  });

  it('stays when the player is 6 blocks off, when there is no way out, and on hard', () => {
    const at = (blocks: number, mode: 'hard' | 'hell', change?: (sim: Sim) => void) => (
      new Tactician(mode, face('shell', blocks, 'abrams', change).state, () => 0.5).retreat()
    );
    expect(at(6, 'hell')).toBeNull();
    expect(at(5.9, 'hell')).not.toBeNull();
    expect(at(4, 'hard')).toBeNull();
    expect(at(4, 'hell', ({ state }) => (state.computer.energy = 0))).toBeNull();
    expect(at(4, 'hell', ({ state }) => (state.computer.brokenDown = true))).toBeNull();
    const walled = ({ state: { terrain, computer } }: Sim) => {
      for (let i = 0; i < terrain.height.length; i++) {
        if (Math.hypot((i % MAP_W) + 0.5 - computer.x, Math.floor(i / MAP_W) + 0.5 - computer.z) > 1.9) terrain.height[i] = 6;
      }
    };
    expect(at(4, 'hell', walled)).toBeNull();
  });

  it('does not back into a hollow that it could not drive out of', () => {
    // A lane 5 wide: the ground drops at 4.5 blocks behind it and ends 2 blocks farther on.
    const lane = (floor: number) => (vehicle: VehicleId) => face('shell', 4, vehicle, ({ state: { terrain } }) => {
      for (let i = 0; i < terrain.height.length; i++) {
        const x = i % MAP_W;
        if (Math.abs(Math.floor(i / MAP_W) - 20) > 2 || x >= 17) terrain.height[i] = 9;
        else if (x >= 15) terrain.height[i] = floor;
      }
    });
    const plan = (sim: Sim) => new Tactician('hell', sim.state, () => 0.5).retreat();
    for (const vehicle of ['abrams', 'tiger2'] as const) {
      expect(plan(lane(2)(vehicle)), vehicle).not.toBeNull(); // a block down, which it can climb again
      expect(plan(lane(0)(vehicle)), vehicle).toBeNull();
    }
  });

  it.each([
    ['inside 6 blocks again, after it got out', 7, 6],
    ['closer still, when it could not get out', 4, 4],
  ])('does not drive back %s', (_, blocks, least) => {
    // Every place that far from the player is in a crater, so the better ground is all nearer to it.
    const sim = () => face('shell', blocks, 'abrams', ({ state: { player, terrain } }) => {
      for (let i = 0; i < terrain.height.length; i++) {
        const away = Math.hypot((i % MAP_W) + 0.5 - player.x, Math.floor(i / MAP_W) + 0.5 - player.z);
        terrain.crater[i] = away > least - 0.75 ? 1 : 0;
      }
    });
    /** How far from the player its move ends. */
    const end = (mode: 'hard' | 'hell') => {
      const { state } = sim();
      const plan = new Tactician(mode, state, () => 0.5).planDrive();
      const { computer, player, terrain } = state;
      for (let left = plan?.distance ?? 0; left > 1e-6;) {
        const moved = drive(computer, player, terrain, plan!.x, plan!.z, Math.min(0.5, left) / computer.speed);
        if (moved === 0) break;
        left -= moved;
      }
      return gap(state);
    };
    expect(end('hard')).toBeLessThan(least - 0.5); // the nearer ground is worth the drive
    expect(end('hell')).toBeGreaterThanOrEqual(least);
  });

  it('does it once in a turn, also when it did not get far enough', () => {
    // A lane that is closed at 1.5 blocks behind it.
    const sim = face('shell', 4, 'abrams', ({ state: { terrain, computer } }) => {
      for (let i = 0; i < terrain.height.length; i++) {
        const z = Math.floor(i / MAP_W) + 0.5;
        if (Math.abs(z - computer.z) > 2 || (i % MAP_W) >= computer.x + VEHICLES.abrams.radius + 1.5) terrain.height[i] = 6;
      }
    });
    const { state } = sim;
    const { energy } = state.computer;
    const asked = vi.spyOn(Tactician.prototype, 'retreat');
    turn(sim);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.results[0].value).not.toBeNull();
    expect(gap(state)).toBeGreaterThan(4.5);
    expect(gap(state)).toBeLessThan(6);
    expect(energy - state.computer.energy).toBeLessThan(gap(state) - 4 + 0.5); // nearly straight back, and not a second time
  });
});

describe('hell matches against a player who drives up to it', () => {
  const LONGEST_TURN = 25; // s
  const SHELLS: ShellId[] = ['shell', 'lance', 'bomb1910', 'molotov', 'boulder', 'rooster', 'beam'];

  /** The player comes as close as it can for up to 4 s and shoots straight at the computer. */
  function chase(seed: number): SimEvent[] {
    const sim = createSim({
      playerVehicle: SELECTABLE[seed % 9], playerShell: SHELLS[seed % 7], map: MAP_IDS[seed % MAP_IDS.length], seed, difficulty: 'hell',
    });
    const { state } = sim;
    const events: SimEvent[] = [];
    let [turn, time] = [0, 0];
    const step = (x = 0, z = 0) => {
      events.push(...sim.step(1 / 30, { x, z }));
      time = state.turnNumber === turn ? time + 1 / 30 : 0;
      turn = state.turnNumber;
      if (time > LONGEST_TURN) throw new Error(`seed ${seed}: turn ${turn} is stuck`);
    };
    while (state.phase !== 'over') {
      if (state.turn === 'player' && state.phase === 'move') {
        const { player, computer } = state;
        for (let i = 0; i < 120 && gap(state) > 3.5 && player.energy > 0; i++) step(computer.x - player.x, computer.z - player.z);
        sim.endMove();
        const aim = exactAim(player, computer, state.playerShell, state.terrain);
        sim.setAim(aim.yaw, aim.pitch);
        if (!sim.fire()) sim.passTurn();
      }
      step();
    }
    expect(state.winner, `seed ${seed}`).not.toBeNull();
    return events;
  }

  it('54 on all maps end, each in the same way again, with one retreat in a turn at most and no long wait', () => {
    const times: number[] = [];
    const { evasion, retreat } = Tactician.prototype;
    let turns: number[] = [];
    let retreats = 0;
    const timed = <T>(run: () => T): T => {
      const start = performance.now();
      const result = run();
      times.push(performance.now() - start);
      return result;
    };
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation(function (this: Tactician, ...args) {
      return timed(() => evasion.apply(this, args));
    });
    vi.spyOn(Tactician.prototype, 'retreat').mockImplementation(function (this: Tactician) {
      const plan = timed(() => retreat.call(this));
      turns.push((this as unknown as { state: Sim['state'] }).state.turnNumber);
      if (plan) retreats += 1;
      return plan;
    });
    for (let seed = 0; seed < 54; seed++) {
      turns = [];
      const log = digest(chase(seed));
      expect(new Set(turns).size, `seed ${seed}`).toBe(turns.length);
      expect(digest(chase(seed)), `seed ${seed}`).toBe(log);
    }
    expect(retreats).toBeGreaterThan(20);
    times.sort((a, b) => a - b);
    // Not the slowest one: that is the machine being busy as often as not.
    expect(times[Math.floor(times.length * 0.95)]).toBeLessThan(msLimit(20));
  }, 120_000);
});
