import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import type { Track } from '../train';
import { Builder, OPEN_GROUND } from './builder';

type Range = readonly [first: number, last: number];

/**
 * The rows of the line between the starts, and the columns of the one that crosses it from north to south: as far as the
 * river, so that nobody gets over any of the bridges without coming onto it.
 */
export const MAIN_LANES: Range = [19, 21];
export const CROSS_LANES: Range = [30, 33];
/** The columns of the river, a cell of sand on the other side of it. */
export const RIVER: Range = [34, 36];
/** The rows of the three decks, each five wide: less and the widest vehicle does not get its middle over. */
export const BRIDGES: Record<'upper' | 'rail' | 'lower', Range> = { upper: [6, 10], rail: [18, 22], lower: [29, 33] };
/** The first column of each embankment, and how high it is over the open ground from there on, one value to a column. */
export const EMBANKMENTS = [21, 40] as const;
export const PROFILE = [1, 2, 2, 2, 2, 1] as const;
/** The first of the two columns of each siding, west and east of the river. */
export const SIDINGS: readonly [west: Range, east: Range] = [[15, 27], [38, 47]];
/** The rows that a wagon may stand on, one to a siding in each: between the roads and the line between the starts. */
export const BERTHS: readonly Range[] = [[0, 5], [11, 17], [23, 28], [34, 39]];
export const WAGON_LENGTH = 6;
export const WAGONS: Range = [8, 12];

const SCHEDULE: Pick<Track, 'rounds' | 'modes'> = { rounds: [3, 5], modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' } };
/** The roads run this far to each side of the middle of the field. */
const ROAD_COLUMNS: Range = [17, 46];
const cellOf = (x: number, z: number) => z * MAP_W + x;

/** How high the embankments are over the open ground in this column. */
export const embankmentAt = (x: number): number => {
  const from = EMBANKMENTS.find((first) => x >= first && x < first + PROFILE.length);
  return from === undefined ? 0 : PROFILE[x - from];
};

/** A flat wagon along a siding, a container on it: one building. */
function wagon(b: Builder, x: number, z: number): void {
  const footprint = b.newFootprint();
  const end = z + WAGON_LENGTH - 1;
  // Its ends are not ground: at the edge of the field they would otherwise be drawn to run on beyond it.
  for (const at of [z, end]) b.fill(x, x + 1, at, at, OPEN_GROUND + 1, Block.Metal, footprint);
  b.fill(x, x + 1, z + 1, end - 1, OPEN_GROUND + 2, Block.Metal, footprint);
}

/** So many of the berths of one bank, half of them on each of its two sidings. */
function goods(b: Builder, rng: Rng, columns: Range, count: number): void {
  const more = randInt(rng, 0, 1);
  columns.forEach((x, n) => {
    const left = [...BERTHS];
    for (let i = Math.floor((count + (n === more ? 1 : 0)) / 2); i > 0; i--) {
      const [[first, last]] = left.splice(randInt(rng, 0, left.length - 1), 1);
      wagon(b, x, randInt(rng, first, last - WAGON_LENGTH + 1));
    }
  });
}

/**
 * Two lines that cross in the middle, a river beside the one that runs from north to south, and three ways over it: the
 * rail bridge of the other line and a road bridge on each side of it, with a level crossing at its western head.
 */
export function railway(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  b.tracks.push(
    { id: 'main', along: 'x', lanes: MAIN_LANES, ...SCHEDULE },
    { id: 'cross', along: 'z', lanes: CROSS_LANES, ...SCHEDULE },
  );
  const [cut0, cut1] = BRIDGES.rail; // the embankments are cut through for the line
  for (let x = 0; x < MAP_W; x++) {
    const rise = embankmentAt(x);
    if (rise === 0) continue;
    b.land(x, x, 0, cut0 - 1, OPEN_GROUND + rise, Block.Stone);
    b.land(x, x, cut1 + 1, MAP_D - 1, OPEN_GROUND + rise, Block.Stone);
  }
  for (const x of SIDINGS.flat()) {
    for (const [z0, z1] of BERTHS) b.land(x, x + 1, z0, z1, OPEN_GROUND, Block.Rail);
  }
  for (const [z0, z1] of [BRIDGES.upper, BRIDGES.lower]) {
    for (let x = ROAD_COLUMNS[0]; x <= ROAD_COLUMNS[1]; x++) {
      b.land(x, x, z0, z1, OPEN_GROUND + embankmentAt(x), Block.Road);
    }
  }
  b.land(RIVER[1] + 1, RIVER[1] + 1, 0, MAP_D - 1, OPEN_GROUND, Block.Sand);
  b.land(...RIVER, 0, MAP_D - 1, OPEN_GROUND - 1, Block.Water);
  b.land(...CROSS_LANES, 0, MAP_D - 1, OPEN_GROUND, Block.Stone);
  b.land(0, RIVER[0] - 1, ...MAIN_LANES, OPEN_GROUND, Block.Stone);
  b.land(RIVER[1] + 1, MAP_W - 1, ...MAIN_LANES, OPEN_GROUND, Block.Stone);
  b.span(...RIVER, ...BRIDGES.rail, { kind: Block.Stone, unbreakable: true });
  for (const rows of [BRIDGES.upper, BRIDGES.lower]) {
    b.span(...RIVER, ...rows, { kind: Block.Road, unbreakable: true });
    b.land(...CROSS_LANES, ...rows, OPEN_GROUND, Block.Wood); // the deck of the level crossing
  }
  // Beside the line, two clear rows between: the player north of it, the computer south.
  b.starts = { first: { x: 9.5, z: MAIN_LANES[0] - 2.5 }, second: { x: 54.5, z: MAIN_LANES[1] + 3.5 } };

  const wagons = randInt(rng, ...WAGONS);
  const westFirst = rng() < 0.5;
  SIDINGS.forEach((columns, side) => goods(b, rng, columns, Math.floor((wagons + (westFirst === (side === 1) ? 1 : 0)) / 2)));
  // The ways from the starts to the decks of the roads: no cover is scattered on them.
  for (const [z0] of [BRIDGES.upper, BRIDGES.lower]) {
    for (let x = ROAD_COLUMNS[0]; x <= ROAD_COLUMNS[1]; x++) b.keepClear.push(cellOf(x, z0 + 2));
  }
  // One tank on each bank, far from the lines, and one on the way to a road bridge.
  b.fuel = [cellOf(9, 9), cellOf(54, 30), rng() < 0.5 ? cellOf(29, 8) : cellOf(38, 31)];
  return b;
}
