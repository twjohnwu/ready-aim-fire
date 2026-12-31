// A shot comes down in one place: what it tells, hurts, digs and breaks, and what was foreseen of it, are all reckoned from there.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { MapId, ProjectileState, ShellId, SimEvent, Vec3 } from '../src/contract';
import { createDuel } from '../src/sim';
import { reachesSlab } from '../src/sim/collapse';
import { BLAST_RADIUS } from '../src/sim/damage';
import { distanceToHull } from '../src/sim/hit';
import { createMatch } from '../src/sim/match';
import type { Forecast } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { isCovered } from '../src/sim/roof';
import { Tactician } from '../src/sim/tactics';
import { type GeneratedMap, generateMap, SMALL_CRATER_RADIUS } from '../src/sim/terrain';
import { flyFirst, IDLE, land, ofType, runUntil } from './helpers';
import { oldFarm } from './oldfield';
import { RANGE, range } from './range';

afterEach(() => vi.restoreAllMocks());

const middle = (cell: number) => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });
const away = (cell: number, { x, z }: Vec3) => Math.hypot(middle(cell).x - x, middle(cell).z - z);
const MAPS: MapId[] = ['highway', 'downtown', 'paris', 'farm', 'warehouse'];

/** The first shot of a match from the start, and the marker that the Trebuchet had for it; `world` is the map as it was before. */
function shoot(shell: ShellId, map: MapId, seed: number, yaw: number, pitch: number, world = generateMap(map, mulberry32(seed))) {
  const duel = createDuel({
    playerVehicle: 'trebuchet', computerVehicle: 'ballista', playerShell: shell, seed, map, pvp: { computerShell: 'shell' },
  });
  duel.endMove('player');
  duel.setAim('player', yaw, pitch);
  const { landing, points } = duel.preview('player');
  duel.fire('player');
  const { computer } = duel.state;
  const target = { ...computer };
  const { events, place } = flyFirst(duel.state, () => duel.step(1 / 60, { player: IDLE, computer: IDLE }));
  events.push(...land(duel));
  return { duel, world, landing, points, target, events, place, impact: ofType(events, 'impact').at(0) };
}

