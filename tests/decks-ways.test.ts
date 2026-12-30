// The map check that asks each question of the worst case, against a look at every state of a few hundred small maps laid out by chance.
import { expect, it } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import { Builder, OPEN_GROUND } from '../src/sim/maps/builder';
import { mulberry32, randInt } from '../src/sim/rng';
import type { Rng } from '../src/sim/rng';
import { askRules, enumerate } from './decks-oracle';

const TOP = OPEN_GROUND + 5;

/**
 * One raised road or two, each of up to three pieces, with a ramp, a hill or nothing at either end, walls beside them and trucks on them.
 * `bridge`: whether the next end begins with a bridge over water, and whether a shot can break that.
 */
function roads(rng: Rng, bridge: () => 'none' | 'span' | 'unbreakable' = () => 'none'): Builder {
  const b = new Builder(Block.Wood);
  const chance = (share: number) => rng() < share;
  const end = (x: number, way: 1 | -1, z0: number, z1: number) => {
    const kind = rng();
    if (kind < 0.1) return;
    const flat = randInt(rng, 1, 3);
    const [x0, x1] = [Math.min(x, x + way * (flat - 1)), Math.max(x, x + way * (flat - 1))];
    const by = bridge();
    b.land(x0, x1, z0, z1, by === 'none' ? TOP : OPEN_GROUND - 1, by === 'none' ? Block.Wood : Block.Water);
    if (by !== 'none') b.span(x0, x1, z0, z1, { kind: Block.Stone, height: TOP, ...(by === 'unbreakable' && { unbreakable: true }) });
    if (kind > 0.25) for (let step = 1; step < 5; step++) b.land(x + way * (flat + step - 1), x + way * (flat + step - 1), z0, z1, TOP - step, Block.Wood);
  };
  for (const z of chance(0.4) ? [6, chance(0.5) ? 11 : 28] : [randInt(rng, 6, 28)]) {
    const wide = randInt(rng, 4, 6);
    let x = randInt(rng, 20, 24);
    end(x - 1, -1, z, z + wide - 1);
    for (let left = randInt(rng, 1, 3); left > 0; left--) {
      const long = randInt(rng, 3, 6);
      const top = TOP + Number(chance(0.15));
      const deck = b.slab(x, x + long - 1, z, z + wide - 1, { kind: Block.Road, deck: true, bottom: OPEN_GROUND + 4, top });
      if (chance(0.3)) {
        const at = x + randInt(rng, chance(0.9) ? 1 : 0, long - 1);
        b.on(deck, at, at, z, chance(0.6) ? z + wide - 1 : z, { kind: Block.Metal, height: top + randInt(rng, 2, 4) });
      }
      x += long;
      if (left > 1 && chance(0.1)) x += 1;
    }
    end(x, 1, z, z + wide - 1);
    for (let walls = randInt(rng, 0, 3); walls > 0; walls--) {
      const [wx, wz] = [randInt(rng, 18, 40), chance(0.5) ? z - 1 : z + wide];
      b.fill(wx, wx + randInt(rng, 1, 12), wz, wz, OPEN_GROUND + randInt(rng, 2, 6), Block.Brick);
    }
  }
  return b;
}

/**
 * Walls across the map with gaps in them, and rooms with one mouth or two; in those gaps and mouths two to four things that come down in
 * stages: a sign, one block after another in place of it, or a hull that lies there until it is broken up into heaps. In every other map
 * the gaps are wide and nothing hangs low: there the worst case is often enough to tell, and no state is looked at one by one.
 * `isStepped`: whether the ground beside the next of those things is a block higher.
 */
