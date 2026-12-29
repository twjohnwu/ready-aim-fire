import type * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W } from '../src/contract';
import { Res } from '../src/render/res';
import { THEMES } from '../src/render/themes';
import { WarView } from '../src/render/war';
import { createSim, VEHICLES } from '../src/sim';
import { runningIn, targetsOf } from '../src/sim/barrage';
import { HELICOPTERS_MAX, placesOf, wreckCells } from '../src/sim/helicopters';
import { airport, HANGAR, HANGARS, RUNWAY, VERGES } from '../src/sim/maps/airport';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import {
  cellAt, generateMap, type GeneratedMap, nearStart, pathExists, standing, startsConnected,
} from '../src/sim/terrain';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const world = (seed: number) => generateMap('airport', mulberry32(seed));
const onRunway = (cell: number) => zOf(cell) >= RUNWAY[0] && zOf(cell) <= RUNWAY[1];

/** The structures, cover objects and what only hangs left out. */
function built({ buildings, cover }: GeneratedMap) {
  const covered = new Set(cover.flatMap((c) => c.cells));
  return buildings.filter((b) => b.cells.length > 0 && !covered.has(b.cells[0]));
}
const kindOf = (map: GeneratedMap, cells: readonly number[]) => map.terrain.kind[cells[0]];
const wrecksOf = (map: GeneratedMap) => built(map).filter(({ cells }) => kindOf(map, cells) === Block.Brick);
/** The hangars' walls are the only things as high as a hangar. */
const wallsOf = (map: GeneratedMap) => built(map).filter(({ cells }) => map.terrain.height[cells[0]] === OPEN_GROUND + HANGAR.high);
const parkedOf = (map: GeneratedMap) => built(map).filter(({ cells }) => (
  kindOf(map, cells) === Block.Metal && map.terrain.height[cells[0]] < OPEN_GROUND + HANGAR.high
));
const corner = (cell: number) => `${zOf(cell) < MAP_D / 2 ? 'north' : 'south'}-${xOf(cell) < MAP_W / 2 ? 'west' : 'east'}`;
const count = (list: readonly string[]) => list.reduce<Record<string, number>>((all, one) => ({ ...all, [one]: (all[one] ?? 0) + 1 }), {});

