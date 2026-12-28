// The Beach: sands in the west, a forest on a hill in the east, and the guns of each side outside the field.
import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Difficulty, SceneryKind } from '../src/contract';
import { offMap, outBy } from '../src/render/beyond';
import { CLEAR, type Land } from '../src/render/outskirts';
import { THEMES } from '../src/render/themes';
import { GUNS, SHIPS } from '../src/render/themes/beach';
import { VEHICLES } from '../src/sim';
import { type Mode, runningIn } from '../src/sim/barrage';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, isTree, pathExists, standing, startsOf, surfaceOf } from '../src/sim/terrain';
import type { GeneratedMap } from '../src/sim/terrain';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
const worldOf = (seed: number) => generateMap('beach', mulberry32(seed));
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

describe.each(SEEDS)('the beach of seed %i', (seed) => {
  const world = worldOf(seed);
  const { terrain, ground } = world;
  const covered = new Set(world.cover.flatMap(({ cells }) => cells));

  it('has open sands on the left and a hill on the right, with no sea or wall on the field', () => {
    for (const cell of CELLS) {
      expect(terrain.kind[cell]).not.toBe(Block.Water);
      if (covered.has(cell)) continue;
      const [x, z] = [xOf(cell), zOf(cell)];
      if (x < 30) expect([terrain.height[cell], terrain.kind[cell]], `${x}, ${z}`).toEqual([3, Block.Sand]);
      else {
        expect(ground[cell], `${x}, ${z}`).toBeGreaterThanOrEqual(3);
        // Drivable steps: never more than a block from one column or row to the next.
        for (const next of [x < MAP_W - 1 ? cell + 1 : cell, z < MAP_D - 1 ? cell + MAP_W : cell]) {
          expect(Math.abs(ground[next] - ground[cell]), `${x}, ${z}`).toBeLessThanOrEqual(1);
        }
        if (x >= 41) expect(ground[cell]).toBe(7);
      }
    }
    expect(world.buildings.map(({ cells }) => cells)).toEqual(world.cover.map(({ cells }) => cells));
  });

  it('starts the first seat on the sands and the second up on the hill', () => {
    expect(world.starts).toEqual({ first: { x: 10, z: 20 }, second: { x: 54, z: 20, height: 7 } });
    expect(surfaceOf(world, START.second) - surfaceOf(world, START.first)).toBeGreaterThanOrEqual(3);
    expect(startsOf(world, 'computer')).toEqual({ player: world.starts!.second, computer: world.starts!.first });
  });

  it('has a way for the widest vehicle in both directions, and no tree or cover by a start', () => {
    expect(pathExists(terrain, START.first, START.second, WIDEST)).toBe(true);
    expect(pathExists(terrain, START.second, START.first, WIDEST)).toBe(true);
    for (const cell of [...trees(world), ...covered]) expect(fromStarts(cell)).toBeGreaterThan(5);
  });

  it('closes the direct way with trees of the forest', () => {
    const all = trees(world);
    expect(all.length).toBeGreaterThanOrEqual(40);
    for (const cell of all) expect(xOf(cell)).toBeGreaterThanOrEqual(30);
    // A band along the straight line between the starts, with and without the trees in it.
    const band = (felled: boolean) => terrain.height.map((h, cell) => {
      if (zOf(cell) < 12 || zOf(cell) > 28) return 255;
      return felled || covered.has(cell) ? ground[cell] : h;
    });
    expect(pathExists({ ...terrain, height: band(true) }, START.first, START.second, WIDEST)).toBe(true);
    expect(pathExists({ ...terrain, height: band(false) }, START.first, START.second, WIDEST)).toBe(false);
  });

  it('fires as designed in every mode, each gun at the other side', () => {
    const [ships, coast, hell] = world.barrages!;
    expect(world.barrages).toHaveLength(3);
    expect(ships).toEqual({
      id: 'ships', area: { rect: [30, 63, 0, 39] }, shells: 3, rounds: [3, 3],
      modes: { easy: 'marked', hard: 'marked', pvp: 'marked' },
    });
    expect(coast).toEqual({
      id: 'coast', area: { rect: [0, 29, 0, 39] }, shells: 3, rounds: [3, 3], modes: { hard: 'marked', pvp: 'marked' },
    });
    expect(hell).toEqual({
      id: 'coast-hell', area: { rect: [0, 29, 0, 39] }, shells: 5, rounds: [3, 3], modes: { hell: 'hidden' },
    });
    const running = (mode: Mode) => runningIn(world.barrages, {
      pvp: mode === 'pvp', difficulty: mode === 'pvp' ? 'easy' : mode,
    }).map(({ id, hidden }) => [id, hidden]);
    expect(running('easy')).toEqual([['ships', false]]);
    expect(running('hard')).toEqual([['ships', false], ['coast', false]]);
    expect(running('hell')).toEqual([['coast-hell', true]]);
    expect(running('pvp')).toEqual([['ships', false], ['coast', false]]);
  });

  it('has a fuel tank on the sands, one at the foot of the hill and one in the forest, all to be driven to', () => {
    const [sands, foot, forest] = [...world.fuel].sort((a, b) => xOf(a) - xOf(b));
    expect(world.fuel).toHaveLength(3);
    expect(xOf(sands)).toBe(16);
    expect(cellOf(29, 20)).toBe(foot);
    expect(xOf(forest)).toBe(50);
    const fits = standing(terrain, WIDEST);
    for (const cell of world.fuel) {
      expect(terrain.height[cell]).toBe(ground[cell]);
      // A tank is taken by the middle of the hull coming over its cell: the widest vehicle stands there, and gets there.
      const say = `${xOf(cell)}, ${zOf(cell)}`;
      expect(fits(xOf(cell), zOf(cell)), say).toBe(true);
      for (const start of [START.first, START.second]) expect(pathExists(terrain, start, cell, WIDEST), say).toBe(true);
    }
  });

  it('strews umbrellas over the sands and bushes over the forest', () => {
    const [umbrellas, bushes] = [kindsOf(world, 'umbrella'), kindsOf(world, 'bush')];
    expect(umbrellas.length).toBeGreaterThanOrEqual(14);
    expect(umbrellas.length).toBeLessThanOrEqual(20);
    expect(bushes.length).toBeGreaterThanOrEqual(30);
    expect(bushes.length).toBeLessThanOrEqual(40);
    for (const { cell } of umbrellas) expect(xOf(cell)).toBeLessThan(30);
    for (const { cell } of bushes) expect(xOf(cell)).toBeGreaterThanOrEqual(30);
    for (const { cell } of world.scenery!) {
      expect(fromStarts(cell)).toBeGreaterThan(2);
      expect(terrain.height[cell]).toBe(ground[cell]);
      expect(world.fuel).not.toContain(cell);
    }
    expect([world.landmarks, world.bigTree, world.tracks]).toEqual([undefined, undefined, undefined]);
  });

  it('is the same for the same seed', () => {
    expect(worldOf(seed)).toEqual(world);
  });
});

