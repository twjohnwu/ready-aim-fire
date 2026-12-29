import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W } from '../src/contract';
import { CLEAR } from '../src/render/outskirts';
import { outBy } from '../src/render/beyond';
import { Res } from '../src/render/res';
import { Surround } from '../src/render/surround';
import { THEMES } from '../src/render/themes';
import { createDuel, createSim, VEHICLES } from '../src/sim';
import { pointsOf } from '../src/sim/collapse';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import {
  CAR, CROSSING_TANK, GARBAGE_TRUCK, MAIN_ROAD, SIDE_ROAD, STALL, STALLS, STATIONS, taipei, TEMPLE,
} from '../src/sim/maps/taipei';
import { mulberry32 } from '../src/sim/rng';
import {
  cellAt, generateMap, type GeneratedMap, nearStart, pathExists, standing, startsConnected,
} from '../src/sim/terrain';
import { ofType, throwOnto } from './helpers';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const world = (seed: number) => generateMap('taipei', mulberry32(seed));
const TANKS = [...STATIONS, CROSSING_TANK].map(([x, z]) => cellOf(x, z)).sort((a, b) => a - b);

/** The structures that are of one kind and height. */
const of = (map: GeneratedMap, kind: Block, high: number) => map.buildings.filter(({ cells }) => (
  map.terrain.kind[cells[0]] === kind && map.terrain.height[cells[0]] === OPEN_GROUND + high
));
const stallsOf = (map: GeneratedMap) => of(map, Block.Sand, STALL.high);