function gates(rng: Rng, count: number, isStepped: () => boolean = () => false): Builder {
  const b = new Builder(Block.Wood);
  const chance = (share: number) => rng() < share;
  const isWide = chance(0.5);
  const gaps: (readonly [x: number, z: number, wide: number])[] = [];
  const wall = (x: number, from: number, to: number, holes: number) => {
    let z = from;
    for (let i = 0; i < holes; i++) {
      const [top, wide] = [randInt(rng, z, Math.max(z, from + Math.floor(((i + 1) * (to - from)) / holes) - 8)), isWide ? randInt(rng, 6, 10) : randInt(rng, 3, 7)];
      if (top > z) b.fill(x, x, z, top - 1, OPEN_GROUND + 5, Block.Brick);
      gaps.push([x, top, wide]);
      z = top + wide;
    }
    if (z <= to) b.fill(x, x, z, to, OPEN_GROUND + 5, Block.Brick);
  };
  wall(20, 0, MAP_D - 1, randInt(rng, 1, 3));
  if (chance(0.5)) wall(43, 0, MAP_D - 1, randInt(rng, 1, 3));
  if (chance(0.5)) { // a room between the two
    const [z0, z1] = [randInt(rng, 2, 8), randInt(rng, 18, 34)];
    b.fill(27, 36, z0, z0, OPEN_GROUND + 5, Block.Brick);
    b.fill(27, 36, z1, z1, OPEN_GROUND + 5, Block.Brick);
    wall(27, z0, z1, randInt(rng, 1, 2));
    wall(36, z0, z1, chance(0.5) ? 1 : 0);
  }
  const isTaken = ([x0, x1, z0, z1]: readonly [number, number, number, number]) => (
    b.world.terrain.height.some((height, cell) => cell % MAP_W >= x0 && cell % MAP_W <= x1 && cell >= z0 * MAP_W && cell < (z1 + 1) * MAP_W && (height > OPEN_GROUND || b.slabs.some(({ cells }) => cells.includes(cell))))
  );
  for (let left = count, tries = 0; left > 0 && tries < 200; tries++) {
    const [x, z, wide] = gaps[randInt(rng, 0, gaps.length - 1)];
    const [x0, long] = [x + randInt(rng, -2, 2), randInt(rng, 1, 3)];
    const [z0, deep] = [z + randInt(rng, 0, Math.floor(wide / 2)), randInt(rng, 1, isWide ? 3 : wide)];
    const area = [x0, x0 + long - 1, z0, Math.min(z0 + deep - 1, MAP_D - 1)] as const;
    if (isTaken(area)) continue;
    left--;
    if (isStepped() && !isTaken([area[1] + 1, area[1] + 1, area[2], area[3]])) b.land(area[1] + 1, area[1] + 1, area[2], area[3], OPEN_GROUND + 1, Block.Wood);
    const low = !isWide && chance(0.15); // there is no way under it until it has come down
    const board = b.slab(...area, { kind: Block.Metal, bottom: OPEN_GROUND + (low ? 3 : 7), top: OPEN_GROUND + 8 });
    const high = chance(0.3) ? 2 : 3; // the rubble of a wall beside it leads onto the lower one
    const block = (z2 = area[2], z3 = area[3]) => b.dormant(x0, area[1], z2, z3, { kind: Block.Metal, height: OPEN_GROUND + high });
    const kind = rng();
    if (kind < 0.55) b.drop([{ falls: [board], stands: [block()] }]);
    else if (kind < 0.8) {
      const first = block();
      b.drop([{ stands: [first] }, { falls: [board], clears: [first], stands: [block(area[2], Math.floor((area[2] + area[3]) / 2))] }]);
    } else {
      const wreck = b.dormant(...area, { kind: Block.Metal, height: OPEN_GROUND + 3, wreck: true });
      b.drop([{ falls: [board], stands: [wreck] }, { clears: [wreck], stands: [block(area[2], Math.floor((area[2] + area[3]) / 2))] }]);
    }
  }
  return b;
}

/** How many maps the rules take, and refuse as the look at every state does, or though that finds nothing; `unasked` do not get as far. */
function compare(seeds: number, make: (rng: Rng, seed: number) => Builder) {
  const count = { taken: 0, refused: 0, stricter: 0, unasked: 0 };
  const why = new Map<string, number>();
  for (let seed = 1; seed <= seeds; seed++) {
    const { why: rules, laid } = askRules(make(mulberry32(seed), seed));
    const oracle = laid && enumerate(laid);
    if (laid && rules === null) expect(oracle, `seed ${seed}`).toBe(null);
    count[!laid ? 'unasked' : rules === null ? 'taken' : oracle === null ? 'stricter' : 'refused']++;
    if (rules !== null && !oracle) why.set(rules.replace(/\d+/g, '#'), (why.get(rules.replace(/\d+/g, '#')) ?? 0) + 1);
  }
  return { ...count, told: JSON.stringify([count, [...why]]) };
}

// Enough of each kind for the comparison to say something.
it('takes no map with decks that would shut anybody in at any time, whatever falls in whatever order', () => {
  const { taken, refused, told } = compare(600, (rng) => roads(rng));
  expect([taken > 80, refused > 200], told).toEqual([true, true]);
}, 300_000);

it('nor one with a deck whose way off is a bridge that can fall, before or after that', () => {
  const { taken, refused, told } = compare(400, (rng, seed) => {
    const roll = mulberry32(seed + 5000);
    return roads(rng, () => { const kind = roll(); return kind < 0.5 ? 'none' : kind < 0.8 ? 'span' : 'unbreakable'; });
  });
  expect([taken > 30, refused > 150], told).toEqual([true, true]);
}, 180_000);

it('nor one with a dormant building that is driven onto', () => {
  const { taken, unasked, told } = compare(160, (rng, seed) => {
    const roll = mulberry32(seed + 5000);
    return gates(rng, 1 + (seed % 2), () => roll() < 0.4);
  });
  expect([taken > 20, unasked > 30], told).toEqual([true, true]);
}, 120_000);

it('nor one with two to four drop tables, in whatever order their stages come and whatever keeps some of it down', () => {
  const { taken, refused, told } = compare(240, (rng, seed) => gates(rng, 2 + (seed % 3)));
  expect([taken > 36, refused > 60], told).toEqual([true, true]);
}, 900_000);
