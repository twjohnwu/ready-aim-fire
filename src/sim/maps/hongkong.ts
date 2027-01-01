import { Block, MAP_W } from '../../contract';
import type { Rng } from '../rng';
import type { Track } from '../train';
import { Builder, houses, OPEN_GROUND } from './builder';

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The street from west to east, and the rows of the tram track down it, on which both start. */
export const STREET = [16, 23] as const;
export const TRAM_LANES = [19, 20] as const;
/** From this row on it is harbour. */
export const QUAY = 36;
/** The tram: it rings its bell a round ahead, but on hell. */
export const TRAM: Track = {
  id: 'tram', kind: 'tram', along: 'x', lanes: TRAM_LANES, rounds: [3, 4],
  modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' },
};
const STARTS = { first: { x: 4.5, z: 20.5 }, second: { x: 59.5, z: 19.5 } };

/** The open market among the flats, north of the street. */
export const MARKET: Area = [25, 38, 9, 15];
/** The tall flats, north of the street. Those south of the back row stand right at it. */
export const FLATS: readonly Area[] = [[8, 55, 1, 7], [8, 23, 9, 15], [40, 55, 9, 15]];
const FLAT_KINDS = [Block.Concrete, Block.Concrete, Block.Brick];
/** The low shops below the street, with the two legs of the side lane between them. */
export const SHOPS: readonly Area[] = [[8, 15, 24, 34], [21, 42, 24, 28], [21, 42, 34, 34], [48, 55, 24, 34]];
/** The one side lane: down from the street, along behind the middle shops and back up; five cells wide all the way. */
export const LANE: readonly Area[] = [[16, 20, 24, 34], [16, 47, 29, 33], [43, 47, 24, 34]];

/** The rows that a sign hangs across, and how high it hangs: what flies flat passes under it. */
export const SIGN_ROWS = [17, 22] as const;
export const SIGN_BOTTOM = OPEN_GROUND + 5;
export const SIGN_HARM = 300;
/**
 * The signs over the street, by their column, the side of the track on which each lies afterwards (never on the track itself,
 * which the tram needs), and its model. Each is a drop table of its own. The columns and sides are ones that the map check lets
 * through: a sign that lies to the south closes the street where a scaffold hangs across it, so those are in the middle, and two
 * to the north that are 4 columns apart can shut a wide hull in under the market.
 */
export const SIGNS: readonly { x: number; lies: readonly [number, number]; model: 'neonSignRed' | 'neonSignTeal' | 'neonSignGold' }[] = [
  { x: 11, lies: [17, 18], model: 'neonSignRed' },
  { x: 16, lies: [17, 18], model: 'neonSignTeal' },
  { x: 19, lies: [17, 18], model: 'neonSignGold' },
  { x: 23, lies: [21, 22], model: 'neonSignRed' },
  { x: 26, lies: [21, 22], model: 'neonSignTeal' },
  { x: 31, lies: [21, 22], model: 'neonSignGold' },
  { x: 34, lies: [21, 22], model: 'neonSignRed' },
  { x: 37, lies: [21, 22], model: 'neonSignTeal' },
  { x: 40, lies: [17, 18], model: 'neonSignGold' },
  { x: 43, lies: [17, 18], model: 'neonSignRed' },
  { x: 46, lies: [17, 18], model: 'neonSignTeal' },
  { x: 52, lies: [17, 18], model: 'neonSignGold' },
];

/** Bamboo scaffolding against the flats over the street: hung clear of the ground, one point, whatever stood under it. */
export const SCAFFOLDS: readonly Area[] = [[11, 13, 16, 16], [21, 23, 16, 16], [41, 43, 16, 16], [52, 54, 16, 16]];
export const SCAFFOLD_BOTTOM = OPEN_GROUND + 1;
/** The food stalls, in the market and along the south side of the street: cover of one point, on legs. */
export const STALL_TOP = OPEN_GROUND + 2;
export const STALLS: readonly Area[] = [[27, 28, 11, 11], [32, 33, 13, 13], [36, 37, 11, 11], [26, 27, 23, 23], [31, 32, 23, 23], [36, 37, 23, 23]];
/** Where the three fuel tanks lie: near each start, and in the side lane. */
export const TANKS = [[13, 21], [50, 18], [31, 31]] as const;
/** The umbrellas of the hawkers. */
const UMBRELLAS = [[26, 14], [30, 10], [35, 14], [19, 27], [45, 27], [21, 35], [42, 35]] as const;

const cellOf = (x: number, z: number) => z * MAP_W + x;

/**
 * One narrow street with the tram track down it, tall flats and a market above it, shops, stalls and a side lane below, and
 * the harbour along the bottom. Signs hang across the street, and the tram runs under them; a shot drops each, and it lies in the way
 * beside the track.
 */
export function hongkong(rng: Rng): Builder {
  const b = new Builder(Block.Stone);
  b.land(0, MAP_W - 1, ...STREET, OPEN_GROUND, Block.Road);
  b.land(0, MAP_W - 1, ...TRAM_LANES, OPEN_GROUND, Block.Rail);
  for (const area of LANE) b.land(...area, OPEN_GROUND, Block.Concrete);
  b.land(0, MAP_W - 1, QUAY, 39, OPEN_GROUND - 1, Block.Water);
  b.tracks.push(TRAM);
  b.starts = STARTS;

  for (const area of FLATS) houses(b, rng, area, { kinds: FLAT_KINDS, wide: [3, 5], high: [8, 12] });
  for (const area of SHOPS) houses(b, rng, area, { kinds: [Block.Brick, Block.Concrete], wide: [3, 5], high: [3, 5] });

  for (const { x, lies, model } of SIGNS) {
    const sign = b.slab(x, x, ...SIGN_ROWS, { kind: Block.Metal, bottom: SIGN_BOTTOM, top: SIGN_BOTTOM + 2, model });
    const fallen = b.dormant(x, x, ...lies, { kind: Block.Metal, height: OPEN_GROUND + 2 });
    b.drop([{ any: true, falls: [sign], harm: SIGN_HARM, stands: [fallen] }]);
  }
  for (const area of SCAFFOLDS) b.slab(...area, { kind: Block.Wood, bottom: SCAFFOLD_BOTTOM, top: OPEN_GROUND + 6, points: 1 });
  for (const area of STALLS) b.slab(...area, { kind: Block.Wood, bottom: OPEN_GROUND + 1, top: STALL_TOP, points: 1 });

  // No cover is scattered on the track, nor along the middle of the side lane.
  for (let x = 0; x < MAP_W; x++) for (const z of TRAM_LANES) b.keepClear.push(cellOf(x, z));
  for (let z = 22; z <= 31; z++) b.keepClear.push(cellOf(18, z), cellOf(45, z));
  for (let x = 18; x <= 45; x++) b.keepClear.push(cellOf(x, 31));
  b.fuel = TANKS.map(([x, z]) => cellOf(x, z));
  for (const [x, z] of UMBRELLAS) b.scenery.push({ kind: 'umbrella', cell: cellOf(x, z) });
  return b;
}
