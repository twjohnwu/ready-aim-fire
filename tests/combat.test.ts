import { beforeEach, describe, expect, it } from 'vitest';
import { Block, MAP_W, PITCH_MAX } from '../src/contract';
import type { ShellId, Side, SimEvent, VehicleId } from '../src/contract';
import { launchPoint } from '../src/sim/ballistics';
import { exactAim } from '../src/sim/computer';
import { applyDamage, dealDirect, igniteVehicle, isStopped, killChance } from '../src/sim/damage';
import type { Arena } from '../src/sim/damage';
import type { PartHit } from '../src/sim/hit';
import { hitPart } from '../src/sim/hit';
import { BOMB_FUSE, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { refreshVehicle } from '../src/sim/vehicle';
import { createDuel, SHELLS, VEHICLES } from '../src/sim';
import { aimAt, IDLE, NEVER, ofType, rig, runUntil, shoot } from './helpers';
import { oldForest } from './oldfield';

beforeEach(() => void oldForest()); // rig() stood on the first Forest, which had no animals to stop a shot

function arenaFor(target: VehicleId, ...rolls: number[]) {
  const { sim } = rig('abrams', target);
  const events: SimEvent[] = [];
  const queue = [...rolls];
  const arena: Arena = {
    state: sim.state,
    world: { terrain: sim.state.terrain, ground: sim.state.terrain.height.slice() },
    rng: () => queue.shift() ?? NEVER,
    emit: (e) => { events.push(e); },
  };
  return { arena, events, queue, v: sim.state.computer };
}

function direct(target: VehicleId, part: PartHit, damage = 1000, proc = false) {
  const { arena, events, v } = arenaFor(target);
  dealDirect(arena, v, part, { shell: 'shell', damage, proc, pos: { x: 0, y: 0, z: 0 }, by: 'player' });
  return { events, v, arena };
}

describe('hit order', () => {
  it('rolls the dodge first; a dodge ends the hit and costs 5 energy', () => {
    const { arena, events, queue, v } = arenaFor('howitzer', 0.09, 0);
    expect(isStopped(arena, v, 'rooster')).toBe(true);
    expect(v.energy).toBe(95);
    expect(v.hp).toBe(10000);
    expect(events).toEqual([{ type: 'dodged', side: 'computer' }]);
    expect(queue).toHaveLength(1);
  });

  it.each([[3, 0], [1, 0], [5, 0], [7, 2], [12.5, 7.5]])('with %d energy a dodge leaves %d', (energy, left) => {
    const { arena, v } = arenaFor('mortar', 0.29);
    v.energy = energy;
    expect(isStopped(arena, v, 'shell')).toBe(true);
    expect(v.energy).toBe(left);
  });

  it('cannot dodge at 0 energy and does not even roll', () => {
    const { arena, queue, v } = arenaFor('mortar', 0);
    v.energy = 0;
    expect(isStopped(arena, v, 'shell')).toBe(false);
    expect(queue).toHaveLength(1);
  });

  it.each<[VehicleId, ShellId, number, boolean]>([
    ['howitzer', 'shell', 0.1, false], ['mortar', 'shell', 0.3, false],
    ['abrams', 'shell', 0.09, true], ['abrams', 'shell', 0.1, false],
    ['abrams', 'rooster', 0.29, true], ['abrams', 'rooster', 0.3, false],
    ['runner', 'rooster', 0.29, true], ['runner', 'shell', 0, false],
    ['quarryback', 'rooster', 0.29, true], ['quarryback', 'lance', 0, false],
    ['runnerBike', 'rooster', 0, false], ['tiger2', 'rooster', 0, false],
  ])('%s against %s with roll %d: stopped = %s', (id, shell, roll, stopped) => {
    const { arena, v } = arenaFor(id, roll);
    expect(isStopped(arena, v, shell)).toBe(stopped);
  });

  it('a block beats an instant kill', () => {
    const { sim, force } = rig('ballista', 'abrams', 'lance');
    force(0, 0); // instant kill rolled at launch, then the machine gun
    const events = shoot(sim);
    expect(ofType(events, 'fired')[0].proc).toBe(true);
    expect(ofType(events, 'blocked')).toHaveLength(1);
    expect(ofType(events, 'damage')).toHaveLength(0);
    expect(sim.state.computer.hp).toBe(10000);
  });

  it('an instant kill ignores halving', () => {
    const { sim, force } = rig('ballista', 'tiger2', 'lance');
    force(0.19);
    const events = shoot(sim);
    const [damage] = ofType(events, 'damage');
    expect(damage).toMatchObject({ cause: 'kill', amount: 10000, hpAfter: 0 });
    expect(ofType(events, 'procEffect')).toHaveLength(1);
    expect(sim.state.winner).toBe('player');
    expect(events.at(-1)).toEqual({ type: 'over', winner: 'player' });
  });

  it('an instant kill that misses does nothing', () => {
    const { sim, force } = rig('ballista', 'tiger2', 'lance');
    force(0);
    sim.endMove();
    sim.setAim(0, 0.2);
    sim.fire();
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    expect(ofType(events, 'fired')[0].proc).toBe(true);
    expect(sim.state.computer.hp).toBe(10000);
  });

  it.each<[VehicleId, PartHit, number, boolean, boolean]>([
    ['abrams', { role: 'body' }, 1000, false, false],
    ['abrams', { role: 'barrel' }, 1500, true, false],
    ['tiger2', { role: 'body' }, 500, false, true],
    ['tiger2', { role: 'barrel' }, 750, true, true],
    ['quarryback', { role: 'turret' }, 500, false, true],
    ['mortar', { role: 'body' }, 1500, true, false],
    ['mortar', { role: 'barrel' }, 1500, true, false],
  ])('%s hit on %o takes %d', (id, part, amount, crit, halved) => {
    const { events, v } = direct(id, part);
    expect(ofType(events, 'damage')[0]).toMatchObject({ amount, crit, halved, cause: 'direct', part: part.role });
    expect(v.hp).toBe(10000 - amount);
  });

  it('kill chances follow the matching vehicle', () => {
    const matched: Partial<Record<ShellId, [VehicleId, number]>> = {
      lance: ['ballista', 0.2], boulder: ['trebuchet', 0.2], rooster: ['mangonel', 0.1],
    };
    for (const id of Object.keys(VEHICLES) as VehicleId[]) {
      for (const shell of Object.keys(SHELLS) as ShellId[]) {
        const pair = matched[shell];
        const chance = pair ? (pair[0] === id ? pair[1] : 0.01) : 0;
        expect(killChance(id, shell), `${id} with ${shell}`).toBe(chance);
      }
    }
  });

  it.each<[VehicleId, ShellId, number]>([
    ['mangonel', 'rooster', 0.1], ['trebuchet', 'boulder', 0.2],
  ])('%s launching %s rolls the instant kill at about %d', (id, shell, chance) => {
    const { arena, v } = arenaFor('abrams');
    const shots = new Projectiles({ ...arena, rng: mulberry32(1) }, [], 1);
    const shooter = { ...arena.state.player, id };
    let rolled = 0;
    let kills = 0;
    for (let i = 0; i < 20_000; i++) {
      shots.fire(shooter, shell);
      for (const p of arena.state.projectiles.splice(0)) {
        rolled++;
        if (p.proc) kills++;
      }
    }
    expect(rolled).toBeGreaterThanOrEqual(20_000);
    expect(Math.abs(kills / rolled - chance)).toBeLessThan(0.015);
    expect(v.hp).toBe(10000);
  });

  it('a wheel is knocked out once: speed -1, normal damage', () => {
    const { arena, events, v } = direct('trebuchet', { role: 'wheel', wheel: 2 });
    expect(v.wheelsHit).toEqual([false, false, true, false]);
    expect([v.speed, v.hp]).toEqual([5, 9000]);
    expect(events.map((e) => e.type)).toEqual(['shield', 'damage', 'wheelHit']);
    dealDirect(arena, v, { role: 'wheel', wheel: 2 }, {
      shell: 'shell', damage: 1000, proc: false, pos: { x: 0, y: 0, z: 0 }, by: 'player',
    });
    expect(v.speed).toBe(5);
    expect(ofType(events, 'wheelHit')).toHaveLength(1);
  });
});

describe('hit boxes', () => {
  it('turn with hull, turret and barrel', () => {
    const { computer: v } = rig('abrams', 'tiger2').sim.state;
    const def = VEHICLES.tiger2;
    v.heading = 0;
    v.yaw = Math.PI / 2;
    v.pitch = 0;
    const gun = v.y + def.pivot[1];
    expect(hitPart(v, { x: v.x + 2.2, y: gun, z: v.z })?.role).toBe('barrel');
    expect(hitPart(v, { x: v.x, y: gun, z: v.z + 2.2 })).toBeNull();
    v.pitch = Math.PI / 4;
    const d = 2.2 * Math.SQRT1_2;
    expect(hitPart(v, { x: v.x + d, y: gun + d, z: v.z })?.role).toBe('barrel');
    expect(hitPart(v, { x: v.x + 1.15, y: v.y + 0.5, z: v.z })).toEqual({ role: 'wheel', wheel: 1 });
    v.heading = Math.PI / 2; // facing +x: the hull's right side now points to -z
    expect(hitPart(v, { x: v.x, y: v.y + 0.5, z: v.z - 1.15 })).toEqual({ role: 'wheel', wheel: 1 });
  });

  it('name each of the Mangonel four wheels at its box centre', () => {
    const { computer: v } = rig('abrams', 'mangonel').sim.state;
    v.heading = 0;
    const boxes = VEHICLES.mangonel.parts.filter((p) => p.role === 'wheel');
    expect(boxes.map((p) => p.wheel)).toEqual([0, 1, 2, 3]);
    for (const { center: [x, y, z], wheel } of boxes) {
      expect(hitPart(v, { x: v.x + x, y: v.y + y, z: v.z + z })).toEqual({ role: 'wheel', wheel });
    }
  });
});

describe('blast', () => {
  it('a near miss deals 50%, leaves a small crater and slows the vehicle once', () => {
    const { sim } = rig('abrams', 'tiger2');
    const { computer } = sim.state;
    const beside = { ...computer, x: computer.x - 3, y: computer.y - 0.95 };
    computer.z += 0.2;
    const events = shoot(sim, beside);
    expect(ofType(events, 'impact')[0]).toMatchObject({ on: 'ground', radius: 2, shell: 'shell' });
    expect(ofType(events, 'damage')).toEqual([
      { type: 'damage', side: 'computer', amount: 500, cause: 'blast', part: null, crit: false, halved: false, hpAfter: 9500, by: 'player' },
    ]);
    expect(ofType(events, 'terrainChanged')).toHaveLength(1);
  });

  it('a direct hit adds no blast on the same vehicle but reaches the other one', () => {
    const { sim } = rig('abrams', 'tiger2');
    const far = shoot(sim);
    expect(ofType(far, 'damage').map((d) => d.cause)).toEqual(['direct']);

    const close = rig('abrams', 'tiger2').sim;
    close.state.computer.x = close.state.player.x + 4;
    const events = shoot(close);
    expect(ofType(events, 'damage').map((d) => [d.side, d.cause])).toEqual([
      ['computer', 'direct'], ['player', 'blast'],
    ]);
  });

  it('lance and rooster have no blast', () => {
    for (const shell of ['lance', 'rooster'] as const) {
      const { sim } = rig('abrams', 'tiger2', shell);
      const { computer } = sim.state;
      const events = shoot(sim, { ...computer, x: computer.x - 3, y: computer.y - 0.95 });
      expect(ofType(events, 'impact')[0].on).toBe('ground');
      expect(ofType(events, 'damage')).toHaveLength(0);
      expect(ofType(events, 'terrainChanged')).toHaveLength(0);
    }
  });
});

describe('Mangonel', () => {
  it.each([[0, 4], [0.5, 5], [0.99, 6]])('count roll %d fires %d pellets that share the damage', (roll, count) => {
    const { sim, force } = rig('mangonel', 'abrams', 'lance');
    // Centre every pellet (0.5 = no spread) and miss the kill roll.
    force(roll, ...Array.from({ length: count }, () => [0.5, 0.5, NEVER]).flat());
    sim.endMove();
    aimAt(sim);
    sim.fire();
    expect(sim.state.projectiles).toHaveLength(count);
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    const damage = ofType(events, 'damage');
    expect(damage).toHaveLength(count);
    for (const d of damage) expect(d.amount).toBe((1000 / count) * (d.crit ? 1.5 : 1));
  });

  it('6 pellets of a 1000-damage shell take exactly 1000', () => {
    const { arena, v } = arenaFor('abrams');
    const pellet = { shell: 'lance', damage: 1000 / 6, proc: false, pos: { x: 0, y: 0, z: 0 }, by: 'player' } as const;
    for (let i = 0; i < 6; i++) dealDirect(arena, v, { role: 'body' }, pellet);
    expect(v.hp).toBe(9000);
    for (let i = 0; i < 54; i++) dealDirect(arena, v, { role: 'body' }, pellet);
    expect(v.hp).toBe(0);
    expect(arena.state.winner).toBe('player');
  });

  it('rolls the instant kill per pellet, and splits the 1910 too', () => {
    const { sim, force } = rig('mangonel', 'abrams', 'rooster');
    force(0, 0.5, 0.5, NEVER, 0.5, 0.5, 0.09, 0.5, 0.5, 0.1, 0.5, 0.5, NEVER);
    sim.endMove();
    sim.fire();
    expect(sim.state.projectiles.map((p) => p.proc)).toEqual([false, true, false, false]);

    const bomb = rig('mangonel', 'abrams', 'bomb1910').sim;
    bomb.endMove();
    bomb.fire();
    expect(bomb.state.projectiles.length).toBeGreaterThanOrEqual(4);
  });
});

describe('Mangonel hit boxes', () => {
  const at = (pitch: number) => {
    const { sim } = rig('abrams', 'mangonel');
    const { computer: v, player, terrain } = sim.state;
    Object.assign(v, { heading: 0, yaw: 0, pitch });
    const hit = (y: number, z: number) => hitPart(v, { x: v.x, y: v.y + y, z: v.z + z })?.role;
    return { v, player, terrain, hit };
  };

  it.each([0, PITCH_MAX])('has the bucket at the rear, where it is drawn, at pitch %d', (pitch) => {
    const { hit } = at(pitch);
    expect(hit(1.21, -1.72)).toBe('barrel');
    expect(hit(1.35, 2)).toBeUndefined();
  });

  it('still throws from the muzzle in front', () => {
    const { v, player, terrain } = at(0.5);
    const muzzle = launchPoint(v, player, terrain);
    expect(muzzle.x).toBeCloseTo(v.x, 6);
    expect(muzzle.y).toBeCloseTo(v.y + 1.3 + 2.3 * Math.sin(0.5), 6);
    expect(muzzle.z).toBeCloseTo(v.z + 2.3 * Math.cos(0.5), 6);
  });
});

describe('beam', () => {
  it('hits at once for 3000 and cannot be dodged or blocked', () => {
    for (const [id, amount] of [['abrams', 3000], ['howitzer', 3000], ['mortar', 4500], ['tiger2', 1500]] as const) {
      const { sim, force } = rig('abrams', id, 'beam');
      force(0, 0, 0);
      sim.endMove();
      aimAt(sim);
      sim.state.computer.yaw = 0; // barrel out of the way
      sim.fire();
      const events = sim.step(0, IDLE);
      expect(events.map((e) => e.type).slice(0, 5)).toEqual(['phase', 'phase', 'fired', 'beam', 'damage']);
      expect(ofType(events, 'beam')[0].result).toBe('vehicle');
      expect(ofType(events, 'damage')[0].amount).toBe(amount);
    }
  });

  it('has a range of 50 blocks', () => {
    const { sim } = rig('abrams', 'tiger2', 'beam');
    sim.state.player.x = 2;
    sim.state.computer.x = 61;
    sim.endMove();
    sim.setAim(Math.PI / 2, 0);
    sim.fire();
    const [beam] = ofType(sim.step(0, IDLE), 'beam');
    expect(beam.result).toBe('none');
    expect(Math.hypot(beam.to.x - beam.from.x, beam.to.y - beam.from.y, beam.to.z - beam.from.z)).toBeCloseTo(50, 5);
  });

  it('is stopped by terrain', () => {
    const { sim } = rig('abrams', 'tiger2', 'beam');
    sim.state.terrain.height[20 * MAP_W + 30] = 9;
    sim.state.terrain.height[19 * MAP_W + 30] = 9;
    sim.endMove();
    aimAt(sim);
    sim.fire();
    const events = sim.step(0, IDLE);
    expect(ofType(events, 'beam')[0].result).toBe('terrain');
    expect(ofType(events, 'beam')[0].to.x).toBeCloseTo(30, 0);
    expect(ofType(events, 'damage')).toHaveLength(0);
  });

  it.each<VehicleId>(['ballista', 'mangonel', 'trebuchet'])('%s reflects it for 2000', (id) => {
    const { sim } = rig('tiger2', id, 'beam');
    sim.endMove();
    aimAt(sim);
    sim.fire();
    const events = sim.step(0, IDLE);
    expect(ofType(events, 'beam')[0].result).toBe('reflected');
    expect(ofType(events, 'shield')).toEqual([{ type: 'shield', side: 'computer' }]);
    expect(ofType(events, 'damage')).toHaveLength(1);
    expect(sim.state.player.hp).toBe(8000);
    expect(sim.state.computer.hp).toBe(10000);
  });
});

describe('1910', () => {
  it('rolls after landing, explodes 3 s after its first touch, 500 damage, large crater', () => {
    const { sim } = rig('abrams', 'tiger2', 'bomb1910');
    sim.endMove();
    aimAt(sim);
    sim.fire();
    const events: SimEvent[] = [];
    let time = 0;
    let rolled = false;
    while (sim.state.projectiles.length > 0) {
      events.push(...sim.step(1 / 60, IDLE));
      if (sim.state.projectiles.some((p) => p.fuse < BOMB_FUSE)) time += 1 / 60;
      rolled ||= sim.state.projectiles.some((p) => p.rolling);
    }
    expect(rolled).toBe(true);
    expect(time).toBeCloseTo(3, 1);
    const [impact] = ofType(events, 'impact');
    expect(impact).toMatchObject({ shell: 'bomb1910', radius: 5 });
    expect(ofType(events, 'damage')).toMatchObject([{ side: 'computer', amount: 500, cause: 'blast', halved: false }]);
    const { cells } = ofType(events, 'terrainChanged')[0];
    expect(cells.length).toBeGreaterThan(50);
    expect(Math.min(...cells.map((c) => sim.state.terrain.height[c]))).toBe(1);
  });

  it('slides off a vehicle it lands on and always reaches the ground', () => {
    for (const id of Object.values(VEHICLES).map((v) => v.id)) {
      const { sim } = rig('abrams', id, 'bomb1910');
      sim.endMove();
      aimAt(sim);
      sim.fire();
      let last = sim.state.projectiles[0];
      while (sim.state.projectiles.length > 0) {
        [last] = sim.state.projectiles;
        sim.step(1 / 60, IDLE);
      }
      expect(last.rolling, id).toBe(true);
      expect(last.pos.y, id).toBe(3);
    }
  });

  it('keeps going after leaving the map rolling and explodes 3 s after it has touched the ground', () => {
    const { sim } = rig('abrams', 'tiger2', 'bomb1910');
    const { player, computer, terrain } = sim.state;
    Object.assign(player, { x: 44 });
    Object.assign(computer, { x: 60, z: 25 });
    const before = terrain.height.slice();
    sim.endMove();
    sim.setAim(Math.PI / 2, 0);
    sim.fire();
    const events: SimEvent[] = [];
    let time = 0;
    while (sim.state.projectiles.length > 0) {
      events.push(...sim.step(1 / 60, IDLE));
      if (sim.state.projectiles.some((p) => p.fuse < BOMB_FUSE)) time += 1 / 60;
    }
    expect(time).toBeCloseTo(3, 1);
    const [impact] = ofType(events, 'impact');
    expect(impact).toMatchObject({ shell: 'bomb1910', radius: 5 });
    expect(impact.pos.x).toBeGreaterThan(MAP_W);
    const reached = Math.hypot(impact.pos.x - computer.x, impact.pos.z - computer.z) < 5;
    expect(ofType(events, 'damage')).toHaveLength(reached ? 1 : 0);
    const changed = [...before.keys()].filter((i) => before[i] !== terrain.height[i]);
    expect(ofType(events, 'terrainChanged').flatMap((e) => e.cells).sort((a, b) => a - b)).toEqual(changed);
  });

  it('hurts a vehicle at the edge from outside the map', () => {
    const { sim } = rig('abrams', 'tiger2', 'bomb1910');
    Object.assign(sim.state.player, { x: 38, z: 24 });
    Object.assign(sim.state.computer, { x: 62, z: 22 });
    sim.endMove();
    sim.setAim(Math.PI / 2, 0);
    sim.fire();
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    const [impact] = ofType(events, 'impact');
    expect(impact.pos.x).toBeGreaterThan(MAP_W);
    expect(ofType(events, 'damage')).toMatchObject([{ side: 'computer', amount: 500, cause: 'blast' }]);
    const { cells } = ofType(events, 'terrainChanged')[0];
    expect(Math.min(...cells.map((c) => c % MAP_W))).toBeGreaterThan(MAP_W - 6);
  });

  it('does nothing beyond 5 blocks', () => {
    const { sim } = rig('abrams', 'tiger2', 'bomb1910');
    sim.endMove();
    sim.setAim(Math.PI / 2, 0.05);
    sim.fire();
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    expect(ofType(events, 'impact')).toHaveLength(1);
    expect(ofType(events, 'damage')).toHaveLength(0);
  });
});

describe('Molotov and burn', () => {
  it('a direct hit deals 500, throws 4 fireballs and adds one stack only', () => {
    const { sim, force } = rig('abrams', 'tiger2', 'molotov');
    force(...new Array<number>(8).fill(0)); // all four fireballs land at the vehicle
    sim.endMove();
    aimAt(sim);
    sim.fire();
    const events = runUntil(sim, () => sim.state.projectiles.some((p) => p.fragment));
    expect(sim.state.projectiles).toHaveLength(4);
    events.push(...runUntil(sim, () => sim.state.projectiles.length === 0));
    expect(ofType(events, 'damage')).toMatchObject([{ cause: 'direct', halved: true }]);
    expect(ofType(events, 'impact').filter((e) => e.on === 'ground')).toHaveLength(4);
    expect(ofType(events, 'burn')).toEqual([{ type: 'burn', side: 'computer', stacks: 1 }]);
    expect(sim.state.computer.burnTurnsLeft).toBe(4);
  });

  it('a fireball alone can set a vehicle on fire without impact damage', () => {
    const { sim, force } = rig('abrams', 'tiger2', 'molotov');
    const { computer } = sim.state;
    force(...new Array<number>(8).fill(0));
    const events = shoot(sim, { ...computer, x: computer.x - 3, y: computer.y - 0.95 });
    expect(ofType(events, 'damage')).toHaveLength(0);
    expect(computer.burnStacks).toBe(1);
  });

  it('all Mangonel pellets of one throw add one stack', () => {
    const { sim, force } = rig('mangonel', 'abrams', 'molotov');
    force(0, ...new Array<number>(8).fill(0.5));
    const events = shoot(sim);
    expect(ofType(events, 'damage').length).toBe(4);
    expect(ofType(events, 'burn').filter((e) => e.side === 'computer')).toHaveLength(1);
  });

  it('caps at 3 stacks', () => {
    const { arena, v } = arenaFor('abrams');
    for (let i = 0; i < 5; i++) igniteVehicle(arena, v, 'player');
    expect(v.burnStacks).toBe(3);
  });

  it.each([[1, 200], [2, 300], [3, 400]])('%d stacks burn for %d on 4 turn starts, then go out', (stacks, amount) => {
    const { sim } = rig('abrams', 'abrams');
    const { computer, player } = sim.state;
    computer.burnStacks = stacks;
    computer.burnTurnsLeft = 4;
    const ticks: [string, number][] = [];
    const out: number[] = [];
    let turn = sim.state.turnNumber;
    for (let i = 0; i < 6; i++) {
      if (sim.state.turn === 'player') {
        sim.endMove();
        sim.setAim(-Math.PI / 2, 0.1); // away from the enemy
        sim.fire();
      }
      const events = runUntil(sim, () => sim.state.turnNumber !== turn);
      turn = sim.state.turnNumber;
      for (const d of ofType(events, 'damage')) if (d.cause === 'burn') ticks.push([sim.state.turn, d.amount]);
      out.push(...ofType(events, 'burn').map((b) => b.stacks));
      player.hp = 10000;
    }
    expect(ticks).toEqual([['computer', amount], ['player', amount], ['computer', amount], ['player', amount]]);
    expect(out).toEqual([0]);
    expect(computer.burnStacks).toBe(0);
  });
});

describe('both sides lost at once', () => {
  const still = { player: IDLE, computer: IDLE };

  /** A match between two humans on flat open ground, so that both sides are fired by hand. */
  function duel(shell: ShellId = 'shell', computerVehicle: VehicleId = 'tiger2') {
    const match = createDuel({
      playerVehicle: 'tiger2', computerVehicle, playerShell: shell, seed: 7, map: 'forest',
      pvp: { computerShell: shell },
    });
    const { terrain, player, computer } = match.state;
    terrain.height.fill(3);
    terrain.kind.fill(Block.Grass);
    refreshVehicle(player, terrain);
    refreshVehicle(computer, terrain);
    return match;
  }

  function fire(match: ReturnType<typeof duel>, yaw: number, pitch: number): SimEvent[] {
    const side = match.state.turn;
    match.endMove(side);
    match.setAim(side, yaw, pitch);
    expect(match.fire(side)).toBe(true);
    const events: SimEvent[] = [];
    for (let i = 0; i < 600 && match.state.turn === side && match.state.phase !== 'over'; i++) {
      events.push(...match.step(1 / 60, still));
    }
    return events;
  }

  /** A shot away from the enemy. */
  const miss = (match: ReturnType<typeof duel>) =>
    fire(match, match.state.turn === 'player' ? -Math.PI / 2 : Math.PI / 2, 0.1);

  it.each<[ShellId, Side]>([
    ['shell', 'player'], ['shell', 'computer'], ['bomb1910', 'player'], ['bomb1910', 'computer'],
  ])('a %s blast that is lethal to both: the shooter wins (%s)', (shell, shooter) => {
    const match = duel(shell);
    const { player, computer, terrain } = match.state;
    if (shooter === 'computer') miss(match);
    computer.x = player.x + 4;
    player.hp = computer.hp = 100;
    const me = match.state[shooter];
    const foe = shooter === 'player' ? computer : player;
    const aim = exactAim(me, foe, shell, terrain);
    const events = fire(match, aim.yaw, aim.pitch);
    expect(ofType(events, 'damage').map((d) => [d.side, d.hpAfter]).sort()).toEqual([['computer', 0], ['player', 0]]);
    expect([player.hp, computer.hp]).toEqual([0, 0]);
    expect(match.state).toMatchObject({ phase: 'over', winner: shooter });
    expect(events.at(-1)).toEqual({ type: 'over', winner: shooter });
  });

  it.each<Side>(['player', 'computer'])('burn that is lethal to both: lots are drawn, whichever side is on turn (%s)', (starting) => {
    const match = duel();
    const { player, computer } = match.state;
    if (starting === 'player') miss(match);
    for (const v of [player, computer]) Object.assign(v, { hp: 100, burnStacks: 1, burnTurnsLeft: 4 });
    const events = miss(match);
    expect(ofType(events, 'damage').map((d) => [d.side, d.hpAfter]).sort()).toEqual([['computer', 0], ['player', 0]]);
    expect([player.hp, computer.hp]).toEqual([0, 0]);
    expect(match.state).toMatchObject({ phase: 'over', turn: starting });
    expect(events.at(-1)).toEqual({ type: 'over', winner: match.state.winner, lots: true });
  });

  it('a Runner that splits is not lost, so its side wins when the other burns out', () => {
    const match = duel('shell', 'runner');
    const { player, computer } = match.state;
    miss(match);
    miss(match);
    for (const v of [player, computer]) Object.assign(v, { hp: 100, burnStacks: 1, burnTurnsLeft: 4 });
    miss(match);
    expect(computer).toMatchObject({ id: 'runnerBike', hp: VEHICLES.runnerBike.maxHp });
    expect(match.state).toMatchObject({ turn: 'computer', phase: 'over', winner: 'computer' });
  });
});

describe('Rampart Runner', () => {
  it('turns into the bike in place, keeps its energy, and the match ends with the bike', () => {
    const { arena, events, v } = arenaFor('runner');
    v.energy = 37;
    v.wheelsHit[0] = true;
    const { x, z } = v;
    applyDamage(arena, v, 99999, 'direct', 'player');
    expect(v).toMatchObject({ id: 'runnerBike', hp: 3000, maxHp: 3000, energy: 37, x, z, speed: 7 });
    expect(v.wheelsHit).toEqual([false, false]);
    expect(events.at(-1)).toEqual({ type: 'transform', side: 'computer', to: 'runnerBike' });
    expect(arena.state.winner).toBeNull();
    applyDamage(arena, v, 3000, 'direct', 'player');
    expect(arena.state).toMatchObject({ phase: 'over', winner: 'player' });
  });
});

describe('aim limits', () => {
  it('clamps the pitch', () => {
    const { sim } = rig('abrams', 'tiger2');
    sim.setAim(1, 1);
    expect(sim.state.player.yaw).toBeCloseTo(Math.PI / 2);
    sim.endMove();
    sim.setAim(1, 9);
    expect(sim.state.player.pitch).toBe(PITCH_MAX);
  });
});
