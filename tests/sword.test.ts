import { beforeEach, describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Obstacle, ShellId, Sim, SimEvent, Vec3, VehicleState } from '../src/contract';
import { isCopyOf, mapOf, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel, type Duel } from '../src/sim';
import { direction, launchPoint, scale, traceShot } from '../src/sim/ballistics';
import { drawShell, drawShellButBeam, reaches } from '../src/sim/computer';
import type { Arena } from '../src/sim/damage';
import { VEHICLES } from '../src/sim/data';
import { breakInBlast, breakMet, firstMet, standObstacle } from '../src/sim/obstacles';
import { predictBomb } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { SHELL_ORDER } from '../src/ui/shell-order';
import { aimAt, IDLE, ofType, rig, runUntil, shoot, type Rig } from './helpers';
import { oldForest } from './oldfield';

beforeEach(() => void oldForest()); // the stage that these were written on

const cellOf = (x: number, z: number) => Math.floor(z) * MAP_W + Math.floor(x);
const cells = (sim: Sim) => sim.state.obstacles.map((o) => o.cell);

/** Stands swords on these cells, kept in cell order as the rules keep them. */
function plant(sim: Sim, ...at: number[]): void {
  const added: Obstacle[] = at.map((cell) => ({ kind: 'sword', cell }));
  sim.state.obstacles = [...sim.state.obstacles, ...added].sort((a, b) => a.cell - b.cell);
}

/** The player fires at this yaw and pitch, and the match runs until the shot has resolved. */
function lob(sim: Sim, yaw: number, pitch: number): SimEvent[] {
  sim.endMove();
  sim.setAim(yaw, pitch);
  sim.fire();
  return runUntil(sim, () => sim.state.phase !== 'flight' || sim.state.projectiles.length === 0);
}

const EAST = Math.PI / 2; // from the player towards the computer
/** A sword at this pitch comes down short of the computer. */
const SHORT = 0.2;

/** Where a shot of the rig at this pitch comes down, the computer far behind it. */
function landing(shell: ShellId, pitch: number): Vec3 {
  return ofType(lob(rig('ballista', 'howitzer', shell).sim, EAST, pitch), 'impact')[0].pos;
}

/** A column of swords, one on every cell of this x, so that a shot along x cannot pass it at any height under 2. */
function fence(sim: Sim, x: number): void {
  for (let z = 17; z < 23; z++) plant(sim, cellOf(x, z));
}

describe('the flying sword itself', () => {
  it('is a shell after Mjölnir on the screens, and the computer draws it', () => {
    expect(SHELL_ORDER.indexOf('sword')).toBe(SHELL_ORDER.indexOf('mjolnir') + 1);
    for (const draw of [drawShell, drawShellButBeam]) {
      expect(Array.from({ length: 200 }, (_, seed) => draw(mulberry32(seed)))).toContain('sword');
    }
  });

  it('splits into five at the top of its arc', () => {
    const { sim } = rig('ballista', 'howitzer', 'sword');
    sim.endMove();
    sim.setAim(EAST, SHORT);
    sim.fire();
    const events = runUntil(sim, () => sim.state.projectiles.length !== 1);
    const [split] = ofType(events, 'split');
    expect(sim.state.projectiles).toHaveLength(5);
    const [kept] = sim.state.projectiles;
    expect(Math.abs(kept.vel.y)).toBeLessThan(0.1);
    expect(split.pos.z).toBeCloseTo(sim.state.player.z);
    expect(ofType(runUntil(sim, () => sim.state.projectiles.length === 0), 'split')).toEqual([]);
  });

  it('comes down in a cross: 2 blocks ahead, behind, left and right of the middle one', () => {
    const { sim } = rig('ballista', 'howitzer', 'sword');
    sim.state.player.z = 20.5; // the middle of a row, so that each sword is well inside its cell
    const events = lob(sim, EAST, SHORT);
    const landed = ofType(events, 'impact').map((e) => e.pos);
    expect(landed).toHaveLength(5);
    const { x, z } = sim.state.player;
    const centre = landed.reduce((best, p) => (
      Math.abs(p.z - z) < 0.5 && Math.abs(p.x - mean(landed, 'x')) < Math.abs(best.x - mean(landed, 'x')) ? p : best
    ));
    expect(centre.x).toBeGreaterThan(x + 10);
    for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const near = landed.filter((p) => Math.hypot(p.x - centre.x - dx, p.z - centre.z - dz) < 0.25);
      expect(near, `${dx} ${dz}`).toHaveLength(1);
    }
    const stood = ofType(events, 'swordLanded').map((e) => e.cell);
    expect(stood.sort((a, b) => a - b)).toEqual(cells(sim));
    expect(stood.sort((a, b) => a - b)).toEqual(landed.map((p) => cellOf(p.x, p.z)).sort((a, b) => a - b));
    expect(new Set(stood).size).toBe(5);
    expect(ofType(events, 'damage')).toEqual([]);
    expect(sim.state.terrain.crater.some(Boolean)).toBe(false);
  });

});