it('differs between seeds in its trees and what is strewn, with the same ground under them', () => {
  const [a, b] = [worldOf(1), worldOf(2)];
  expect(b.ground).toEqual(a.ground);
  expect(trees(b)).not.toEqual(trees(a));
  expect(b.scenery).not.toEqual(a.scenery);
  expect(new Set(SEEDS.map((seed) => worldOf(seed).fuel.join())).size).toBe(2); // the way winds one way or the other
});

describe('the picture around it', () => {
  const land: Land = { fine: true, seed: 0, snow: false, chance: () => 0.5 };
  const world = worldOf(1);
  const heightAt = (x: number, z: number) => (offMap(x, z)
    ? THEMES.beach.land(x, z, outBy(x, z), { kind: Block.Sand, h: 3 }, land)
    : { kind: Block.Sand, h: world.ground[cellOf(Math.floor(x), Math.floor(z))] });

  it('has the sea in the west with the battleships on it', () => {
    for (const { x, z } of SHIPS) {
      // The hull is 16 long; its bow points at the field.
      for (let at = x - 8; at <= x + 8; at++) expect(heightAt(at, z).kind).toBe(Block.Water);
      expect(outBy(x + 8, z)).toBeGreaterThan(CLEAR);
    }
  });

  it('has the coastal guns on higher ground behind the eastern edge, in sight of the sands', () => {
    for (const { x, z } of GUNS) {
      expect(outBy(x - 1.5, z)).toBeGreaterThan(CLEAR);
      const at = heightAt(x, z).h;
      expect(at).toBeGreaterThan(Math.max(...world.ground));
      // From the height of a gun on the sands to the barrel, nothing of the ground is in the way.
      const [from, eye, barrel] = [10, 5, at + 1];
      for (let px = from; px < x - 1.5; px += 0.25) {
        expect(heightAt(px, z).h).toBeLessThan(eye + ((barrel - eye) * (px - from)) / (x - from));
      }
    }
  });
});

describe.each(['easy', 'hard', 'hell'] as Difficulty[])('matches on the beach against %s', (difficulty) => {
  it.each([1, 2, 3])('seed %i ends with a winner within 200 turns', (seed) => {
    const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'beach', seed, difficulty });
    expect([sim.state.phase, sim.state.winner !== null]).toEqual(['over', true]);
    expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
  }, 120_000);
});
