import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN, SUDDEN_DEATH_TURNS } from '../src/contract';
import type { MapId, ShellId, Sim, SimEvent, Vec3, VehicleId } from '../src/contract';
import { createSim, SHELLS, VEHICLES } from '../src/sim';
import { direction, flightAt, launchPoint, scale, solvePitch, traceShot } from '../src/sim/ballistics';
import { computerAim, drawShell, drawVehicle, evadeDirection, exactAim } from '../src/sim/computer';
import { mulberry32 } from '../src/sim/rng';
import { MAP_IDS } from '../src/sim/terrain';
import { bodyCentre } from '../src/sim/hit';
import { createMatch } from '../src/sim/match';
import { refreshVehicle } from '../src/sim/vehicle';
import { aimAt, IDLE, ofType, rig, runUntil, shoot } from './helpers';
import { oldForest } from './oldfield';
import { RANGE, range, roof, UNDER } from './range';

afterEach(() => void vi.restoreAllMocks());

beforeEach(() => void oldForest()); // rig() stood on the first Forest, which had no animals to stop a shot

const NORTH = { x: 0, z: 1 };

function shares<T extends string>(pick: (seed: number) => T, draws = 20000): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let seed = 0; seed < draws; seed++) {
    const key = pick(seed);
    counts[key] = (counts[key] ?? 0) + 1 / draws;
  }
  return counts;
}

describe('computer odds', () => {
  it('fires Shell 40% and every other shell 7.5%', () => {
    const odds = shares((seed) => drawShell(mulberry32(seed)));
    expect(Object.keys(odds).sort()).toEqual(Object.keys(SHELLS).sort());
    for (const [id, share] of Object.entries(odds)) {
      expect(Math.abs(share - (id === 'shell' ? 0.4 : 0.075))).toBeLessThan(0.015);
    }
  });

  it('picks Tiger II 20% and every other vehicle 10%', () => {
    const odds = shares((seed) => drawVehicle(mulberry32(seed)));
    const selectable = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);
    expect(Object.keys(odds).sort()).toEqual(selectable.sort());
    for (const [id, share] of Object.entries(odds)) {
      expect(Math.abs(share - (id === 'tiger2' ? 0.2 : 0.1))).toBeLessThan(0.015);
    }
  });

  it('aims exactly half the time and drifts 1 to 20 whole degrees otherwise', () => {
    const { player, computer, terrain } = rig('abrams', 'tiger2').sim.state;
    const exact = exactAim(computer, player, 'shell', terrain);
    const rng = mulberry32(11);
    const drifts: number[] = [];
    for (let i = 0; i < 5000; i++) {
      const aim = computerAim(rng, computer, player, 'shell', terrain);
      expect(aim.pitch).toBe(exact.pitch);
      drifts.push(((aim.yaw - exact.yaw) * 180) / Math.PI);
    }
    const off = drifts.filter((d) => d !== 0);
    expect(Math.abs(off.length / drifts.length - 0.5)).toBeLessThan(0.03);
    expect(new Set(off.map((d) => Math.round(d))).size).toBe(40);
    for (const d of off) expect(Math.abs(d - Math.round(d))).toBeLessThan(1e-6);
    expect(Math.max(...off.map(Math.abs))).toBeCloseTo(20);
  });

  it('evades sideways 30% of the time, only below 70% HP', () => {
    const { player, computer } = rig('abrams', 'tiger2').sim.state;
    const rng = mulberry32(3);
    computer.hp = 7000;
    expect(evadeDirection(() => 0, computer, player)).toBeNull();
    computer.hp = 6999;
    let moved = 0;
    for (let i = 0; i < 5000; i++) {
      const dir = evadeDirection(rng, computer, player);
      if (!dir) continue;
      moved++;
      expect(dir.x).toBeCloseTo(0);
      expect(Math.abs(dir.z)).toBeCloseTo(1);
    }
    expect(Math.abs(moved / 5000 - 0.3)).toBeLessThan(0.03);
  });

  it('spends energy on evading during the flight', () => {
    const { sim, force } = rig('abrams', 'tiger2');
    sim.state.computer.hp = 5000;
    force(0, 0);
    shoot(sim);
    const { computer } = sim.state;
    expect(computer.z).not.toBe(20);
    expect(computer.energy).toBeLessThan(100);
    expect(computer.energy).toBeCloseTo(100 - Math.abs(computer.z - 20), 5);
  });
});

