// The host picks the seed of a match, and the guest builds the map of it: that has to take a bounded time, whatever the seed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D } from '../src/contract';
import type { MapId } from '../src/contract';
import { mulberry32 } from '../src/sim/rng';
import { COVER_CHECKS_MAX, generateMap, MAP_IDS } from '../src/sim/terrain';
import { bestOf, msLimit } from './helpers';
import { RANGE, range } from './range';

/** How often the ways of a map have been looked at in full: for each piece of cover, and once for what the map lays out itself where that hangs. */
const looks = vi.hoisted(() => ({ made: 0 }));
vi.mock('../src/sim/slabplan', async (original) => {
  const real = await original<typeof import('../src/sim/slabplan')>();
  return {
    ...real,
    waysThrough: (...args: Parameters<typeof real.waysThrough>) => {
      const harm = real.waysThrough(...args);
      return () => {
        looks.made++;
        return harm();
      };
    },
  };
});
afterEach(() => void vi.restoreAllMocks());

const SLOWEST = 200; // ms; an ordinary one takes a tenth of it, or less
/** Those that take the longest to build are built for fewer seeds; the first two scatter no cover, so each of their worlds is as good as the next. */
const SEEDS: Partial<Record<MapId, number>> = { highway: 100, forest: 100, warehouse: 200, paris: 200 };

function build(map: MapId, seed: number): { looks: number; ms: number } {
  looks.made = 0;
  const begun = performance.now();
  generateMap(map, mulberry32(seed));
  return { looks: looks.made, ms: performance.now() - begun };
}

describe('the time that it takes to build a map', () => {
  it.each(MAP_IDS)('%s stays far from the most looks at its ways that there may be, and from the time limit, for every seed', (map) => {
    const seeds = SEEDS[map] ?? 1000;
    const most = { looks: 0, ms: 0, slowest: 1 };
    for (let seed = 1; seed <= seeds; seed++) {
      const one = build(map, seed);
      most.looks = Math.max(most.looks, one.looks);
      if (one.ms > most.ms) Object.assign(most, { ms: one.ms, slowest: seed });
    }
    console.log(`${map}, seeds 1 to ${seeds}: ${most.looks} looks and ${most.ms.toFixed(1)} ms at most (seed ${most.slowest})`);
    expect(most.looks).toBeLessThan(COVER_CHECKS_MAX / 2);
    expect(bestOf(msLimit(SLOWEST), (n) => (n === 0 ? most.ms : build(map, most.slowest).ms))).toBeLessThan(msLimit(SLOWEST));
  }, 120_000);

  it('is bounded on a map where every piece of cover fails that look', () => {
    range([], undefined, [], [], Block.Road, (b) => b.fill(32, 32, 0, MAP_D - 1, 8, Block.Brick)); // no way between the starts to begin with
    for (let seed = 1; seed <= 5; seed++) {
      looks.made = 0;
      expect(generateMap(RANGE, mulberry32(seed)).cover).toEqual([]);
      expect(looks.made, `seed ${seed}`).toBe(COVER_CHECKS_MAX); // it lays out nothing that hangs
    }
  });
});
