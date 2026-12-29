import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Difficulty } from '../src/contract';
import { skyOf, THEMES } from '../src/render/themes';
import { runningIn, type Mode } from '../src/sim/barrage';
import { VEHICLES } from '../src/sim/data';
import { MAPS } from '../src/sim/maps';
import { battlefield } from '../src/sim/maps/battlefield';
import { mulberry32 } from '../src/sim/rng';
import {
  cellAt, generateMap, nearStart, pathExists, standing, startsOf, type GeneratedMap,
} from '../src/sim/terrain';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
const MILL_HIGH = 9; // the ground and six blocks of the house
const BELL_HIGH = 12;

const make = (seed: number): GeneratedMap => generateMap('battlefield', mulberry32(seed));
const worlds = SEEDS.map((seed) => [seed, make(seed)] as const);
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const all = Array.from({ length: MAP_W * MAP_D }, (_, i) => i);

/** The groups of cells that `is` holds for, joined side to side. */
function patches(is: (cell: number) => boolean): number[][] {
  const seen = new Set<number>();
  return all.filter(is).flatMap((first) => {
    if (seen.has(first)) return [];
    seen.add(first);
    const cells = [first];
    for (let head = 0; head < cells.length; head++) {
      const [x, z] = [xOf(cells[head]), zOf(cells[head])];
      for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
        const next = nz * MAP_W + nx;
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_D || seen.has(next) || !is(next)) continue;
        seen.add(next);
        cells.push(next);
      }
    }
    return [cells];
  });
}

/** The buildings that the map itself laid out, told from the cover scattered over it by what they are made of. */
function partsOf({ buildings, cover, terrain, ground, landmarks }: GeneratedMap) {
  const own = buildings.slice(0, buildings.length - cover.length);
  const named = [landmarks!.bell, landmarks!.windmill];
  const rest = own.filter(({ cells }) => !named.some((of) => of[0] === cells[0]));
  const wrecks = rest.filter(({ cells }) => terrain.kind[cells[0]] === Block.Metal);
  const ruins = rest.filter(({ cells }) => [Block.Brick, Block.Concrete].includes(terrain.kind[cells[0]]));
  const riseOf = (cells: readonly number[]) => cells.map((cell) => terrain.height[cell] - ground[cell]);
  return { own, wrecks, ruins, riseOf };
}

describe('the parts of the battlefield', () => {
  it('is what the registry lays out', () => {
    expect(MAPS.battlefield.make).toBe(battlefield);
  });

  it('has its holes, mounds, wrecks and ruins', () => {
    for (const [seed, world] of worlds) {
      const { terrain, ground } = world;
      const say = `seed ${seed}`;
      const holes = patches((cell) => terrain.kind[cell] === Block.Water);
      expect(holes.length, say).toBe(4);
      for (const cell of holes.flat()) expect(terrain.height[cell], say).toBe(2);
      const mounds = patches((cell) => ground[cell] > 3);
      expect(mounds.length, say).toBe(4);
      const { wrecks, ruins, riseOf } = partsOf(world);
      expect(wrecks.length, say).toBe(7);
      for (const { cells } of wrecks) {
        expect([[6, 2], [12, 3]], say).toContainEqual([cells.length, riseOf(cells)[0]]);
      }
      expect(ruins.length, say).toBe(3);
      for (const { cells } of ruins) {
        const rises = riseOf(cells);
        expect(Math.min(...rises), say).toBeGreaterThanOrEqual(2);
        expect(Math.max(...rises), say).toBe(5);
      }
    }
  });

  it('has mounds too steep to drive onto from any side', () => {
    for (const [seed, { ground }] of worlds) {
      for (const mound of patches((cell) => ground[cell] > 3)) {
        for (const cell of mound) {
          const [x, z] = [xOf(cell), zOf(cell)];
          for (const next of [cell + 1, cell - 1, cell + MAP_W, cell - MAP_W]) {
            if (ground[next] > 3) continue;
            expect(ground[cell] - ground[next], `seed ${seed} at ${x},${z}`).toBeGreaterThanOrEqual(2);
          }
        }
      }
    }
  });

  it('has the bell tower near the middle, off the row of the starts', () => {
    for (const [seed, { landmarks, terrain }] of worlds) {
      const cells = landmarks!.bell;
      expect(cells.length, `seed ${seed}`).toBe(9);
      for (const cell of cells) {
        expect(terrain.height[cell]).toBe(BELL_HIGH);
        expect(Math.hypot(xOf(cell) + 0.5 - MAP_W / 2, zOf(cell) + 0.5 - MAP_D / 2)).toBeLessThanOrEqual(8);
        expect(Math.abs(zOf(cell) - MAP_D / 2)).toBeGreaterThan(2);
      }
    }
  });

  it('has the windmill house in a corner of the second seat, with room for the sails', () => {
    for (const [seed, world] of worlds) {
      const { landmarks, terrain, ground } = world;
      const cells = landmarks!.windmill;
      const say = `seed ${seed}`;
      expect(cells.length, say).toBe(9);
      for (const cell of cells) {
        expect(terrain.height[cell]).toBe(MILL_HIGH);
        expect(xOf(cell)).toBeGreaterThanOrEqual(MAP_W - 10);
        expect(Math.min(zOf(cell), MAP_D - 1 - zOf(cell))).toBeLessThan(8);
        expect(nearStart(world, xOf(cell) + 0.5, zOf(cell) + 0.5, 5)).toBe(false);
      }
      const [x, z] = [xOf(cells[0]) + 1, zOf(cells[0]) + 1];
      for (let dz = -4; dz <= 4; dz++) {
        for (let dx = -3; dx <= 4; dx++) {
          const cell = (z + dz) * MAP_W + x + dx;
          if (!cells.includes(cell)) expect(terrain.height[cell], `${say} at ${x + dx},${z + dz}`).toBe(ground[cell]);
        }
      }
    }
    // The guest of a match between two has the second seat whoever goes first.
    expect(startsOf(worlds[0][1], 'computer').computer).toEqual({ x: 54, z: 20 });
  });
});

