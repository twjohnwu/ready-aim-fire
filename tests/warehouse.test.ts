import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, type Scenery, type VehicleId, type VehicleState } from '../src/contract';
import { KIT } from '../src/render/kit';
import type { Kit } from '../src/render/outskirts';
import { THEMES } from '../src/render/themes';
import { isSea, JIB, SLINGS } from '../src/render/themes/warehouse';
import { isCopyOf, type MatchSetup, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { FUEL_MAX } from '../src/sim/fuel';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import {
  CARGO, CONTAINER, DROPPED, HEAPS, LOOSE, LOTS, PARKED, PORT, QUAY_STACKS, SHIP, TUNNEL, warehouse, WAYS,
} from '../src/sim/maps/warehouse';
import { mulberry32 } from '../src/sim/rng';
import { HEADROOM } from '../src/sim/roof';
import { cellAt, generateMap, type GeneratedMap, nearStart, pathExists, standing, startsConnected } from '../src/sim/terrain';
import { createVehicle, drive, refreshVehicle } from '../src/sim/vehicle';
import { ofType, throwOnto } from './helpers';
import { playScript, SELECTABLE } from './script';
import { copyOf } from './tamper';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
type Area = readonly [x0: number, x1: number, z0: number, z1: number];
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const CELLS = Array.from({ length: MAP_W * MAP_D }, (_, c) => c);
const within = ([x0, x1, z0, z1]: Area) => (c: number) => xOf(c) >= x0 && xOf(c) <= x1 && zOf(c) >= z0 && zOf(c) <= z1;
const cellsOf = (area: Area) => CELLS.filter(within(area));
const world = (seed: number) => generateMap('warehouse', mulberry32(seed));
const TANKS = DROPPED.map(([x, z]) => cellOf(x, z));
const CARGO_CELLS = CARGO.map(([x, z]) => cellsOf([x, x + 1, z, z + 1]));
const HEAP_CELLS = HEAPS.map(([x0, x1]) => cellsOf([x0, x1, SHIP[2], SHIP[3]]));
const GAP: Area = [HEAPS[0][1] + 1, HEAPS[1][0] - 1, SHIP[2], SHIP[3]];
/** Everything on the columns of the tunnel, by the side of it. */
const beside = { north: within([TUNNEL[0], TUNNEL[1], 0, TUNNEL[2] - 1]), tunnel: within(TUNNEL), south: within([TUNNEL[0], TUNNEL[1], TUNNEL[3] + 1, MAP_D - 1]) };
const underShip = within(SHIP);

/** The terrain with these cells walled off. */
const without = ({ terrain }: Pick<GeneratedMap, 'terrain'>, gone: (cell: number) => boolean) => (
  { ...terrain, height: terrain.height.map((h, c) => (gone(c) ? 255 : h)) }
);
const startCells = ({ starts }: GeneratedMap) => [starts!.first, starts!.second].map(({ x, z }) => cellAt(x, z));

/** The steps of the shortest way of the widest vehicle from start to start; Infinity when there is none. */
function wayLong(map: GeneratedMap, gone: (cell: number) => boolean): number {
  const fits = standing(without(map, gone), WIDEST);
  const [from, to] = startCells(map);
  const steps = new Map([[from, 0]]);
  for (const [cell, n] of steps) { // grows as it goes
    if (cell === to) return n;
    const [x, z] = [xOf(cell), zOf(cell)];
    for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
      const next = cellOf(nx, nz);
      if (nx >= 0 && nx < MAP_W && nz >= 0 && nz < MAP_D && !steps.has(next) && fits(nx, nz)) steps.set(next, n + 1);
    }
  }
  return Infinity;
}

const put = (v: VehicleState, x: number, z: number, duel: Duel) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, duel.state.terrain);
};

