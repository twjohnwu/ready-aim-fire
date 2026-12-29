import type * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W } from '../src/contract';
import { Res } from '../src/render/res';
import { Surround } from '../src/render/surround';
import { VERTEX_UNIT } from '../src/render/textures';
import { THEMES } from '../src/render/themes';
import { PIERS } from '../src/render/themes/london';
import { createSim, VEHICLES } from '../src/sim';
import { runningIn } from '../src/sim/barrage';
import { BOAT_LANE, DECK, DRAWBRIDGE, ENDS, london } from '../src/sim/maps/london';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, type GeneratedMap, nearStart, startsConnected } from '../src/sim/terrain';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const world = (seed: number) => generateMap('london', mulberry32(seed));
const all = (test: (x: number, z: number) => boolean) => (
  Array.from({ length: MAP_W * MAP_D }, (_, c) => c).filter((c) => test(xOf(c), zOf(c)))
);
const onBridge = (z: number) => z >= 15 && z <= 25;
/** The solid ends at the banks: ground with no water under it, which nothing can break. */
const onEnd = (x: number, z: number) => onBridge(z) && (x <= 11 || x >= 52);
/** The buses are all that is built. */
const buses = ({ buildings }: GeneratedMap) => buildings.map(({ cells }) => cells);
const sorted = (cells: readonly number[]) => [...cells].sort((a, b) => a - b);

