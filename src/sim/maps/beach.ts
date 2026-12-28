import { Block, MAP_D, MAP_W } from '../../contract';
import type { Barrage } from '../barrage';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import * as trig from '../trig';
import { Builder, OPEN_GROUND } from './builder';

/** The first column of the forest; west of it are the sands. */
export const FOREST_X = 30;
/** The level of the hilltop. */
export const HILL_TOP = OPEN_GROUND + 4;
/** Columns to each step of the hill. */
const TREAD = 3;

/** The two walls of trunks that close the straight way: column, and the rows as counted from the side of the first gap. */
const WALLS = [{ x: 36, from: 10, to: MAP_D - 1 }, { x: 45, from: 0, to: 29 }];
/**
 * Further trees. Where the way winds, far enough apart and from the field's edge for the widest vehicle to pass between
 * them; off the way, behind the far start and in the corner beyond the first wall's side, much closer together.
 * Columns, rows (counted like the walls'), how many and the least distance from each to any trunk.
 */
const COPSES = [
  { x: [58, MAP_W - 2], z: [1, MAP_D - 2], count: 12, spacing: 3 },
  { x: [48, 57], z: [1, 10], count: 9, spacing: 3 },
  { x: [32, 57], z: [5, MAP_D - 6], count: 14, spacing: 6 },
] as const;

/** The ground of the hill: a step up every few columns from the sands to the top, its foot winding a little. */
export function hillAt(x: number, z: number): number {
  const bend = Math.floor(z / 5) % 2;
  const step = Math.floor((x - FOREST_X - 1 - bend) / TREAD) + 1;
  return Math.max(OPEN_GROUND, Math.min(HILL_TOP, OPEN_GROUND + step));
}

/** Sands in the west and a forest on a hill in the east, each shelled by the guns of the other side. */
export function beach(rng: Rng): Builder {
  const b = new Builder(Block.Sand);
  for (let z = 0; z < MAP_D; z++) {
    for (let x = FOREST_X; x < MAP_W; x++) b.land(x, x, z, z, hillAt(x, z), Block.Grass);
  }
  const first = { x: 10, z: MAP_D / 2 };
  const second = { x: 54, z: MAP_D / 2, height: HILL_TOP };
  b.starts = { first, second };

  // The way winds through the gap of one wall in the north and of the other in the south, or the other way about.
  const flipped = rng() < 0.5;
  const row = (z: number) => (flipped ? MAP_D - 1 - z : z);
  // On the sands, at the foot of the hill, and in the forest.
  const tanks = [[16, row(26)], [FOREST_X - 1, MAP_D / 2], [50, row(26)]];
  b.fuel = tanks.map(([x, z]) => z * MAP_W + x);

  const trunks: [number, number][] = [];
  const tree = (x: number, z: number) => {
    trunks.push([x, z]);
    b.fill(x, x, z, z, hillAt(x, z) + randInt(rng, 4, 6), Block.Leaf);
  };
  // Two rows apart and a column to one side or the other: nothing drives between them until one is felled.
  for (const { x, from, to } of WALLS) {
    for (let z = from; z <= to; z += 2) tree(x + randInt(rng, 0, 1), row(z));
  }
  for (const { x: [x0, x1], z: [z0, z1], count, spacing } of COPSES) {
    for (let tries = 0, done = 0; done < count && tries < 400; tries++) {
      const x = randInt(rng, x0, x1);
      const z = row(randInt(rng, z0, z1));
      if (trunks.some(([tx, tz]) => trig.hypot(tx - x, tz - z) < spacing)) continue;
      if (trig.hypot(x + 0.5 - second.x, z + 0.5 - second.z) < 8) continue;
      if (tanks.some(([tx, tz]) => trig.hypot(tx - x, tz - z) < 4)) continue;
      tree(x, z);
      done++;
    }
  }

  b.strewn.push(
    { kind: 'umbrella', count: randInt(rng, 14, 20), area: [1, FOREST_X - 1, 0, MAP_D - 1] },
    { kind: 'bush', count: randInt(rng, 30, 40), area: [FOREST_X, MAP_W - 2, 0, MAP_D - 1] },
  );

  const forest: Barrage['area'] = { rect: [FOREST_X, MAP_W - 1, 0, MAP_D - 1] };
  const sands: Barrage['area'] = { rect: [0, FOREST_X - 1, 0, MAP_D - 1] };
  b.barrages.push(
    { id: 'ships', area: forest, shells: 3, rounds: [3, 3], modes: { easy: 'marked', hard: 'marked', pvp: 'marked' } },
    { id: 'coast', area: sands, shells: 3, rounds: [3, 3], modes: { hard: 'marked', pvp: 'marked' } },
    { id: 'coast-hell', area: sands, shells: 5, rounds: [3, 3], modes: { hell: 'hidden' } },
  );
  return b;
}
