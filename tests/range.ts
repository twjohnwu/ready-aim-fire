// A firing range in place of the farm: a map that declares barrages, tracks, and starts and fuel tanks of its own if asked to.
import { vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Terrain } from '../src/contract';
import type { Barrage } from '../src/sim/barrage';
import { MAPS } from '../src/sim/maps';
import { Builder, type DrawbridgeStyle } from '../src/sim/maps/builder';
import type { Starts } from '../src/sim/terrain';
import type { Track } from '../src/sim/train';

const EVERYWHERE = { easy: 'marked', hard: 'marked', hell: 'marked', pvp: 'marked' } as const;

export const RANGE = 'farm';
export const cellOf = (x: number, z: number): number => z * MAP_W + x;
/** Eight by four cells, between the starts: a bite in the middle of it can only be of the radius that it is of. */
export const HOUSE = { x0: 30, z0: 18 };
export const TREE = cellOf(24, 10);
export const POND = cellOf(40, 30);

/** Water across the field, six wide, and the rows of the two spans over it: the second one is unbreakable. */
export const STRIP = { x0: 43, x1: 48 };
export const SPAN_ROWS = [8, 12] as const;
export const FIRM_ROWS = [24, 28] as const;
/** In the middle of the first span and of the second one. */
export const ON_SPAN = { x: 46.5, z: 10.5 };
export const ON_FIRM = { x: 46.5, z: 26.5 };

/** For the `more` of range(). */
export const strip = ({ deep = true, points = 3, firm = 3 }: { deep?: boolean; points?: number; firm?: number } = {}) => (b: Builder): void => {
  const { x0, x1 } = STRIP;
  if (deep) b.deepWater(x0, x1, 0, MAP_D - 1);
  else b.land(x0, x1, 0, MAP_D - 1, 2, Block.Water);
  b.span(x0, x1, ...SPAN_ROWS, { kind: Block.Stone, points });
  b.span(x0, x1, ...FIRM_ROWS, { kind: Block.Stone, points: firm, unbreakable: true });
};

/** The middle part of a drawbridge over the same strip, its columns and rows, and a place on each of its halves. */
export const MIDDLE = { x0: 43, x1: 48, z0: 14, z1: 18 };
export const ON_LOW = { x: 44.5, z: 16.5 };
export const ON_HIGH = { x: 47.5, z: 16.5 };
/** Where its boats are in the four turns of an opening, by the first and the last row of each place. */
export const BOAT_ROWS = [[2, 7], [11, 16], [20, 25], [29, 34]] as const;

/** For the `more` of range(): one that opens every 4 rounds. */
export const drawbridge = ({ deep = true, points = 3, ...more }: Partial<DrawbridgeStyle> & { deep?: boolean } = {}) => (b: Builder): void => {
  const { x0, x1 } = STRIP;
  if (deep) b.deepWater(x0, x1, 0, MAP_D - 1);
  else b.land(x0, x1, 0, MAP_D - 1, 2, Block.Water);
  b.drawbridge(MIDDLE.x0, MIDDLE.x1, MIDDLE.z0, MIDDLE.z1, {
    kind: Block.Stone, points, along: 'x', rounds: [4, 4], modes: EVERYWHERE, boat: { lane: [45, 46], from: 2, to: 36 }, ...more,
  });
};

/** The same with halves of two cells, and a road one block higher than their deck that leads up to it. */
export const shortDrawbridge = (b: Builder): void => {
  b.deepWater(44, 47, 0, MAP_D - 1);
  for (const [x0, x1] of [[41, 43], [48, 50]]) b.land(x0, x1, 12, 20, 4, Block.Wood);
  b.drawbridge(44, 47, MIDDLE.z0, MIDDLE.z1, {
    kind: Block.Stone, along: 'x', rounds: [4, 4], modes: EVERYWHERE, boat: { lane: [45, 46], from: 2, to: 36 },
  });
};

/** Until the mocks are restored. The floor is of wood, on which no cover is scattered and nothing burns. `more` declares the rest. */
export function range(
  barrages: readonly Barrage[], starts?: Starts, fuel: readonly number[] = [], tracks: readonly Track[] = [], floor = Block.Wood,
  more: (b: Builder) => void = () => {},
): void {
  vi.spyOn(MAPS[RANGE], 'make').mockImplementation(() => {
    const b = new Builder(floor);
    b.fill(HOUSE.x0, HOUSE.x0 + 7, HOUSE.z0, HOUSE.z0 + 3, 8, Block.Brick);
    b.fill(24, 24, 10, 10, 8, Block.Leaf);
    b.land(39, 41, 29, 31, 2, Block.Water);
    b.starts = starts;
    b.fuel = fuel;
    b.barrages.push(...barrages);
    b.tracks.push(...tracks);
    more(b);
    return b;
  });
}

/** Walls all around (46.5, 30.5), so near that an Abrams there has room for less than two blocks southwards, and for less elsewhere. */
export function wallIn({ height }: Terrain): void {
  height.fill(8);
  for (let z = 28; z <= 33; z++) for (let x = 44; x <= 48; x++) height[cellOf(x, z)] = 3;
}

/** One that fires in every match, every round, at these cells. */
export const guns = (cells: readonly number[], more: Partial<Barrage> = {}): Barrage => ({
  id: 'guns', area: { cells }, shells: cells.length, rounds: [1, 1], modes: EVERYWHERE, ...more,
});

/** One on which a train runs in every match, every round once it may: three cells wide, over open floor from edge to edge. */
export const line = (more: Partial<Track> = {}): Track => ({
  id: 'line', along: 'x', lanes: [33, 35], rounds: [1, 1], modes: EVERYWHERE, ...more,
});
