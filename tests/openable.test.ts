// Cover that may stand across the way between the starts, which then has to be shot open: what the check of a map lets it do, and what not.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D } from '../src/contract';
import { Builder } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, type GeneratedMap, generatorOf, MAP_IDS, startsConnected, type Starts } from '../src/sim/terrain';
import { HILL_STARTS, hills, RANGE, range, ship, sign } from './range';

afterEach(() => void vi.restoreAllMocks());

const made = (more: (b: Builder) => void, starts?: Starts, floor = Block.Wood): GeneratedMap => {
  range([], starts, [], [], floor, more);
  return generateMap(RANGE, mulberry32(1));
};
type Areas = readonly (readonly [x0: number, x1: number, z0: number, z1: number])[];
/** One structure on all of these areas, higher than a vehicle gets from the ramps. */
const wall = (b: Builder, areas: Areas, openable: boolean): void => {
  const footprint = b.newFootprint();
  for (const [x0, x1, z0, z1] of areas) b.fill(x0, x1, z0, z1, 10, Block.Brick, { footprint, ...(openable && { openable }) });
};
/** All around the foot of the ramp of the first hill of hills(). */
const FOOT: Areas = [[4, 4, 30, 37], [21, 21, 30, 37], [4, 21, 38, 38]];
/** From edge to edge between the usual starts. */
const ACROSS: Areas = [[40, 40, 0, MAP_D - 1]];

describe('cover that is openable', () => {
  it('may cut the starts off from each other where the map says so, and else has the map refused', () => {
    expect(() => made((b) => (hills()(b), wall(b, FOOT, false)), HILL_STARTS)).toThrow('cut the starts off from each other');
    const map = made((b) => (hills()(b), wall(b, FOOT, true)), HILL_STARTS);
    expect(startsConnected(map)).toBe(false);
    expect(map.buildings.filter(({ leads }) => leads).map(({ leads }) => [leads!.ground.length, leads!.to.length])).toEqual([[1, 1], [1, 1]]);
  });

  it('does not count for another wall that is not', () => {
    expect(() => made((b) => (hills()(b), wall(b, FOOT, true), wall(b, [[2, 2, 28, 39], [23, 23, 30, 39], [2, 23, 39, 39]], false)), HILL_STARTS))
      .toThrow('cut the starts off from each other');
  });

  it('may shut off the ground under one deck, but not that under two from each other', () => {
    const two = (walls: Areas, openable: boolean) => (b: Builder) => {
      for (const [x0, x1] of [[6, 19], [30, 43]]) b.land(x0, x1, 8, 21, 8, Block.Wood);
      hills()(b);
      b.slab(20, 29, 12, 16, { kind: Block.Road, deck: true });
      wall(b, walls, openable);
    };
    const [north, south]: Areas[] = [[[20, 29, 10, 10], [20, 29, 18, 18]], [[20, 29, 22, 22], [20, 29, 30, 30]]];
    for (const one of [north, south]) {
      expect(() => made(two(one, true), HILL_STARTS)).not.toThrow();
      expect(() => made(two(one, false), HILL_STARTS)).toThrow('shut in who falls');
    }
    expect(() => made(two([...north, ...south], true), HILL_STARTS)).toThrow('shut in who falls');
  });

  it('leaves the ground under a deck to be asked for with it gone', () => {
    // The ramp from the north ends beside the first deck, under its edge; the wall keeps all from there.
    const under = (openable: boolean) => (b: Builder) => {
      hills()(b);
      [4, 5, 6].forEach((height, i) => b.land(20, 24, 21 + i, 21 + i, height, Block.Wood));
      wall(b, FOOT, openable);
    };
    expect(() => made(under(true), HILL_STARTS)).toThrow('in the way of who is on the ground beside it');
  });

  it('may not part the starts on a map with a drop table', () => {
    for (const table of [sign(), ship()]) { // the one is told by all that it lets stand at once, the other one stage by stage
      const across = (openable: boolean) => (b: Builder) => (table(b), wall(b, ACROSS, openable));
      expect(() => made(table)).not.toThrow();
      for (const openable of [true, false]) expect(() => made(across(openable))).toThrow('cut the starts off from each other');
    }
  });

  it('lets other cover be strewn on both sides of it, none of which bars the way for good', () => {
    const { buildings, ...map } = made((b) => wall(b, ACROSS, true), undefined, Block.Grass);
    expect(map.cover.length).toBeGreaterThanOrEqual(6);
    const height = map.terrain.height.map((h, cell) => (cell % 64 === 40 ? map.ground[cell] : h));
    expect([startsConnected(map), startsConnected({ ...map, terrain: { ...map.terrain, height } })]).toEqual([false, true]);
    expect(made((b) => wall(b, ACROSS, false), undefined, Block.Grass).cover).toEqual([]);
  });

  it('is no tree, and is on Highway alone', () => {
    expect(() => new Builder(Block.Grass).fill(3, 3, 3, 3, 8, Block.Leaf, { openable: true })).toThrow('a tree cannot be openable');
    expect(MAP_IDS.filter((map) => generatorOf(map)(mulberry32(1)).openable.size > 0)).toEqual(['highway']);
  });
});
