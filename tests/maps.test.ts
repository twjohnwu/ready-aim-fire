import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Difficulty } from '../src/contract';
import { readParams } from '../src/game/params';
import { createSim, VEHICLES } from '../src/sim';
import { MAPS } from '../src/sim/maps';
import { mulberry32 } from '../src/sim/rng';
import {
  cellAt, COMPUTER_SPAWN_X, generateMap, MAP_IDS, PLAYER_SPAWN_X, SPAWN_Z, startsConnected,
} from '../src/sim/terrain';
import type { GeneratedMap } from '../src/sim/terrain';
import { playScript, SELECTABLE } from './script';

const LATER = MAP_IDS.filter((map) => MAPS[map].make);
const TALLEST = 24; // as in terrain.test.ts
/** A hull of this radius needs a street three cells wide; a wider hull goes nowhere this one cannot. */
const THREE_WIDE = 1.5;

/** FNV-1a over everything a generated map consists of. */
function digest({ terrain, ground, cover, buildings }: GeneratedMap): string {
  let hash = 0x811c9dc5;
  const all = [[...terrain.height], [...terrain.kind], [...terrain.crater], [...ground], cover, buildings];
  for (const char of JSON.stringify(all)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/**
 * Digests of seeds 1 to 20 under the code of commit 96829bf, before there were more than nine maps;
 * those of downtown since its Christmas tree, and of the highway since its traffic.
 */
const BEFORE = {
  city: 'de263152 2513882d 6edb43f8 d93b4236 3bc43c47 cd4a7b6f 4cd78a7f 8f1a8c90 b057e362 eb18bf14 c1e6a116 4f620f11 796e78a3 17dbd990 8fbfe763 d486bb31 fd0e701b 8f85e506 1aa26f77 2301189d',
  downtown: 'fb60996c 967f0529 1337ed51 e1c9f5dc ac547e79 4d34c2cd b4d1ef6b d5f2c5bb 486f2b1b 6b084671 f94bdca2 b0e85ed6 2bfcefed 83d05efd d58c2e82 9330cd2d a0b3932d e6542ec3 d464befe 1a5fd04a',
  battlefield: '2711430d b34eb162 ea036478 4af312a1 68aa79fe 08f23fb2 9feb82ee 4093083c cc0be645 aa5690c2 a1786a79 bdfed69a 20e43f72 1346ff1a 1384851a f900cd76 3140dea8 32a67fd8 48ee2197 3d1b3918',
  railway: '4d3c94ab a33a214f 93b63838 1fd5e973 09520157 84de6f6f c44fa826 ea429ebd e209e1ea 74f81ebb 11403209 56c2adb2 f4feeb5c f98aec80 20817830 e2703a98 1f81d84b b27f0ac1 20f9af40 993eeca6',
  highway: 'a901bbdc ca762f84 5146c9e9 e56ad0e9 f88731be 03667908 7f3cdb41 39d815bc b445a1ee 7ffb6c05 6fb7cebb 10e806f3 871a164e 7eacb346 f3a715ab 80805a4c 153583a5 0f172b68 4aa7e282 734e16b8',
  forest: 'd467c789 c12f702d 63af2a78 c9662f6d 9d121192 5d1f3b69 bc807709 1d2e8026 ea74737e 67a93c69 b4904aeb 13d6d6ee ef854b96 ed039779 f09bd660 3b494367 c55a090d 57def0e9 ae22ed32 699641a6',
  warehouse: '89b4eb5c 21606324 621a520e 69426a37 77ba0bcd 47a1e1f8 b4b17709 da2223b1 934493f8 fafa879d 98e1c186 6053e093 1ac39b18 f113c38a 18ef15cc 767feba0 050aecf1 fb493cb9 3efc8f8f ae794c21',
  river: 'f5f1a8a6 4a77a3ad f605a109 3fc4677c 8410888f e35ad1ae 8ca03b5a efa6a651 a2a9ba0e c2220281 aa87d8c0 2523ec30 c044cc9c 53d18f15 d42db961 6dddbc8d 71ec6eb7 85c8a2fc a95b9f2b 3e255dd8',
  beach: '01003f99 b4334bbc ce5b4ee6 f0874f18 d57e07cf d421bd19 9755c663 b8d64deb f2f55f05 e5afd1b0 92e4d09b 9f1b2d0b d59709d8 2911397b 6b9c00e4 411c706f f947732e 7da4d731 7557ca10 91340f49',
};

describe('every map in the registry', () => {
  it('needs a way at least three wide for the widest vehicle', () => {
    expect(Math.max(...Object.values(VEHICLES).map((v) => v.radius))).toBeGreaterThanOrEqual(THREE_WIDE);
  });

  it.each(MAP_IDS)('%s: 300 worlds follow the rules', (map) => {
    const [start, goal] = [PLAYER_SPAWN_X, COMPUTER_SPAWN_X].map((x) => cellAt(x, SPAWN_Z));
    for (let seed = 1; seed <= 300; seed++) {
      const world = generateMap(map, mulberry32(seed));
      const { terrain, ground, cover, buildings } = world;
      const say = `${map} ${seed}`;
      for (const cell of [start, goal]) {
        expect([terrain.height[cell], ground[cell], terrain.kind[cell] === Block.Water], say).toEqual([3, 3, false]);
      }
      expect(startsConnected(world), `${say}: a way for the widest vehicle, so three wide as well`).toBe(true);
      expect(cover.length, say).toBeGreaterThanOrEqual(6);
      expect(cover.length, say).toBeLessThanOrEqual(12);
      const owners = new Uint8Array(MAP_W * MAP_D);
      for (const { cells } of buildings) for (const cell of cells) owners[cell]++;
      let wrong = 0;
      for (let i = 0; i < owners.length; i++) {
        const built = terrain.height[i] > ground[i] && terrain.kind[i] !== Block.Leaf;
        if (owners[i] !== (built ? 1 : 0) || terrain.height[i] < 1 || terrain.height[i] > TALLEST) wrong++;
      }
      expect(wrong, `${say}: cells of no building or beyond the limits`).toBe(0);
    }
  }, 60_000);

  it.each(Object.entries(BEFORE))('%s: the same worlds as before the later maps', (map, digests) => {
    const now = Array.from({ length: 20 }, (_, i) => digest(generateMap(map as keyof typeof BEFORE, mulberry32(i + 1))));
    expect(now.join(' ')).toBe(digests);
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

describe.each(LATER)('matches on %s', (map) => {
  it.each(['easy', 'hard', 'hell'] as Difficulty[])('30 against %s end with a winner', (difficulty) => {
    for (let seed = 1; seed <= 30; seed++) {
      let shots = 0;
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map, seed, difficulty }, undefined, (_, events) => {
        shots += events.filter((e) => e.type === 'fired' && e.side === 'computer').length;
      });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      if (sim.state.turnNumber > 1) expect(shots, `seed ${seed}`).toBeGreaterThan(0);
    }
  }, 120_000);
});