function mean(points: Vec3[], axis: 'x' | 'z'): number {
  return points.reduce((sum, p) => sum + p[axis], 0) / points.length;
}

describe('a sword that hits a vehicle', () => {
  /** A target that neither dodges, blocks nor halves, in reach of the swords of one throw. */
  function hits() {
    const r = rig('ballista', 'ballista', 'sword');
    r.sim.state.computer.x = r.sim.state.player.x + 20;
    return r;
  }

  it('does 200, with the part rules of a shell and no blast, crater or instant kill', () => {
    const r = hits();
    const events = shoot(r.sim);
    const damage = ofType(events, 'damage');
    const struck = ofType(events, 'impact').filter((e) => e.on === 'vehicle');
    expect(struck.length).toBeGreaterThan(0);
    expect(damage).toHaveLength(struck.length);
    for (const d of damage) expect([d.cause, d.amount]).toEqual(['direct', d.crit ? 300 : 200]);
    expect(struck.map((e) => e.radius)).toEqual(struck.map(() => 0));
    expect(ofType(events, 'procEffect')).toEqual([]);
    expect(r.sim.state.terrain.crater.some(Boolean)).toBe(false);
    expect(ofType(events, 'swordLanded')).toHaveLength(5 - struck.length);
  });

  it('adds up to 1000 when all five hit', () => {
    const r = rig('ballista', 'ballista', 'sword');
    const v = r.sim.state.computer;
    v.x = r.sim.state.player.x + 20;
    // All five are brought over it as they split: no aim puts the whole cross on one vehicle.
    r.sim.endMove();
    aimAt(r.sim);
    r.sim.fire();
    runUntil(r.sim, () => r.sim.state.projectiles.length === 5);
    for (const p of r.sim.state.projectiles) {
      p.pos = { x: v.x, y: v.y + 6, z: v.z };
      p.vel = { x: 0, y: 0, z: 0 };
    }
    const events = runUntil(r.sim, () => r.sim.state.projectiles.length === 0);
    const damage = ofType(events, 'damage');
    expect(damage).toHaveLength(5);
    const raw = damage.map((d) => d.amount / (d.crit ? 1.5 : 1));
    expect(raw).toEqual([200, 200, 200, 200, 200]);
    expect(ofType(events, 'swordLanded')).toEqual([]);
  });

  it('does the whole 1000 when it hits before it has split', () => {
    const r = hits();
    const v = r.sim.state.computer;
    r.sim.endMove();
    aimAt(r.sim);
    r.sim.fire();
    const [sword] = r.sim.state.projectiles;
    sword.pos = { x: v.x, y: v.y + 0.75, z: v.z }; // inside its hull, still climbing
    sword.vel = { x: 0, y: 5, z: 0 };
    const events = runUntil(r.sim, () => r.sim.state.projectiles.length === 0);
    expect(ofType(events, 'split')).toEqual([]);
    const [hit] = ofType(events, 'damage');
    expect(hit.amount / (hit.crit ? 1.5 : 1)).toBe(1000);
  });

  it('is rolled against dodge and machine gun by itself, as a pellet is', () => {
    const r = rig('ballista', 'abrams', 'sword');
    r.sim.endMove();
    aimAt(r.sim);
    r.sim.fire();
    runUntil(r.sim, () => r.sim.state.projectiles.length === 5);
    const v = r.sim.state.computer;
    for (const p of r.sim.state.projectiles) {
      p.pos = { x: v.x, y: v.y + 6, z: v.z };
      p.vel = { x: 0, y: 0, z: 0 };
    }
    r.force(0); // the first is shot down, the others get through
    const events = runUntil(r.sim, () => r.sim.state.projectiles.length === 0);
    expect(ofType(events, 'blocked')).toHaveLength(1);
    expect(ofType(events, 'damage')).toHaveLength(4);
  });
});