describe('exact aim', () => {
  const vehicles = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);
  it.each(vehicles)('%s hits every target on open ground', (id) => {
    for (const target of vehicles) {
      for (const [x, z] of [[54, 20], [30, 35], [30, 20]]) {
        const { sim } = rig(id, target, 'lance');
        Object.assign(sim.state.computer, { x, z, energy: 0 }); // no energy: no dodge
        sim.endMove();
        aimAt(sim);
        sim.fire();
        const events = runUntil(sim, () => sim.state.projectiles.length === 0);
        // Mangonel pellets scatter; the others must connect.
        if (id !== 'mangonel') expect(ofType(events, 'impact')[0]?.on, `${id} at ${target} ${x},${z}`).toBe('vehicle');
      }
    }
  });
});

describe('exact aim close up', () => {
  const pairs = [
    ['ballista', 'howitzer'], ['howitzer', 'tiger2'], ['trebuchet', 'abrams'], ['tiger2', 'howitzer'],
    ['abrams', 'mortar'],
  ] as const;
  it.each(pairs)('%s hits %s at 3.5, 5 and 8 blocks', (id, target) => {
    for (const distance of [3.5, 5, 8]) {
      const { sim } = rig(target, id);
      const { player, computer, terrain } = sim.state;
      Object.assign(player, { x: 30, energy: 0 });
      computer.x = 30 + distance;
      Object.assign(computer, exactAim(computer, player, 'lance', terrain));
      const from = launchPoint(computer, player, terrain);
      const shot = traceShot(from, scale(direction(computer.yaw, computer.pitch), MUZZLE_SPEED), terrain, player);
      expect(shot.hit, `${distance} blocks`).toBe('vehicle');
    }
  });

  it('settles on the closed-form arc instead of swinging around it', () => {
    const { player, computer, terrain } = rig('howitzer', 'ballista').sim.state;
    Object.assign(player, { x: 30 });
    computer.x = 33.5;
    const { pitch } = exactAim(computer, player, 'shell', terrain);
    expect((pitch * 180) / Math.PI).toBeLessThan(-5);
    expect((pitch * 180) / Math.PI).toBeGreaterThan(-15);
  });

  it('scans for the lowest pitch that hits when neither arc does', () => {
    range([], undefined, [], [], Block.Wood, roof()); // over both, so that no high arc gets to the player
    const { player, computer, terrain } = createSim({ seed: 1, map: RANGE, playerVehicle: 'trebuchet', computerVehicle: 'trebuchet', playerShell: 'shell' }).state;
    for (const [v, x] of [[player, 21], [computer, 24.5]] as const) {
      Object.assign(v, { x, z: UNDER.z });
      refreshVehicle(v, terrain);
    }
    const goal = bodyCentre(player);
    const fires = (pitch: number) => {
      const v = { ...computer, yaw: -Math.PI / 2, pitch };
      const vel = scale(direction(v.yaw, pitch), MUZZLE_SPEED);
      return traceShot(launchPoint(v, player, terrain), vel, terrain, player).hit;
    };
    const clamp = (p: number) => Math.min(PITCH_MAX, Math.max(PITCH_MIN, p));
    for (const high of [false, true]) expect(fires(clamp(solvePitch(computer, goal, high)))).not.toBe('vehicle');
    const { pitch } = exactAim(computer, player, 'shell', terrain);
    expect(fires(pitch)).toBe('vehicle');
    for (let p = PITCH_MIN; p < pitch - 1e-6; p += Math.PI / 720) expect(fires(p)).not.toBe('vehicle');
  });
});

