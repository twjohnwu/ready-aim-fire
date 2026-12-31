import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Difficulty, MapId } from '../src/contract';
import { readParams } from '../src/game/params';
import { createSim, VEHICLES } from '../src/sim';
import { mulberry32 } from '../src/sim/rng';
import {
  cellAt, generateMap, MAP_IDS, startsConnected, startsOf,
} from '../src/sim/terrain';
import type { GeneratedMap, Start } from '../src/sim/terrain';
import { recordedIn } from './digests';
import { playScript, SELECTABLE } from './script';

const expectRecorded = recordedIn('maps');

const TALLEST = 24; // as in terrain.test.ts
/** A hull of this radius needs a street three cells wide; a wider hull goes nowhere this one cannot. */
const THREE_WIDE = 1.5;

/** FNV-1a over everything a generated map consists of. */
function digest({ terrain, ground, cover, buildings, fuel }: GeneratedMap): string {
  let hash = 0x811c9dc5;
  const all = [[...terrain.height], [...terrain.kind], [...terrain.crater], [...ground], cover, buildings, fuel];
  for (const char of JSON.stringify(all)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/**
 * Maps whose digests of seeds 1 to 20 (fixtures/maps.json) are those under the code of commit 96829bf,
 * before there were more than nine maps; those of downtown since its Christmas tree, and of the highway since its traffic.
 * All were recorded again when the maps got their fuel tanks, which are drawn last: the rest of each world stayed as it was.
 */
const BEFORE = ['downtown', 'battlefield', 'railway', 'highway', 'forest', 'warehouse', 'beach'] as const;
const RECORDED = 20;

/** The worlds that both checks below look at, each built once; nothing may change them. */
const both = new Map<string, GeneratedMap>();
function worldOf(map: MapId, seed: number): GeneratedMap {
  if (seed > RECORDED || !BEFORE.some((one) => one === map)) return generateMap(map, mulberry32(seed));
  const key = `${map} ${seed}`;
  const world = both.get(key) ?? generateMap(map, mulberry32(seed));
  both.set(key, world);
  return world;
}

describe('every map in the registry', () => {
  it('needs a way at least three wide for the widest vehicle', () => {
    expect(Math.max(...Object.values(VEHICLES).map((v) => v.radius))).toBeGreaterThanOrEqual(THREE_WIDE);
  });

  it.each(MAP_IDS)('%s: 300 worlds follow the rules', (map) => {
    for (let seed = 1; seed <= 300; seed++) {
      const world = worldOf(map, seed);
      const { terrain, ground, cover, buildings } = world;
      const say = `${map} ${seed}`;
      for (const { x, z, height = 3 } of Object.values(startsOf(world)) as Start[]) {
        const cell = cellAt(x, z);
        expect([terrain.height[cell], ground[cell], terrain.kind[cell] === Block.Water], say).toEqual([height, height, false]);
      }
      // Highway's ramps are cut off from each other, by jams that have to be shot open. Between Shanghai's banks the ferry is the way.
      expect(startsConnected(world), `${say}: a way for the widest vehicle, so three wide as well`).toBe(map !== 'highway');
      // The forest has no cover objects: its trees are all there is. London is water but for its bridge, which takes none. New York lays all its own out.
      const bare = map === 'forest' || map === 'highway' || map === 'london' || map === 'shanghai' || map === 'downtown';
      expect(cover.length, say).toBeGreaterThanOrEqual(bare ? 0 : 6);
      expect(cover.length, say).toBeLessThanOrEqual(bare ? 0 : 12);
      const owners = new Uint8Array(MAP_W * MAP_D);
      for (const { cells, rises } of buildings) if (!rises) for (const cell of cells) owners[cell]++; // the others stand only later
      let wrong = 0;
      for (let i = 0; i < owners.length; i++) {
        const built = terrain.height[i] > ground[i] && terrain.kind[i] !== Block.Leaf;
        if (owners[i] !== (built ? 1 : 0) || terrain.height[i] < 1 || terrain.height[i] > TALLEST) wrong++;
      }
      expect(wrong, `${say}: cells of no building or beyond the limits`).toBe(0);
    }
  }, 120_000);

  it.each(BEFORE)('%s: the same worlds as before the later maps', (map) => {
    const now = Array.from({ length: RECORDED }, (_, i) => digest(worldOf(map, i + 1)));
    expectRecorded(map, now.join(' '));
  });

  it('can be drawn, and asked for in the address', () => {
    const drawn = new Set(Array.from({ length: 400 }, (_, seed) => (
      createSim({ playerVehicle: 'abrams', playerShell: 'shell', seed }).state.map
    )));
    expect([...drawn].sort()).toEqual([...MAP_IDS].sort());
    for (const map of MAP_IDS) expect(readParams(`?map=${map}`).map).toBe(map);
    expect(readParams('?map=atlantis').map).toBeUndefined();
  });
});

/**
 * difficulty.test.ts plays 30 matches on each of these against hard and hell and 22 or 23 against easy, with seeds and
 * vehicle pairs of its own, and asks for a winner and, of a match that reaches turn 2, that the computer fired; here seeds 28 to 30 stay as a direct check.
 */
const IN_DIFFICULTY = ['downtown', 'battlefield', 'railway', 'highway', 'forest', 'warehouse', 'beach', 'farm', 'airport'];
/** fireworks, sandstorm and tram.test.ts play the matches of seeds 1 to 20 on these. */
const TO_TWENTY = ['paris', 'dubai', 'hongkong', 'taipei'];
const firstSeed = (map: string) => (IN_DIFFICULTY.includes(map) ? 28 : TO_TWENTY.includes(map) ? 21 : 1);

describe.each(MAP_IDS.map((map) => [map, firstSeed(map)] as const))('matches on %s', (map, first) => {
  it.each(['easy', 'hard', 'hell'] as Difficulty[])(`seeds ${first} to 30 against %s end with a winner`, (difficulty) => {
    for (let seed = first; seed <= 30; seed++) {
      let shots = 0;
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map, seed, difficulty }, undefined, (_, events) => {
        shots += events.filter((e) => e.type === 'fired' && e.side === 'computer').length;
      });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      if (sim.state.turnNumber > 1) expect(shots, `seed ${seed}`).toBeGreaterThan(0);
    }
  }, 120_000);
});