describe('a standing sword', () => {
  it('is broken by a sword that comes down on it, which is spent', () => {
    // The farthest of the five: no other one passes that way.
    const at = ofType(lob(rig('ballista', 'howitzer', 'sword').sim, EAST, SHORT), 'impact')
      .map((e) => e.pos).reduce((far, p) => (p.x > far.x ? p : far));
    const { sim } = rig('ballista', 'howitzer', 'sword');
    const cell = cellOf(at.x, at.z);
    plant(sim, cell);
    const events = lob(sim, EAST, SHORT);
    expect(ofType(events, 'swordBroken')).toContainEqual({ type: 'swordBroken', cell, cause: 'shot' });
    expect(cells(sim)).not.toContain(cell);
    expect(ofType(events, 'swordLanded').map((e) => e.cell)).not.toContain(cell);
    expect(cells(sim)).toEqual([...new Set(cells(sim))].sort((a, b) => a - b));
  });

  it('spends a sword that flies into it above the ground: none stands in that cell', () => {
    const { sim } = rig('ballista', 'howitzer', 'sword');
    const x = Math.floor(sim.state.player.x) + 4;
    const cell = cellOf(x, 20.5);
    plant(sim, cell);
    sim.endMove();
    sim.setAim(EAST, SHORT);
    sim.fire();
    const [sword] = sim.state.projectiles;
    sword.pos = { x: x - 0.05, y: 4, z: 20.5 };
    sword.vel = { x: 20, y: 5, z: 0 };
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell, cause: 'shot' }]);
    expect(ofType(events, 'swordLanded')).toEqual([]);
    expect(ofType(events, 'split')).toEqual([]);
    expect(sim.state.obstacles).toEqual([]);
  });

  it('is met before the ground by a sword that comes down into its side: that one is spent', () => {
    const { sim } = rig('ballista', 'howitzer', 'sword');
    sim.endMove();
    sim.setAim(EAST, SHORT);
    sim.fire();
    runUntil(sim, () => sim.state.projectiles.length === 5);
    sim.state.projectiles.splice(1);
    const cell = cellOf(20, 20);
    plant(sim, cell);
    const [sword] = sim.state.projectiles;
    // The next place looked at is under the ground of the sword's cell.
    sword.pos = { x: 19.95, y: 3.05, z: 20.5 };
    sword.vel = { x: 12, y: -10, z: 0 };
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell, cause: 'shot' }]);
    expect(ofType(events, 'swordLanded')).toEqual([]);
    expect(ofType(events, 'impact')).toHaveLength(1);
    expect(cells(sim)).toEqual([]);
  });

  it('keeps its cell: another cannot be stood there', () => {
    const { sim } = rig('ballista', 'howitzer');
    const cell = cellOf(20, 20);
    plant(sim, cell);
    const events: SimEvent[] = [];
    const arena = { state: sim.state, rng: () => 0, emit: (e: SimEvent) => events.push(e) } as unknown as Arena;
    standObstacle(arena, 'sword', cell);
    expect([events, cells(sim)]).toEqual([[], [cell]]);
    standObstacle(arena, 'sword', cell + 1);
    expect([events, cells(sim)]).toEqual([[{ type: 'swordLanded', cell: cell + 1 }], [cell, cell + 1]]);
  });

  it('stays through later turns', () => {
    const { sim } = rig('ballista', 'howitzer', 'sword');
    lob(sim, EAST, SHORT);
    const stood = cells(sim);
    for (let turn = 0; turn < 8; turn++) {
      sim.state.computer.paralysis = 'paralysed'; // its turn passes, so nothing of it comes near them
      runUntil(sim, () => sim.state.phase === 'move' && sim.state.turn === 'player');
      sim.endMove();
      sim.setAim(-EAST, 0.7); // off the field
      sim.fire();
    }
    expect(sim.state.turnNumber).toBeGreaterThan(8);
    expect(cells(sim)).toEqual(stood);
  });

  it.each([['building', Block.Concrete, 5], ['water', Block.Water, 3]] as const)('is not left on a %s', (_, kind, height) => {
    const at = landing('sword', SHORT);
    const { sim } = rig('ballista', 'howitzer', 'sword');
    for (let z = 15; z < 26; z++) {
      for (let x = Math.floor(at.x) - 5; x <= Math.floor(at.x) + 5; x++) {
        sim.state.terrain.height[cellOf(x, z)] = height;
        sim.state.terrain.kind[cellOf(x, z)] = kind;
      }
    }
    expect(ofType(lob(sim, EAST, SHORT), 'swordLanded')).toEqual([]);
    expect(sim.state.obstacles).toEqual([]);
  });

  it('is not left by a shot that leaves the field', () => {
    const { sim } = rig('ballista', 'howitzer', 'sword');
    expect(ofType(lob(sim, -EAST, 0.7), 'swordLanded')).toEqual([]);
    expect(sim.state.obstacles).toEqual([]);
  });
});

