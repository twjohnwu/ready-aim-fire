import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { MatchConfig, ShellId, Sim, SimEvent, Side, Vec3, VehicleId } from '../src/contract';
import { isCopyOf, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel, type Duel } from '../src/sim';
import { shock } from '../src/sim/damage';
import type { Arena } from '../src/sim/damage';
import { VEHICLES } from '../src/sim/data';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import type { Forecast } from '../src/sim/projectile';
import { aimAt, IDLE, ofType, rig, runUntil } from './helpers';

afterEach(() => vi.restoreAllMocks());

const EAST = Math.PI / 2; // from the player towards the computer
const PITCH = 0.2; // every piece of a throw comes down on the field
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const cellOf = (x: number, z: number) => Math.floor(z) * MAP_W + Math.floor(x);

/** A match on flat open ground like that of rig(), but with the rolls of its seed: a throw has the seed's spread. */
function thrower(shell: ShellId, seed: number, computerVehicle: VehicleId = 'howitzer', extra: Partial<MatchConfig> = {}): Sim {
  const sim = createMatch(
    { playerVehicle: 'mangonel', computerVehicle, playerShell: shell, seed, map: 'forest', ...extra }, mulberry32(seed),
  );
  const { terrain, player, computer } = sim.state;
  terrain.height.fill(3);
  terrain.kind.fill(Block.Grass);
  player.y = computer.y = 3;
  player.brokenDown = false;
  sim.step(0, IDLE);
  return sim;
}

function fire(sim: Sim, pitch: number, yaw = EAST): void {
  sim.endMove();
  sim.setAim(yaw, pitch);
  sim.fire();
}

const finish = (sim: Sim): SimEvent[] => runUntil(sim, () => sim.state.projectiles.length === 0);

/** Where the middle of a 1910 throw of this pitch goes off. */
function bombSpot(): Vec3 {
  const { sim } = rig('ballista', 'howitzer', 'bomb1910');
  fire(sim, PITCH);
  return ofType(finish(sim), 'impact')[0].pos;
}

describe('the hammers of a Mangonel', () => {
  /** A shock level with the computer's hull, so far from its edge. */
  function struck(shooter: VehicleId, gap: number) {
    const { sim } = rig(shooter, 'ballista', 'mjolnir');
    const { computer } = sim.state;
    let drawn = 0;
    const events: SimEvent[] = [];
    const arena = { state: sim.state, rng: () => (drawn++, 0), emit: (e: SimEvent) => events.push(e) } as unknown as Arena;
    const pos = { x: computer.x + VEHICLES[computer.id].radius + gap, y: computer.y, z: computer.z };
    shock(arena, 'player', pos, new Set<Side>());
    return { drawn, radius: ofType(events, 'shock')[0].radius };
  }

  it('shock with radius 3, those of another vehicle with 5', () => {
    expect(struck('mangonel', 2)).toEqual({ drawn: 1, radius: 3 });
    expect(struck('mangonel', 4)).toEqual({ drawn: 0, radius: 3 });
    expect(struck('ballista', 4)).toEqual({ drawn: 1, radius: 5 });
  });

  it('say so where they come down, flown', () => {
    for (const seed of SEEDS) {
      const sim = thrower('mjolnir', seed);
      fire(sim, PITCH);
      const shocks = ofType(finish(sim), 'shock');
      expect(shocks.length).toBeGreaterThanOrEqual(4);
      expect(shocks.map((e) => e.radius)).toEqual(shocks.map(() => 3));
    }
  });
});

