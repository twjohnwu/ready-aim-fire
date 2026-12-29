import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { MatchConfig, ShellId, Sim, SimEvent, Side, Vec3, VehicleId } from '../src/contract';
import { isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup } from '../src/net/protocol';
import { createDuel, type Duel } from '../src/sim';
import { rubbleRng } from '../src/sim/collapse';
import { shock } from '../src/sim/damage';
import type { Arena } from '../src/sim/damage';
import { VEHICLES } from '../src/sim/data';
import { createMatch, createRules } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import type { Forecast } from '../src/sim/projectile';
import { generateMap } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { aimAt, IDLE, land, ofType, rig, runUntil, stepWhile, throwAt, throwOnto } from './helpers';
import { oldForest } from './oldfield';
import { blastBuildings, townOf, type Rect } from './town';

/** Set to make every generated map flat open ground with these box-shaped buildings. */
const town = vi.hoisted(() => ({ rects: null as Rect[] | null }));
vi.mock('../src/sim/terrain', async (original) => {
  const real = await original<typeof import('../src/sim/terrain')>();
  return {
    ...real,
    generateMap: (...args: Parameters<typeof real.generateMap>) => (town.rects ? townOf(town.rects) : real.generateMap(...args)),
  };
});
beforeEach(() => void oldForest()); // rig() stood on the first Forest, which had no animals to stop a shot
afterEach(() => {
  vi.restoreAllMocks();
  town.rects = null;
});

const EAST = Math.PI / 2; // from the player towards the computer
const PITCH = 0.2; // every piece of a throw comes down on the field
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const cellOf = (x: number, z: number) => Math.floor(z) * MAP_W + Math.floor(x);