describe('what breaks a standing sword', () => {
  it.each(['lance', 'rooster', 'shell', 'boulder', 'molotov', 'mjolnir', 'sword'] as const)(
    'a flying %s, which then does what it does on the ground', (shell) => {
      const { sim } = rig('ballista', 'howitzer', shell);
      const x = Math.floor(sim.state.player.x) + 4;
      fence(sim, x);
      const events = lob(sim, EAST, 0);
      expect(ofType(events, 'swordBroken')[0]).toMatchObject({ cause: 'shot' });
      const [impact] = ofType(events, 'impact');
      expect(impact.on).toBe('ground');
      // The last free place before the face of the sword's cell.
      expect(impact.pos.x).toBeGreaterThan(x - 0.2);
      expect(impact.pos.x).toBeLessThanOrEqual(x);
      expect(impact.pos.y).toBeGreaterThan(3);
      if (shell === 'mjolnir') expect(ofType(events, 'shock')[0].pos).toEqual(impact.pos);
      if (shell === 'sword') expect(ofType(events, 'swordLanded').length).toBeGreaterThan(0);
      if (shell === 'molotov') expect(ofType(events, 'impact').length).toBeGreaterThan(1);
    },
  );

  it('a hammer\'s shock does not', () => {
    const at = landing('mjolnir', 0.3);
    const { sim } = rig('ballista', 'howitzer', 'mjolnir');
    const near = cellOf(at.x, at.z + 2);
    plant(sim, near);
    expect(ofType(lob(sim, EAST, 0.3), 'shock')).toHaveLength(1);
    expect(cells(sim)).toEqual([near]);
  });

  it.each([['shell', 2], ['boulder', 2], ['bomb1910', 5]] as const)('a blast of %s, within %i blocks', (shell, radius) => {
    // Water, so that no crater is dug and the blast alone is left.
    const soak = (sim: Sim) => sim.state.terrain.kind.fill(Block.Water);
    const first = rig('ballista', 'howitzer', shell);
    soak(first.sim);
    const [{ pos }] = ofType(lob(first.sim, EAST, 0.3), 'impact');
    const { sim } = rig('ballista', 'howitzer', shell);
    soak(sim);
    const inside = cellOf(pos.x, pos.z + radius - 0.5);
    const outside = cellOf(pos.x, pos.z + radius + 2);
    plant(sim, inside, outside);
    expect(ofType(lob(sim, EAST, 0.3), 'swordBroken')).toEqual([{ type: 'swordBroken', cell: inside, cause: 'blast' }]);
    expect(cells(sim)).toEqual([outside]);
  });

  it('a crater dug under it', () => {
    const at = landing('shell', 0.3);
    const { sim } = rig('ballista', 'howitzer', 'shell');
    const near = cellOf(at.x, at.z + 1);
    plant(sim, near);
    expect(ofType(lob(sim, EAST, 0.3), 'swordBroken')).toEqual([{ type: 'swordBroken', cell: near, cause: 'crater' }]);
  });

  it('the beam, which goes through every one on its line', () => {
    const { sim } = rig('ballista', 'howitzer', 'beam');
    const { x, z } = sim.state.player;
    const line = [cellOf(x + 8, z), cellOf(x + 14, z), cellOf(x + 30, z)];
    plant(sim, ...line, cellOf(x + 8, z + 3));
    sim.endMove();
    sim.setAim(EAST, 0);
    sim.fire();
    const events = runUntil(sim, () => sim.state.phase !== 'flight');
    expect(ofType(events, 'swordBroken')).toEqual(line.map((cell) => ({ type: 'swordBroken', cell, cause: 'beam' })));
    expect(cells(sim)).toEqual([cellOf(x + 8, z + 3)]);
  });

  it('a rolling 1910 shell, which rolls on', () => {
    const track = (sim: Sim) => {
      sim.endMove();
      sim.setAim(EAST, 0);
      sim.fire();
      const events: SimEvent[] = [];
      const path: Vec3[] = [];
      while (sim.state.projectiles.length > 0) {
        events.push(...sim.step(1 / 60, IDLE));
        const [bomb] = sim.state.projectiles;
        if (bomb?.rolling) path.push(bomb.pos);
      }
      return { events, path };
    };
    const free = track(rig('ballista', 'howitzer', 'bomb1910').sim);
    const at = free.path[Math.floor(free.path.length / 2)];
    const { sim } = rig('ballista', 'howitzer', 'bomb1910');
    const cell = cellOf(at.x, at.z);
    plant(sim, cell);
    const hit = track(sim);
    expect(ofType(hit.events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell, cause: 'shot' }]);
    expect(hit.path).toEqual(free.path);
  });

  it('a 1910 shell in the air, which lands there and rolls', () => {
    const { sim } = rig('ballista', 'howitzer', 'bomb1910');
    const x = Math.floor(sim.state.player.x) + 4;
    fence(sim, x);
    sim.endMove();
    sim.setAim(EAST, 0);
    sim.fire();
    const events = runUntil(sim, () => sim.state.obstacles.length < 6);
    expect(ofType(events, 'swordBroken')[0]).toMatchObject({ cause: 'shot' });
    const [bomb] = sim.state.projectiles;
    expect([bomb.rolling, bomb.pos.y]).toEqual([true, 3]);
    expect(Math.abs(bomb.pos.x - x)).toBeLessThan(0.5);
  });
});

