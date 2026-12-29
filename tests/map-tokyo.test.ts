import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W } from '../src/contract';
import { createDuel, createSim, VEHICLES } from '../src/sim';
import { runningIn } from '../src/sim/barrage';
import { FUEL_ENERGY, fuelUnderTree } from '../src/sim/fuel';
import { ROAD, tokyo, TRACK_LANES } from '../src/sim/maps/tokyo';
import { CHRISTMAS_TREE, OPEN_GROUND, reachesTrack } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import {
  cellAt, generateMap, type GeneratedMap, isTree, nearStart, pathExists, standing, startsConnected,
} from '../src/sim/terrain';
import { START_ENERGY } from '../src/sim/vehicle';
import { ofType, throwOnto } from './helpers';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const world = (seed: number) => generateMap('tokyo', mulberry32(seed));
const inLanes = (z: number) => Object.values(TRACK_LANES).some(([a, b]) => z >= a && z <= b);
const BIG = cellOf(36, 3);
const TREE_TANK = cellOf(34, 5);

/** The cells of the structures, cover objects left out. */
function built({ buildings, cover }: GeneratedMap): number[][] {
  const covered = new Set(cover.flatMap((c) => c.cells));
  return buildings.map((b) => b.cells).filter(([cell]) => !covered.has(cell));
}

/** Average height over the ground of the roofs of the structures of a quarter of the map. */
function average(map: GeneratedMap, west: boolean, north: boolean): number {
  const cells = built(map).flat().filter((c) => (xOf(c) < ROAD[0]) === west && (zOf(c) < MAP_D / 2) === north && (xOf(c) < ROAD[0] || xOf(c) > ROAD[1]));
  return cells.reduce((sum, c) => sum + map.terrain.height[c] - map.ground[c], 0) / cells.length;
}

