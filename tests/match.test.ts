import { describe, expect, it } from 'vitest';
import type { MapId, ShellId, SimEvent, VehicleId } from '../src/contract';
import { createSim, SHELLS, VEHICLES } from '../src/sim';
import { computerAim, drawShell, drawVehicle, evadeDirection, exactAim } from '../src/sim/computer';
import { mulberry32 } from '../src/sim/rng';
import { MAP_IDS } from '../src/sim/terrain';
import { aimAt, IDLE, ofType, rig, runUntil, shoot } from './helpers';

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
  it('fires Shell 40% and every other shell 10%', () => {
    const odds = shares((seed) => drawShell(mulberry32(seed)));
    expect(Object.keys(odds).sort()).toEqual(Object.keys(SHELLS).sort());
    for (const [id, share] of Object.entries(odds)) {
      expect(Math.abs(share - (id === 'shell' ? 0.4 : 0.1))).toBeLessThan(0.015);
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
        sim.fire();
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

  it.each(MAP_IDS.map((map, i) => [map, all[i]] as const))('%s with %s reaches a winner', (map, vehicle) => {
    for (const seed of [1, 2, 3, 4]) {
      const { sim, events } = play(seed, map, vehicle);
      expect(sim.state.phase).toBe('over');
      expect(sim.state.winner).not.toBeNull();
      expect(events.at(-1)).toEqual({ type: 'over', winner: sim.state.winner });
      expect(sim.step(1, NORTH)).toEqual([]);
    }
  });

  it('replays exactly from the same seed', () => {
    expect(play(9, 'city', 'mangonel').events).toEqual(play(9, 'city', 'mangonel').events);
  });
});

describe('module rules', () => {
  it('src/sim uses no Three.js, DOM or Math.random', () => {
    const files = import.meta.glob<string>('../src/sim/*.ts', { query: '?raw', import: 'default', eager: true });
    expect(Object.keys(files).length).toBeGreaterThan(8);
    for (const [file, code] of Object.entries(files)) {
      expect(code, file).not.toMatch(/from 'three|\bdocument\b|\bwindow\b|Math\.random|localStorage/);
    }
  });
});