describe('sudden death', () => {
  /** A wall no shot can cross between the vehicles. */
  function walled() {
    const r = rig('abrams', 'quarryback', 'lance');
    for (let i = 0; i < r.sim.state.terrain.height.length; i++) {
      if (i % MAP_W >= 30 && i % MAP_W < 34) r.sim.state.terrain.height[i] = 200;
    }
    return r.sim;
  }

  function playTurn(sim: Sim): SimEvent[] {
    const turn = sim.state.turnNumber;
    if (sim.state.turn === 'player') {
      sim.endMove();
      sim.setAim(Math.PI / 2, 0.5);
      sim.fire();
    }
    return runUntil(sim, () => sim.state.turnNumber !== turn || sim.state.phase === 'over');
  }

  it.each([
    [9000, 8000, 'player'], [8000, 9000, 'computer'], [9000, 9000, 'player'],
    [7833.333333333333, 7833.333333333334, 'player'], // equal but for rounding dust
  ] as const)('player %d HP, computer %d HP: %s wins after 30 quiet turns', (mine, theirs, winner) => {
    const sim = walled();
    sim.state.player.hp = mine;
    sim.state.computer.hp = theirs;
    expect(sim.state.quietTurns).toBe(0);
    for (let turn = 1; turn < SUDDEN_DEATH_TURNS; turn++) {
      playTurn(sim);
      expect(sim.state.quietTurns).toBe(turn);
      expect(sim.state.phase).not.toBe('over');
    }
    const events = playTurn(sim);
    expect(sim.state).toMatchObject({ phase: 'over', winner, quietTurns: SUDDEN_DEATH_TURNS, projectiles: [] });
    expect(events.at(-1)).toEqual({ type: 'over', winner });
  });

  it('clears the countdown as soon as a fire burns, not at the end of the turn', () => {
    const sim = walled();
    for (let i = 0; i < 4; i++) playTurn(sim);
    Object.assign(sim.state.computer, { burnStacks: 1, burnTurnsLeft: 1 });
    const events = playTurn(sim);
    expect(ofType(events, 'damage')).toMatchObject([{ side: 'computer', cause: 'burn' }]);
    expect(sim.state).toMatchObject({ turn: 'computer', phase: 'aim', quietTurns: 0 }); // this turn has only begun
  });

  it('starts counting again after any damage, burn included', () => {
    const sim = walled();
    for (let i = 0; i < 4; i++) playTurn(sim);
    expect(sim.state.quietTurns).toBe(4);
    Object.assign(sim.state.computer, { burnStacks: 1, burnTurnsLeft: 1 });
    playTurn(sim); // the fire burns at the start of the next turn
    expect(sim.state.quietTurns).toBe(0);
    playTurn(sim);
    expect(sim.state.quietTurns).toBe(0);
    playTurn(sim);
    expect(sim.state.quietTurns).toBe(1);

    const open = rig('abrams', 'tiger2').sim;
    open.state.quietTurns = 7;
    shoot(open);
    runUntil(open, () => open.state.turn === 'computer');
    expect(open.state.quietTurns).toBe(0);
  });
});

it('nothing stays in the air when the match ends', () => {
  const { sim, force } = rig('mangonel', 'abrams', 'lance');
  sim.state.computer.hp = 100;
  // No evading, 6 pellets, the first one straight and the others wide.
  force(0.999, 0.99, ...Array.from({ length: 6 }, (_, i) => [0.5, i === 0 ? 0.5 : 1, 0.999]).flat());
  sim.endMove();
  aimAt(sim);
  sim.fire();
  expect(sim.state.projectiles).toHaveLength(6);
  runUntil(sim, () => sim.state.phase === 'over');
  expect(sim.state.projectiles).toEqual([]);
});

describe('turns', () => {
  it('runs move, aim, flight, then the computer aims 1.5 s and fires', () => {
    const { sim } = rig('abrams', 'tiger2');
    expect(sim.fire()).toBe(false);
    const events = shoot(sim);
    events.push(...runUntil(sim, () => sim.state.turn === 'computer'));
    expect(ofType(events, 'phase').map((e) => `${e.turn} ${e.phase}`)).toEqual([
      'player aim', 'player flight', 'computer move', 'computer aim',
    ]);
    expect(sim.changeShell('lance')).toBe(false);
    sim.step(1.4, NORTH);
    expect(sim.state.phase).toBe('aim');
    expect(sim.state.player.z).toBe(20); // no driving before the shot
    sim.step(0.2, IDLE);
    expect(sim.state.phase).toBe('flight');
  });

  it('lets the player drive while the enemy shot flies, and not after it', () => {
    const { sim } = rig('abrams', 'tiger2');
    shoot(sim);
    runUntil(sim, () => sim.state.turn === 'computer' && sim.state.phase === 'flight');
    sim.step(0.5, NORTH);
    const { z } = sim.state.player;
    expect(z).toBeGreaterThan(22);
    runUntil(sim, () => sim.state.projectiles.length === 0);
    sim.step(0.5, NORTH);
    expect(sim.state.player.z).toBe(z);
  });

  it('allows 5 shell changes', () => {
    const { sim } = rig('abrams', 'tiger2', 'shell');
    expect(sim.changeShell('shell')).toBe(false);
    const order: ShellId[] = ['lance', 'boulder', 'rooster', 'beam', 'molotov'];
    for (const id of order) expect(sim.changeShell(id)).toBe(true);
    expect(sim.state.shellChangesLeft).toBe(0);
    expect(sim.changeShell('shell')).toBe(false);
    expect(sim.state.playerShell).toBe('molotov');
  });

  it('Tiger II breaks down on a 10% roll, stays put through the enemy shot, then recovers', () => {
    const { sim, force } = rig('tiger2', 'abrams');
    const { player } = sim.state;
    shoot(sim);
    runUntil(sim, () => sim.state.turn === 'computer' && sim.state.phase === 'flight');
    sim.state.projectiles.length = 0;
    force(0.09);
    const events = runUntil(sim, () => sim.state.turn === 'player');
    expect(ofType(events, 'breakdown')).toEqual([{ type: 'breakdown', side: 'player' }]);
    sim.step(1, NORTH);
    expect(player.z).toBe(20);
    shoot(sim);
    runUntil(sim, () => sim.state.turn === 'computer' && sim.state.phase === 'flight');
    sim.step(0.3, NORTH);
    expect(player.z).toBe(20);
    sim.state.projectiles.length = 0;
    force(0.1);
    runUntil(sim, () => sim.state.turn === 'player');
    expect(player.brokenDown).toBe(false);
  });
});