describe('Airport', () => {
  it('has a runway from the left edge to the right between two verges of grass', () => {
    for (const seed of SEEDS) {
      const { terrain, ground } = world(seed);
      for (let c = 0; c < terrain.kind.length; c++) {
        if (terrain.height[c] > ground[c]) continue;
        if (onRunway(c)) expect(terrain.kind[c], `${seed}: ${c}`).toBe(Block.Road);
        else if (VERGES.some(([a, b]) => zOf(c) >= a && zOf(c) <= b)) expect(terrain.kind[c], `${seed}: ${c}`).toBe(Block.Grass);
      }
    }
  });

  it('starts the player at the left end of it and the computer at the right, with nothing built within 5 blocks', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.starts).toEqual({ first: { x: 6.5, z: 19.5 }, second: { x: 57.5, z: 20.5 } });
      for (let c = 0; c < map.terrain.height.length; c++) {
        if (nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5)) expect(map.terrain.height[c], `${seed}: ${c}`).toBe(OPEN_GROUND);
      }
    }
  });

  it('has two hangars open to the runway in the north-west and in the south-east, two jets in each, under a roof at the back', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const walls = wallsOf(map);
      expect(count(walls.map(({ cells }) => corner(cells[0])))).toEqual({ 'north-west': 2, 'south-east': 2 });
      for (const [x, z] of HANGARS) {
        for (let dx = 1; dx < HANGAR.wide - 1; dx++) {
          const front = cellOf(x + dx, z + HANGAR.deep - 1);
          // Only the noses of the jets are at the front.
          if (dx !== 3 && dx !== 9) expect(map.terrain.height[front], `${seed}: ${x + dx}`).toBe(OPEN_GROUND);
          expect(map.terrain.height[cellOf(x + dx, z)]).toBe(OPEN_GROUND + HANGAR.high);
        }
      }
      const roofs = map.buildings.filter((b) => b.slabs);
      expect(roofs).toHaveLength(4);
      for (const { slabs, points } of roofs) expect([points, slabs![0].bottom]).toEqual([3, OPEN_GROUND + HANGAR.high]);
      const inside = parkedOf(map).filter(({ cells }) => ['north-west', 'south-east'].includes(corner(cells[0])));
      expect(inside.filter(({ cells }) => cells.length === 14)).toHaveLength(8);
    }
  });

  it('has three jets and three helicopters in rows in each of the two other corners', () => {
    const backs = new Set<boolean>();
    for (const seed of SEEDS) {
      const map = world(seed);
      const lots = parkedOf(map).filter(({ cells }) => ['north-east', 'south-west'].includes(corner(cells[0])));
      for (const lot of ['north-east', 'south-west']) {
        const sizes = lots.filter(({ cells }) => corner(cells[0]) === lot).map(({ cells }) => cells.length);
        expect(sizes.sort((a, b) => a - b), `${seed}: ${lot}`).toEqual([11, 11, 11, 14, 14, 14]);
      }
      backs.add(lots.some(({ cells }) => cells.length === 14 && zOf(cells[0]) === 1));
    }
    expect(backs.size).toBe(2);
  });

  it('has two wrecked jets and two wrecked helicopters on and beside the runway, which close the straight way', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const wrecks = wrecksOf(map);
      expect(wrecks.map(({ cells }) => cells.length).sort((a, b) => a - b), `seed ${seed}`).toEqual([10, 10, 12, 12]);
      for (const { cells } of wrecks) {
        expect(cells.some(onRunway)).toBe(true);
        for (const cell of cells) expect(map.terrain.height[cell]).toBe(OPEN_GROUND + 2);
      }
      const { first, second } = map.starts!;
      const straight = Array.from({ length: 101 }, (_, i) => (
        cellAt(first.x + ((second.x - first.x) * i) / 100, first.z + ((second.z - first.z) * i) / 100)
      ));
      expect(straight.some((cell) => wrecks.some(({ cells }) => cells.includes(cell))), `seed ${seed}`).toBe(true);
    }
  });

  it('scatters no cover on the runway or in a hangar', () => {
    const inHangar = (cell: number) => HANGARS.some(([x, z]) => (
      [cell, MAP_W * MAP_D - 1 - cell].some((c) => xOf(c) > x && xOf(c) < x + HANGAR.wide - 1 && zOf(c) > z && zOf(c) < z + HANGAR.deep)
    ));
    for (const seed of SEEDS) {
      for (const { cells } of world(seed).cover) {
        expect([cells.some(onRunway), cells.some(inHangar)], `seed ${seed}`).toEqual([false, false]);
      }
    }
  });

  it('has no ground on fire at the start: the flames on the wrecks are picture only', () => {
    const { state } = createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'airport', seed: 1 });
    expect(state.burning ?? []).toEqual([]);
  });

  it('draws flames on a wreck or two, and no burnt car in place of an aircraft', () => {
    for (const seed of SEEDS) {
      const { state } = createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'airport', seed });
      const view = new WarView(new Res(), 'high');
      expect(view.load(state, THEMES.airport.war), `seed ${seed}: no ground is left bare`).toEqual([]);
      view.update(state.terrain, { isCut: () => false, isCracked: () => false }, 1 / 60);
      const flames = view.root.getObjectByName('objectFlames') as THREE.InstancedMesh;
      expect(flames.count, `seed ${seed}`).toBeGreaterThan(0);
      expect(view.root.getObjectByName('wreck')).toBeUndefined();
    }
  });

  it('has up to 3 helicopters drop a bomb each every round, marked but on hell, none near a start in the first two rounds', () => {
    const map = world(1);
    const { barrages } = map;
    expect(barrages).toHaveLength(1);
    const [bombs] = barrages!;
    expect([bombs.shells, bombs.rounds, bombs.helicopters]).toEqual([HELICOPTERS_MAX, [1, 1], true]);
    const how = (difficulty: Difficulty, pvp = false) => runningIn(barrages, { difficulty, pvp }).map((b) => b.hidden);
    expect([how('easy'), how('hard'), how('hell'), how('easy', true), how('hell', true)]).toEqual([[false], [false], [true], [false], [false]]);
    expect(targetsOf(map, bombs, 5)).toHaveLength(MAP_W * MAP_D);
    for (const cell of targetsOf(map, bombs, 4)) expect(nearStart(map, xOf(cell) + 0.5, zOf(cell) + 0.5, 5)).toBe(false);
  });

  it('leaves its own wrecks, hangars and parked aircraft clear of all places for helicopters, which reach both halves', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const taken = new Set([...map.fuel, ...built(map).flatMap(({ cells }) => cells)]);
      const places = placesOf(map);
      for (const place of places) for (const cell of wreckCells(place)) expect(taken.has(cell)).toBe(false);
      expect(new Set(places.map(corner)).size).toBe(4);
    }
  });

  it.each(['easy', 'hard', 'hell'] as const)('comes to an end in 20 scripted matches on %s', (difficulty) => {
    let bombs = 0;
    for (const seed of SEEDS) {
      const { sim, events } = playScript({
        playerVehicle: SELECTABLE[seed % SELECTABLE.length], computerVehicle: SELECTABLE[(seed * 3 + 1) % SELECTABLE.length], map: 'airport', seed, difficulty,
      });
      expect([seed, sim.state.phase, sim.state.winner !== null]).toEqual([seed, 'over', true]);
      expect(sim.state.helicopters!.up.length).toBeLessThanOrEqual(HELICOPTERS_MAX);
      bombs += events.filter((e) => e.type === 'salvoLanded').length;
    }
    expect(bombs).toBeGreaterThan(SEEDS.length);
  }, 60_000);

  it('has one fuel tank in each parking lot and one in the middle of the runway', () => {
    for (const seed of SEEDS) {
      expect(world(seed).fuel).toEqual([cellOf(58, 8), cellOf(32, 20), cellOf(5, 31)]);
    }
  });

  it('lets the widest vehicle drive from start to start and from each to every tank, for 200 seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      const { terrain, fuel, starts } = map;
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      const fits = standing(terrain, WIDEST);
      for (const cell of fuel) {
        expect(fits(xOf(cell), zOf(cell)), `seed ${seed}: ${xOf(cell)}, ${zOf(cell)}`).toBe(true);
        for (const { x, z } of [starts!.first, starts!.second]) {
          expect(pathExists(terrain, cellAt(x, z), cell, WIDEST), `seed ${seed}: ${xOf(cell)}, ${zOf(cell)}`).toBe(true);
        }
      }
    }
  }, 60_000);

  it('is the same for the same seed, and not for another', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(world(1).terrain.height).not.toEqual(world(2).terrain.height);
    expect(airport(mulberry32(1)).fuel).toEqual(airport(mulberry32(2)).fuel);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'airport', seed: 1 }).state.map).toBe('airport');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'airport', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 120_000);
});
