// The gun raised to straight up: where such a shot comes down, what the computer makes of it, and what a copy of it may tell.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, GRAVITY, MAP_W, MUZZLE_SPEED, PITCH_MAX } from '../src/contract';
import type { ProjectileState, ShellId, Sim, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { mayBurstBy } from '../src/net/bursts';
import { isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup } from '../src/net/protocol';
import { flownFor } from '../src/render/scene';
import { voxelModel } from '../src/render/voxmodels';
import { createDuel, type Duel } from '../src/sim';
import { direction, launchPoint, MAX_TIME, scale, TICK, traceTicks } from '../src/sim/ballistics';
import { exactAim, isSwallowed } from '../src/sim/computer';
import { BLAST_RADIUS, shockRadius } from '../src/sim/damage';
import { VEHICLES } from '../src/sim/data';
import { createMatch } from '../src/sim/match';
import { mayHaveReached, PELLET_PITCH_SPREAD, PELLET_YAW_SPREAD } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { blastReaches } from '../src/sim/roof';
import { type Mind, Tactician } from '../src/sim/tactics';
import { cellAt } from '../src/sim/terrain';
import { cos, exactly, sin } from '../src/sim/trig';
import { refreshVehicle } from '../src/sim/vehicle';
import { IDLE, ofType, rig, runUntil, stepWhile } from './helpers';
import { SELECTABLE } from './script';

const EAST = Math.PI / 2;
const DEG = Math.PI / 180;
const STILL = { player: IDLE, computer: IDLE };
const SHELLS: readonly ShellId[] = ['lance', 'boulder', 'rooster', 'shell', 'beam', 'bomb1910', 'molotov', 'mjolnir', 'sword'];

afterEach(() => void vi.restoreAllMocks());

function put(state: Sim['state'], v: VehicleState, x: number, z: number): void {
  Object.assign(v, { x, z });
  refreshVehicle(v, state.terrain);
}

/** A wall over nine rows of the field, so many blocks high. */
function wall({ terrain }: Sim['state'], x: number, high: number): void {
  for (let z = 16; z <= 24; z++) terrain.height[z * MAP_W + x] = 3 + high;
}

/** Fires for the player at these angles; all events until nothing is in the air. */
function shootAt(sim: Sim, yaw: number, pitch: number): SimEvent[] {
  sim.endMove();
  sim.setAim(yaw, pitch);
  expect(sim.fire()).toBe(true);
  const events: SimEvent[] = [];
  do events.push(...sim.step(TICK, IDLE)); while (sim.state.projectiles.length > 0);
  return events;
}

describe('a shot straight up', () => {
  it('has no way to go to the side, and none that is no number or goes back', () => {
    expect(PITCH_MAX).toBe(Math.PI / 2);
    for (const level of [cos(PITCH_MAX), exactly(() => cos(PITCH_MAX))]) {
      expect(level).toBeGreaterThan(0);
      expect(level).toBeLessThan(1e-15);
    }
    expect([sin(PITCH_MAX), exactly(() => sin(PITCH_MAX))]).toEqual([1, 1]);
  });

  it.each(SELECTABLE.filter((id) => id !== 'mangonel'))('of a %s comes down on its own cell, and its blast takes half of the damage there', (id) => {
    const { sim } = rig(id, 'abrams');
    const { player, terrain } = sim.state;
    const own = cellAt(player.x, player.z);
    const events = shootAt(sim, EAST, 2);
    expect(player.pitch).toBe(Math.PI / 2);
    const [{ pos, on }] = ofType(events, 'impact');
    expect([cellAt(pos.x, pos.z), on]).toEqual([own, 'ground']);
    expect(Math.hypot(pos.x - player.x, pos.z - player.z)).toBeLessThan(1e-9);
    expect(ofType(events, 'damage').map(({ side, amount, cause }) => [side, amount, cause])).toEqual([['player', 500, 'blast']]);
    expect(terrain.crater[own]).toBe(1);
  });

  it.each(SHELLS)('with a %s ends well for every vehicle, and is forecast where it ends', (shell) => {
    for (const id of SELECTABLE) {
      const { sim } = rig(id, 'abrams', shell);
      const { state } = sim;
      sim.endMove();
      sim.setAim(EAST, PITCH_MAX);
      const { landing, points } = sim.preview();
      for (const { x, y, z } of points) expect(Number.isFinite(x + y + z), id).toBe(true);
      if (id === 'trebuchet' && shell !== 'beam') expect(Math.hypot(landing!.x - state.player.x, landing!.z - state.player.z)).toBeLessThan(shell === 'bomb1910' ? 6 : 3); // a 1910 shell slides off its own hull and rolls on
      sim.fire();
      stepWhile(() => state.turn === 'player' && state.phase !== 'over', () => {
        sim.step(TICK, IDLE);
        for (const { pos, vel } of state.projectiles) expect(Number.isFinite(pos.x + pos.y + pos.z + vel.x + vel.y + vel.z), id).toBe(true);
      });
      expect([state.player.x, state.player.z, state.player.hp].every(Number.isFinite), id).toBe(true);
    }
  });
});

describe('a steep shot', () => {
  it.each([[81, 24.7], [85, 13.9], [88, 5.6]])('at %i degrees comes down some %f blocks off, where the steps of the flight have it', (degrees, far) => {
    const { sim } = rig('mortar', 'abrams');
    const { player, computer, terrain } = sim.state;
    put(sim.state, computer, 60.5, 5.5);
    const pitch = degrees * DEG;
    const from = launchPoint({ ...player, yaw: EAST, pitch }, computer, terrain);
    const foretold = traceTicks(from, scale(direction(EAST, pitch), MUZZLE_SPEED), computer, MAX_TIME, { terrain, obstacles: [] }, false);
    const [{ pos }] = ofType(shootAt(sim, EAST, pitch), 'impact');
    expect(pos.x).toBeCloseTo(foretold.down!.x, 9);
    expect(Math.abs(pos.x - from.x - far)).toBeLessThan(1);
    expect(pos.z).toBeCloseTo(player.z, 9);
  });

  it('gets over a wall of 3 blocks at a target 8 blocks away, 4 behind that, which none of 80 degrees does', () => {
    const { sim } = rig('abrams', 'tiger2');
    const { state } = sim;
    put(state, state.player, 20.5, 20.5);
    put(state, state.computer, 28.5, 20.5);
    wall(state, 24, 3);
    const { yaw, pitch } = exactAim(state.player, state.computer, 'shell', state.terrain);
    expect(pitch).toBeGreaterThan(80 * DEG);
    const events = shootAt(sim, yaw, pitch);
    expect(ofType(events, 'impact')[0].on).toBe('vehicle');
    expect(ofType(events, 'damage').map(({ side, cause }) => [side, cause])).toEqual([['computer', 'direct']]);
  });

  it('ends to the last digit where it does when it is looked at all the way, which a helicopter far off it has it be', () => {
    const { state } = rig('abrams', 'howitzer').sim;
    const { player, computer, terrain } = state;
    put(state, player, 10.5, 20.5);
    put(state, computer, 40.5, 20.5);
    const helicopters = { up: [{ cell: MAP_W - 1, bomb: null }], wrecks: [], next: null };
    const luck = mulberry32(5);
    let hits = 0;
    for (let i = 0; i < 1200; i++) {
      const [yaw, pitch, whole] = [EAST + (luck() - 0.5) * 0.04, (60 + luck() * 30) * DEG, i % 4 === 0];
      Object.assign(computer, { x: player.x + 3 + luck() * 30 });
      const [from, vel] = [launchPoint({ ...player, yaw, pitch }, computer, terrain), scale(direction(yaw, pitch), MUZZLE_SPEED)];
      const until = i % 7 ? MAX_TIME : luck() * 8;
      const [quick, all] = [undefined, helicopters].map((up) => traceTicks(from, vel, computer, until, { terrain, obstacles: [], helicopters: up }, whole));
      expect(quick, `${i}`).toEqual(all);
      hits += Number(all.hit === 'vehicle');
    }
    expect(hits).toBeGreaterThan(20);
  });

  it('is filmed from when it left the gun, also where the target is nearer than the gun is long', () => {
    const { player } = rig('tiger2', 'abrams').sim.state;
    for (const pitch of [0.2, 1.2, 87 * DEG, 89 * DEG, 89.9 * DEG, PITCH_MAX]) {
      const v = { ...player, yaw: EAST, pitch };
      const vel = scale(direction(EAST, pitch), MUZZLE_SPEED);
      const time = 2;
      const from = launchPoint(v, { ...player, x: -100 }, { ...rig('tiger2', 'abrams').sim.state.terrain, height: new Uint8Array(MAP_W * 40) });
      const shot = { pos: { x: from.x + vel.x * time, y: from.y, z: from.z }, vel: { ...vel, y: vel.y - GRAVITY * time } } as ProjectileState;
      expect(flownFor(shot, v), `${pitch}`).toBeCloseTo(time, 1);
    }
  });
});

describe('between two devices', () => {
  const setup: MatchSetup = {
    seed: 3, map: 'forest', host: 'player', delay: 6, player: { vehicle: 'mangonel', shell: 'shell' }, computer: { vehicle: 'howitzer', shell: 'shell' },
  };
  const duelOf = (): Duel => createDuel({ playerVehicle: 'mangonel', computerVehicle: 'howitzer', playerShell: 'shell', seed: 3, map: 'forest', pvp: { computerShell: 'shell' } });
  const read = (duel: Duel, pitch: number, v = PROTOCOL) => {
    const s = JSON.parse(JSON.stringify(duel.save()));
    s.state.player.pitch = pitch;
    return readMessage({ v, t: 'snap', m: 1, n: 1, e: 0, s });
  };

  it('a copy may have a gun straight up, and none that is raised farther', () => {
    const duel = duelOf();
    expect(read(duel, Math.PI / 2)).toMatchObject({ t: 'snap' });
    for (const over of [Math.PI / 2 + 2 ** -52, 1.58, 2]) expect(read(duel, over), `${over}`).toBeNull();
    const acts = [{ aim: [0, Math.PI / 2] }, { aim: [0, 1.6] }];
    expect(readMessage({ v: PROTOCOL, t: 'in', m: 1, n: 0, i: [{ acts }] })).toMatchObject({ i: [{ acts: [{ aim: [0, Math.PI / 2] }, { aim: [0, Math.PI / 2] }] }] });
  });

  it('one that still has the old limit is refused, and one of right before it was told who lit a fire', () => {
    expect(PROTOCOL).toBe(7);
    for (const v of [5, 6]) {
      expect(read(duelOf(), 0, v), `v${v}`).toBe('version');
      expect(readMessage({ v, t: 'hello', build: 'x' }), `v${v}`).toBe('version');
    }
  });

  it('a Mangonel straight up may have struck what is behind it, as far as its pellets come down there', () => {
    let behind = 0;
    for (let seed = 1; seed <= 80; seed++) {
      const pitch = (87 + (seed % 4)) * DEG;
      const duel = createDuel({ playerVehicle: 'mangonel', computerVehicle: 'howitzer', playerShell: 'shell', seed, map: 'forest', pvp: { computerShell: 'shell' } });
      const { state } = duel;
      state.terrain.height.fill(3);
      state.terrain.kind.fill(Block.Grass);
      put(state, state.player, 30.5, 20.5);
      duel.endMove('player');
      duel.setAim('player', EAST, pitch);
      duel.fire('player');
      const then = structuredClone(state.terrain);
      stepWhile(() => state.projectiles.length > 0, () => {
        const before = [...state.projectiles];
        const struck = ofType(duel.step(TICK, STILL), 'impact').map(({ pos }) => cellAt(pos.x, pos.z));
        for (const cell of struck) {
          if ((cell % MAP_W) + 0.5 < state.player.x - 2) behind += 1;
          expect(mayBurstBy(state.player, 'shell', then, then, cell), `seed ${seed}`).toBe(true);
          if (state.projectiles.length > 0) expect(mayHaveReached(state.player, state.projectiles, [cell], 1.5), `seed ${seed}: ${before.length}`).toBe(true);
        }
      });
    }
    expect(behind).toBeGreaterThan(10);
  });

  it('a copy is accepted at every moment of a steep throw', () => {
    for (const pitch of [85, 88, 90]) {
      const duel = duelOf();
      const { state } = duel;
      duel.endMove('player');
      duel.setAim('player', EAST, pitch * DEG);
      duel.fire('player');
      const world = mapOf(setup);
      stepWhile(() => state.turn === 'player', () => {
        for (let i = 0; i < 20; i++) duel.step(TICK, STILL);
        const s = structuredClone(duel.save());
        expect(readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 0, s: structuredClone(s) }), `at ${pitch}`).toMatchObject({ t: 'snap' });
        expect(isCopyOf(s, setup, 'forest', world), `at ${pitch}`).toBe(true);
      });
    }
  });
});