describe('preview', () => {
  it('shows half the flight and no landing for most vehicles', () => {
    const { sim } = rig('abrams', 'tiger2');
    sim.endMove();
    sim.setAim(Math.PI / 2, Math.PI / 4);
    const { points, landing } = sim.preview();
    expect(landing).toBeNull();
    // Half of an arc over level ground ends near its top.
    const last = points[points.length - 1];
    expect(last.y).toBeGreaterThan(20);
    expect(Math.max(...points.map((p) => p.y)) - last.y).toBeLessThan(0.2);
  });

  it('ends at half the time to first contact when a wall is in the way', () => {
    const { sim } = rig('abrams', 'tiger2');
    const { player, computer, terrain } = sim.state;
    for (let z = 15; z < 25; z++) terrain.height[z * MAP_W + 25] = 20;
    sim.endMove();
    sim.setAim(Math.PI / 2, 0.3);
    const from = launchPoint(player, computer, terrain);
    const vel = scale(direction(player.yaw, player.pitch), MUZZLE_SPEED);
    const contact = traceShot(from, vel, terrain, computer);
    expect(contact.pos.x).toBeCloseTo(25, 0);
    const { points } = sim.preview();
    const last = points[points.length - 1];
    const half = flightAt(from, vel, contact.time / 2);
    expect(Math.hypot(last.x - half.x, last.y - half.y, last.z - half.z)).toBeLessThan(1e-9);
  });

  it('shows half of the beam without an end, and all of it for the trebuchet', () => {
    for (const id of ['abrams', 'trebuchet'] as const) {
      const { sim } = rig(id, 'tiger2', 'beam');
      sim.endMove();
      sim.setAim(Math.PI / 2 + 0.3, 0.1);
      const { points, landing } = sim.preview();
      sim.fire();
      const [beam] = ofType(sim.step(0, IDLE), 'beam');
      const length = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      const share = length(points[0], points[points.length - 1]) / length(beam.from, beam.to);
      expect(share).toBeCloseTo(id === 'trebuchet' ? 1 : 0.5, 6);
      expect(landing).toEqual(id === 'trebuchet' ? beam.to : null);
    }
  });

  it.each([
    ['open ground', 1.4, 0.2], ['a wall', Math.PI / 2, 0.1], ['the enemy hull', Math.PI / 2, 0.42],
    ['off the map', 0.2, 0.3],
  ])('shows the trebuchet where the 1910 shell explodes: %s', (name, yaw, pitch) => {
    // Uneven frames, as on a phone.
    for (const frame of [1 / 60, 1 / 144, 0.023]) {
      const { sim } = rig('trebuchet', 'tiger2', 'bomb1910');
      const { terrain, computer } = sim.state;
      if (name === 'a wall') for (let z = 15; z < 25; z++) terrain.height[z * MAP_W + 25] = 20;
      sim.endMove();
      if (name === 'the enemy hull') aimAt(sim);
      else sim.setAim(yaw, pitch);
      const { points, landing } = sim.preview();
      expect(points[points.length - 1]).toEqual(landing);
      sim.fire();
      const events: SimEvent[] = [];
      while (sim.state.projectiles.length > 0) events.push(...sim.step(frame, IDLE));
      expect(computer.x).toBe(54);
      const [hit] = ofType(events, 'impact');
      expect(hit === undefined).toBe(name === 'off the map'); // there it touches nothing, and does not go off
      if (!hit) continue;
      const { pos } = hit;
      expect(Math.hypot(pos.x - landing!.x, pos.y - landing!.y, pos.z - landing!.z)).toBeLessThan(0.1);
    }
  });

  it('changes nothing in the match and draws no random numbers', () => {
    for (const shell of Object.keys(SHELLS) as ShellId[]) {
      let draws = 0;
      const seeded = mulberry32(5);
      const sim = createMatch(
        { playerVehicle: 'trebuchet', computerVehicle: 'tiger2', playerShell: shell, seed: 5, map: 'downtown' },
        () => { draws += 1; return seeded(); },
      );
      sim.endMove();
      const before = JSON.stringify(sim.state);
      const drawn = draws;
      expect(sim.preview()).toEqual(sim.preview());
      expect(draws).toBe(drawn);
      expect(JSON.stringify(sim.state)).toBe(before);
    }
  });

  it('shows the trebuchet where the shot really lands', () => {
    const { sim } = rig('trebuchet', 'tiger2');
    sim.endMove();
    sim.setAim(1.4, 0.2);
    const { landing } = sim.preview();
    sim.fire();
    const [impact] = ofType(runUntil(sim, () => sim.state.projectiles.length === 0), 'impact');
    expect(landing).not.toBeNull();
    expect(Math.hypot(landing!.x - impact.pos.x, landing!.z - impact.pos.z)).toBeLessThan(0.3);
  });
});