describe('a vehicle that drives into a standing sword', () => {
  /** Drives the player ahead (+x) into a sword `side` blocks off its line. */
  function drive(r: Rig, side: number) {
    const { player } = r.sim.state;
    player.z = 20.5 - side; // the post is in the middle of its cell
    const cell = cellOf(player.x + 5, 20.5);
    plant(r.sim, cell);
    const before = { hp: player.hp, x: player.x };
    const events: SimEvent[] = [];
    for (let i = 0; i < 90; i++) events.push(...r.sim.step(1 / 60, { x: 1, z: 0 }));
    return { events, cell, player, before };
  }

  it('breaks it, drives on unharmed, and marks no wheel when the hull touches it', () => {
    const { events, cell, player, before } = drive(rig('ballista', 'howitzer'), 0);
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell, cause: 'vehicle' }]);
    expect(ofType(events, 'wheelHit')).toEqual([]);
    expect(ofType(events, 'damage')).toEqual([]);
    expect([player.hp, player.wheelsHit]).toEqual([before.hp, [false, false]]);
    expect(player.x).toBeGreaterThan(before.x + 8);
  });

  it('has the wheel that runs into it marked as a shot marks it, once', () => {
    const r = rig('howitzer', 'ballista');
    const wheel = VEHICLES.howitzer.parts.find((part) => part.role === 'wheel' && part.center[0] > 0)!;
    const { player } = r.sim.state;
    // Heading +x, its left is -z. So far out, the cell reaches the wheel (to 1.05) and not the hull (to 0.55).
    const side = -1.3;
    const speed = player.speed;
    const { events } = drive(r, side);
    expect(ofType(events, 'wheelHit')).toEqual([{ type: 'wheelHit', side: 'player', wheel: wheel.wheel }]);
    expect(ofType(events, 'damage')).toEqual([]);
    expect(player.wheelsHit[wheel.wheel!]).toBe(true);
    expect(player.speed).toBe(speed - 1);
    // Another sword against the same wheel.
    plant(r.sim, cellOf(player.x + 4, 20.5));
    player.z = 20.5 - side;
    player.heading = EAST;
    const again: SimEvent[] = [];
    player.wheelsHit.fill(true);
    for (let i = 0; i < 90; i++) again.push(...r.sim.step(1 / 60, { x: 1, z: 0 }));
    expect(ofType(again, 'swordBroken')).toHaveLength(1);
    expect(ofType(again, 'wheelHit')).toEqual([]);
  });

  it('breaks it when the computer drives, too', () => {
    const r = rig('ballista', 'howitzer', 'shell');
    const { computer } = r.sim.state;
    computer.hp = 100; // hurt, so that it may evade
    const line = [-4, 4].map((dz) => cellOf(computer.x, computer.z + dz));
    plant(r.sim, ...line);
    r.force(0, 0); // it evades, and to which side
    r.sim.endMove();
    r.sim.setAim(-EAST, 0.7);
    r.sim.fire();
    const events = runUntil(r.sim, () => r.sim.state.projectiles.length === 0);
    expect(ofType(events, 'swordBroken').map((e) => e.cause)).toEqual(['vehicle']);
  });
});