/** A smart computer 2 to 10 blocks from the player, hull to hull and too short of energy to drive, mostly behind a wall of 3 to 5 blocks. */
function behindWall(level: 'hard' | 'hell', seed: number): Sim {
  const [playerVehicle, computerVehicle] = [SELECTABLE[(seed * 7) % 9], SELECTABLE[seed % 9]];
  const sim = createMatch({ playerVehicle, computerVehicle, playerShell: 'lance', seed, map: 'forest', difficulty: level }, mulberry32(seed));
  const { state } = sim;
  state.terrain.height.fill(3);
  state.terrain.kind.fill(Block.Grass);
  Object.assign(state, { fuel: [], scenery: [] });
  const gap = 2 + (seed % 9) + VEHICLES[playerVehicle].radius + VEHICLES[computerVehicle].radius;
  put(state, state.player, 30.5, 20.5);
  put(state, state.computer, 30.5 + gap, 20.5);
  state.computer.energy = 0;
  if (gap > 5) wall(state, Math.floor(30.5 + gap / 2), 3 + (seed % 3));
  return sim;
}

describe('the models with the gun straight up', () => {
  it.each(SELECTABLE)('of a %s stays out of the ground, and goes no farther into the rest of it than at 80 degrees', (id) => {
    const { parts, pivot: [, py, pz] } = VEHICLES[id];
    const others = parts.filter(({ attach }) => attach !== 'barrel');
    /** The lowest corner of its voxels, and the share of them that is inside of a turret or a hull. */
    const raised = (pitch: number) => {
      const [cos, sin] = [Math.cos(pitch), Math.sin(pitch)];
      let [lowest, inside, all] = [Infinity, 0, 0];
      for (const { key, origin, positions } of voxelModel(id)) {
        for (let i = 0; key === 'barrel' && i < positions.length; i += 3) {
          const [dy, dz] = [origin[1] - py + positions[i + 1], origin[2] - pz + positions[i + 2]];
          const at = [origin[0] + positions[i], py + dy * cos + dz * sin, pz + dz * cos - dy * sin];
          lowest = Math.min(lowest, at[1]);
          inside += Number(others.some(({ center, size }) => at.every((v, axis) => Math.abs(v - center[axis]) < size[axis] / 2)));
          all += 1;
        }
      }
      return { lowest, share: inside / all };
    };
    expect(raised(PITCH_MAX).lowest).toBeGreaterThan(0.4);
    expect(raised(PITCH_MAX).share).toBeLessThan(raised(80 * DEG).share + 0.04);
  });
});