describe.each(['shell', 'boulder'] as const)('the place where a %s comes down', (shell) => {
  it('is within 2 blocks of two low walls, and both are damaged, but not one that is farther', () => {
    range([], undefined, [], [], Block.Wood, (b) => {
      b.fill(48, 48, 23, 25, 4, Block.Concrete);
      b.fill(47, 49, 22, 22, 4, Block.Concrete);
      b.fill(47, 49, 27, 27, 4, Block.Concrete);
    });
    const { duel, world, impact } = shoot(shell, RANGE, 1, 1.456, 0.13);
    const near = world.buildings.map(({ cells }) => Math.min(...cells.map((c) => away(c, impact!.pos))));
    // The first is the house of the range, far off; the walls follow from north to south.
    expect(near.slice(1).map((blocks) => blocks.toFixed(2))).toEqual(['1.82', '1.05', '3.18']);
    expect(duel.save().lost).toEqual([0, 1, 1, 0]);
  });

  it('is the middle of what it damages, digs and hurts, and where the marker was', () => {
    oldFarm(); // the farm of these 400 shots
    const worlds = new Map<string, GeneratedMap>(); // the shots come from few maps and seeds, and only read them
    let [built, dug, hurt] = [0, 0, 0];
    for (let n = 0; n < 400; n++) {
      const dice = mulberry32(n);
      const map = MAPS[n % MAPS.length];
      const seed = 1 + (n % 11);
      const before = worlds.get(`${map} ${seed}`) ?? generateMap(map, mulberry32(seed));
      worlds.set(`${map} ${seed}`, before);
      const shot = shoot(shell, map, seed, Math.PI / 2 + (dice() - 0.5) * 0.7, dice() * 0.45 - 0.05, before);
      const { duel, world, landing, points, target, events, impact } = shot;
      const say = `${map} ${n}`;
      if (!impact) continue; // off the map
      const { pos } = impact;
      expect(landing, say).toEqual(pos);
      expect(points.at(-1), say).toEqual(pos);
      if (impact.on === 'vehicle') continue;

      const { terrain } = duel.state;
      const damaged = duel.save().lost.map(Boolean);
      const reached = world.buildings.map(({ cells, rises, slabs = [] }) => (
        (!rises && cells.some((c) => away(c, pos) <= SMALL_CRATER_RADIUS)) || slabs.some((slab) => reachesSlab(slab, pos, SMALL_CRATER_RADIUS))
      ));
      // Water takes it, with the cell that it fell into.
      const wet = [...terrain.kind.keys()].some((c) => terrain.kind[c] === Block.Water && away(c, pos) < 1);
      if (!wet) expect(damaged, say).toEqual(reached);
      if (damaged.some(Boolean)) built++;

      const crater = [...terrain.crater.keys()].filter((c) => terrain.crater[c] && !world.terrain.crater[c]);
      if (crater.length > 0) {
        dug++;
        const open = [...terrain.height.keys()].filter((c) => (
          away(c, pos) <= SMALL_CRATER_RADIUS && world.terrain.height[c] <= world.ground[c] && world.terrain.kind[c] !== Block.Water
          && !world.landings?.includes(c) // the way onto a deck is never dug
          && !isCovered(world.terrain, pos, { ...middle(c), y: world.terrain.height[c] }) // nor what a slab keeps from the blast
        ));
        expect(crater, say).toEqual(open.filter((c) => !world.terrain.crater[c]));
      }
      const blast = ofType(events, 'damage').some((e) => e.side === 'computer');
      expect(blast, say).toBe(distanceToHull(target, pos) <= BLAST_RADIUS[shell]);
      if (blast) hurt++;
    }
    expect([built > 40, dug > 40, hurt > 0], `${built} ${dug} ${hurt}`).toEqual([true, true, true]);
  }, 120_000);

  it('is the middle of a bite too, and the same in what the computer foresees', () => {
    const forecasts: Forecast[] = [];
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation((_usual, forecast) => {
      forecasts.push(forecast());
      return null;
    });
    let bites = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const map = MAPS[seed % MAPS.length];
      const sim = createMatch({
        playerVehicle: seed % 3 ? 'mangonel' : 'trebuchet', computerVehicle: 'ballista', playerShell: shell, seed, map, difficulty: 'hell',
      }, mulberry32(seed));
      const { state } = sim;
      state.fuel = []; // what one throws is not foreseen
      for (let shot = 0; shot < 2; shot++) {
        runUntil(sim, () => state.phase === 'over' || (state.turn === 'player' && state.phase === 'move'));
        if (state.phase === 'over') break;
        for (const v of [state.player, state.computer]) v.hp = v.maxHp;
        sim.endMove();
        sim.setAim(Math.PI / 2 + ((seed % 7) - 3) * 0.05, 0.1 + (seed % 5) * 0.03);
        sim.fire();
        const events = runUntil(sim, () => state.projectiles.length === 0);
        const impacts = ofType(events, 'impact');
        if (impacts.every(({ on }) => on === 'ground')) {
          expect(forecasts.at(-1)!.impacts.map(({ pos }) => pos), `${map} ${seed}`).toEqual(impacts.map(({ pos }) => pos));
        }
        for (const { cells, left } of ofType(events, 'buildingBitten')) {
          bites++;
          // By one of the pellets: the nearest cells to it, and none beyond its reach.
          expect(impacts.some(({ pos }) => {
            const far = Math.max(...cells.map((c) => away(c, pos)));
            const full = cells.length === Math.floor((cells.length + left.length) / 2);
            return far <= SMALL_CRATER_RADIUS && left.every((c) => away(c, pos) >= (full ? far : SMALL_CRATER_RADIUS));
          }), `${map} ${seed}`).toBe(true);
        }
        runUntil(sim, () => state.phase !== 'flight');
      }
    }
    expect(bites).toBeGreaterThan(5);
  }, 60_000);
});

it.each(['lance', 'rooster', 'molotov', 'mjolnir', 'sword', 'bomb1910'] as const)('the marker of a %s is where it tells to have come down', (shell) => {
  let seen = 0;
  for (let n = 0; n < 60; n++) {
    const dice = mulberry32(n + 900);
    const { landing, place, impact } = shoot(shell, MAPS[n % MAPS.length], 1 + (n % 11), Math.PI / 2 + (dice() - 0.5) * 0.7, dice() * 0.45 - 0.05);
    if (!impact) continue; // off the map
    seen++;
    // Of the swords it is the middle one's. The bomb rolls on by steps of its own, alike but for the last digits.
    const off = Math.hypot(place.x - landing!.x, place.y - landing!.y, place.z - landing!.z);
    expect(off, `${n}`).toBeLessThan(shell === 'bomb1910' ? 1e-6 : 1e-12);
  }
  expect(seen).toBeGreaterThan(30);
});

describe('the helper that follows the first shot', () => {
  it('fails, not hangs, over a shot that never lands', () => {
    const shot = { pos: { x: 0, y: 0, z: 0 } } as unknown as ProjectileState;
    let steps = 0;
    const step = (): SimEvent[] => {
      if (++steps > 100_000) throw new Error('the helper does not stop');
      return [];
    };
    expect(() => flyFirst({ projectiles: [shot] }, step)).toThrow('a shot does not come down');
  });
});