describe('a standing sword at the muzzle', () => {
  const X = 12;
  /** A Howitzer whose muzzle, level and eastward, reaches into the cell of x = 12; a ballista 8 blocks on. */
  function muzzled() {
    const r = rig('howitzer', 'ballista', 'lance');
    const { player, computer, terrain } = r.sim.state;
    player.z = computer.z = 20.5;
    const reach = launchPoint({ ...player, yaw: EAST, pitch: 0 }, computer, terrain).x - player.x;
    player.x = X + 0.96 - reach;
    computer.x = X + 8;
    return { ...r, cell: cellOf(X, 20.5) };
  }

  it('is in the way of the launch, so that the shot cannot start past it', () => {
    const { sim, cell } = muzzled();
    const { player, computer, terrain } = sim.state;
    plant(sim, cell);
    const aimed = { ...player, yaw: EAST, pitch: 0 };
    expect(launchPoint(aimed, computer, terrain, sim.state.obstacles).x).toBeLessThan(X);
  });

  it('is broken by the shot, as the preview and the trial of the computer say', () => {
    const { sim, cell } = muzzled();
    const { player, computer, terrain } = sim.state;
    const aim = { yaw: EAST, pitch: 0 };
    expect(reaches(player, aim, computer, terrain, sim.state.obstacles)).toBe(true);
    plant(sim, cell);
    expect(reaches(player, aim, computer, terrain, sim.state.obstacles)).toBe(false);
    sim.endMove();
    sim.setAim(EAST, 0);
    expect(sim.preview().points.at(-1)!.x).toBeLessThan(X);
    sim.fire();
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell, cause: 'shot' }]);
    expect(ofType(events, 'impact')[0].on).toBe('ground');
  });

  describe('whose cell the barrel only crosses at a corner, between the places it is looked at', () => {
    const NORTH_EAST = Math.PI / 4;
    const cell = cellOf(20, 20);
    function crossed() {
      const r = rig('trebuchet', 'howitzer', 'lance');
      const { player } = r.sim.state;
      player.x = 19.72;
      player.z = 20.7;
      player.y = 1.5; // so that the level barrel is within the height of the sword
      plant(r.sim, cell);
      return r;
    }

    it('keeps the start of the shot in front of it', () => {
      const { sim } = crossed();
      const { player, computer, terrain, obstacles } = sim.state;
      const from = launchPoint({ ...player, yaw: NORTH_EAST, pitch: 0 }, computer, terrain, obstacles);
      expect(from.x).toBeLessThanOrEqual(20);
    });

    it('is met by the shot, the trial and the preview', () => {
      const { sim } = crossed();
      const { player, computer, terrain, obstacles } = sim.state;
      const from = launchPoint({ ...player, yaw: NORTH_EAST, pitch: 0 }, computer, terrain, obstacles);
      const vel = scale(direction(NORTH_EAST, 0), 20);
      const trial = traceShot(from, vel, terrain, computer, undefined, obstacles);
      expect(trial.pos.x).toBeCloseTo(20, 2);
      sim.endMove();
      sim.setAim(NORTH_EAST, 0);
      expect(sim.preview().landing!.x).toBeCloseTo(20, 2);
      sim.fire();
      const events = runUntil(sim, () => sim.state.projectiles.length === 0);
      expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell, cause: 'shot' }]);
      expect(ofType(events, 'impact')[0].pos.x).toBeLessThanOrEqual(20);
    });
  });

  it('takes nothing from the range of a beam, which breaks it', () => {
    const beam = (...swords: number[]) => {
      const { sim } = rig('ballista', 'howitzer', 'beam');
      const { player, computer } = sim.state;
      player.x = 10.5;
      computer.x = 62;
      player.z = computer.z = 20.5;
      plant(sim, ...swords);
      sim.endMove();
      sim.setAim(EAST, 0);
      const seen = sim.preview();
      sim.fire();
      const events = runUntil(sim, () => sim.state.phase !== 'flight');
      return { seen, beam: ofType(events, 'beam'), damage: ofType(events, 'damage'), broken: ofType(events, 'swordBroken') };
    };
    const free = beam();
    expect(free.beam[0].result).toBe('vehicle');
    const [near, far] = [cellOf(11, 20), cellOf(30, 20)];
    expect(beam(near, far)).toEqual({
      ...free, broken: [near, far].map((cell) => ({ type: 'swordBroken', cell, cause: 'beam' })),
    });
  });

  it('takes nothing from the range of the beam that the computer has in mind', () => {
    const { sim } = rig('howitzer', 'ballista');
    const { player, computer } = sim.state;
    player.x = 10;
    computer.x = 61.5;
    player.z = computer.z = 20.5;
    const brain = new Tactician('hell', sim.state, () => 0) as unknown as { beamReaches(v: VehicleState): boolean };
    expect(brain.beamReaches(computer)).toBe(true);
    plant(sim, cellOf(60, 20));
    expect(brain.beamReaches(computer)).toBe(true);
  });

  it('is met at once by a shot that starts inside it', () => {
    const { sim, cell } = muzzled();
    const { computer, terrain } = sim.state;
    plant(sim, cell);
    const from = { x: X + 0.96, y: 4, z: 20.5 };
    const vel = { x: 20, y: 0, z: 0 };
    expect(traceShot(from, vel, terrain, computer, undefined, sim.state.obstacles)).toEqual({ time: 0, pos: from, hit: 'terrain' });
    sim.endMove();
    sim.setAim(EAST, 0);
    sim.fire();
    const [shot] = sim.state.projectiles;
    shot.pos = { ...from };
    shot.vel = { ...vel };
    const events = runUntil(sim, () => sim.state.projectiles.length === 0);
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell, cause: 'shot' }]);
    expect(ofType(events, 'impact')).toMatchObject([{ on: 'ground', pos: from }]);
  });
});