/** A match on flat open ground like that of rig(), without fuel tanks, but with the rolls of its seed: a throw has the seed's spread. */
function thrower(shell: ShellId, seed: number, computerVehicle: VehicleId = 'howitzer', extra: Partial<MatchConfig> = {}): Sim {
  const sim = createMatch(
    { playerVehicle: 'mangonel', computerVehicle, playerShell: shell, seed, map: 'forest', ...extra }, mulberry32(seed),
  );
  const { terrain, player, computer } = sim.state;
  terrain.height.fill(3);
  terrain.kind.fill(Block.Grass);
  sim.state.fuel = [];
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

  it('dig craters of radius 3 and 1 deep, and leave what stands in them whole', () => {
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

describe('a building and the 1910 bombs of a Mangonel', () => {
  const HOUSE: Rect = [28, 4, 6, 14, 5];
  /** Beside the last rows of the house: 2 blocks from the nearest cell centre. */
  const BESIDE: Vec3 = { x: 35.5, y: 3, z: 16.5 };
  /** As near to rows that stand after the bite around the other. */
  const FARTHER: Vec3 = { ...BESIDE, z: 11.5 };

  function between(player: VehicleId, playerShell: ShellId, rects: Rect[] = [HOUSE], seed = 3) {
    town.rects = rects;
    const make = () => createDuel({
      playerVehicle: player, computerVehicle: 'mangonel', playerShell, seed, map: 'forest', pvp: { computerShell: 'bomb1910' },
    });
    const duel = make();
    const houses = townOf(rects).buildings.map(({ cells }) => cells);
    const standing = (i = 0) => houses[i].filter((c) => duel.state.terrain.kind[c] === Block.Brick);
    return { duel, make, houses, standing };
  }
  const told = (events: SimEvent[]) => ({
    hit: ofType(events, 'buildingHit').map((e) => e.cells), bitten: ofType(events, 'buildingBitten').length, down: ofType(events, 'collapse').map((e) => e.cells),
  });

  /** The cells the bite takes: those within 3 of the place, the nearest first, and at most half. */
  const biteOf = (cells: number[], { x, z }: Vec3) => {
    const away = (c: number) => Math.hypot((c % MAP_W) + 0.5 - x, Math.floor(c / MAP_W) + 0.5 - z);
    return cells.filter((c) => away(c) <= 3).sort((a, b) => away(a) - away(b) || a - b).slice(0, Math.floor(cells.length / 2));
  };

  it('loses the part within 3 blocks to the first throw, and has cracks on the rest', () => {
    const { duel, houses } = between('mangonel', 'bomb1910', [HOUSE, [37, 12, 3, 6, 2], [28, 24, 6, 6, 5]]);
    const { height, kind, crater } = duel.state.terrain;
    const before = height.slice();
    const events = throwOnto(duel, 'player', [BESIDE]);
    const bites = ofType(events, 'buildingBitten');
    expect(told(events)).toEqual({ hit: [], bitten: 2, down: [] });
    expect(bites.map((e) => [...e.cells].sort())).toEqual([0, 1].map((i) => biteOf(houses[i], BESIDE).sort()));
    expect(bites[0].cells.length).toBeGreaterThan(3);
    const gone = bites.flatMap((e) => e.cells);
    for (const cell of gone) expect([height[cell], kind[cell], crater[cell]]).toEqual([3, Block.Rubble, 0]);
    const left = houses.map((cells) => cells.filter((c) => !gone.includes(c)));
    for (const cell of left.flat()) expect(height[cell]).toBe(before[cell]);
    expect(bites.map((e) => e.left)).toEqual(left.slice(0, 2));
    expect(duel.state.cracked).toEqual([...left[0], ...left[1]]);
    expect(crater.some(Boolean)).toBe(true);
    expect(duel.save().lost).toEqual([2, 2, 0]);
  });

  it('is damaged once by five bombs of one throw, around the first of them', () => {
    const seed = SEEDS.find((n) => {
      const { duel } = between('mangonel', 'bomb1910', [HOUSE], n);
      throwAt(duel, 'player', []);
      return duel.state.projectiles.length === 5;
    })!;
    const { duel, houses, standing } = between('mangonel', 'bomb1910', [HOUSE], seed);
    const events = throwOnto(duel, 'player', [BESIDE, { ...BESIDE, z: 6.5 }, BESIDE, { x: 26.5, y: 3, z: 10.5 }, BESIDE]);
    expect(ofType(events, 'impact')).toHaveLength(5);
    expect(told(events)).toEqual({ hit: [], bitten: 1, down: [] });
    const gone = biteOf(houses[0], BESIDE);
    expect(standing()).toEqual(houses[0].filter((c) => !gone.includes(c)));
    expect(duel.save().lost).toEqual([2]);
  });

  it('falls at the first bomb of a later throw, into the rubble that a large crater makes of it', () => {
    const { duel, houses, standing } = between('mangonel', 'bomb1910');
    throwOnto(duel, 'player', [BESIDE]);
    const left = standing();
    // The same building in the same turn, brought down whole by a single 1910.
    const other = townOf([HOUSE]);
    const events = throwOnto(duel, 'computer', [FARTHER, FARTHER]);
    expect(told(events)).toEqual({ hit: [], bitten: 0, down: [left] });
    expect(events.findIndex((e) => e.type === 'collapse'))
      .toBeLessThan(events.findIndex((e, i) => e.type === 'impact' && i > 0));
    const { state } = duel;
    const { fallen } = blastBuildings(
      other, other.buildings, { x: 31, y: 3, z: 21.5 }, [state.player, state.computer], rubbleRng(3, state.turnNumber),
    );
    expect(fallen).toHaveLength(1);
    // Away from both craters, beside which there is no rubble.
    const far = houses[0].slice(0, 4 * HOUSE[2]);
    const heights = far.map((c) => state.terrain.height[c]);
    expect(heights).toEqual(far.map((c) => other.terrain.height[c]));
    expect(new Set(heights).size).toBeGreaterThan(1);
    for (const cell of far) expect(state.terrain.kind[cell]).toBe(Block.Rubble); // the second bomb digs in the rest
    // The change of the terrain that holds its cells comes just before.
    const changed = events[events.findIndex((e) => e.type === 'collapse') - 1];
    expect(changed.type === 'terrainChanged' && left.every((c) => changed.cells.includes(c))).toBe(true);
    // What lies there is no building any more.
    expect(told(throwOnto(duel, 'player', [BESIDE]))).toEqual({ hit: [], bitten: 0, down: [] });
    expect([duel.save().lost, state.cracked]).toEqual([[3], []]);
  });

  it.each<[string, Vec3]>([
    ['in the air', { ...BESIDE, y: 6.5 }],
    ['more than 3 blocks from every cell', { ...BESIDE, x: 36.6 }],
  ])('is not hit by a bomb that goes off %s', (_name, spot) => {
    const { duel, houses, standing } = between('mangonel', 'bomb1910');
    expect(told(throwOnto(duel, 'player', [spot, spot, spot]))).toEqual({ hit: [], bitten: 0, down: [] });
    expect(standing()).toEqual(houses[0]);
    // So the next throw is the first.
    expect(told(throwOnto(duel, 'computer', [{ ...BESIDE, x: 36.4 }]))).toEqual({ hit: [], bitten: 1, down: [] });
  });

  it('falls whole to the single 1910 of another vehicle, whatever was done to it', () => {
    const next: Rect = [28, 24, 6, 6, 5];
    for (const thrown of [false, true]) {
      const { duel, houses, standing } = between('trebuchet', 'bomb1910', [HOUSE, next]);
      throwOnto(duel, 'player', []);
      throwOnto(duel, 'computer', thrown ? [{ x: 26.5, y: 3, z: 6.5 }] : []);
      const left = standing();
      expect(left.length === houses[0].length).toBe(!thrown);
      const events = throwOnto(duel, 'player', [{ x: 38, y: 3, z: 16.5 }]); // reaches the edge of the house
      expect(told(events)).toEqual({ hit: [], bitten: 0, down: [left] });
      expect(standing(1)).toEqual(houses[1]);
      expect(duel.save().lost).toEqual([3, 0]);
    }
  });

  it('may be a cover object', () => {
    const { cover } = generateMap('forest', mulberry32(3));
    const duel = createDuel({
      playerVehicle: 'mangonel', computerVehicle: 'mangonel', playerShell: 'bomb1910', seed: 3, map: 'forest',
      pvp: { computerShell: 'bomb1910' },
    });
    const { height, kind } = duel.state.terrain;
    const [{ cells }] = cover;
    const spot = { x: (cells[0] % MAP_W) + 0.5, y: height[cells[0]], z: Math.floor(cells[0] / MAP_W) + 0.5 };
    const before = cells.map((c) => height[c]);
    const first = told(throwOnto(duel, 'player', [spot, spot]));
    expect([first.bitten > 0, first.down]).toEqual([true, []]);
    const left = cells.filter((c, i) => height[c] === before[i]);
    expect(left).toHaveLength(Math.ceil(cells.length / 2));
    expect(told(throwOnto(duel, 'computer', [spot])).down).toContainEqual(left);
    for (const c of left) expect(kind[c]).toBe(Block.Rubble);
  });

  it('keeps count on a device that gets the match in the middle of a throw', () => {
    const { duel, make } = between('mangonel', 'bomb1910');
    throwAt(duel, 'player', [BESIDE, BESIDE, BESIDE], 0.1);
    for (let i = 0; i < 60 && duel.save().lost[0] !== 2; i++) duel.step(1 / 60, { player: IDLE, computer: IDLE });
    expect(duel.save().lost).toEqual([2]);
    expect(duel.state.projectiles.length).toBeGreaterThanOrEqual(3);
    const copy = JSON.parse(JSON.stringify(duel.save()));
    // Each goes off so long after its own first touch: some of a throw may have, and others not.
    expect(readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 0, s: copy })).not.toBeNull();
    const other = make();
    other.load(copy);
    expect(other.hash()).toBe(duel.hash());
    const rest = [duel, other].map(land);
    expect(rest[1]).toEqual(rest[0]);
    expect(told(rest[0])).toEqual({ hit: [], bitten: 0, down: [] });
    const next = [duel, other].map((d) => throwOnto(d, 'computer', [FARTHER]));
    expect(next[1]).toEqual(next[0]);
    expect(told(next[0]).down).toHaveLength(1);
    expect(other.hash()).toBe(duel.hash());
  });

  describe('and a bomb at rest that loses what it lies on', () => {
    const none = { player: IDLE, computer: IDLE };
    const hits = (events: SimEvent[]) => ofType(events, 'impact').map(({ pos }) => pos);
    const ON_ROOF = { x: 28.5, y: 8, z: 8.5 };

    it('on a roof: goes off on the rubble, and digs there', () => {
      town.rects = [[20, 8, 30, 24, 3]];
      let fell = 0;
      for (let seed = 1; seed <= 40 && fell < 3; seed++) {
        const duel = createDuel({
          playerVehicle: 'mangonel', computerVehicle: 'abrams', playerShell: 'bomb1910', seed, map: 'forest', pvp: { computerShell: 'shell' },
        });
        const { state } = duel;
        duel.endMove('player');
        duel.setAim('player', 1.57, 0.2);
        duel.fire('player');
        const { height, crater } = state.terrain;
        const onRoof = new Set<number>(); // those that have come to rest up there
        stepWhile(() => state.projectiles.length > 0, () => {
          const before = [...state.projectiles];
          for (const { id, rolling, pos, vel } of before) if (rolling && pos.y === 6 && vel.x === 0 && vel.z === 0) onRoof.add(id);
          const events = duel.step(1 / 60, none);
          const gone = before.filter((p) => !state.projectiles.includes(p));
          hits(events).forEach(({ x, y, z }, i) => {
            if (y !== 3 || !onRoof.has(gone[i].id)) return;
            fell++;
            expect([height[cellOf(x, z)], crater[cellOf(x, z)]], `seed ${seed}`).toEqual([2, 1]);
          });
        });
      }
      expect(fell).toBeGreaterThan(0);
    });

    it('downtown: goes off where the computer foresees it, and a single one where the preview shows it', () => {
      const forecasts: Forecast[] = [];
      vi.spyOn(Tactician.prototype, 'evasion').mockImplementation((_usual, forecast) => {
        forecasts.push(forecast());
        return null;
      });
      let fell = 0;
      for (let seed = 1; seed <= 12; seed++) {
        const sim = createMatch({
          playerVehicle: 'mangonel', computerVehicle: 'howitzer', playerShell: 'bomb1910', seed, map: 'downtown', difficulty: 'hard',
        }, mulberry32(seed));
        const { height } = generateMap('downtown', mulberry32(seed)).terrain;
        sim.state.fuel = []; // what one throws is not foreseen
        fire(sim, 0.415, 1.2 + seed * 0.06);
        const real = hits(finish(sim));
        expect(forecasts.at(-1)!.impacts.map(({ pos }) => pos), `seed ${seed}`).toEqual(real);
        fell += real.filter(({ x, y, z }) => y < height[cellOf(x, z)]).length;

        const duel = createDuel({
          playerVehicle: 'trebuchet', computerVehicle: 'howitzer', playerShell: 'bomb1910', seed, map: 'downtown', pvp: { computerShell: 'shell' },
        });
        duel.endMove('player');
        duel.setAim('player', 1.2 + seed * 0.06, 0.415);
        const { landing } = duel.preview('player');
        duel.fire('player');
        const [hit] = hits(land(duel));
        if (!hit) { // it has flown off the map
          expect(landing!.y, `seed ${seed}`).toBeLessThan(0);
          continue;
        }
        const { x, y, z } = hit;
        expect([x, y, z].map((n) => n.toFixed(6)), `seed ${seed}`).toEqual([landing!.x, landing!.y, landing!.z].map((n) => n.toFixed(6)));
      }
      expect(fell).toBeGreaterThan(3);
    });

    it('a bite: falls to the ground, digs, reaches the next building and breaks the swords there', () => {
      const next: Rect = [24, 7, 3, 3, 2];
      const { duel, houses } = between('mangonel', 'bomb1910', [HOUSE, next]);
      const { terrain, obstacles } = duel.state;
      const sword = 13 * MAP_W + 27; // in reach from the ground, not from the roof
      obstacles.push({ kind: 'sword', cell: sword });
      const far = { x: 31.4, y: 8, z: 8.5 }; // its bite takes the cell under the other bomb, and it reaches nothing else
      const events = throwOnto(duel, 'player', [far, ON_ROOF]);
      expect(hits(events).slice(0, 2).map(({ y }) => y)).toEqual([8, 3]);
      expect(terrain.crater[cellOf(ON_ROOF.x, ON_ROOF.z)]).toBe(1);
      expect(ofType(events, 'buildingBitten').map((e) => houses.findIndex((cells) => cells.includes(e.cells[0])))).toEqual([0, 1]);
      expect(ofType(events, 'swordBroken').map((e) => e.cell)).toEqual([sword]);
    });

    it('a collapse: falls onto the rubble', () => {
      const { duel } = between('mangonel', 'bomb1910');
      throwOnto(duel, 'player', [{ x: 28.5, y: 3, z: 19.5 }]);
      const events = throwOnto(duel, 'computer', [{ ...ON_ROOF, z: 13.5 }, ON_ROOF]);
      expect(told(events).down).toHaveLength(1);
      const [, { y }] = hits(events);
      expect(y).toBeGreaterThanOrEqual(3);
      expect(y).toBeLessThanOrEqual(5);
      expect(duel.state.terrain.crater[cellOf(26, 8)]).toBe(1);
    });

    it('a crater: falls into it', () => {
      const { duel } = between('mangonel', 'bomb1910', []);
      const spot = { x: 20.5, y: 3, z: 8.5 };
      expect(hits(throwOnto(duel, 'player', [spot, { ...spot, x: 21.5 }])).slice(0, 2).map(({ y }) => y)).toEqual([3, 2]);
    });

    it('is seen to fall while it waits, whatever the length of a step, and rolls on from there', () => {
      for (const dt of [1 / 60, 1 / 137]) {
        for (const vel of [{ x: 0, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }]) {
          const { duel } = between('mangonel', 'bomb1910');
          throwAt(duel, 'player', [{ x: 31.4, y: 8, z: 8.5 }, { ...ON_ROOF, x: 29.5, vel }], 0.3);
          const copy = structuredClone(duel.save());
          const [first, second] = copy.state.projectiles;
          second.rolling = true;
          copy.shots.payloads.find(({ id }) => id === second.id)!.track!.body.rolling = true;
          copy.shots.payloads.find(({ id }) => id === second.id)!.track!.body.lit = true;
          copy.state.projectiles = [first, second];
          copy.shots.payloads = copy.shots.payloads.filter(({ id }) => id === first.id || id === second.id);
          duel.load(copy);
          stepWhile(() => duel.state.projectiles.length > 1, () => duel.step(dt, none));
          duel.step(dt, none);
          duel.step(1 / 60, none);
          const [{ pos }] = duel.state.projectiles;
          expect(pos.y).toBeLessThan(4);
          const [end] = hits(land(duel));
          expect(end.y).toBeLessThanOrEqual(3);
          expect(end.x < 29.4).toBe(vel.x !== 0);
        }
      }
    });

    /**
     * The computer on hell, west of the house, and bombs that lie at these places until they go off together after 2 s. What it
     * foresees of them is asked for either way; with no energy it stays.
     */
    function beside(energy: number, bombs: Vec3[]) {
      town.rects = [HOUSE];
      const duel = createRules({
        playerVehicle: 'mangonel', computerVehicle: 'abrams', playerShell: 'bomb1910', seed: 3, map: 'forest', difficulty: 'hell',
      }, mulberry32(3));
      const { state } = duel;
      const { evasion } = Tactician.prototype;
      let foreseen: number[] = [];
      vi.spyOn(Tactician.prototype, 'evasion').mockImplementation(function (this: Tactician, usual, forecast) {
        const copy = structuredClone(duel.save());
        copy.state.projectiles.forEach((p, i) => {
          const pos = bombs[i] ?? { x: -20, y: 0, z: -20 };
          const vel = { x: 0, y: 0, z: 0 };
          Object.assign(p, { pos, vel, rolling: true, fuse: 2 });
          Object.assign(copy.shots.payloads[i].track!, { from: pos, body: { pos, vel, rolling: true, lit: true, fuse: 2 } });
        });
        duel.load(copy);
        const before = JSON.stringify(duel.save());
        foreseen = forecast().impacts.slice(0, bombs.length).map(({ pos }) => pos.y);
        expect(JSON.stringify(duel.save())).toBe(before); // it looks ahead in a copy: the house and all else are as they were
        return evasion.call(this, usual, forecast);
      });
      Object.assign(state.player, { x: 5, z: 35 });
      Object.assign(state.computer, { x: 22.4, z: ON_ROOF.z, energy });
      for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
      duel.endMove('player');
      duel.fire('player');
      vi.restoreAllMocks();
      const events: SimEvent[] = [];
      stepWhile(() => state.projectiles.length > 0, () => events.push(...duel.step(1 / 60, none)));
      return {
        foreseen, real: hits(events).slice(0, bombs.length).map(({ y }) => y), house: told(events), moved: state.computer.energy < energy,
        hurt: ofType(events, 'damage').filter(({ side }) => side === 'computer').length,
      };
    }

    it('a bite: is foreseen by the computer, which gets out of reach of where the bomb falls to', () => {
      const biter = { x: 31.4, y: 8, z: 8.5 }; // takes the roof from under the other one, too far off to hurt
      const roof = { hit: [], bitten: 1, down: [] };
      const still = beside(0, [biter, ON_ROOF]);
      expect(still).toEqual({ foreseen: [8, 3], real: [8, 3], house: roof, moved: false, hurt: 1 });
      expect(beside(100, [biter, ON_ROOF])).toEqual({ ...still, moved: true, hurt: 0 });
      // Neither of the two hurts it alone, so it stays.
      for (const bomb of [biter, ON_ROOF]) {
        expect(beside(100, [bomb])).toEqual({ foreseen: [8], real: [8], house: roof, moved: false, hurt: 0 });
      }
    });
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
    const setup: MatchSetup = {
      seed, map: 'forest', host: 'player', delay: 6,
      player: { vehicle: 'mangonel', shell }, computer: { vehicle: 'howitzer', shell: 'shell' },
    };
    const world = mapOf(setup);
    world.terrain.height.fill(3); // as fired() has it
    world.terrain.kind.fill(Block.Grass);
    expect(isCopyOf(copy, setup, 'forest', world)).toBe(true);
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

  describe('when a bomb takes away what it stands on', () => {
    const SLAB: Rect = [20, 14, 16, 4, 5];
    const none = { player: IDLE, computer: IDLE };

    /**
     * The computer on the slab, which one more hit brings down, and bombs that lie at these places until they go off after
     * 2 s, each `gap` seconds after the one before. With no energy it stays; what it plans is told either way.
     */
    function onSlab(at: { x: number; z: number }, bombs: { x: number; z: number }[], { gap = 0, energy = 100, lost = 1 } = {}) {
      town.rects = [SLAB];
      const duel = createRules({
        playerVehicle: 'mangonel', computerVehicle: 'abrams', playerShell: 'bomb1910', seed: 3, map: 'forest', difficulty: 'hell',
      }, mulberry32(3));
      const { state } = duel;
      const { evasion } = Tactician.prototype;
      vi.spyOn(Tactician.prototype, 'evasion').mockImplementation(function (this: Tactician, usual, forecast) {
        const copy = structuredClone(duel.save());
        copy.lost = [lost];
        copy.state.projectiles.forEach((p, i) => {
          const pos = bombs[i] ? { ...bombs[i], y: 3 } : { x: -20, y: 0, z: -20 };
          const vel = { x: 0, y: 0, z: 0 };
          Object.assign(p, { pos, vel, rolling: true, fuse: 2 + i * gap });
          Object.assign(copy.shots.payloads[i].track!, { from: pos, body: { pos, vel, rolling: true, lit: true, fuse: p.fuse } });
        });
        duel.load(copy);
        return evasion.call(this, usual, forecast);
      });
      Object.assign(state.player, { x: 5, z: 35 });
      Object.assign(state.computer, { ...at, energy });
      for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
      expect(state.computer.y).toBe(8);
      duel.endMove('player');
      duel.fire('player');
      vi.restoreAllMocks();
      const events: SimEvent[] = [];
      stepWhile(() => state.projectiles.length > 0, () => events.push(...duel.step(1 / 60, none)));
      return {
        events, moved: energy > state.computer.energy, y: state.computer.y,
        hurt: ofType(events, 'damage').filter(({ side }) => side === 'computer').length,
      };
    }
    /** At the far end of the slab, more than 5 below and beside the computer on it, but not once that is on the ground. */
    const FIRST = { x: 19, z: 16 };
    const SECOND = { x: 32, z: 22.2 };
    const HERE = { x: 32, z: 16 };

    it.each([['in the same tick', 0], ['half a second later', 0.5]])('gets away from the next one, %s', (_name, gap) => {
      const still = onSlab(HERE, [FIRST, SECOND], { gap, energy: 0 });
      expect([ofType(still.events, 'collapse').length, still.y, still.hurt]).toEqual([1, 3, 1]);
      expect(onSlab(HERE, [FIRST], { gap, energy: 0 }).hurt).toBe(0);
      expect(onSlab(HERE, [FIRST, SECOND], { gap })).toMatchObject({ moved: true, hurt: 0 });
      // It stays where neither would hurt it: with only one of them, or with the other one first.
      expect(onSlab(HERE, [FIRST], { gap })).toMatchObject({ moved: false, hurt: 0 });
      expect(onSlab(HERE, [SECOND, FIRST], { gap })).toMatchObject({ moved: false, hurt: 0 });
    });

    it('is hurt nowhere that it chose to be, and stays when nothing would hurt it', () => {
      let [stayed, left, hurt] = [0, 0, 0];
      for (let n = 0; n < 150; n++) {
        const dice = mulberry32(n);
        const at = { x: 21.5 + dice() * 13, z: 15.5 + dice() };
        const bombs = Array.from({ length: 2 + (n % 3) }, () => ({ x: 14 + dice() * 28, z: dice() < 0.5 ? 10 + dice() * 3.5 : 18.5 + dice() * 3.5 }));
        const options = { gap: n % 2 ? 0.2 : 0, lost: n % 5 ? 1 : 0 };
        const still = onSlab(at, bombs, { ...options, energy: 0 });
        const now = onSlab(at, bombs, options);
        if (still.hurt === 0) {
          stayed++;
          expect(now, `${n}`).toMatchObject({ moved: false, hurt: 0 });
        } else if (now.moved) {
          left++;
          expect(now.hurt, `${n}`).toBe(0);
        } else hurt++; // no way out in the time that it has
      }
      expect([stayed > 5, left > 20, hurt < 100], `${stayed} ${left} ${hurt}`).toEqual([true, true, true]);
    }, 60_000);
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

  it('does not open the way with its 1910, which takes no structure at once', () => {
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
