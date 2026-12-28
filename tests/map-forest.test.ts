// The Forest: trees, bushes, rabbits and deer, a clearing at each start and a winding way between them.
import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Difficulty, SceneryKind } from '../src/contract';
import { outBy } from '../src/render/beyond';
import { CLEAR, type Land } from '../src/render/outskirts';
import { THEMES } from '../src/render/themes';
import { OLD_TREE, TOWER } from '../src/render/themes/forest';
import { VEHICLES } from '../src/sim';
import { isGrass } from '../src/sim/burning';
import { isHazard, SCENERY } from '../src/sim/kinds';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, isTree, pathExists, startsOf } from '../src/sim/terrain';
import type { GeneratedMap } from '../src/sim/terrain';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
const worldOf = (seed: number) => generateMap('forest', mulberry32(seed));
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const CELLS = Array.from({ length: MAP_W * MAP_D }, (_, i) => i);
const START = { first: cellOf(10, 20), second: cellOf(54, 20) };
const trees = (world: GeneratedMap) => CELLS.filter((cell) => isTree(world, cell));
const fromStarts = (cell: number) => Math.min(...[START.first, START.second].map(
  (start) => Math.hypot(xOf(cell) + 0.5 - xOf(start), zOf(cell) + 0.5 - zOf(start)),
));
const kindsOf = (world: GeneratedMap, kind: SceneryKind) => (world.scenery ?? []).filter((one) => one.kind === kind);

describe.each(SEEDS)('the forest of seed %i', (seed) => {
  const world = worldOf(seed);
  const { terrain, ground } = world;
  const animals = world.scenery!.filter(({ kind }) => SCENERY[kind].animal);

  it('is flat ground that burns as grass does, with nothing on it but trees', () => {
    for (const cell of CELLS) {
      expect(ground[cell]).toBe(3);
      if (isTree(world, cell)) continue;
      expect([terrain.height[cell], isGrass(terrain, cell)]).toEqual([3, true]);
    }
    expect([world.buildings, world.cover, world.fuel]).toEqual([[], [], []]);
    expect([world.barrages, world.tracks, world.spans, world.deep, world.landmarks, world.bigTree])
      .toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('has 100 to 130 trees of several heights, none by a start', () => {
    const all = trees(world);
    expect(all.length).toBeGreaterThanOrEqual(100);
    expect(all.length).toBeLessThanOrEqual(130);
    expect(new Set(all.map((cell) => terrain.height[cell]))).toEqual(new Set([6, 7, 8]));
    for (const cell of all) expect(fromStarts(cell)).toBeGreaterThan(8);
    expect(world.starts).toEqual({ first: { x: 10, z: 20 }, second: { x: 54, z: 20 } });
    expect(Object.values(startsOf(world, 'player'))).toEqual([world.starts!.first, world.starts!.second]);
  });

  it('has 50 to 70 bushes, 12 to 18 rabbits and 4 to 8 deer, none within 5 blocks of a start', () => {
    for (const [kind, least, most] of [['bush', 50, 70], ['rabbit', 12, 18], ['deer', 4, 8]] as const) {
      expect(kindsOf(world, kind).length, kind).toBeGreaterThanOrEqual(least);
      expect(kindsOf(world, kind).length, kind).toBeLessThanOrEqual(most);
    }
    expect(world.scenery!.length).toBe(['bush', 'rabbit', 'deer'].reduce((n, kind) => n + kindsOf(world, kind as SceneryKind).length, 0));
    for (const { kind, cell } of world.scenery!) {
      expect(isTree(world, cell)).toBe(false);
      expect(fromStarts(cell)).toBeGreaterThan(isHazard(kind) ? 8 : 5);
    }
  });

  it('has a way for the widest vehicle that touches no deer and no rabbit', () => {
    const height = terrain.height.slice();
    for (const { cell } of animals) height[cell] = 255;
    expect(pathExists({ ...terrain, height }, START.first, START.second, WIDEST)).toBe(true);
    expect(pathExists({ ...terrain, height }, START.second, START.first, WIDEST)).toBe(true);
  });

  it('closes the straight way between the starts with trees', () => {
    const band = (felled: boolean) => terrain.height.map((h, cell) => {
      if (zOf(cell) < 16 || zOf(cell) > 24) return 255;
      return felled ? ground[cell] : h;
    });
    expect(pathExists({ ...terrain, height: band(true) }, START.first, START.second, WIDEST)).toBe(true);
    expect(pathExists({ ...terrain, height: band(false) }, START.first, START.second, WIDEST)).toBe(false);
  });

  it('is the same for the same seed', () => {
    expect(worldOf(seed)).toEqual(world);
  });
});

it('differs between seeds in its trees and what stands among them, and winds one way or the other', () => {
  const [a, b] = [worldOf(1), worldOf(2)];
  expect(b.ground).toEqual(a.ground);
  expect(trees(b)).not.toEqual(trees(a));
  expect(b.scenery).not.toEqual(a.scenery);
  // The first wall of trunks leaves its gap in the north or in the south.
  const gaps = SEEDS.map((seed) => isTree(worldOf(seed), cellOf(27, 13)) || isTree(worldOf(seed), cellOf(28, 13)));
  expect(new Set(gaps).size).toBe(2);
});

it('has the watchtower and the old tree on their rises outside the field', () => {
  const land: Land = { fine: true, seed: 0, snow: false, chance: () => 0.5 };
  expect(THEMES.forest.landmarks).toHaveLength(2);
  for (const { x, z } of [TOWER, OLD_TREE]) {
    expect(outBy(x, z)).toBeGreaterThan(CLEAR);
    expect(THEMES.forest.land(x, z, outBy(x, z), { kind: Block.Grass, h: 3 }, land)).toEqual({ kind: Block.Grass, h: 5 });
  }
});

describe.each(['easy', 'hard', 'hell'] as Difficulty[])('matches in the forest against %s', (difficulty) => {
  it.each([1, 2, 3])('seed %i ends with a winner within 200 turns', (seed) => {
    const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'forest', seed, difficulty });
    expect([sim.state.phase, sim.state.winner !== null]).toEqual(['over', true]);
    expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
  }, 120_000);
});
