import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, type VehicleId, type VehicleState } from '../src/contract';
import type { Kit } from '../src/render/outskirts';
import { THEMES } from '../src/render/themes';
import { LOUVRE, PYRAMID, SEINE, TOWER } from '../src/render/themes/paris';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import {
  ARC, ATTIC, BITES, CORNERS, HAUNCH, LAWN, PARASOL_COLUMNS, PARASOL_ROWS, PASSAGE, PIERS, STOREYS, TABLE_ROWS, TANKS, TREE_ROWS, VAULT,
} from '../src/sim/maps/paris';
import { mulberry32 } from '../src/sim/rng';
import { HEADROOM } from '../src/sim/roof';
import { cellAt, generateMap, isTree, nearStart, pathExists, startsConnected, startsOf } from '../src/sim/terrain';
import { createVehicle, drive, refreshVehicle } from '../src/sim/vehicle';
import { ofType, type Spot, throwOnto } from './helpers';
import { nextTurn } from './range';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
type Area = readonly [x0: number, x1: number, z0: number, z1: number];
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const CELLS = Array.from({ length: MAP_W * MAP_D }, (_, c) => c);
const within = ([x0, x1, z0, z1]: Area) => (c: number) => xOf(c) >= x0 && xOf(c) <= x1 && zOf(c) >= z0 && zOf(c) <= z1;
const cellsOf = (area: Area) => CELLS.filter(within(area));
const world = (seed: number) => generateMap('paris', mulberry32(seed));
const sorted = (cells: readonly number[]) => [...cells].sort((a, b) => a - b);

/** Over the top of the arch, in the middle of it. */
const ONTO = { x: 32, y: OPEN_GROUND + ATTIC + 0.6, z: 20.5 };

const put = (v: VehicleState, x: number, z: number, duel: Duel) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, duel.state.terrain);
};

/** A match of two who stand far from the arch. */
const duelOn = (seed = 1): Duel => createDuel({
  seed, map: 'paris', playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' },
});
/** So many shells onto one place, the two in turns, `from` so many that have been fired; all that comes of them. */
function hit(duel: Duel, times: number, from = 0, spot: Spot = ONTO) {
  const events: ReturnType<typeof throwOnto> = [];
  for (let n = from; n < from + times; n++) events.push(...throwOnto(duel, n % 2 === 0 ? 'player' : 'computer', [spot]));
  return events;
}
const heights = (duel: Duel, cells: readonly number[]) => [...new Set(cells.map((c) => duel.state.terrain.height[c]))];