describe('London', () => {
  it('is all deep water but one bridge of 11 rows from the left edge to the right', () => {
    for (const seed of SEEDS) {
      const { terrain, deep = [], cover } = world(seed);
      expect(cover, `seed ${seed}: the random cover finds no ground`).toEqual([]);
      for (let c = 0; c < terrain.kind.length; c++) {
        const [x, z] = [xOf(c), zOf(c)];
        expect(terrain.kind[c] === Block.Water, `${seed}: ${x}, ${z}`).toBe(!onBridge(z));
        expect(deep.includes(c), `${seed}: ${x}, ${z}`).toBe(!onBridge(z) || (x >= 12 && x <= 51));
      }
    }
  });

  it('starts both on the solid ends, more than 5 blocks from the river, the spans and all that stands', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.starts).toEqual({ first: { x: 6.5, z: 20.5 }, second: { x: 57.5, z: 20.5 } });
      const spanned = new Set(map.spans!.flatMap(({ cells }) => cells));
      for (const { x, z } of [map.starts!.first, map.starts!.second]) {
        expect(onEnd(Math.floor(x), Math.floor(z))).toBe(true);
        const cell = cellOf(Math.floor(x), Math.floor(z));
        expect([map.terrain.height[cell], spanned.has(cell)]).toEqual([OPEN_GROUND, false]);
      }
      for (let c = 0; c < map.terrain.kind.length; c++) {
        if (!nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5)) continue;
        expect([map.terrain.height[c] > map.ground[c], spanned.has(c), map.deep!.includes(c)], `${seed}: ${c}`)
          .toEqual([false, false, false]);
      }
    }
  });

  it('has two breakable spans of 6 points on each side of the drawbridge, which has 6 in each half', () => {
    for (const seed of SEEDS) {
      const { spans } = world(seed);
      expect(spans).toHaveLength(6);
      expect(spans!.map(({ cells }) => [Math.min(...cells.map(xOf)), Math.max(...cells.map(xOf))]))
        .toEqual([[12, 16], [17, 21], [42, 46], [47, 51], [22, 31], [32, 41]]);
      for (const { cells, points, lost, unbreakable } of spans!) {
        expect([points, lost, unbreakable, cells.length % 11]).toEqual([6, 0, undefined, 0]);
        expect(sorted([...new Set(cells.map(zOf))])).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
      }
    }
  });

  it('opens the middle 30% of the bridge for one boat lane, and a boat takes one hit', () => {
    const { drawbridge, spans } = world(1);
    const { bridge, rounds } = drawbridge!;
    const middle = bridge.halves.flatMap(({ span }) => spans![span].cells.map(xOf));
    const long = Math.max(...middle) - Math.min(...middle) + 1;
    expect(Math.abs(long - 0.3 * MAP_W)).toBeLessThanOrEqual(1);
    expect(Math.min(...middle) + Math.max(...middle)).toBe(MAP_W - 1);
    expect(rounds).toEqual([4, 6]);
    expect(bridge.boat.points).toBe(1);
    expect(sorted([...new Set(bridge.boat.lane.map(xOf))])).toEqual([30, 31, 32, 33]);
    expect([Math.min(...bridge.boat.lane.map(zOf)), Math.max(...bridge.boat.lane.map(zOf))]).toEqual([1, MAP_D - 1]);
  });

  it('announces the opening to all but hell, and has no barrage and no track', () => {
    const { drawbridge, barrages, tracks } = world(1);
    expect([barrages, tracks]).toEqual([undefined, undefined]);
    const how = (difficulty: Difficulty, pvp = false) => runningIn([drawbridge!], { difficulty, pvp }).map((o) => o.hidden);
    expect(how('easy')).toEqual([false]);
    expect(how('hard')).toEqual([false]);
    expect(how('hell')).toEqual([true]);
    for (const difficulty of ['easy', 'hard', 'hell'] as const) expect(how(difficulty, true)).toEqual([false]);
  });

  it('has a fuel tank before the drawbridge from each side and one on it', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.fuel).toEqual([cellOf(14, 20), cellOf(31, 20), cellOf(49, 20)]);
      expect([map.scenery, map.landmarks, map.bigTree]).toEqual([undefined, undefined, undefined]);
    }
  });

  it('has 5 to 7 buses, each wholly on one span, none on the drawbridge', () => {
    const counts = new Set<number>();
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      const stand = buses(map);
      counts.add(stand.length);
      expect(stand.length, `seed ${seed}`).toBeGreaterThanOrEqual(5);
      expect(stand.length, `seed ${seed}`).toBeLessThanOrEqual(7);
      for (const cells of stand) {
        expect(cells.length).toBe(8);
        for (const c of cells) expect([map.terrain.height[c], map.terrain.kind[c]]).toEqual([OPEN_GROUND + 2, Block.Brick]);
        const under = map.spans!.slice(0, 4).filter((span) => cells.every((c) => span.cells.includes(c)));
        expect(under, `seed ${seed}`).toHaveLength(1);
      }
    }
    expect(sorted([...counts])).toEqual([5, 6, 7]);
  });

  it('leaves the widest vehicle a way from start to start while the bridge is closed, for 200 seeds', () => {
    expect(Math.max(...Object.values(VEHICLES).map((v) => v.radius))).toBeLessThan(2);
    for (let seed = 1; seed <= 200; seed++) expect(startsConnected(world(seed)), `seed ${seed}`).toBe(true);
    expect(all((x, z) => onEnd(x, z))).toHaveLength(12 * 11 * 2);
  }, 60_000);

  it('is the same for the same seed, and others differ only in the buses', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    const [a, b] = [world(1), world(2)];
    expect(a.terrain.height).not.toEqual(b.terrain.height);
    expect([b.starts, b.spans, b.deep, b.drawbridge, b.fuel]).toEqual([a.starts, a.spans, a.deep, a.drawbridge, a.fuel]);
    const [one, two] = [london(mulberry32(1)), london(mulberry32(2))].map((made) => made.world.terrain.kind);
    for (let c = 0; c < one.length; c++) {
      if (one[c] !== Block.Brick && two[c] !== Block.Brick) expect(two[c], `${c}`).toBe(one[c]);
    }
  });

  it.each(['high', 'low'] as const)('stands on four stone piers in the river, evenly apart and none under the part that opens, on %s quality', (quality) => {
    // All that the theme builds within the field, low down.
    const boxes: number[][] = [];
    const kit = {
      fine: quality === 'high', seed: 1, snow: false, chance: () => 0.5, ground: () => OPEN_GROUND, flat: () => {}, stops: () => {},
      box: (...[x0, x1, y0, y1, z0, z1]: number[]) => void (x1 > 0 && x0 < MAP_W && z1 > 0 && z0 < MAP_D && boxes.push([x0, x1, y0, y1, z0, z1])),
    };
    THEMES.london.dress(kit as unknown as Parameters<typeof THEMES.london.dress>[0]);
    const shafts = boxes.filter(([, , y0, , z0, z1]) => y0 < OPEN_GROUND - 1 && z0 < DECK[0] && z1 > DECK[1] + 1);
    const middles = shafts.map(([x0, x1]) => (x0 + x1) / 2);
    expect(middles).toEqual([...PIERS]);
    // From bank to pier, pier to pier and pier to the part that opens or the bank.
    expect([middles[1] - middles[0], middles[3] - middles[2], middles[0] - 0.5 - (ENDS[0][1] + 1), ENDS[1][0] - middles[3] - 0.5]).toEqual([5, 5, 4, 4]);
    for (const [x0, x1, y0, y1] of boxes) {
      expect(x1 <= DRAWBRIDGE[0] || x0 >= DRAWBRIDGE[1] + 1, `${x0}`).toBe(true);
      expect(x1 < BOAT_LANE[0] || x0 > BOAT_LANE[1] + 1).toBe(true);
      expect([y0 >= OPEN_GROUND - 2, y1 < OPEN_GROUND]).toEqual([true, true]); // from the bed to below the deck: no wall, and nothing to drive on
      expect(middles.some((x) => x0 < x && x < x1)).toBe(true);
    }

    // And in the picture they show in the water on both sides of the deck.
    const res = new Res();
    const surround = new Surround(res, quality);
    const { terrain, deep } = world(1);
    const before = JSON.stringify([...terrain.height, ...terrain.kind, ...terrain.crater]);
    surround.load('london', terrain, deep);
    const seen = new Set<string>();
    for (const mesh of surround.group.children as THREE.Mesh[]) {
      const { array } = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < array.length; i += 4) {
        const [x, y, z] = [0, 1, 2].map((k) => array[i + k] * VERTEX_UNIT);
        if (x > 0 && x < MAP_W && y > OPEN_GROUND - 1 && z > 1 && z < MAP_D - 1) seen.add(`${Math.floor(x)} ${z < DECK[0] ? 'north' : z > DECK[1] + 1 ? 'south' : 'deck'}`);
      }
    }
    for (const x of PIERS) for (const side of ['north', 'south']) expect(seen).toContain(`${Math.floor(x)} ${side}`);
    expect(JSON.stringify([...terrain.height, ...terrain.kind, ...terrain.crater])).toBe(before);
    res.dispose();
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'london', seed: 1 }).state.map).toBe('london');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end within 200 turns, and the bridge opens in one', (difficulty) => {
    let opened = 0;
    for (const seed of [1, 2, 3]) {
      const { sim, events } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'london', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
      const times = events.filter((e) => e.type === 'bridgeOpened').length;
      opened += times;
    }
    expect(opened).toBeGreaterThan(0);
  }, 120_000);
});