/** A match of two who stand far from the ship. */
function duelOn(seed = 1): Duel {
  const duel = createDuel({
    seed, map: 'warehouse', playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' },
  });
  expect(duel.state.terrain.roof!.slabs).toHaveLength(2);
  return duel;
}
/** A little over the ship, in the middle of it; and over the wreck, between its heaps to come. */
const ONTO = { x: 48.5, y: OPEN_GROUND + 8.6, z: 14.5 };
const ONTO_WRECK = { ...ONTO, y: OPEN_GROUND + 4.6 };

describe('Warehouse', () => {
  it('starts the player in the west and the computer in the south-east, with nothing standing or hanging within 5 blocks', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.starts).toEqual({ first: { x: 10.5, z: 20.5 }, second: { x: 54.5, z: 29.5 } });
      expect([map.starts!.second.z > MAP_D / 2, map.starts!.second.x - map.starts!.first.x]).toEqual([true, 44]);
      const { roof, height, kind } = map.terrain;
      const later = new Set(map.buildings.flatMap(({ cells, rises }) => (rises ? cells : [])));
      for (const c of CELLS.filter((c) => nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5))) {
        expect([height[c], kind[c] === Block.Water, roof!.top[c], later.has(c)], `${seed}: ${c}`).toEqual([OPEN_GROUND, false, 0, false]);
      }
    }
  });

  it('has the port along its western edge, five buildings of three points each', () => {
    for (const seed of SEEDS) {
      const { terrain, buildings } = world(seed);
      for (const { area, kind, high } of PORT) {
        const cells = cellsOf(area);
        const building = buildings.find((b) => b.cells.includes(cells[0]))!;
        expect([...building.cells].sort((a, b) => a - b)).toEqual(cells);
        expect([building.points, new Set(cells.map((c) => terrain.kind[c]))]).toEqual([undefined, new Set([kind])]);
        const rise = terrain.height[cells[0]] - OPEN_GROUND;
        expect(rise).toBeGreaterThanOrEqual(high[0]);
        expect(rise).toBeLessThanOrEqual(high[1]);
      }
    }
    const rows = new Set(PORT.flatMap(({ area }) => cellsOf(area).map(zOf)));
    expect(rows.size).toBeGreaterThan(MAP_D * 0.8);
  });

  it('has a tunnel of stacks on the line between the starts, eight long, under a roof of three points', () => {
    const [x0, x1, z0, z1] = TUNNEL;
    expect([x1 - x0 + 1, z1 - z0 + 1]).toEqual([8, 5]);
    for (const seed of SEEDS) {
      const { terrain, starts } = world(seed);
      for (const x of [x0, x1]) {
        const share = (x + 0.5 - starts!.first.x) / (starts!.second.x - starts!.first.x);
        const z = starts!.first.z + (starts!.second.z - starts!.first.z) * share;
        expect([z > z0, z < z1 + 1]).toEqual([true, true]);
      }
      const slab = terrain.roof!.slabs.find(({ model }) => !model)!;
      expect([slab.cells, slab.bottom, slab.top, slab.points, slab.left]).toEqual([cellsOf(TUNNEL), OPEN_GROUND + 4, OPEN_GROUND + 6, 3, 3]);
      for (let x = x0; x <= x1; x++) {
        for (const z of [z0 - 2, z0 - 1, z1 + 1, z1 + 2]) {
          expect([terrain.kind[cellOf(x, z)], terrain.height[cellOf(x, z)] >= slab.bottom]).toEqual([Block.Metal, true]);
        }
        for (let z = z0; z <= z1; z++) expect(terrain.height[cellOf(x, z)]).toBe(OPEN_GROUND);
      }
    }
  });

  it('leaves the widest vehicle a way through the tunnel, a longer one on each side of it, and a longer one still around the ship, for 200 seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      const through = wayLong(map, (c) => beside.north(c) || beside.south(c));
      const south = wayLong(map, (c) => beside.north(c) || beside.tunnel(c));
      const north = wayLong(map, (c) => beside.south(c) || beside.tunnel(c));
      const aroundShip = wayLong(map, (c) => beside.south(c) || beside.tunnel(c) || underShip(c));
      const say = `seed ${seed}: ${[through, south, north, aroundShip]}`;
      expect(through, say).toBeLessThan(south);
      expect(through, say).toBeLessThan(north);
      expect(south, say).toBeLessThan(Infinity);
      expect(north, say).toBeLessThan(aroundShip - 10); // under it is the short way
      expect(aroundShip, say).toBeLessThan(Infinity);
      expect(startsConnected(map), say).toBe(true);
    }
    // No way leads over the top of what is walled off, however wide that is.
    const map = world(1);
    expect(wayLong(map, (c) => xOf(c) >= 20 && xOf(c) < 28)).toBe(Infinity);
  }, 120_000);

  it('has room for every vehicle under the roof and under the ship, and each drives through under both', () => {
    const map = world(1);
    const { terrain } = map;
    for (const { bottom } of terrain.roof!.slabs) expect(bottom - OPEN_GROUND).toBeGreaterThanOrEqual(HEADROOM);
    for (const id of Object.keys(VEHICLES) as VehicleId[]) {
      const other = { ...createVehicle('computer', 'mortar', terrain), x: -50, z: -50 };
      for (const [[x0, x1, z0, z1], model] of [[TUNNEL, undefined], [SHIP, 'hangingShip']] as const) {
        expect(terrain.roof!.slabs.find((slab) => slab.cells.includes(cellOf(x0, z0)))!.model).toBe(model);
        const v = { ...createVehicle('player', id, terrain), x: x0 - 2.5, z: (z0 + z1 + 1) / 2 };
        for (let i = 0; i < 1200 && v.x < x1 + 3; i++) drive(v, other, terrain, 1, 0, 1 / 60);
        expect(v.x, `${id} under ${model ?? 'the roof'}`).toBeGreaterThanOrEqual(x1 + 3);
      }
    }
  });

  it('hangs the ship in the north-east, 14 by 5 cells, over open ground, with its cargo to come under it', () => {
    const [x0, x1, z0, z1] = SHIP;
    expect([x1 - x0 + 1, z1 - z0 + 1, x0 > MAP_W / 2, z1 < MAP_D / 2]).toEqual([14, 5, true, true]);
    for (const seed of SEEDS) {
      const { terrain, ground, buildings, fuel } = world(seed);
      const slab = terrain.roof!.slabs.find(({ model }) => model === 'hangingShip')!;
      expect([slab.cells, slab.bottom, slab.top]).toEqual([cellsOf(SHIP), OPEN_GROUND + 4, OPEN_GROUND + 8]);
      expect(buildings.filter(({ rises }) => rises?.from === 1).map(({ cells }) => cells)).toEqual(CARGO_CELLS);
      expect(CARGO_CELLS.flat().every(underShip)).toBe(true);
      expect(TANKS.some((c) => underShip(c) || fuel.includes(c))).toBe(false);
      const over = [...terrain.roof!.slabs.flatMap(({ cells }) => cells), ...buildings.flatMap(({ cells, rises }) => (rises ? cells : [])), ...TANKS];
      for (const c of over) expect([terrain.kind[c] === Block.Water, terrain.height[c], ground[c]], `${seed}: ${c}`).toEqual([false, OPEN_GROUND, OPEN_GROUND]);
      expect([...terrain.kind].includes(Block.Water)).toBe(false);
    }
  });

  it('comes down in three stages: the cargo with two tanks, the ship onto it, and two heaps with a gap for the widest vehicle', () => {
    const duel = duelOn();
    const { state } = duel;
    const map = world(1);
    const usual = [...state.fuel];
    const isOpen = () => startsConnected({ ...map, terrain: state.terrain });
    const heights = (cells: readonly number[]) => [...new Set(cells.map((c) => state.terrain.height[c]))];

    const first = throwOnto(duel, 'player', [ONTO]);
    expect([ofType(first, 'dropStage').map(({ stage }) => stage), ofType(first, 'fuelDropped')]).toEqual([[1], [{ type: 'fuelDropped', cells: TANKS }]]);
    expect(heights(CARGO_CELLS.flat())).toEqual([OPEN_GROUND + 3]);
    expect(heights(cellsOf(SHIP).filter((c) => !CARGO_CELLS.flat().includes(c)))).toEqual([OPEN_GROUND]);
    expect([...state.fuel].sort((a, b) => a - b)).toEqual([...usual, ...TANKS].sort((a, b) => a - b));
    expect(state.fuel.length).toBeLessThanOrEqual(FUEL_MAX);
    expect(isOpen()).toBe(true);

    const second = throwOnto(duel, 'computer', [ONTO]);
    expect([ofType(second, 'dropStage').map(({ stage }) => stage), ofType(second, 'slabFell').map(({ cells }) => cells)]).toEqual([[2], [cellsOf(SHIP)]]);
    expect([heights(cellsOf(SHIP)), state.terrain.roof!.slabs.map(({ model }) => model)]).toEqual([[OPEN_GROUND + 4], [undefined]]);
    expect(isOpen()).toBe(true);

    const third = throwOnto(duel, 'player', [ONTO_WRECK]);
    expect(ofType(third, 'dropStage').map(({ stage }) => stage)).toEqual([3]);
    expect([heights(HEAP_CELLS.flat()), heights(cellsOf(GAP))]).toEqual([[OPEN_GROUND + 2], [OPEN_GROUND]]);
    expect(cellsOf(SHIP).every((c) => state.terrain.kind[c] === Block.Rubble)).toBe(true);
    expect(isOpen()).toBe(true);

    // The heaps block, and between them is a way from the north side to the quay.
    const only = without(state, (c) => zOf(c) >= SHIP[2] && zOf(c) <= SHIP[3] && !underShip(c));
    const [north, south] = [cellOf(49, 9), cellOf(50, 20)];
    expect(GAP[1] - GAP[0] + 1).toBe(5);
    expect(pathExists(only, north, south, WIDEST)).toBe(true);
    expect(pathExists(without({ terrain: only }, within(GAP)), north, south, WIDEST)).toBe(false);
  });

  it('lets no stack of the cargo stand when a vehicle is at any of the three, and all of them when none is', () => {
    const after = (x: number, z: number, id: VehicleId) => {
      const duel = duelOn();
      duel.state.computer.id = id;
      put(duel.state.computer, x, z, duel);
      throwOnto(duel, 'player', [ONTO]);
      return CARGO_CELLS.map((cells) => [...new Set(cells.map((c) => duel.state.terrain.height[c] - OPEN_GROUND))]);
    };
    for (const id of ['trebuchet', 'mortar'] as const) {
      for (const [x, z] of CARGO) expect(after(x + 1, z + 1, id), `${id} ${x}`).toEqual([[0], [0], [0]]);
      expect(after(CARGO[2][0] + 2 + 1.65, CARGO[2][1] + 1, id), id).toEqual([[0], [0], [0]]); // as near as the widest hull reaches
      expect(after(CARGO[2][0] + 2 + 1.75, CARGO[2][1] + 1, id), id).toEqual([[3], [3], [3]]);
    }
  });

  it('takes 1000 off who is under the cargo as it falls, and all of who is under the ship', () => {
    const under = (hits: number, x: number, z: number) => {
      const duel = duelOn();
      for (let n = 0; n < hits; n++) {
        if (n === hits - 1) put(duel.state.computer, x, z, duel);
        const events = throwOnto(duel, n % 2 === 0 ? 'player' : 'computer', [ONTO]);
        if (n === hits - 1) return ofType(events, 'damage').map(({ side, cause, amount }) => [side, cause, amount]);
      }
      return [];
    };
    const [x, z] = CARGO[1];
    expect(under(1, x + 1, z + 1)).toEqual([['computer', 'fell', 1000]]);
    expect(under(1, SHIP[0] + 5.5, SHIP[2] + 1.5)).toEqual([]); // between two stacks
    expect(under(2, SHIP[0] + 5.5, SHIP[2] + 1.5).map(([side, cause]) => [side, cause])).toEqual([['computer', 'crushed']]);
  });

  it('has 3 fuel tanks by the usual rule, and at most 5 with those of the ship', () => {
    for (const seed of SEEDS) expect(world(seed).fuel, `seed ${seed}`).toHaveLength(3);
    expect(3 + DROPPED.length).toBeLessThanOrEqual(FUEL_MAX);
  });

  it('has 9 to 12 loose stacks of one to three containers, each in a lot of its own and none on a way', () => {
    const [counts, layers] = [new Set<number>(), new Set<number>()];
    for (let seed = 1; seed <= 100; seed++) {
      const map = world(seed);
      const covered = new Set(map.cover.flatMap(({ cells }) => cells));
      const stacks = map.buildings.map(({ cells }) => cells).filter((cells) => LOTS.some((lot) => within(lot)(cells[0])) && !covered.has(cells[0]));
      counts.add(stacks.length);
      expect(new Set(stacks.map(([c]) => LOTS.findIndex((lot) => within(lot)(c)))).size, `seed ${seed}`).toBe(stacks.length);
      for (const cells of stacks) {
        const lot = LOTS.find((one) => within(one)(cells[0]))!;
        expect([cells.length, cells.every(within(lot))], `seed ${seed}`).toEqual([CONTAINER.long * CONTAINER.wide, true]);
        const [rise] = new Set(cells.map((c) => map.terrain.height[c] - OPEN_GROUND));
        layers.add(rise);
        expect(map.terrain.kind[cells[0]]).toBe(Block.Metal);
      }
    }
    expect([...counts].sort((a, b) => a - b)).toEqual([LOOSE[0], 10, 11, LOOSE[1]]);
    expect([...layers].sort((a, b) => a - b)).toEqual([2, 4, 6]);
    for (const [, , z0, z1] of [...LOTS, ...QUAY_STACKS.map(([x, z]) => [x, x, z, z + 1])]) {
      for (const row of Object.values(WAYS)) expect(z1 < row - 2 || z0 > row + 2, `rows ${z0} to ${z1}, way ${row}`).toBe(true);
    }
  });

  it('has fences and 3 to 5 forklifts to drive through, all on open ground', () => {
    const counts = new Set<number>();
    for (const seed of SEEDS) {
      const { scenery, terrain } = world(seed);
      expect(scenery!.length).toBeGreaterThan(15);
      for (const { kind, cell } of scenery!) expect([kind, terrain.height[cell]], `${seed}: ${cell}`).toEqual([kind === 'fence' ? 'fence' : 'forklift', OPEN_GROUND]);
      const parked = scenery!.filter(({ kind }) => kind === 'forklift').map(({ cell }) => cell);
      expect(parked.filter((c) => PARKED.some(([x, z]) => c === cellOf(x, z)) && !LOTS.some((lot) => within(lot)(c))), `${seed}`).toEqual(parked);
      counts.add(parked.length);
    }
    expect([...counts].sort()).toEqual([3, 4, 5]);
  });

  it('has a forklift fall when a vehicle comes over it, which does it no harm and which a copy has as well', () => {
    const duel = duelOn();
    const { state } = duel;
    const { cell } = state.scenery.find(({ kind }) => kind === 'forklift')!;
    const { wheelsHit } = structuredClone(state.player);
    const whole = [...state.scenery];
    put(state.player, xOf(cell) - 2, zOf(cell) + 0.5, duel);
    const events = Array.from({ length: 60 }, () => duel.step(1 / 60, { player: { x: 1, z: 0 }, computer: { x: 0, z: 0 } })).flat();
    expect(ofType(events, 'sceneryBroken')).toEqual([{ type: 'sceneryBroken', side: 'player', cell, kind: 'forklift', cause: 'vehicle' }]);
    const left = whole.filter((piece) => piece.cell !== cell);
    expect([state.player.hp, state.player.wheelsHit, state.scenery]).toEqual([state.player.maxHp, wheelsHit, left]);
    const setup: MatchSetup = { seed: 1, map: 'warehouse', host: 'player', delay: 6, player: { vehicle: 'howitzer', shell: 'shell' }, computer: { vehicle: 'abrams', shell: 'shell' } };
    const takes = (scenery: Scenery[]) => {
      const s = copyOf(duel);
      const message = readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s: { ...s, state: { ...s.state, scenery } } });
      return message !== null && isCopyOf({ ...s, state: { ...s.state, scenery } }, setup, 'warehouse');
    };
    const other = left.find(({ kind }) => kind === 'forklift')!;
    const asFence = left.map((piece) => (piece === other ? { ...piece, kind: 'fence' as const } : piece));
    const moved = left.map((piece) => (piece === other ? { ...piece, cell: piece.cell + 1 } : piece));
    expect([takes(left), takes(asFence), takes(moved)]).toEqual([true, false, false]);
  });

  it('is the same for the same seed, and others differ only in the loose stacks, the heights of the port, the forklifts, the cover and the tanks', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    const [a, b] = [world(1), world(2)];
    expect(a.terrain.height).not.toEqual(b.terrain.height);
    const fences = ({ scenery }: GeneratedMap) => scenery!.filter(({ kind }) => kind === 'fence');
    expect([b.starts, fences(b), b.terrain.roof!.slabs]).toEqual([a.starts, fences(a), a.terrain.roof!.slabs]);
    const drawn = [...LOTS, ...PORT.map(({ area }) => area)].map(within);
    const [one, two] = [warehouse(mulberry32(1)), warehouse(mulberry32(2))];
    expect([two.slabs, two.dormants, two.drops, two.keepClear]).toEqual([one.slabs, one.dormants, one.drops, one.keepClear]);
    for (const c of CELLS.filter((c) => !drawn.some((is) => is(c)))) {
      expect([two.world.terrain.height[c], two.world.terrain.kind[c]], `${c}`).toEqual([one.world.terrain.height[c], one.world.terrain.kind[c]]);
    }
  });

  it('lies by the sea to the east and the south, under the jib of a crane that the slings of the ship go up to', () => {
    const land = { fine: true, seed: 1, snow: false, chance: () => 0.5 };
    const edge = { kind: Block.Stone, h: OPEN_GROUND };
    const kindAt = (x: number, z: number, d: number) => THEMES.warehouse.land(x, z, d, edge, land).kind;
    expect([kindAt(MAP_W + 10, 20, 10), kindAt(30, MAP_D + 10, 10), kindAt(MAP_W + 0.5, 20, 0.5)]).toEqual([Block.Water, Block.Water, Block.Stone]);
    expect([kindAt(-10, 20, 10), kindAt(30, -10, 10)]).toEqual([Block.Concrete, Block.Concrete]);
    expect([isSea(MAP_W - 1, 5), isSea(5, MAP_D - 1)]).toEqual([false, false]);

    const { parts } = KIT.hangingShip.build(true);
    const ropes = parts.filter(({ tag, y1 }) => tag?.startsWith('hanger') && y1 === KIT.hangingShip.size[1]);
    expect(ropes.map(({ x0, x1 }) => (SHIP[0] + SHIP[1] + 1 + x0 + x1) / 2)).toEqual(SLINGS);
    expect(OPEN_GROUND + 4 + KIT.hangingShip.size[1]).toBe(JIB);

    // Over the field there is the jib, high over the ship, and nothing else of the picture.
    const over: number[] = [];
    THEMES.warehouse.dress({
      ...land, ground: () => OPEN_GROUND, flat() {}, stops() {},
      box: (x0: number, x1: number, y0: number, _y1: number, z0: number, z1: number) => {
        if (x1 > 0 && x0 < MAP_W && z1 > 0 && z0 < MAP_D) over.push(y0);
      },
    } as Kit);
    expect(over.length).toBeGreaterThan(5);
    expect(Math.min(...over)).toBeGreaterThanOrEqual(JIB - 0.25);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'warehouse', seed: 1 }).state.map).toBe('warehouse');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'warehouse', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 240_000);
});