describe('a smart computer near a target behind a wall', () => {
  /** What it fires at the player there, and whether the blast or the shock of just that shot reaches itself. */
  function decide(level: 'hard' | 'hell', seed: number) {
    const sim = behindWall(level, seed);
    const { state } = sim;
    sim.endMove();
    sim.setAim(-EAST, 1.2);
    sim.fire();
    runUntil(sim, () => state.turn === 'computer' && state.phase === 'flight');
    const { computer, player, terrain, computerShell: shell } = state;
    const own = { hp: computer.hp, shock: false, blast: 0, pitch: computer.pitch, shell };
    const wins = player.id !== 'runner' && player.hp <= 1000;
    stepWhile(() => state.projectiles.length > 0, () => {
      const events = sim.step(TICK, IDLE);
      for (const { side, cause, amount } of ofType(events, 'damage')) if (side === 'computer' && cause === 'blast') own.blast += amount;
      for (const { pos } of ofType(events, 'shock')) own.shock ||= !wins && blastReaches(terrain, computer, pos, shockRadius(computer.id));
    });
    return own;
  }

  it.each(['hard', 'hell'] as const)('%s does not turn the gun on itself in 270 places', (level) => {
    const seen = { steep: 0, blasts: 0, steepBlasts: 0 };
    for (let seed = 1; seed <= 270; seed++) {
      const { shell, blast, shock, pitch } = decide(level, seed);
      if (shell === 'bomb1910') expect(blast, `seed ${seed}`).toBe(0);
      if (level === 'hell') expect(shock, `seed ${seed}`).toBe(false);
      seen.steep += Number(pitch > 80 * DEG);
      seen.blasts += Number(blast > 0);
      seen.steepBlasts += Number(blast > 0 && pitch > 80 * DEG);
    }
    expect(seen.steep).toBeGreaterThan(200);
    // Nothing keeps the other shells from it, then as now: with 80 degrees, and the wall in the way, two shots in five did it.
    // But none of the shots that go so high comes back to it, as none could with those.
    expect(seen.steepBlasts, JSON.stringify(seen)).toBe(0);
    expect(seen.blasts, JSON.stringify(seen)).toBeLessThan(5);
  });

  it.each(['hard', 'hell'] as const)('%s throws no 1910 shell that goes off next to it, also when it has meant to', (level) => {
    vi.spyOn(Tactician.prototype, 'chooseShell').mockReturnValue('bomb1910');
    let thrown = 0;
    for (let seed = 1; seed <= 216; seed++) {
      const { shell, blast } = decide(level, seed);
      if (shell !== 'bomb1910') continue;
      thrown += 1;
      expect(blast, `seed ${seed}`).toBe(0);
    }
    expect(thrown).toBeGreaterThan(20);
  });

  it('means no steep shot by which the blast reaches itself', () => {
    let steep = 0;
    for (let seed = 1; seed <= 270; seed++) {
      const { state: { computer, player, terrain } } = behindWall('hard', seed);
      const aim = exactAim(computer, player, 'shell', terrain);
      if (aim.pitch <= 80 * DEG) continue;
      const v = { ...computer, ...aim };
      const { down, pos } = traceTicks(launchPoint(v, player, terrain), scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), player, MAX_TIME, { terrain, obstacles: [] }, false);
      steep += 1;
      expect(blastReaches(terrain, computer, down ?? pos, BLAST_RADIUS.shell), `seed ${seed}`).toBe(false);
    }
    expect(steep).toBeGreaterThan(150);
  });

  /** Whether a pellet of a throw at these angles, one of many between those that are off by the most, takes this vehicle into its blast. */
  function mayStrikeItself({ computer, player, terrain }: Sim['state'], { yaw, pitch }: { yaw: number; pitch: number }): boolean {
    const from = launchPoint({ ...computer, yaw, pitch }, player, terrain);
    return Array.from({ length: 5 * 21 }, (_, i) => [(i % 5) / 2 - 1, Math.floor(i / 5) / 10 - 1]).some(([a, b]) => {
      const vel = scale(direction(yaw + a * PELLET_YAW_SPREAD, pitch + b * PELLET_PITCH_SPREAD), MUZZLE_SPEED);
      const { down, pos } = traceTicks(from, vel, player, MAX_TIME, { terrain, obstacles: [] }, false);
      return blastReaches(terrain, computer, down ?? pos, BLAST_RADIUS.shell);
    });
  }

  it.each(['hard', 'hell'] as const)('%s fires no throw of a Mangonel that may come back to it, also where all that it could mean would, and fires all the same', (level) => {
    vi.spyOn(Tactician.prototype, 'chooseShell').mockReturnValue('shell');
    const seen = { meant: 0, others: 0 };
    for (let seed = 1; seed <= 90; seed++) {
      const sim = createMatch({ playerVehicle: SELECTABLE[seed % 9], computerVehicle: 'mangonel', playerShell: 'lance', seed, map: 'forest', difficulty: level }, mulberry32(seed));
      const { state } = sim;
      state.terrain.height.fill(3);
      state.terrain.kind.fill(Block.Grass);
      Object.assign(state, { fuel: [], scenery: [] });
      const gap = 5 + (seed % 5);
      put(state, state.player, 30.5, 20.5);
      put(state, state.computer, 30.5 + gap, 20.5);
      state.computer.energy = 0;
      wall(state, Math.floor(30.5 + gap / 2), 3 + (seed % 4));
      sim.endMove();
      sim.setAim(-EAST, 1.2);
      sim.fire();
      const events = runUntil(sim, () => state.turn === 'computer' && state.phase === 'aim');
      const meant = exactAim(state.computer, state.player, 'shell', state.terrain);
      seen.meant += Number(mayStrikeItself(state, meant));
      events.push(...runUntil(sim, () => state.turn !== 'computer' || state.phase === 'flight'));
      expect([state.turn, ofType(events, 'passed')], `seed ${seed}`).toEqual(['computer', []]);
      const { computer, computerShell: shell } = state;
      seen.others += Number(shell !== 'shell');
      if (BLAST_RADIUS[shell] > 0 && computer.pitch > 80 * DEG) expect(mayStrikeItself(state, computer), `seed ${seed}: ${computer.pitch / DEG}`).toBe(false);
    }
    expect(Math.min(seen.meant, seen.others), JSON.stringify(seen)).toBeGreaterThan(10);
  });

  it('a shot that comes back to itself is not one that it may fire, and it has another for it', () => {
    const { state } = rig('abrams', 'mangonel').sim;
    put(state, state.computer, 40.5, 20.5);
    put(state, state.player, 34.5, 20.5);
    for (const level of ['hard', 'hell'] as const) {
      // At 89 degrees nine pellets may come down to either side of a hull that is across their way, and one between them on it.
      for (const [heading, pitch] of [[0, 88], [0, 89], [EAST, 89], [EAST, 89.02], [0, 90]]) {
        Object.assign(state.computer, { heading });
        const brain = new Tactician(level, state, mulberry32(1));
        const aim = { yaw: -EAST, pitch: pitch * DEG };
        expect([mayStrikeItself(state, aim), brain.mayFire('shell', aim)], `${level} ${heading} ${pitch}`).toEqual([true, false]);
        const other = brain.instead('shell', aim)!;
        expect(brain.mayFire(other.shell, other.aim)).toBe(true);
      }
      const brain = new Tactician(level, state, mulberry32(1));
      expect(brain.mayFire('shell', { yaw: -EAST, pitch: 1 })).toBe(true);
      expect(brain.instead('shell', { yaw: -EAST, pitch: 1 })).toBeNull();
    }
  });

  describe('the hammer of hell', () => {
    /** The computer with so many blocks between it and a player that any hit with it would end. */
    function facing(player: VehicleId, blocks: number, more: Partial<VehicleState> = {}, computer: VehicleId = 'howitzer') {
      const { sim } = rig(player, computer, 'shell', { difficulty: 'hell' });
      const { state } = sim;
      put(state, state.computer, 40.5, 20.5);
      put(state, state.player, 40.5 - blocks, 20.5);
      Object.assign(state.player, { hp: 500, brokenDown: false }, more);
      const strikes = (pitch: number) => {
        const from = launchPoint({ ...state.computer, yaw: -EAST, pitch }, state.player, state.terrain);
        return traceTicks(from, scale(direction(-EAST, pitch), MUZZLE_SPEED), state.player, MAX_TIME, { terrain: state.terrain, obstacles: [] }, false);
      };
      /** The high arc that comes down in the middle of those that strike the player. */
      const pitches = Array.from({ length: 1000 }, (_, i) => (80.01 + i * 0.00999) * DEG).filter((pitch) => strikes(pitch).hit === 'vehicle');
      const onto = { yaw: -EAST, pitch: pitches[pitches.length >> 1] };
      const comesBack = (aim: { yaw: number; pitch: number }) => new Tactician('hell', state, mulberry32(1)).comesBack('mjolnir', aim);
      return { sim, onto, comesBack };
    }
    const UP = { yaw: -EAST, pitch: PITCH_MAX };
    const STUCK = { brokenDown: true };

    it('is not thrown straight up beside itself, however little the player has left who is far from there', () => {
      for (const more of [{}, STUCK, { paralysis: 'paralysed' as const }]) {
        const { sim: { state }, comesBack } = facing('ballista', 15, more);
        expect(comesBack(UP), JSON.stringify(more)).toBe(true);
        const brain = new Tactician('hell', state, mulberry32(1));
        expect(brain.mayFire('mjolnir', UP)).toBe(false);
        const other = brain.instead('mjolnir', UP)!;
        expect([other.shell === 'mjolnir' && other.aim.pitch > 80 * DEG, brain.mayFire(other.shell, other.aim)]).toEqual([false, true]);
      }
    });

    it('may shock itself with one that comes down on a player who can do nothing about it, and wins by that', () => {
      const { sim, onto, comesBack } = facing('ballista', 5, STUCK);
      const { state } = sim;
      expect([onto.pitch > 80 * DEG, comesBack(onto), comesBack(UP)]).toEqual([true, false, true]);
      vi.spyOn(Tactician.prototype, 'chooseShell').mockReturnValue('mjolnir');
      vi.spyOn(Tactician.prototype, 'aim').mockReturnValue(onto);
      vi.spyOn(Tactician.prototype, 'planDrive').mockReturnValue(null);
      state.computer.energy = 0; // it stays there while the player shoots away from it
      sim.endMove();
      sim.setAim(-EAST, 1.2);
      sim.fire();
      const events = runUntil(sim, () => state.phase === 'over' || (state.turn === 'player' && state.phase === 'move'));
      expect(ofType(events, 'fired').map(({ shell }) => shell)).toEqual(['shell', 'mjolnir']);
      expect([state.phase, state.winner, state.computer.paralysis]).toEqual(['over', 'computer', null]);
    });

    it.each<[VehicleId, string, Partial<VehicleState>, boolean]>([
      ['ballista', 'can drive out of its way', {}, true],
      ['ballista', 'cannot, being paralysed', { paralysis: 'paralysed' }, false],
      ['ballista', 'has more left than it takes', { ...STUCK, hp: 1001 }, true],
      ['runner', 'goes on as a motorbike', STUCK, true],
      ['howitzer', 'may dodge it where it stands', STUCK, true],
      ['howitzer', 'is paralysed, and does not', { paralysis: 'paralysed' }, false],
      ['abrams', 'may stop it with its machine gun', STUCK, true],
      ['abrams', 'is paralysed, and does not', { paralysis: 'paralysed' }, false],
    ])('keeps off a %s next to it that %s', (id, _, more, is) => {
      const { onto, comesBack } = facing(id, 5, more);
      expect(comesBack(onto)).toBe(is);
    });

    it('of a Mangonel never counts on the one that strikes: another may come down first', () => {
      const { onto, comesBack } = facing('ballista', 4.5, { ...STUCK, hp: 100 }, 'mangonel');
      expect(comesBack(onto)).toBe(true);
    });
  });

  it('learns nothing of its direction from a shot that has come down on itself', () => {
    const { state } = rig('abrams', 'howitzer').sim;
    const { computer: { x, y, z }, player } = state;
    const brain = new Tactician('hard', state, () => 0.5);
    const lastOffset = { x: player.x - x, z: player.z - z };
    const mind: Mind = {
      ...brain.save(), lastOffset, meant: { aim: { yaw: 1, pitch: PITCH_MAX }, range: 0, gun: { x, y: y + 1.3, z }, shell: 'shell' }, seen: [[1, { x, y, z }]],
    };
    brain.load(mind, { terrain: state.terrain, ground: state.terrain.height } as Parameters<Tactician['load']>[1], []);
    brain.aim('shell');
    expect(brain.save().error.yaw).toBe(0);
  });

  it('hell foresees that a steep shot comes down on a helicopter over itself', () => {
    const { state } = rig('abrams', 'howitzer').sim;
    const { computer, player, terrain } = state;
    put(state, computer, 40.5, 20.5);
    put(state, player, 34.5, 20.5);
    const cell = 20 * MAP_W + 38;
    state.helicopters = { up: [{ cell, bomb: null }], wrecks: [], next: null };
    const brain = new Tactician('hell', state, mulberry32(1)) as unknown as { crushesItself(shell: ShellId, aim: { yaw: number; pitch: number }): boolean; overItself(): unknown[] };
    expect(brain.overItself()).toHaveLength(1);
    const seen = { falling: 0, free: 0 };
    for (let pitch = 81; pitch <= 90; pitch += 0.25) {
      const aim = { yaw: -EAST, pitch: pitch * DEG };
      const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
      const { over, time } = traceTicks(launchPoint({ ...computer, ...aim }, player, terrain), vel, player, MAX_TIME, { terrain, obstacles: [], helicopters: state.helicopters }, false);
      expect(brain.crushesItself('shell', aim), `${pitch}`).toBe(over !== undefined);
      seen.falling += Number(over !== undefined && time > 4);
      seen.free += Number(!over);
    }
    expect(Math.min(seen.falling, seen.free), JSON.stringify(seen)).toBeGreaterThan(3);
  });

  it('a Mangonel straight up throws into the water behind it as into that before it, when it is near', () => {
    const { state } = rig('abrams', 'mangonel').sim;
    const { computer, player, terrain } = state;
    put(state, computer, 30.5, 20.5);
    put(state, player, 40.5, 20.5);
    const takes = (x0: number, pitch: number) => {
      terrain.fountain = { x0, x1: x0 + 3, z0: 10, z1: 30, top: 12 };
      return isSwallowed(computer, { yaw: EAST, pitch }, player, terrain, [], 'shell');
    };
    expect([takes(24, PITCH_MAX), takes(24, 87 * DEG), takes(5, PITCH_MAX), takes(33, PITCH_MAX)]).toEqual([true, false, false, true]);
  });

  it('a Mangonel fires steeply before a fountain that none of its pellets gets as far as, and never where one does', () => {
    const { state } = rig('abrams', 'mangonel').sim;
    const { computer, player, terrain } = state;
    put(state, computer, 20.5, 20.5);
    put(state, player, 56.5, 20.5);
    const seen = { free: 0, taken: 0 };
    for (let pitch = 84; pitch <= 90; pitch += 0.5) {
      for (let x0 = 23; x0 <= 50; x0 += 1.5) {
        terrain.fountain = { x0, x1: x0 + 3, z0: 10, z1: 30, top: 12 };
        const aim = { yaw: EAST, pitch: pitch * DEG };
        const from = launchPoint({ ...computer, ...aim }, player, terrain);
        const wet = Array.from({ length: 3 * 9 }, (_, i) => [(i % 3) - 1, Math.floor(i / 3) / 4 - 1]).some(([a, b]) => (
          traceTicks(from, scale(direction(aim.yaw + a * PELLET_YAW_SPREAD, aim.pitch + b * PELLET_PITCH_SPREAD), MUZZLE_SPEED), player, MAX_TIME, { terrain, obstacles: [] }, false).hit === 'fountain'
        ));
        const is = isSwallowed(computer, aim, player, terrain, [], 'shell');
        if (wet) expect(is, `${pitch} ${x0}`).toBe(true);
        else if (x0 > from.x + MUZZLE_SPEED * Math.cos(aim.pitch - PELLET_PITCH_SPREAD) * 8.5) expect(is, `${pitch} ${x0}`).toBe(false);
        seen[wet ? 'taken' : 'free'] += 1;
      }
    }
    expect(Math.min(seen.free, seen.taken), JSON.stringify(seen)).toBeGreaterThan(30);
    terrain.fountain = { x0: 35, x1: 38, z0: 10, z1: 30, top: 12 }; // 15 blocks off
    expect(isSwallowed(computer, { yaw: EAST, pitch: PITCH_MAX }, player, terrain, [], 'shell')).toBe(false);
  });
});