describe('a sword that splits over a roof', () => {
  it('still comes down in a cross of 2 blocks, aimed by the ground where the middle one lands', () => {
    const free = rig('ballista', 'howitzer', 'sword');
    free.sim.state.player.z = 20.5;
    const [{ pos: apex }] = ofType(lob(free.sim, EAST, SHORT), 'split');
    const { sim } = rig('ballista', 'howitzer', 'sword');
    sim.state.player.z = 20.5;
    for (let z = 17; z < 23; z++) sim.state.terrain.height[cellOf(apex.x, z)] = Math.floor(apex.y - 0.2);
    const landed = ofType(lob(sim, EAST, SHORT), 'impact').map((e) => e.pos);
    const side = landed.map((p) => Math.abs(p.z - sim.state.player.z));
    expect(Math.max(...side)).toBeGreaterThan(1.75);
    expect(Math.max(...side)).toBeLessThan(2.25);
  });
});

describe.each([
  // One collision step brings it 0.03 inside the corner, the next takes it out again: no tick ends inside.
  ['and is looked at once inside it', (X: number, Z: number, step: number) => ({ x: X + 0.03 - step, y: 4, z: Z + 0.97 - step })],
  ['between two places it is looked at', (X: number, Z: number) => ({ x: X - 0.04, y: 4, z: Z + 0.94 })],
])('a 1910 shell that clips the corner of a standing sword %s', (_, start) => {
  const X = 20;
  const Z = 20;
  const SPEED = 20;
  const step = (SPEED * 0.15) / (SPEED + 1) / Math.SQRT2; // along each axis
  const from = start(X, Z, step);
  const vel = { x: SPEED / Math.SQRT2, y: 0, z: SPEED / Math.SQRT2 };

  it('breaks it and comes down', () => {
    const duel = createDuel({
      playerVehicle: 'ballista', computerVehicle: 'howitzer', playerShell: 'bomb1910', seed: 3, map: 'forest',
      pvp: { computerShell: 'shell' },
    });
    const { player, computer, terrain } = duel.state;
    terrain.height.fill(3);
    player.y = computer.y = 3;
    duel.endMove('player');
    duel.fire('player');
    const copy = structuredClone(duel.save());
    const { body } = copy.shots.payloads[0].track!;
    body.pos = { ...from };
    body.vel = { ...vel };
    copy.state.obstacles = [{ kind: 'sword', cell: cellOf(X, Z) }];
    duel.load(copy);
    const events = duel.step(1 / 60, { player: IDLE, computer: IDLE });
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell: cellOf(X, Z), cause: 'shot' }]);
    expect(duel.state.projectiles[0].rolling).toBe(true);
  });

  it('comes down there in the prediction too', () => {
    const { sim } = rig('ballista', 'howitzer');
    const { computer, terrain } = sim.state;
    const path = predictBomb(from, vel, computer, terrain, [{ kind: 'sword', cell: cellOf(X, Z) }]);
    expect(path[1].y).toBe(3);
  });
});

describe('a 1910 shell that meets a sword exactly on the edge of its cell, the next cell at another height', () => {
  const X = 30;
  const EDGE = X + 1; // the face of the sword's cell, which a look at the place gives to the next one
  const cell = cellOf(X, 20.5);

  /** Sends the bomb of a duel on its way from here, over ground of height 3 but for the sword's cell. */
  function send(height: number, from: Vec3, vel: Vec3) {
    const duel = createDuel({
      playerVehicle: 'ballista', computerVehicle: 'howitzer', playerShell: 'bomb1910', seed: 3, map: 'forest',
      pvp: { computerShell: 'shell' },
    });
    const { player, computer, terrain } = duel.state;
    terrain.height.fill(3);
    player.y = computer.y = 3;
    duel.endMove('player');
    duel.fire('player');
    const copy = structuredClone(duel.save());
    const { body } = copy.shots.payloads[0].track!;
    body.pos = { ...from };
    body.vel = { ...vel };
    copy.state.obstacles = [{ kind: 'sword', cell }];
    duel.load(copy);
    duel.state.terrain.height[cell] = height;
    const path = predictBomb(from, vel, duel.state.computer, duel.state.terrain, [{ kind: 'sword', cell }]);
    const events: SimEvent[] = [];
    for (let i = 0; i < 1200 && duel.state.projectiles.length > 0; i++) {
      events.push(...duel.step(1 / 60, { player: IDLE, computer: IDLE }));
    }
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell, cause: 'shot' }]);
    return { path, end: ofType(events, 'impact')[0].pos };
  }

  it('comes down at the height of a higher cell and rolls on over it', () => {
    const { path, end } = send(6, { x: 33, y: 7, z: 20.5 }, { x: -20, y: 0, z: 0 });
    expect(path.filter(({ x, y }) => x < EDGE && x > X && y === 6).length).toBeGreaterThan(0);
    expect(end).toEqual(path.at(-1));
  });

  it('comes down at the height of a lower cell', () => {
    // Straight down, so that it stays where it met the sword and does not roll into the cell.
    const { path, end } = send(2, { x: EDGE, y: 6, z: 20.5 }, { x: 0, y: 0, z: 0 });
    expect(path.at(-1)).toEqual({ x: EDGE, y: 2, z: 20.5 });
    expect(end).toEqual(path.at(-1));
  });
});