describe('Paris', () => {
  it('has a lawn from start to start with the arch over its middle, and a way for the widest vehicle, for 100 seeds', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const map = world(seed);
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      const { player, computer } = startsOf(map);
      for (const { x, z } of [player, computer]) expect(map.terrain.kind[cellAt(x, z)]).toBe(Block.Grass);
      expect((player.x + computer.x) / 2).toBe((ARC[0] + ARC[1] + 1) / 2);
    }
  }, 60_000);

  it('keeps all that stands or hangs more than 5 blocks from the starts', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      for (const c of CELLS.filter((c) => nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5))) {
        expect([map.terrain.height[c], map.terrain.roof!.top[c]], `${seed}: ${c}`).toEqual([OPEN_GROUND, 0]);
      }
    }
  });

  it('has the arch of two solid piers and an open way between them, lower at its sides', () => {
    for (const seed of SEEDS) {
      const { terrain, ground } = world(seed);
      for (const c of PIERS.flatMap(cellsOf)) {
        expect([ground[c], terrain.roof!.bottom[c], terrain.roof!.top[c]], `${seed}: ${c}`)
          .toEqual([OPEN_GROUND - 1, OPEN_GROUND, OPEN_GROUND + ATTIC]);
      }
      for (const c of cellsOf(PASSAGE)) {
        const side = zOf(c) === PASSAGE[2] || zOf(c) === PASSAGE[3];
        expect([ground[c], terrain.roof!.bottom[c], terrain.roof!.top[c]], `${seed}: ${c}`)
          .toEqual([OPEN_GROUND, OPEN_GROUND + (side ? HAUNCH : VAULT), OPEN_GROUND + ATTIC]);
      }
    }
  });

  it('keeps the random cover off the line from start to start through the arch', () => {
    for (const seed of SEEDS) {
      const covered = world(seed).cover.flatMap(({ cells }) => cells);
      expect(covered.filter(within([LAWN[0], LAWN[1], PASSAGE[2] - 1, PASSAGE[3] + 1])), `seed ${seed}`).toEqual([]);
    }
  });

  it('has room for every vehicle under the arch, and each drives through it, but none through a pier', () => {
    const { terrain } = world(1);
    expect(HAUNCH).toBeGreaterThanOrEqual(HEADROOM);
    for (const id of Object.keys(VEHICLES) as VehicleId[]) {
      const other = { ...createVehicle('computer', 'mortar', terrain), x: -50, z: -50 };
      const driven = (z: number) => {
        const v = { ...createVehicle('player', id, terrain), x: ARC[0] - 3.5, z };
        for (let i = 0; i < 1200 && v.x < ARC[1] + 4; i++) drive(v, other, terrain, 1, 0, 1 / 60);
        return v.x;
      };
      for (const z of [19, 20.5, 21]) expect(driven(z), `${id} at ${z}`).toBeGreaterThanOrEqual(ARC[1] + 4);
      for (const pier of PIERS) expect(driven(pier[2] + 1.5), `${id} into a pier`).toBeLessThan(ARC[0]);
    }
  });

  it('lets a flat shot through the way, stops it at a pier, and stops one that comes down from above', () => {
    const struck = (spot: Spot) => ofType(throwOnto(duelOn(), 'player', [spot]), 'impact')[0]?.pos;
    const flat = (z: number) => struck({ x: ARC[0] - 1, y: OPEN_GROUND + 3, z, vel: { x: 20, y: 0, z: 0 } });
    expect(flat(20.5)!.x).toBeGreaterThan(ARC[1] + 1);
    for (const pier of PIERS) expect(flat(pier[2] + 1.5)!.x).toBeLessThanOrEqual(ARC[0] + 0.2);
    expect(struck(ONTO)!.y).toBeGreaterThanOrEqual(OPEN_GROUND + ATTIC - 0.2);
  });

  it('has 6 points: a corner of a pier out with the 4th, and all of it down with the 6th', () => {
    const duel = duelOn();
    const { state } = duel;
    expect([...new Set(state.terrain.roof!.slabs.map((slab) => slab.points))]).toEqual([6]);
    const first = hit(duel, 3);
    expect(ofType(first, 'slabHit').length).toBeGreaterThan(0);
    expect([ofType(first, 'slabFell'), ofType(first, 'dropStage')]).toEqual([[], []]);
    const fourth = hit(duel, 1, 3);
    const fell = ofType(fourth, 'slabFell');
    expect(fell).toHaveLength(1);
    expect(BITES.map(cellsOf)).toContainEqual(fell[0].cells);
    expect([ofType(fourth, 'damage'), ofType(fourth, 'dropStage').map((e) => e.stage)]).toEqual([[], [1]]);
    expect(ofType(hit(duel, 1, 4), 'dropStage')).toEqual([]);
    expect(state.terrain.roof!.slabs.length).toBeGreaterThan(0);
    expect(ofType(hit(duel, 1, 5), 'dropStage').map((e) => e.stage)).toEqual([2]);
    expect(state.terrain.roof!.slabs).toEqual([]);
  });

  it('takes the corner from each of the four places by chance', () => {
    const seen = new Set<number>();
    for (let seed = 1; seed <= 100; seed++) {
      const { slabs } = world(seed).terrain.roof!;
      seen.add(BITES.findIndex((area) => slabs.some((slab) => slab.cells.join() === cellsOf(area).join())));
    }
    expect(sorted([...seen])).toEqual([0, 1, 2, 3]);
  });

  it('comes down as a wide heap of rubble that closes the middle of the lawn, with ways around it', () => {
    const duel = duelOn();
    hit(duel, 6);
    expect(heights(duel, cellsOf(ARC))).toEqual([OPEN_GROUND + 2]);
    expect(cellsOf(ARC).every((c) => duel.state.terrain.kind[c] === Block.Rubble)).toBe(true);
    expect(startsConnected({ ...world(1), terrain: duel.state.terrain })).toBe(true);
    // No way leads over the heap.
    const beside = within([ARC[0], ARC[1], 0, MAP_D - 1]);
    const walled = { ...duel.state.terrain, height: duel.state.terrain.height.map((h, c) => (beside(c) && !within(ARC)(c) ? 255 : h)) };
    expect(pathExists(walled, cellOf(20, 20), cellOf(44, 20), WIDEST)).toBe(false);
  });

  it.each([['in the middle', 20.5], ['at a side', 17.5]])('kills who is under it %s as it falls, and not before', (_name, z) => {
    const duel = duelOn();
    put(duel.state.computer, 32, z, duel);
    // From above: the arch shields what is under it.
    expect(ofType(hit(duel, 5), 'damage')).toEqual([]);
    expect(duel.state.computer.hp).toBe(duel.state.computer.maxHp);
    const last = hit(duel, 1, 5);
    expect(ofType(last, 'damage').map(({ side, cause }) => [side, cause])).toEqual([['computer', 'crushed']]);
    expect(duel.state.computer.hp).toBe(0);
    // Lost as it came down, it has not kept the heap from standing.
    expect([heights(duel, cellsOf(PASSAGE)), heights(duel, PIERS.flatMap(cellsOf))]).toEqual([[OPEN_GROUND + 2], [OPEN_GROUND + 2]]);
  });

  it('leaves only flat rubble when a vehicle stands against it as it falls, and does that one no harm', () => {
    const duel = duelOn();
    put(duel.state.computer, ARC[1] + 2, 20.5, duel);
    hit(duel, 6);
    expect(duel.state.computer.hp).toBe(duel.state.computer.maxHp);
    expect([heights(duel, cellsOf(PASSAGE)), heights(duel, PIERS.flatMap(cellsOf))]).toEqual([[OPEN_GROUND], [OPEN_GROUND - 1]]);
  });

  it('keeps all the points of the arch through its fireworks, which never come down on it', () => {
    const duel = duelOn();
    const arch = new Set(cellsOf(ARC));
    let came = 0;
    for (let n = 0; n < 24; n++) {
      for (const { cells, fires } of ofType(nextTurn(duel), 'salvoLanded')) {
        came++;
        expect([fires, cells.some((c) => arch.has(c)), cells.every(within(LAWN))]).toEqual([true, false, true]);
      }
    }
    expect(came).toBeGreaterThan(2);
    expect(duel.save().lost.every((points) => points === 0)).toBe(true);
    expect(world(1).barrages!.map(({ id, shells, rounds }) => [id, shells, rounds])).toEqual([['fireworks', 3, [2, 4]]]);
  });

  it('has a fuel tank near each start and one under the arch', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.fuel).toEqual(TANKS.map(([x, z]) => cellOf(x, z)));
      const { player, computer } = startsOf(map);
      for (const [n, { x, z }] of [[0, player], [2, computer]] as const) {
        const far = Math.hypot(TANKS[n][0] + 0.5 - x, TANKS[n][1] + 0.5 - z);
        expect(far).toBeGreaterThanOrEqual(6);
        expect(far).toBeLessThanOrEqual(10);
      }
      expect(within(PASSAGE)(map.fuel[1])).toBe(true);
      for (const cell of map.fuel) expect(pathExists(map.terrain, cellAt(player.x, player.z), cell, WIDEST), `${seed}: ${cell}`).toBe(true);
    }
  });

  it('has houses of one height in the four corners, rows of trees along the lawn and cafés before the houses', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      for (const c of CORNERS.flatMap(cellsOf)) expect(map.terrain.height[c] - OPEN_GROUND).toBe(STOREYS);
      for (const z of TREE_ROWS) expect(cellsOf([0, MAP_W - 1, z, z]).filter((c) => isTree(map, c))).toHaveLength(14);
      const of = (wanted: string) => sorted(map.scenery!.filter(({ kind }) => kind === wanted).map(({ cell }) => cell));
      const rows = (all: readonly number[]) => sorted(all.flatMap((z) => PARASOL_COLUMNS.map((x) => cellOf(x, z))));
      expect([of('parasol'), of('cafeTable')]).toEqual([rows(PARASOL_ROWS), rows(TABLE_ROWS)]);
      expect(map.scenery).toHaveLength(32);
      for (const { cell } of map.scenery!) expect([map.terrain.height[cell], map.terrain.roof!.top[cell]]).toEqual([OPEN_GROUND, 0]);
    }
  });

  it('keeps the ways from start to start open with its cafés, for 50 seeds', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const map = world(seed);
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      expect(map.scenery, `seed ${seed}`).toHaveLength(32);
    }
  }, 60_000);

  it('has a table and a parasol fall when a vehicle drives over them, which they neither stop nor harm', () => {
    const duel = duelOn();
    const { state } = duel;
    // Up the first column, which has no tree before it, to the houses.
    const x = PARASOL_COLUMNS[0];
    put(state.player, x + 0.5, 10.5, duel);
    const wheels = [...state.player.wheelsHit];
    const events = Array.from({ length: 240 }, () => duel.step(1 / 60, { player: { x: 0, z: -1 }, computer: { x: 0, z: 0 } })).flat();
    expect(ofType(events, 'sceneryBroken')).toEqual([[TABLE_ROWS[0], 'cafeTable'], [PARASOL_ROWS[0], 'parasol']].map(([z, kind]) => (
      { type: 'sceneryBroken', side: 'player', cell: cellOf(x, z as number), kind, cause: 'vehicle' }
    )));
    expect(state.player.z).toBeLessThan(TABLE_ROWS[0] + 0.5); // on past the middle of the table
    expect([state.player.hp, state.player.wheelsHit]).toEqual([state.player.maxHp, wheels]);
  });

  it.each(['parasol', 'cafeTable'] as const)('has a %s fall when it is hit, which is no cover', (kind) => {
    const duel = duelOn();
    const row = kind === 'parasol' ? PARASOL_ROWS[0] : TABLE_ROWS[0];
    const cell = cellOf(PARASOL_COLUMNS[1], row);
    const events = throwOnto(duel, 'player', [{ x: xOf(cell) + 0.5, y: 8, z: row + 0.5 }]);
    expect(ofType(events, 'sceneryBroken').map((e) => e.cell)).toContain(cell);
    // The shell went on through it to the ground.
    expect(ofType(events, 'impact')[0].pos.y).toBeLessThanOrEqual(OPEN_GROUND + 0.2);
    expect(ofType(events, 'damage')).toEqual([]);
  });

  it('is the same for the same seed, and others differ', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(world(1).terrain.height).not.toEqual(world(2).terrain.height);
  });

  it('is a clear night, with the palace on the left, the river along the bottom and the tower beyond it', () => {
    const { weather, mood, look, land, dress } = THEMES.paris;
    expect([weather, look?.weathering]).toEqual(['clear', undefined]);
    expect(mood[0] & 0xff).toBeLessThan(0x80); // a dark blue sky
    const noise = { fine: true, seed: 1, snow: false, chance: () => 0.5 };
    const edge = { kind: Block.Concrete, h: OPEN_GROUND };
    expect(land(30, SEINE.z0 + 3, SEINE.z0 + 3 - MAP_D, edge, noise).kind).toBe(Block.Water);
    expect([LOUVRE.x < 0, PYRAMID.x < 0, TOWER.x > MAP_W / 2, TOWER.z > SEINE.z1]).toEqual([true, true, true, true]);
    // Nothing of the picture is over the field.
    const over: number[] = [];
    dress({
      ...noise, ground: () => OPEN_GROUND, flat() {}, stops() {},
      box: (x0: number, x1: number, _y0: number, _y1: number, z0: number, z1: number) => {
        if (x1 > 0 && x0 < MAP_W && z1 > 0 && z0 < MAP_D) over.push(x0);
      },
    } as Kit);
    expect(over).toEqual([]);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'paris', seed: 1 }).state.map).toBe('paris');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'paris', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 120_000);
});