describe('Taipei', () => {
  it('has a main road from left to right with a start at each end, and a side road across it', () => {
    for (const seed of SEEDS) {
      const { starts, terrain } = world(seed);
      expect(starts).toEqual({ first: { x: 7.5, z: 19.5 }, second: { x: 56.5, z: 20.5 } });
      for (const { z } of [starts!.first, starts!.second]) expect(z > MAIN_ROAD[0] && z < MAIN_ROAD[1] + 1).toBe(true);
      for (let z = 0; z < MAP_D; z++) {
        for (let x = SIDE_ROAD[0]; x <= SIDE_ROAD[1]; x++) {
          expect([terrain.kind[cellOf(x, z)], terrain.height[cellOf(x, z)]], `${seed}: ${x}, ${z}`).toEqual([Block.Road, OPEN_GROUND]);
        }
      }
    }
  });

  it('keeps everything that stands 5 blocks off the starts, and the side road free', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.cover.flatMap(({ cells }) => cells).filter((c) => xOf(c) >= SIDE_ROAD[0] && xOf(c) <= SIDE_ROAD[1]), `seed ${seed}`).toEqual([]);
      for (let c = 0; c < map.terrain.height.length; c++) {
        if (nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5)) expect(map.terrain.height[c], `${seed}: ${c}`).toBe(map.ground[c]);
      }
    }
  });

  it('has night market stalls north-west and south-east, 1 by 2 cells and as high as a car', () => {
    for (const seed of SEEDS) {
      const stalls = stallsOf(world(seed));
      for (const west of [true, false]) {
        const here = stalls.filter(({ cells }) => (xOf(cells[0]) < SIDE_ROAD[0]) === west);
        expect(here.length, `seed ${seed}`).toBeGreaterThanOrEqual(STALLS[0]);
        expect(here.length, `seed ${seed}`).toBeLessThanOrEqual(STALLS[1]);
        for (const { cells } of here) {
          expect(cells.length).toBe(STALL.long);
          expect(zOf(cells[0]) < MAIN_ROAD[0]).toBe(west);
        }
      }
    }
  });

  it('has three parked cars and the garbage truck on the main road, each with the points of a building', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const cars = of(map, Block.Metal, 2);
      const trucks = of(map, Block.Stone, 3);
      expect(cars.map(({ cells }) => cells.length), `seed ${seed}`).toEqual([CAR.long * CAR.wide, CAR.long * CAR.wide, CAR.long * CAR.wide]);
      expect(trucks.map(({ cells }) => cells.length)).toEqual([GARBAGE_TRUCK.long * GARBAGE_TRUCK.wide]);
      for (const one of [...cars, ...trucks]) {
        expect(one.cells.every((c) => zOf(c) >= MAIN_ROAD[0] && zOf(c) <= MAIN_ROAD[1])).toBe(true);
        expect(pointsOf(one)).toBe(3);
      }
    }
  });

  it('brings a stall down with one Shell', () => {
    const duel = createDuel({ seed: 1, map: 'taipei', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    for (const one of stallsOf(world(1))) expect(pointsOf(one)).toBe(1);
    const [stall] = stallsOf(world(1));
    const at = { x: xOf(stall.cells[0]) + 0.5, y: duel.state.terrain.height[stall.cells[0]] + 0.01, z: zOf(stall.cells[0]) + 0.5 };
    expect(ofType(throwOnto(duel, 'player', [at]), 'collapse').length).toBeGreaterThanOrEqual(1);
    for (const c of stall.cells) {
      expect(duel.state.terrain.kind[c]).toBe(Block.Rubble);
      expect(duel.state.terrain.height[c]).toBeLessThan(OPEN_GROUND + STALL.high);
    }
  });

  it('brings a car down with the third Shell and no sooner', () => {
    const duel = createDuel({ seed: 1, map: 'taipei', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    const [car] = of(world(1), Block.Metal, 2);
    const at = () => ({ x: xOf(car.cells[1]) + 0.5, y: duel.state.terrain.height[car.cells[1]] + 0.01, z: zOf(car.cells[1]) + 0.5 });
    const fallen: number[] = [];
    for (const side of ['player', 'computer', 'player'] as const) fallen.push(ofType(throwOnto(duel, side, [at()]), 'collapse').length);
    expect(fallen).toEqual([0, 0, 1]);
  });

  it('has a temple north-east, and flats and shops in the two other blocks', () => {
    const [x0, x1, z0, z1] = TEMPLE;
    for (const seed of SEEDS) {
      const map = world(seed);
      const hall = map.buildings.find(({ cells }) => cells.includes(cellOf(x0, z0)))!;
      expect(hall.cells.length).toBe((x1 - x0 + 1) * (z1 - z0 + 1));
      expect(map.terrain.kind[cellOf(x0, z0)]).toBe(Block.Brick);
      const houses = map.buildings.filter(({ cells }) => map.terrain.kind[cells[0]] === Block.Concrete);
      for (const [west, north] of [[false, true], [true, false]]) {
        expect(houses.filter(({ cells }) => (xOf(cells[0]) < SIDE_ROAD[0]) === west && (zOf(cells[0]) < MAIN_ROAD[0]) === north).length).toBeGreaterThan(5);
      }
    }
  });

  it('has a fuel tank at the station of each block and one at the crossing, which the widest vehicle drives to, for 100 seeds', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { terrain, fuel, starts } = world(seed);
      expect(fuel).toEqual(TANKS);
      const fits = standing(terrain, WIDEST);
      for (const cell of fuel) {
        expect(fits(xOf(cell), zOf(cell)), `seed ${seed}: ${xOf(cell)}, ${zOf(cell)}`).toBe(true);
        for (const { x, z } of [starts!.first, starts!.second]) {
          expect(pathExists(terrain, cellAt(x, z), cell, WIDEST), `seed ${seed}: ${xOf(cell)}, ${zOf(cell)}`).toBe(true);
        }
      }
      expect(startsConnected(world(seed)), `seed ${seed}`).toBe(true);
    }
  }, 60_000);

  it('has the scooters on its side road alone, no train, and fires nothing at itself', () => {
    const b = taipei(mulberry32(1));
    expect([b.tracks.map(({ kind, lanes }) => [kind, lanes]), b.barrages]).toEqual([[['scooters', SIDE_ROAD]], []]);
  });

  it('is the same for the same seed, and others differ', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(world(1).terrain.height).not.toEqual(world(2).terrain.height);
  });

  it('is rainy and dark, with Taipei 101 behind the field to the north-east', () => {
    const { weather, landmarks, mood } = THEMES.taipei;
    expect(weather).toBe('rain');
    expect(mood[0] & 0xff0000).toBeLessThan(0x600000);
    const [tower] = landmarks!;
    expect(tower.x > MAP_W / 2 && tower.z < 0 && outBy(tower.x, tower.z) > CLEAR).toBe(true);
  });

  it.each(['high', 'low'] as const)('has surroundings on %s quality within the budget, nothing tall by the border and the tower as listed', (quality) => {
    const res = new Res();
    const map = world(7);
    const surround = new Surround(res, quality);
    surround.load('taipei', map.terrain);
    surround.group.updateMatrixWorld(true);
    const meshes = surround.group.children as THREE.Mesh[];
    expect(meshes.reduce((n, m) => n + m.geometry.index!.count / 3, 0)).toBeLessThanOrEqual(quality === 'high' ? 60000 : 15000);
    for (let z = -CLEAR + 0.5; z < MAP_D + CLEAR; z++) {
      for (let x = -CLEAR + 0.5; x < MAP_W + CLEAR; x++) {
        if (x < 0 || z < 0 || x >= MAP_W || z >= MAP_D) expect(surround.top(x, z), `${x}, ${z}`).toBeLessThanOrEqual(6);
      }
    }
    for (const { x, z, top } of THEMES.taipei.landmarks!) {
      let highest = 0;
      for (let a = -6; a <= 6; a += 0.5) for (let b = -6; b <= 6; b += 0.5) highest = Math.max(highest, surround.top(x + a, z + b));
      expect(highest).toBeLessThanOrEqual(top);
      expect(highest).toBeGreaterThan(top * 0.7);
    }
    res.dispose();
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'taipei', seed: 1 }).state.map).toBe('taipei');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'taipei', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 240_000);
});