describe('the ways over the battlefield', () => {
  it('leaves the starts alone', () => {
    for (const [seed, world] of worlds) {
      const { terrain, ground } = world;
      expect(world.starts, `seed ${seed}`).toBeUndefined();
      for (const cell of all) {
        if (!nearStart(world, xOf(cell) + 0.5, zOf(cell) + 0.5, 5)) continue;
        expect([terrain.height[cell], ground[cell], terrain.kind[cell] === Block.Water], `seed ${seed} at ${cell}`)
          .toEqual([3, 3, false]);
      }
    }
  });

  it('keeps the scattered cover a cell clear of every mound and water hole, so that none is a step up', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { terrain, ground, cover } = make(seed);
      for (const cell of cover.flatMap(({ cells }) => cells)) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const next = cell + dz * MAP_W + dx;
            expect(ground[next] > 3 || terrain.kind[next] === Block.Water, `seed ${seed} at ${xOf(cell)},${zOf(cell)}`).toBe(false);
          }
        }
      }
    }
  });

  it('has a way for the widest vehicle on many seeds, with all that was laid out', () => {
    for (let seed = 21; seed <= 500; seed++) {
      const world = make(seed);
      expect(pathExists(world.terrain, cellAt(10, 20), cellAt(54, 20), WIDEST), `seed ${seed}`).toBe(true);
      expect(world.buildings.length - world.cover.length, `seed ${seed}`).toBe(7 + 3 + 2);
    }
  }, 60_000);

  it('breaks the straight way and leaves one around, for the widest vehicle', () => {
    for (const [seed, { terrain }] of worlds) {
      const fits = standing(terrain, WIDEST);
      const row = Array.from({ length: 45 }, (_, i) => 10 + i);
      expect(row.every((x) => fits(x, 20)), `seed ${seed}`).toBe(false);
      expect(pathExists(terrain, cellAt(10, 20), cellAt(54, 20), WIDEST), `seed ${seed}`).toBe(true);
    }
  });
});

describe('what the battlefield declares', () => {
  it('has one barrage of five shells at a time over the whole field, unmarked on hell', () => {
    const [, { barrages, tracks }] = worlds[0];
    expect(tracks).toBeUndefined();
    expect(barrages).toEqual([{
      id: 'shelling', area: { rect: [0, 63, 0, 39] }, shells: 5, rounds: [2, 4],
      modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' },
    }]);
    const hidden = (['easy', 'hard', 'hell', 'pvp'] as Mode[]).map((mode) => runningIn(barrages, {
      pvp: mode === 'pvp', difficulty: mode === 'pvp' ? 'hell' : mode,
    })[0].hidden);
    expect(hidden).toEqual([false, false, true, false]);
  });

  it('has the usual three fuel tanks on open ground, and no scenery or big tree', () => {
    for (const [seed, world] of worlds) {
      const { fuel, scenery, bigTree, terrain, ground, landmarks } = world;
      expect(fuel.length, `seed ${seed}`).toBe(3);
      for (const cell of fuel) {
        expect(terrain.height[cell]).toBeLessThanOrEqual(ground[cell]);
        expect(terrain.kind[cell]).not.toBe(Block.Water);
      }
      expect(scenery).toBeUndefined();
      expect(bigTree).toBeUndefined();
      expect(Object.keys(landmarks!).sort()).toEqual(['bell', 'windmill']);
    }
  });

  it('is the same for the same seed, and another for another', () => {
    for (const [seed, world] of worlds) expect(make(seed), `seed ${seed}`).toEqual(world);
    expect(new Set(worlds.map(([, { terrain }]) => terrain.height.join(''))).size).toBe(SEEDS.length);
    for (const [, { terrain, landmarks }] of worlds) {
      // North and south may change places; the windmill goes with them.
      expect([4, 34]).toContain(zOf(landmarks!.windmill[0]));
      expect(terrain.height.length).toBe(MAP_W * MAP_D);
    }
  });

  it('is under a grey sky', () => {
    expect(skyOf(THEMES.battlefield)).toBe('overcast');
  });
});

describe.each(['easy', 'hard', 'hell'] as Difficulty[])('a match on the battlefield on %s', (difficulty) => {
  it.each([1, 2, 3])('seed %i ends with a winner within 200 turns', (seed) => {
    const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'battlefield', seed, difficulty });
    expect([sim.state.phase, sim.state.winner !== null]).toEqual(['over', true]);
    expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
  }, 60_000);
});
