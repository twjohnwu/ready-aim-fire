import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND } from './builder';

/** The rows of the bridge, both ends included: 11 wide, so that no start is within 5 blocks of the river. */
export const DECK = [15, 25] as const;
/** The roadway along its middle; the rows beside it are pavement. */
export const ROADWAY = [17, 23] as const;
/** The columns of the two solid ends at the banks. They are ground: nothing breaks them. */
export const ENDS = [[0, 11], [52, MAP_W - 1]] as const;
/** The columns of the breakable spans, each of SPAN points. */
export const SPANS = [[12, 16], [17, 21], [42, 46], [47, 51]] as const;
/** And of the part in the middle that opens: 20 of 64. */
export const DRAWBRIDGE = [22, 41] as const;
export const BOAT_LANE = [30, 33] as const;
export const SPAN = 6;
const STARTS = { first: { x: 6.5, z: 20.5 }, second: { x: 57.5, z: 20.5 } };

export const BUS = { long: 4, wide: 2 };
/** The first row of a bus at each side of the bridge; the roadway keeps at least 3 rows free between two. */
const BUS_ROWS: readonly [number, number][] = [[15, 17], [22, 24]];
/** And the first column, on each span in turn: none ends beside the drawbridge, whose road has to lead on. */
const BUS_COLUMNS: readonly [number, number][] = [[12, 13], [17, 17], [43, 43], [47, 48]];

/** One bridge over the Thames from bank to bank, its middle part opening for boats. */
export function london(rng: Rng): Builder {
  const b = new Builder(Block.Stone);
  b.deepWater(0, MAP_W - 1, 0, MAP_D - 1);
  for (const [x0, x1] of ENDS) b.land(x0, x1, ...DECK, OPEN_GROUND, Block.Stone);
  for (const [x0, x1] of SPANS) b.span(x0, x1, ...DECK, { kind: Block.Stone, points: SPAN });
  b.drawbridge(...DRAWBRIDGE, ...DECK, {
    along: 'x', kind: Block.Stone, points: SPAN, rounds: [4, 6],
    modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' },
    boat: { lane: BOAT_LANE, from: 1, to: MAP_D - 1, points: 1 },
  });
  b.land(0, MAP_W - 1, ...ROADWAY, OPEN_GROUND, Block.Road);
  b.starts = STARTS;
  // One before the drawbridge from each side and one on it, which the river takes if nobody does first.
  b.fuel = [14, 31, 49].map((x) => 20 * MAP_W + x);

  // Buses: 5 to 7, each wholly on one span, at most one to each side of a span.
  const places = BUS_COLUMNS.flatMap((columns) => BUS_ROWS.map((rows) => ({ columns, rows })));
  for (let spare = places.length - randInt(rng, 5, 7); spare > 0; spare--) places.splice(randInt(rng, 0, places.length - 1), 1);
  for (const { columns, rows } of places) {
    const x = randInt(rng, ...columns);
    const z = randInt(rng, ...rows);
    b.fill(x, x + BUS.long - 1, z, z + BUS.wide - 1, OPEN_GROUND + 2, Block.Brick);
  }
  return b;
}