describe('the swords of a Mangonel', () => {
  it('are 4 to 6 that split into three each, landing 2 to the left and right of the middle one', () => {
    const thrown = new Set<number>();
    for (const seed of SEEDS) {
      const sim = thrower('sword', seed);
      sim.state.player.z = 20.5;
      sim.state.computer.z = 5.5; // out of the way of every sword
      fire(sim, PITCH);
      const count = sim.state.projectiles.length;
      thrown.add(count);
      sim.state.terrain.kind.fill(Block.Water); // or an earlier one stands in the way of a later one
      const events = finish(sim);
      expect(ofType(events, 'split')).toHaveLength(count);
      const pos = ofType(events, 'impact').map((e) => e.pos);
      expect(pos).toHaveLength(3 * count);
      // The middle ones have one 2 blocks to the left and one 2 blocks to the right; the flight is along x.
      const beside = (p: Vec3, dz: number) => pos.some((q) => Math.hypot(q.x - p.x, q.z - p.z - dz) < 0.35);
      expect(pos.filter((p) => beside(p, 2) && beside(p, -2)).length, `seed ${seed}`).toBeGreaterThanOrEqual(count);
      expect(sim.state.terrain.crater.some(Boolean)).toBe(false);
    }
    expect([...thrown].sort()).toEqual([4, 5, 6]);
  });

  /** All swords in the air are brought over the computer, `when` there are this many. */
  function drop(sim: Sim): void {
    const v = sim.state.computer;
    for (const p of sim.state.projectiles) {
      p.pos = { x: v.x, y: v.y + 6, z: v.z };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  it('do 1000 together when all hit, split or not', () => {
    for (const seed of SEEDS.slice(0, 6)) {
      for (const split of [false, true]) {
        const sim = thrower('sword', seed, 'ballista');
        sim.state.computer.x = sim.state.player.x + 20;
        sim.endMove();
        aimAt(sim);
        sim.fire();
        const count = sim.state.projectiles.length;
        if (split) runUntil(sim, () => sim.state.projectiles.length === 3 * count);
        else {
          const v = sim.state.computer;
          for (const p of sim.state.projectiles) {
            p.pos = { x: v.x, y: v.y + 0.75, z: v.z };
            p.vel = { x: 0, y: 5, z: 0 };
          }
        }
        if (split) drop(sim);
        const damage = ofType(finish(sim), 'damage');
        const pieces = split ? 3 * count : count;
        expect(damage).toHaveLength(pieces);
        for (const d of damage) expect(d.amount / (d.crit ? 1.5 : 1)).toBeCloseTo(1000 / pieces);
        expect(damage.reduce((sum, d) => sum + d.amount / (d.crit ? 1.5 : 1), 0)).toBeCloseTo(1000);
      }
    }
  });
});

describe('the 1910 bombs of a Mangonel', () => {
  it('are 4 to 6, each doing its share of 500 within 5, and add up', () => {
    for (const seed of SEEDS) {
      // Where this throw goes off, with the computer far from it; then the computer stands there.
      const free = thrower('bomb1910', seed, 'ballista');
      fire(free, PITCH);
      const spots = ofType(finish(free), 'impact').map((e) => e.pos);
      const mean = (axis: 'x' | 'z') => spots.reduce((sum, p) => sum + p[axis], 0) / spots.length;
      const sim = thrower('bomb1910', seed, 'ballista');
      Object.assign(sim.state.computer, { x: mean('x'), z: mean('z') });
      fire(sim, PITCH);
      const count = sim.state.projectiles.length;
      expect(count).toBeGreaterThanOrEqual(4);
      expect(count).toBeLessThanOrEqual(6);
      const events = finish(sim);
      expect(ofType(events, 'impact').map((e) => e.radius)).toEqual(Array(count).fill(5));
      const damage = ofType(events, 'damage').filter((d) => d.side === 'computer');
      expect(damage.length, `seed ${seed}`).toBeGreaterThanOrEqual(2);
      for (const d of damage) expect(d.amount).toBeCloseTo(500 / count);
      expect(sim.state.computer.maxHp - sim.state.computer.hp).toBeCloseTo((500 / count) * damage.length);
    }
  });

  it('dig craters of radius 3 and 1 deep, and leave a building in them standing', () => {
    for (const seed of SEEDS) {
      const sim = thrower('bomb1910', seed);
      const { terrain } = sim.state;
      const at = bombSpot();
      const wall = cellOf(at.x, at.z + 2);
      terrain.height[wall] = 8;
      terrain.kind[wall] = Block.Concrete;
      fire(sim, PITCH);
      const events = finish(sim);
      const places = ofType(events, 'impact').map((e) => e.pos);
      const dug = [...terrain.crater.keys()].filter((i) => terrain.crater[i]);
      expect(dug.length).toBeGreaterThan(20);
      for (const cell of dug) expect(terrain.height[cell]).toBe(2);
      // From the nearest place at which one went off.
      const far = Math.max(...dug.map((cell) => (
        Math.min(...places.map((p) => Math.hypot((cell % MAP_W) + 0.5 - p.x, Math.floor(cell / MAP_W) + 0.5 - p.z)))
      )));
      expect(far, `seed ${seed}`).toBeGreaterThan(2);
      expect(far, `seed ${seed}`).toBeLessThanOrEqual(3);
      expect([terrain.height[wall], terrain.crater[wall]]).toEqual([8, 0]);
      expect(ofType(events, 'collapse')).toEqual([]);
    }
  });

  it('are the only small ones: the single bomb of a Trebuchet digs radius 5, 2 deep', () => {
    const { sim } = rig('trebuchet', 'howitzer', 'bomb1910');
    fire(sim, PITCH);
    const [{ pos }] = ofType(finish(sim), 'impact');
    const { terrain } = sim.state;
    const dug = [...terrain.crater.keys()].filter((i) => terrain.crater[i]);
    const reach = Math.max(...dug.map((i) => Math.hypot((i % MAP_W) + 0.5 - pos.x, Math.floor(i / MAP_W) + 0.5 - pos.z)));
    expect(reach).toBeGreaterThan(4);
    expect(reach).toBeLessThanOrEqual(5);
    expect(terrain.height[cellOf(pos.x, pos.z)]).toBe(1);
  });
});

describe('the throws of a Mangonel between two devices', () => {
  const none = { player: IDLE, computer: IDLE };
  const make = (shell: ShellId, seed = 3) => createDuel({
    playerVehicle: 'mangonel', computerVehicle: 'howitzer', playerShell: shell, seed, map: 'forest',
    pvp: { computerShell: 'shell' },
  });

  function fired(shell: ShellId, seed = 3): Duel {
    const duel = make(shell, seed);
    const { player, computer, terrain } = duel.state;
    terrain.height.fill(3);
    terrain.kind.fill(Block.Grass);
    player.y = computer.y = 3;
    duel.endMove('player');
    duel.setAim('player', EAST, PITCH);
    duel.fire('player');
    return duel;
  }

  const run = (duel: Duel): Duel => {
    for (let i = 0; i < 600; i++) duel.step(1 / 60, none);
    return duel;
  };

  it.each([['sword', 18], ['bomb1910', 6]] as const)('%s: a copy with %i in the air is accepted and goes on alike', (shell, most) => {
    // Not every seed throws 6: the first that does is looked for.
    const seed = SEEDS.find((n) => fired(shell, n).state.projectiles.length === 6)!;
    const duel = fired(shell, seed);
    for (let i = 0; i < 600 && duel.state.projectiles.length < most; i++) duel.step(1 / 60, none);
    expect(duel.state.projectiles).toHaveLength(most);
    const copy = structuredClone(duel.save());
    const message = JSON.parse(JSON.stringify({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 0, s: copy }));
    expect(readMessage(message)).toMatchObject({ t: 'snap' });
    expect(isCopyOf(copy, {
      seed, host: 'player', delay: 6,
      player: { vehicle: 'mangonel', shell }, computer: { vehicle: 'howitzer', shell: 'shell' },
    }, 'forest')).toBe(true);
    const other = make(shell, seed);
    other.load(copy);
    expect(other.hash()).toBe(duel.hash());
    expect(run(other).hash()).toBe(run(duel).hash());
  });

  it.each(['mjolnir', 'sword', 'bomb1910'] as const)('%s: the same seed gives the same result', (shell) => {
    expect(run(fired(shell)).hash()).toBe(run(fired(shell)).hash());
  });
});

describe('the computer and the throws of a Mangonel', () => {
  it.each(['mjolnir', 'sword', 'bomb1910'] as const)('%s: its forecast is what happens', (shell) => {
    const forecasts: Forecast[] = [];
    const { evasion } = Tactician.prototype;
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation(function (this: Tactician, usual, forecast) {
      forecasts.push(forecast());
      return evasion.call(this, null, forecast);
    });
    const sim = thrower(shell, 3, 'howitzer', { difficulty: 'hard' });
    sim.state.computer.energy = 0; // it stays where it is
    fire(sim, PITCH);
    const real = ofType(finish(sim), 'impact').map((e) => [e.pos.x, e.pos.z, e.radius]);
    const told = forecasts[0].impacts.map(({ pos, radius }) => [pos.x, pos.z, radius]);
    expect(real.length).toBeGreaterThanOrEqual(4);
    expect(told).toHaveLength(real.length);
    told.forEach((values, i) => values.forEach((value, j) => expect(value).toBeCloseTo(real[i][j], 0)));
  });

  it('does not count on its hammer beyond 3 blocks', () => {
    /** Whether a computer would stand in the shock of its own trial hammer. */
    const inOwnShock = (computer: VehicleId) => {
      const { sim } = rig('ballista', computer);
      const { state } = sim;
      Object.assign(state.player, { x: 10.5, z: 20.5 });
      Object.assign(state.computer, { x: 17.5, z: 20.5 });
      return new Tactician('hard', state, () => 0.5)['tryOut']().inShock;
    };
    expect(inOwnShock('abrams')).toEqual({ player: true, computer: true });
    expect(inOwnShock('mangonel')).toEqual({ player: true, computer: false });
  });

  it('reckons with its sword as three pieces of a third each', () => {
    const { sim } = rig('ballista', 'mangonel');
    const { state } = sim;
    Object.assign(state.player, { x: 10.5, z: 20.5 });
    Object.assign(state.computer, { x: 40.5, z: 20.5 });
    const { pieces } = new Tactician('hard', state, () => 0.5)['tryOut']();
    expect(pieces.length).toBeGreaterThan(0);
    for (const piece of pieces) expect(piece).toBeCloseTo(1000 / 3);
  });

  it('does not open the way with its 1910, which takes no structures', () => {
    const picks = (computer: VehicleId) => {
      const { sim } = rig('ballista', computer, 'shell', { difficulty: 'hard' });
      const { state } = sim;
      // Walled in, out of reach of every arc, the player far off.
      for (let i = 0; i < state.terrain.height.length; i++) {
        if (i % MAP_W === 30) state.terrain.height[i] = 60;
      }
      state.beamCooldown.computer = 1;
      return new Tactician('hard', state, () => 0.5).chooseShell();
    };
    expect(picks('abrams')).toBe('bomb1910');
    expect(picks('mangonel')).toBe('shell');
  });
});