describe('Tokyo', () => {
  it('has two level tracks from edge to edge that do not overlap', () => {
    const [upper, lower] = tokyo(mulberry32(1)).tracks;
    expect([upper.id, upper.along, upper.lanes]).toEqual(['upper', 'x', [16, 18]]);
    expect([lower.id, lower.along, lower.lanes]).toEqual(['lower', 'x', [21, 23]]);
    expect(lower.lanes[0] - upper.lanes[1] - 1).toBe(2);
    for (const seed of SEEDS) {
      const { terrain, ground } = world(seed);
      for (let c = 0; c < terrain.height.length; c++) {
        if (inLanes(zOf(c))) expect([terrain.height[c], ground[c]], `${seed}: ${c}`).toEqual([OPEN_GROUND, OPEN_GROUND]);
      }
    }
  });

  it('runs trains on every difficulty and between two players, unseen on hell only', () => {
    const { tracks } = world(1);
    for (const track of tracks!) expect(track.rounds).toEqual([3, 5]);
    const how = (difficulty: Difficulty, pvp = false) => runningIn(tracks, { difficulty, pvp }).map((t) => [t.id, t.hidden]);
    for (const difficulty of ['easy', 'hard'] as const) expect(how(difficulty)).toEqual([['upper', false], ['lower', false]]);
    expect(how('hell')).toEqual([['upper', true], ['lower', true]]);
    for (const difficulty of ['easy', 'hard', 'hell'] as const) expect(how(difficulty, true)).toEqual([['upper', false], ['lower', false]]);
  });

  it('starts the player at the west end of the upper track and the computer at the east end of the lower', () => {
    for (const seed of SEEDS) {
      const { starts, tracks, terrain } = world(seed);
      expect(starts).toEqual({ first: { x: 9.5, z: 17.5 }, second: { x: 54.5, z: 22.5 } });
      expect(reachesTrack(tracks![0], 9, Math.floor(starts!.first.z))).toBe(true);
      expect(reachesTrack(tracks![1], 54, Math.floor(starts!.second.z))).toBe(true);
      for (const { x, z } of [starts!.first, starts!.second]) expect(terrain.height[cellAt(x, z)]).toBe(OPEN_GROUND);
    }
  });

  it('keeps everything that stands off the tracks, the crossing and 5 blocks around the starts', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const { terrain, ground, fuel, scenery = [] } = map;
      expect(scenery).toEqual([]);
      for (let c = 0; c < terrain.height.length; c++) {
        const [x, z] = [xOf(c), zOf(c)];
        const stands = terrain.height[c] > ground[c];
        const crossing = x >= ROAD[0] && x <= ROAD[1] && z >= 16 && z <= 23;
        if (inLanes(z) || crossing || nearStart(map, x + 0.5, z + 0.5, 5)) expect(stands, `${seed}: ${x}, ${z}`).toBe(false);
      }
      for (const cell of fuel) expect(inLanes(zOf(cell))).toBe(false);
    }
  });

  it('has a road from north to south with a wooden crossing and four cars', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const covered = new Set(map.cover.flatMap((c) => c.cells));
      for (let z = 0; z < MAP_D; z++) {
        for (let x = ROAD[0]; x <= ROAD[1]; x++) {
          if (covered.has(cellOf(x, z))) {
            expect(z >= 16 && z <= 23, `${x}, ${z}: no cover on the crossing`).toBe(false);
            continue;
          }
          expect(map.terrain.kind[cellOf(x, z)], `${x}, ${z}`).toBe(
            map.terrain.height[cellOf(x, z)] > OPEN_GROUND ? Block.Metal : z >= 16 && z <= 23 ? Block.Wood : Block.Road,
          );
        }
      }
      const cars = built(map).filter(([c]) => xOf(c) >= ROAD[0] && xOf(c) <= ROAD[1]);
      expect(cars.map((cells) => cells.length), `seed ${seed}`).toEqual([6, 6, 6, 6]);
      for (const cells of cars) expect(map.terrain.height[cells[0]]).toBe(OPEN_GROUND + 2);
    }
  });

  it('has tall blocks north-west and south-east, low ones in the other two corners, and the shrine in one of these', () => {
    const shrines = new Set<boolean>();
    for (const seed of SEEDS) {
      const map = world(seed);
      for (const tall of [average(map, true, true), average(map, false, false)]) {
        for (const low of [average(map, false, true), average(map, true, false)]) {
          expect(tall - low, `seed ${seed}`).toBeGreaterThanOrEqual(4);
        }
      }
      // The shrine's garden is the only grass.
      const grass = [...map.terrain.kind.keys()].filter((c) => map.terrain.kind[c] === Block.Grass);
      expect(grass.length).toBeGreaterThan(40);
      const south = zOf(grass[0]) > MAP_D / 2;
      shrines.add(south);
      for (const c of grass) expect([xOf(c) < ROAD[0], zOf(c) > MAP_D / 2]).toEqual([south, south]);
    }
    expect(shrines.size).toBe(2);
  });

  it('has 8 small Christmas trees along the road and the great one at its north end', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const small = [...map.terrain.kind.keys()].filter((c) => isTree(map, c) && map.terrain.height[c] === CHRISTMAS_TREE);
      expect(small.length, `seed ${seed}`).toBe(8);
      for (const c of small) expect([ROAD[0] - 1, ROAD[1] + 1]).toContain(xOf(c));
      expect(map.bigTree).toBe(BIG);
      expect(isTree(map, BIG)).toBe(true);
      expect(map.terrain.height[BIG]).toBeGreaterThan(CHRISTMAS_TREE);
    }
  });

  it('has a fuel tank at the foot of the great tree and one in the yard of each low block', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.fuel).toEqual([TREE_TANK, cellOf(54, 8), cellOf(9, 31)]);
      expect(fuelUnderTree(map, map.fuel)).toEqual([]);
    }
  });

  it('lets the widest vehicle drive from each start to every tank, for 200 seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { terrain, fuel, starts } = world(seed);
      expect(fuel, `seed ${seed}`).toContain(TREE_TANK);
      const fits = standing(terrain, WIDEST);
      for (const cell of fuel) {
        expect(fits(xOf(cell), zOf(cell)), `seed ${seed}: ${xOf(cell)}, ${zOf(cell)}`).toBe(true);
        for (const { x, z } of [starts!.first, starts!.second]) {
          expect(pathExists(terrain, cellAt(x, z), cell, WIDEST), `seed ${seed}: ${xOf(cell)}, ${zOf(cell)}`).toBe(true);
        }
      }
    }
  }, 60_000);

  /** The cells of a way of the widest vehicle, from the one after `from` to `to`. */
  function wayOf(terrain: GeneratedMap['terrain'], from: number, to: number): number[] {
    const fits = standing(terrain, WIDEST);
    const before = new Map([[from, from]]);
    for (const queue = [from]; queue.length > 0 && !before.has(to);) {
      const cell = queue.shift()!;
      for (const next of [cell + 1, cell - 1, cell + MAP_W, cell - MAP_W]) {
        if (before.has(next) || Math.abs(xOf(next) - xOf(cell)) > 1 || next < 0 || next >= terrain.height.length) continue;
        if (terrain.height[next] > terrain.height[cell] + 1 || !fits(xOf(next), zOf(next))) continue;
        before.set(next, cell);
        queue.push(next);
      }
    }
    const way: number[] = [];
    for (let cell = to; cell !== from; cell = before.get(cell)!) {
      if (!before.has(cell)) throw new Error('no way');
      way.unshift(cell);
    }
    return way;
  }

  it.each([1, 2, 3])('is taken by the widest vehicle that drives there from its start, seed %i', (seed) => {
    const { id } = Object.values(VEHICLES).find((v) => v.radius === WIDEST)!;
    const duel = createDuel({ seed, map: 'tokyo', playerVehicle: id, computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'lance' } });
    const side = duel.state.turn;
    const v = duel.state[side];
    v.brokenDown = false;
    const way = wayOf(duel.state.terrain, cellAt(v.x, v.z), TREE_TANK);
    const taken: number[] = [];
    for (let i = 0; !taken.includes(TREE_TANK); i++) {
      if (i > 3000) throw new Error(`never got there: at ${v.x}, ${v.z}`);
      while (way.length > 1 && Math.hypot(xOf(way[0]) + 0.5 - v.x, zOf(way[0]) + 0.5 - v.z) < 0.15) way.shift();
      const towards = { x: xOf(way[0]) + 0.5 - v.x, z: zOf(way[0]) + 0.5 - v.z };
      const length = Math.hypot(towards.x, towards.z) || 1;
      const drive = { x: towards.x / length, z: towards.z / length };
      v.energy = START_ENERGY - FUEL_ENERGY; // the way is longer than one turn lasts
      const events = duel.step(1 / 60, { player: drive, computer: drive });
      taken.push(...ofType(events, 'fuelTaken').map(({ cell }) => cell));
    }
    expect(duel.state.fuel).not.toContain(TREE_TANK);
  });

  it('breaks the tank by the great tree as that is felled: its reach is 2 cells each way, for 200 seeds', () => {
    const around = [-3, -2, -1, 0, 1, 2, 3].flatMap((dz) => [-3, -2, -1, 0, 1, 2, 3].map((dx) => cellOf(36 + dx, 3 + dz)));
    const reached = around.filter((c) => Math.abs(xOf(c) - 36) <= 2 && Math.abs(zOf(c) - 3) <= 2);
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      expect(fuelUnderTree(map, around), `seed ${seed}`).toEqual([]);
      map.terrain.height[BIG] = OPEN_GROUND;
      expect(fuelUnderTree(map, map.fuel), `seed ${seed}`).toEqual([TREE_TANK]);
      expect(fuelUnderTree(map, around), `seed ${seed}`).toEqual(reached);
    }
  }, 60_000);

  it('breaks it in a match too, with a shot that strikes the top of the tree and reaches no tank', () => {
    const duel = createDuel({ seed: 1, map: 'tokyo', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'lance' } });
    const events = throwOnto(duel, 'player', [{ x: 36.5, y: duel.state.terrain.height[BIG] + 0.01, z: 3.5 }]);
    expect(isTree({ terrain: duel.state.terrain, ground: world(1).ground }, BIG)).toBe(false);
    expect(ofType(events, 'fuelBroken').map(({ cell }) => cell)).toEqual([TREE_TANK]);
  });

  it('has a way from start to start', () => {
    for (const seed of SEEDS) expect(startsConnected(world(seed)), `seed ${seed}`).toBe(true);
  });

  it('is the same for the same seed, and others differ only in what is drawn by chance', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    const [a, b] = [world(1), world(2)];
    expect(a.terrain.height).not.toEqual(b.terrain.height);
    expect([b.starts, b.tracks, b.fuel, b.bigTree]).toEqual([a.starts, a.tracks, a.fuel, a.bigTree]);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'tokyo', seed: 1 }).state.map).toBe('tokyo');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'tokyo', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 120_000);
});
