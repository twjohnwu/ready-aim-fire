import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, houses, OPEN_GROUND } from './builder';

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** The lawn, from one start to the other and beyond. */
export const LAWN: Area = [4, 59, 8, 31];
/** All of the arch: its two piers and the way between them, which leads from start to start. */
export const ARC: Area = [29, 34, 14, 25];
export const PIERS: readonly Area[] = [[29, 34, 14, 16], [29, 34, 23, 25]];
export const PASSAGE: Area = [29, 34, 17, 22];
/** The heights over open ground: the sides of the vault, its middle, and the top of the whole. */
export const HAUNCH = 4;
export const VAULT = 5;
export const ATTIC = 9;
/** The corners of the piers, one of which is bitten out. */
export const BITES: readonly Area[] = [[29, 30, 14, 15], [33, 34, 14, 15], [29, 30, 24, 25], [33, 34, 24, 25]];
/** Its points: so many bring on the bite, and so many more the fall. */
export const ARC_POINTS = { bite: 4, fall: 2 };
/** The blocks of houses at the four corners, and their storeys. */
export const CORNERS: readonly Area[] = [[0, 13, 0, 4], [50, 63, 0, 4], [0, 13, 35, 39], [50, 63, 35, 39]];
export const STOREYS = 6;
/** The rows of trees along both sides of the lawn. */
export const TREE_ROWS = [7, 32] as const;
/** The café parasols, on the terraces before the houses. */
export const PARASOL_COLUMNS = [3, 6, 9, 12, 51, 54, 57, 60] as const;
export const PARASOL_ROWS = [5, 34] as const;
/** The café tables with their chairs, one before each parasol, on the side of the lawn. */
export const TABLE_ROWS = [6, 33] as const;
export const TANKS = [[17, 20], [31, 20], [46, 20]] as const;

/** What the fireworks from beyond the river come down on: the lawn on both sides of the arch. */
export const FIREWORK_CELLS: readonly number[] = Array.from({ length: MAP_W * MAP_D }, (_, cell) => cell).filter((cell) => {
  const isIn = ([x0, x1, z0, z1]: Area) => cell % MAP_W >= x0 && cell % MAP_W <= x1 && cell >= z0 * MAP_W && cell < (z1 + 1) * MAP_W;
  return isIn(LAWN) && !isIn(ARC);
});

const cellOf = (x: number, z: number) => z * MAP_W + x;

/** What is left of a pier once a corner of it is taken out: two boxes. */
function around([x0, x1, z0, z1]: Area, [bx0, bx1, bz0, bz1]: Area): Area[] {
  const west = bx0 === x0;
  const north = bz0 === z0;
  return [[west ? bx1 + 1 : x0, west ? x1 : bx0 - 1, z0, z1], [bx0, bx1, north ? bz1 + 1 : z0, north ? z1 : bz0 - 1]];
}

/**
 * The arch over the middle of the lawn: one building of so many points. Its piers are slabs that begin at the ground, which lies a
 * block low under them, so that no shot gets below; between them hangs the vault, lower at its sides. A corner of a pier breaks
 * out first, and then all of it comes down as a wide heap of rubble; who is under it then is killed.
 */
function arch(b: Builder, rng: Rng): void {
  const bitten = BITES[randInt(rng, 0, BITES.length - 1)];
  for (const pier of PIERS) b.land(...pier, OPEN_GROUND - 1, Block.Stone);
  b.land(...PASSAGE, OPEN_GROUND, Block.Stone);
  const part = (area: Area, bottom: number) => b.slab(...area, { kind: Block.Sand, bottom, top: OPEN_GROUND + ATTIC });
  const corner = part(bitten, OPEN_GROUND);
  const rest = [
    ...PIERS.flatMap((pier) => (pier[2] <= bitten[2] && bitten[3] <= pier[3] ? around(pier, bitten) : [pier])).map((area) => part(area, OPEN_GROUND)),
    ...[PASSAGE[2], PASSAGE[3]].map((z) => part([ARC[0], ARC[1], z, z], OPEN_GROUND + HAUNCH)),
    part([ARC[0], ARC[1], PASSAGE[2] + 1, PASSAGE[3] - 1], OPEN_GROUND + VAULT),
  ];
  const heap = b.dormant(...ARC, { kind: Block.Rubble, height: OPEN_GROUND + 2 });
  b.drop([
    { points: ARC_POINTS.bite, falls: [corner], harm: 0 },
    { points: ARC_POINTS.fall, falls: rest, harm: 'kill', stands: [heap] },
  ]);
}

/** A long lawn with a triumphal arch in the middle of it, rows of trees along its sides and cafés and houses in the corners. */
export function paris(rng: Rng): Builder {
  const b = new Builder(Block.Concrete);
  b.land(...LAWN, OPEN_GROUND, Block.Grass);
  for (const z of [1, MAP_D - 3]) b.land(16, 47, z, z + 1, OPEN_GROUND, Block.Road);
  arch(b, rng);
  // No random cover on the line from start to start, which leads through the arch.
  for (let z = PASSAGE[2]; z <= PASSAGE[3]; z++) for (let x = LAWN[0]; x <= LAWN[1]; x++) b.keepClear.push(cellOf(x, z));
  for (const area of CORNERS) houses(b, rng, area, { kinds: [Block.Concrete], wide: [4, 5], high: [STOREYS, STOREYS] });
  for (const z of TREE_ROWS) {
    for (let x = 6; x <= 58; x += 4) b.fill(x, x, z, z, OPEN_GROUND + randInt(rng, 4, 5), Block.Leaf);
  }
  for (const z of PARASOL_ROWS) {
    for (const x of PARASOL_COLUMNS) b.scenery.push({ kind: 'parasol', cell: cellOf(x, z) });
  }
  for (const z of TABLE_ROWS) {
    for (const x of PARASOL_COLUMNS) b.scenery.push({ kind: 'cafeTable', cell: cellOf(x, z) });
  }
  b.fuel = TANKS.map(([x, z]) => cellOf(x, z));
  b.barrages.push({
    id: 'fireworks', area: { cells: FIREWORK_CELLS }, shells: 3, rounds: [2, 4],
    modes: { easy: 'marked', hard: 'marked', pvp: 'marked', hell: 'hidden' }, fires: true,
  });
  return b;
}