describe('full match', () => {
  const all = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);

  function play(seed: number, map: MapId, playerVehicle: VehicleId) {
    const shells = Object.keys(SHELLS) as ShellId[];
    const sim = createSim({ playerVehicle, playerShell: shells[seed % shells.length], seed, map });
    const events: SimEvent[] = [];
    let time = 0;
    while (sim.state.phase !== 'over' && time < 3600) {
      const { state } = sim;
      if (state.turn === 'player' && state.phase === 'move') {
        if (state.playerShell !== 'shell' && state.turnNumber > 6) sim.changeShell('shell');
        for (let i = 0; i < 20; i++) events.push(...sim.step(1 / 30, { x: Math.sin(seed), z: Math.cos(seed) }));
        sim.endMove();
        aimAt(sim);
        if (!sim.fire()) sim.passTurn(); // the beam is cooling
      }
      events.push(...sim.step(1 / 30, NORTH));
      time += 1 / 30;
      for (const v of [state.player, state.computer]) {
        expect(Number.isFinite(v.x + v.z + v.y + v.hp + v.energy)).toBe(true);
        expect(v.energy).toBeGreaterThanOrEqual(0);
        expect(v.speed).toBeGreaterThanOrEqual(1);
      }
    }
    return { sim, events };
  }

  it.each(MAP_IDS.map((map, i) => [map, all[i % all.length]] as const))('%s with %s reaches a winner', (map, vehicle) => {
    for (const seed of [1, 2, 3, 4]) {
      const { sim, events } = play(seed, map, vehicle);
      expect(sim.state.phase).toBe('over');
      expect(sim.state.winner).not.toBeNull();
      expect(sim.state.turnNumber).toBeLessThanOrEqual(400);
      expect(sim.state.projectiles).toEqual([]);
      expect(events.at(-1)).toMatchObject({ type: 'over', winner: sim.state.winner });
      expect(sim.step(1, NORTH)).toEqual([]);
    }
  });

  it('replays exactly from the same seed', () => {
    expect(play(9, 'downtown', 'mangonel').events).toEqual(play(9, 'downtown', 'mangonel').events);
  });
});

describe('module rules', () => {
  it('src/sim uses no Three.js, DOM or Math.random', () => {
    const files = import.meta.glob<string>('../src/sim/**/*.ts', { query: '?raw', import: 'default', eager: true });
    expect(Object.keys(files).length).toBeGreaterThan(8);
    for (const [file, code] of Object.entries(files)) {
      expect(code, file).not.toMatch(/from 'three|\bdocument\b|\bwindow\b|Math\.random|localStorage/);
    }
  });
});