describe('looking for swords on a field without any', () => {
  /** Fails the test as soon as anything in it is read. */
  const unread = <T extends object>(what: string): T => new Proxy({} as T, {
    get: (_, key) => { throw new Error(`${what}.${String(key)} was read`); },
  });

  it('ends at the empty list: neither the place nor the ground is looked at', () => {
    const state = { obstacles: [], terrain: unread('terrain') };
    const arena = { state, rng: () => 0, emit: () => {} } as unknown as Arena;
    const [from, to] = [unread<Vec3>('from'), unread<Vec3>('to')];
    expect(() => breakInBlast(arena, from, 5)).not.toThrow();
    expect(firstMet(arena.state, from, to)).toBeNull();
    expect(() => breakMet(arena, from, to, 'shot', 0.3)).not.toThrow();
  });
});

describe('the swords between two devices', () => {
  const config = {
    playerVehicle: 'ballista', computerVehicle: 'howitzer', playerShell: 'sword', seed: 3, map: 'forest',
    pvp: { computerShell: 'shell' },
  } as const;
  const setup = {
    seed: 3, map: 'forest', host: 'player', delay: 6,
    player: { vehicle: 'ballista', shell: 'sword' }, computer: { vehicle: 'howitzer', shell: 'shell' },
  } as const;
  const none = { player: IDLE, computer: IDLE };

  function fired(): Duel {
    const duel = createDuel(config);
    const { player, computer, terrain } = duel.state;
    terrain.height.fill(3);
    terrain.kind.fill(Block.Grass);
    player.y = computer.y = 3;
    duel.endMove('player');
    duel.setAim('player', EAST, SHORT);
    duel.fire('player');
    return duel;
  }

  function run(duel: Duel): Duel {
    for (let i = 0; i < 600; i++) duel.step(1 / 60, none);
    return duel;
  }

  const read = (s: unknown) => readMessage(JSON.parse(JSON.stringify({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 0, s })));

  it('are the same for the same seed', () => {
    const [a, b] = [run(fired()), run(fired())];
    expect(a.state.obstacles).toHaveLength(5);
    expect(b.state.obstacles).toEqual(a.state.obstacles);
    expect(b.hash()).toBe(a.hash());
  });

  it.each([1, 200])('are in a copy of the match that is accepted and goes on alike, after %i ticks', (ticks) => {
    const duel = fired();
    for (let i = 0; i < ticks; i++) duel.step(1 / 60, none);
    const copy = structuredClone(duel.save());
    expect(read(copy)).toMatchObject({ t: 'snap', s: { state: { obstacles: duel.state.obstacles } } });
    const world = mapOf(setup);
    world.terrain.height.fill(3); // as fired() has it
    world.terrain.kind.fill(Block.Grass);
    expect(isCopyOf(copy, setup, 'forest', world)).toBe(true);
    const other = createDuel(config);
    other.load(copy);
    expect(other.hash()).toBe(duel.hash());
    expect(run(other).hash()).toBe(run(duel).hash());
    expect(other.state.obstacles).toHaveLength(5);
  });

  it('are refused when they are not one to a cell and in the order of the cells', () => {
    const copy = run(fired()).save();
    const [first, second] = copy.state.obstacles;
    for (const obstacles of [
      [second, first], [first, first], [{ kind: 'sword', cell: MAP_W * MAP_D }], [{ kind: 'spear', cell: 1 }],
      [{ kind: 'sword', cell: 1, hp: 5 }], undefined,
    ]) {
      expect(read({ ...copy, state: { ...copy.state, obstacles } })).toBeNull();
    }
  });
});
