// A firing range in place of the farm: a map that declares barrages, tracks, and starts and fuel tanks of its own if asked to.
import { vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { MapId, MatchConfig, SimEvent, Terrain } from '../src/contract';
import { createDuel, type Duel } from '../src/sim';
import type { Barrage } from '../src/sim/barrage';
import { MAPS } from '../src/sim/maps';
import { Builder, type DrawbridgeStyle, type SlabStyle, type StageStyle } from '../src/sim/maps/builder';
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

/** Open floor under a slab, ten by five, with a mouth to the west and one to the east; and the middle of it. */
export const ROOF = { x0: 18, x1: 27, z0: 24, z1: 28, bottom: 7, top: 8 };
export const UNDER = { x: 23, z: 26.5 };
export const ROOF_CELLS = Array.from({ length: 50 }, (_, i) => cellOf(ROOF.x0 + (i % 10), ROOF.z0 + Math.floor(i / 10)));

/** For the `more` of range(). */
export const roof = (style: Partial<SlabStyle> = {}) => (b: Builder): void => {
  b.slab(ROOF.x0, ROOF.x1, ROOF.z0, ROOF.z1, { kind: Block.Metal, ...style });
};

/**
 * A ship that hangs where that roof is, four blocks high, over two stacks of cargo to come; a place under it that is clear of
 * those, one under each, and the cells onto which its tanks fall: beside it, and under it.
 */
export const SHIP = { ...ROOF, top: 11 };
export const CRATES = [[19, 24], [25, 27]].map(([x, z]) => [cellOf(x, z), cellOf(x + 1, z), cellOf(x, z + 1), cellOf(x + 1, z + 1)]);
export const UNDER_CARGO = [{ x: 20, z: 25 }, { x: 26, z: 28 }] as const;
export const DROPPED = [cellOf(16, 26), cellOf(22, 27)];
export const CARGO_TOP = 6;
export const WRECK_TOP = 7;
/** The two heaps that the ship is in the end, with a gap between them that the widest vehicle fits through. */
export const HEAPS = [[18, 20], [26, 27]].map(([x0, x1]) => ROOF_CELLS.filter((cell) => cell % MAP_W >= x0 && cell % MAP_W <= x1));
export const HEAP_TOP = 5;

/** For the `more` of range(): the three stages of the ship, each with what is told of it here in place of what it has. */
export const ship = (...stages: Partial<StageStyle>[]) => (b: Builder): void => {
  const { x0, x1, z0, z1, bottom, top } = SHIP;
  const hull = b.slab(x0, x1, z0, z1, { kind: Block.Metal, bottom, top, model: 'hangingShip' });
  const cargo = [[19, 24], [25, 27]].map(([x, z]) => b.dormant(x, x + 1, z, z + 1, { kind: Block.Wood, height: CARGO_TOP }));
  const wreck = b.dormant(x0, x1, z0, z1, { kind: Block.Metal, height: WRECK_TOP, wreck: true });
  const heaps = HEAPS.map((cells) => b.dormant(cells[0] % MAP_W, cells.at(-1)! % MAP_W, z0, z1, { kind: Block.Rubble, height: HEAP_TOP }));
  const plan: StageStyle[] = [
    { harm: 1000, stands: cargo, tanks: DROPPED }, { falls: [hull], harm: 'kill', stands: [wreck] }, { clears: [wreck], stands: heaps },
  ];
  b.drop(plan.map((stage, i) => ({ ...stage, ...stages[i] })));
};

/** For the same: a sign that any shot brings down, with a low block where it hangs that then stands there. */
export const sign = (harm: number | 'kill' = 300) => (b: Builder): void => {
  const board = b.slab(20, 24, 26, 26, { kind: Block.Wood, bottom: 8, top: 10 });
  b.drop([{ any: true, falls: [board], harm, stands: [b.dormant(20, 24, 26, 26, { kind: Block.Wood, height: 5 })] }]);
};
/** For the same: what hangs falls into rubble that any shot clears away, and then these fuel tanks come down there, while a second part still hangs. */
export const swordOnTank = (tanks: readonly number[]) => (b: Builder): void => {
  const [one, two] = [[18, 23], [25, 27]].map(([x0, x1]) => b.slab(x0, x1, 24, 28, { kind: Block.Metal, bottom: 7, top: 11 }));
  const wreck = b.dormant(18, 23, 24, 28, { kind: Block.Rubble, height: 5, wreck: true });
  b.drop([{ falls: [one], stands: [wreck] }, { any: true, clears: [wreck], tanks }, { falls: [two] }]);
};
export const SIGN_CELLS = [20, 21, 22, 23, 24].map((x) => cellOf(x, 26));

/**
 * A raised road over the same rows: two decks of five cells, from a hill at the one end to one at the other, each with a ramp down to
 * the open floor. Under both it is open to the north and the south.
 */
export const DECK = { x0: 20, x1: 29, z0: 24, z1: 28, bottom: 7, top: 8 };
export const DECKS = [[20, 24], [25, 29]] as const;
/** In the middle of each of them, on it or on the ground under it, and on the hills. */
export const ON_DECK = [{ x: 22.5, z: 26.5 }, { x: 27.5, z: 26.5 }] as const;
export const ON_HILL = [{ x: 18.5, z: 26.5 }, { x: 31.5, z: 26.5 }] as const;
/** The ground of the columns from the foot of the one ramp to the top of it, and down the other. */
const RAMPS: readonly (readonly [x: number, height: number])[] = [[14, 4], [15, 5], [16, 6], [17, 7], [18, 8], [19, 8], [30, 8], [31, 8], [32, 7], [33, 6], [34, 5], [35, 4]];
export const cellsOfDeck = (i: 0 | 1): number[] => Array.from({ length: 25 }, (_, n) => cellOf(DECKS[i][0] + (n % 5), DECK.z0 + Math.floor(n / 5)));

/** For the `more` of range(): `then` is told the numbers of the two decks. */
export const decks = (style: Partial<SlabStyle> = {}, then: (b: Builder, one: number, two: number) => void = () => {}) => (b: Builder): void => {
  for (const [x, height] of RAMPS) b.land(x, x, DECK.z0, DECK.z1, height, Block.Wood);
  const [one, two] = DECKS.map(([x0, x1]) => b.slab(x0, x1, DECK.z0, DECK.z1, { kind: Block.Road, deck: true, ...style }));
  then(b, one, two);
};
/** A raised road of three pieces over the same rows, of which the one in the middle hangs by the two others; and a place on each. */
export const PIECES = [[20, 22], [23, 26], [27, 29]] as const;
export const ON_PIECE = [{ x: 21.5, z: 26.5 }, { x: 25, z: 26.5 }, { x: 28.5, z: 26.5 }] as const;
export const pieces = (style: Partial<SlabStyle> = {}, then: (b: Builder, all: number[]) => void = () => {}) => (b: Builder): void => {
  for (const [x, height] of RAMPS) b.land(x, x, DECK.z0, DECK.z1, height, Block.Wood);
  then(b, PIECES.map(([x0, x1]) => b.slab(x0, x1, DECK.z0, DECK.z1, { kind: Block.Road, deck: true, ...style })));
};
/** A car and a truck on the second deck, side by side with room to pass neither: the one low, the other one high. */
export const CAR = { cells: [cellOf(26, 24), cellOf(27, 24)], top: 10 };
export const TRUCK = { cells: [cellOf(26, 28), cellOf(27, 28)], top: 12 };
export const traffic = (b: Builder, _one: number, two: number): void => {
  b.on(two, 26, 27, 24, 24, { kind: Block.Metal, height: CAR.top });
  b.on(two, 26, 27, 28, 28, { kind: Block.Metal, height: TRUCK.top });
};

/** The same decks between two hills on which the starts are, each with a ramp down to the open floor in the south: for `starts`, and for `more`. */
export const HILL_STARTS: Starts = { first: { x: 12.5, z: 26.5, height: 8 }, second: { x: 37.5, z: 26.5, height: 8 } };
export const hills = (style: Partial<SlabStyle> = {}, then: (b: Builder, one: number, two: number) => void = () => {}) => (b: Builder): void => {
  for (const [x0, x1] of [[6, 19], [30, 43]]) {
    b.land(x0, x1, 21, 31, 8, Block.Wood);
    for (let step = 1; step <= 4; step++) b.land(x0, x1, 31 + step, 31 + step, 8 - step, Block.Wood);
  }
  const [one, two] = DECKS.map(([x0, x1]) => b.slab(x0, x1, DECK.z0, DECK.z1, { kind: Block.Road, deck: true, ...style }));
  then(b, one, two);
};

/** The same hills with one short deck between them: from nowhere on it is it farther than four cells to where one gets onto it. */
export const SHORT = { x0: 22, x1: 26 };
export const shortDeck = (style: Partial<SlabStyle> = {}) => (b: Builder): void => {
  for (const [x0, x1] of [[6, SHORT.x0 - 1], [SHORT.x1 + 1, 43]]) {
    b.land(x0, x1, 21, 31, 8, Block.Wood);
    for (let step = 1; step <= 4; step++) b.land(x0, x1, 31 + step, 31 + step, 8 - step, Block.Wood);
  }
  b.slab(SHORT.x0, SHORT.x1, DECK.z0, DECK.z1, { kind: Block.Road, deck: true, ...style });
};

/** Water far from all of these, with a span over it that any two shells sink, for `more`; and its middle. */
export const RIVER = { x0: 52, x1: 55, z0: 20, z1: 23 };
export const ON_RIVER = { x: 54, z: 22 };
export const river = (b: Builder): void => {
  b.land(RIVER.x0, RIVER.x1, RIVER.z0, RIVER.z1, 2, Block.Water);
  b.span(RIVER.x0, RIVER.x1, RIVER.z0, RIVER.z1, { kind: Block.Stone, points: 2 });
};

/**
 * One deck between water in the west and open floor in the east, where it ends in the air. Over the water a bridge leads on from it to a ramp:
 * a span, or a drawbridge, for whose boats the water goes on to the south. `isLand`: a ramp in the east as well. For `starts` WATER_STARTS.
 */
export const WATER_STARTS: Starts = { first: { x: 5.5, z: 8.5 }, second: { x: 57.5, z: 20.5 } };
export const overWater = (by: 'span' | 'unbreakable' | 'drawbridge', isLand = false) => (b: Builder): void => {
  const [z0, z1] = [DECK.z0, DECK.z1];
  for (let step = 1; step <= 4; step++) b.land(12 - step, 12 - step, z0, z1, 8 - step, Block.Wood);
  b.land(12, 12, z0, z1, 8, Block.Wood);
  b.land(13, 18, by === 'drawbridge' ? 14 : z0, by === 'drawbridge' ? MAP_D - 1 : z1, 2, Block.Water);
  if (by === 'drawbridge') {
    b.drawbridge(13, 18, z0, z1, { kind: Block.Stone, height: 8, unbreakable: true, along: 'x', rounds: [2, 2], modes: EVERYWHERE, boat: { lane: [15, 16], from: 16, to: MAP_D - 1 } });
  } else b.span(13, 18, z0, z1, { kind: Block.Stone, height: 8, ...(by === 'unbreakable' && { unbreakable: true }) });
  b.land(19, 19, z0, z1, 8, Block.Wood);
  b.slab(20, 24, z0, z1, { kind: Block.Road, deck: true });
  if (isLand) for (let step = 0; step <= 4; step++) b.land(25 + step, 25 + step, z0, z1, 8 - step, Block.Wood);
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

const STILL = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };

/** Plays on until this is so, both sides shooting from where they are over the bottom edge of the map. */
export function playUntil(duel: Duel, done: (duel: Duel) => boolean): SimEvent[] {
  const { state } = duel;
  const events: SimEvent[] = [];
  for (let i = 0; !done(duel) && state.phase !== 'over'; i++) {
    if (i > 60_000) throw new Error('never comes');
    if (state.phase === 'move') {
      const { turn } = state;
      duel.endMove(turn);
      duel.setAim(turn, 0, 1);
      duel.fire(turn);
    }
    events.push(...duel.step(1 / 60, STILL));
  }
  return events;
}

/** A match between two on a map of its own, at the end of the turn before the first run on its track. */
export function beforeRun(map: MapId, more: Partial<MatchConfig> = {}): Duel {
  const duel = createDuel({
    seed: 1, map, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' }, ...more,
  });
  playUntil(duel, ({ state }) => (
    state.trains[0]?.arrives === state.turnNumber + 1 && state.phase === 'flight' && state.projectiles.length === 0
  ));
  return duel;
}

/** What the turn that begins next brings. */
export function nextTurn(duel: Duel): SimEvent[] {
  const { turnNumber } = duel.state;
  return playUntil(duel, ({ state }) => state.turnNumber > turnNumber);
}
