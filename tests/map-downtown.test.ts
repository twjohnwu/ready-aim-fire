import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, type VehicleId, type VehicleState } from '../src/contract';
import { bounds, KIT } from '../src/render/kit';
import type { Kit } from '../src/render/outskirts';
import { THEMES } from '../src/render/themes';
import { BRIDGE, EMPIRE, JIB, MAST, RIVER } from '../src/render/themes/newyork';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import {
  AVENUE, BEAM, BEAM_BOTTOM, BLOCK_COLUMNS, BLOCK_ROWS, BUS, CAB, CART_SPOTS, CROSS_STREETS, HYDRANTS, PARKING, TOWER_HIGH,
} from '../src/sim/maps/downtown';
import { mulberry32 } from '../src/sim/rng';
import { HEADROOM } from '../src/sim/roof';
import { generateMap, nearStart, startsConnected } from '../src/sim/terrain';
import { createVehicle, drive, refreshVehicle } from '../src/sim/vehicle';
import { ofType, throwOnto } from './helpers';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
type Area = readonly [x0: number, x1: number, z0: number, z1: number];
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const CELLS = Array.from({ length: MAP_W * MAP_D }, (_, c) => c);
const within = ([x0, x1, z0, z1]: Area) => (c: number) => xOf(c) >= x0 && xOf(c) <= x1 && zOf(c) >= z0 && zOf(c) <= z1;
const cellsOf = (area: Area) => CELLS.filter(within(area));
const world = (seed: number) => generateMap('downtown', mulberry32(seed));
const BEAM_CELLS = cellsOf(BEAM);
/** A little over the slings, in the middle of the beam. */
const ONTO = { x: (BEAM[0] + BEAM[1] + 1) / 2, y: BEAM_BOTTOM + 2.6, z: BEAM[2] + 0.5 };

const put = (v: VehicleState, x: number, z: number, duel: Duel) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, duel.state.terrain);
};

function duelOn(seed = 1, playerShell: 'shell' | 'molotov' = 'shell'): Duel {
  return createDuel({
    seed, map: 'downtown', playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell, pvp: { computerShell: 'shell' },
  });
}

describe('New York', () => {
  it('starts the two at the ends of the avenue, facing each other along its middle row', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.starts).toEqual({ first: { x: 6.5, z: 20.5 }, second: { x: 57.5, z: 20.5 } });
      for (const c of CELLS.filter((c) => nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5))) {
        expect([map.terrain.height[c], map.terrain.roof!.top[c]], `${seed}: ${c}`).toEqual([OPEN_GROUND, 0]);
      }
    }
  });

  it('has six blocks of three towers each, taller than anything else, and open avenue and cross streets between them', () => {
    const blocks = BLOCK_COLUMNS.flatMap(([x0, x1]) => BLOCK_ROWS.map(({ front, back }) => (
      cellsOf([x0, x1, Math.min(front[0], back[0]), Math.max(front[1], back[1])])
    )));
    expect(blocks).toHaveLength(6);
    for (const seed of SEEDS) {
      const { terrain, buildings } = world(seed);
      for (const block of blocks) {
        const mine = new Set(block);
        const towers = buildings.filter(({ cells }) => mine.has(cells[0]));
        expect(towers, `seed ${seed}`).toHaveLength(3);
        expect(towers.flatMap(({ cells }) => cells).sort((a, b) => a - b)).toEqual(block);
        for (const { cells, points } of towers) {
          const [rise] = new Set(cells.map((c) => terrain.height[c] - OPEN_GROUND));
          expect(points).toBeUndefined();
          expect(rise).toBeGreaterThanOrEqual(TOWER_HIGH[0]);
          expect(rise).toBeLessThanOrEqual(TOWER_HIGH[1]);
        }
      }
      for (const [x0, x1] of CROSS_STREETS) {
        for (const c of cellsOf([x0, x1, 0, AVENUE[0] - 1])) expect([terrain.height[c], terrain.kind[c]]).toEqual([OPEN_GROUND, Block.Road]);
        for (const c of cellsOf([x0, x1, AVENUE[1] + 1, MAP_D - 1])) expect(terrain.height[c]).toBe(OPEN_GROUND);
      }
    }
  });

  it('has five cabs and one bus as cover of three points, three to each half, and no other cover', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { terrain, buildings, cover } = world(seed);
      expect(cover).toEqual([]);
      const parked = buildings.filter(({ cells, rises }) => cells.length > 0 && !rises && within([0, MAP_W - 1, ...AVENUE])(cells[0])
        && terrain.kind[cells[0]] !== Block.Metal);
      expect(parked, `seed ${seed}`).toHaveLength(6);
      expect(parked.filter(({ cells }) => xOf(cells[0]) < MAP_W / 2)).toHaveLength(3);
      const kinds = parked.map(({ cells }) => terrain.kind[cells[0]]);
      expect([kinds.filter((k) => k === CAB.kind).length, kinds.filter((k) => k === BUS.kind).length]).toEqual([5, 1]);
      for (const { cells, points } of parked) {
        const of = terrain.kind[cells[0]] === BUS.kind ? BUS : CAB;
        expect([cells.length, points, terrain.height[cells[0]] - OPEN_GROUND]).toEqual([of.long * of.wide, undefined, of.high]);
        expect(PARKING.some(([x, z]) => cells.every(within([x, x + BUS.long - 1, z, z + BUS.wide - 1]))), `seed ${seed}`).toBe(true);
      }
    }
  });

  it('parks and puts its carts at mirrored places for the two halves, the bus at a curb, for 300 seeds', () => {
    const mirror = (c: number) => cellOf(MAP_W - 1 - xOf(c), zOf(c));
    const lots = PARKING.map(([x, z]) => cellsOf([x, x + BUS.long - 1, z, z + BUS.wide - 1]));
    for (let seed = 1; seed <= 300; seed++) {
      const { terrain } = world(seed);
      const taken = lots.filter((lot) => lot.some((c) => terrain.height[c] > OPEN_GROUND));
      const [west, east] = [true, false].map((isWest) => taken.filter(([c]) => (xOf(c) < MAP_W / 2) === isWest));
      expect(west.map((lot) => lot.map(mirror).sort((a, b) => a - b)).sort(([a], [b]) => a - b), `seed ${seed}`)
        .toEqual([...east].sort(([a], [b]) => a - b));
      // Cell for cell too, but for the place of the bus and the one across from it.
      const bus = lots.find((lot) => lot.some((c) => terrain.kind[c] === BUS.kind && terrain.height[c] > OPEN_GROUND))!;
      expect([AVENUE[0], AVENUE[1] - 1], `seed ${seed}: the bus`).toContain(zOf(bus[0]));
      for (const c of taken.flat()) {
        if (bus.includes(c) || bus.includes(mirror(c))) continue;
        expect([terrain.height[mirror(c)], terrain.kind[mirror(c)]], `seed ${seed}: ${c}`).toEqual([terrain.height[c], terrain.kind[c]]);
      }
      const carts = terrain.roof!.slabs.filter(({ model }) => !model).map(({ cells }) => cells[0]).sort((a, b) => a - b);
      expect(carts.map(mirror).sort((a, b) => a - b), `seed ${seed}: the carts`).toEqual(carts);
    }
  });

  it('has four hot dog carts of one point, two to each half, which one shell brings down', () => {
    for (const seed of SEEDS) {
      const carts = world(seed).terrain.roof!.slabs.filter(({ model }) => !model);
      expect(carts).toHaveLength(4);
      expect(carts.filter(({ cells }) => xOf(cells[0]) < MAP_W / 2)).toHaveLength(2);
      for (const { cells, bottom, top, points } of carts) {
        expect([cells.length, bottom, top, points]).toEqual([1, OPEN_GROUND + 1, OPEN_GROUND + 2, 1]);
        expect(CART_SPOTS.some(([x, z]) => cells[0] === cellOf(x, z))).toBe(true);
      }
    }
    const duel = duelOn();
    const cart = duel.state.terrain.roof!.slabs.find(({ model }) => !model)!.cells[0];
    const events = throwOnto(duel, 'player', [{ x: xOf(cart) + 0.5, y: OPEN_GROUND + 2.5, z: zOf(cart) + 0.5 }]);
    expect(ofType(events, 'slabFell').map(({ cells }) => cells)).toEqual([[cart]]);
  });

  it('hangs a beam of 8 cells over the middle of the avenue, which one hit of any shot drops and which kills', () => {
    expect([BEAM_CELLS.length, (BEAM[0] + BEAM[1] + 1) / 2, BEAM[2]]).toEqual([8, MAP_W / 2, (AVENUE[0] + AVENUE[1]) / 2]);
    for (const seed of SEEDS) {
      const { terrain, buildings, fuel } = world(seed);
      const slab = terrain.roof!.slabs.find(({ model }) => model === 'steelBeam')!;
      expect([slab.cells, slab.bottom, slab.top]).toEqual([BEAM_CELLS, BEAM_BOTTOM, BEAM_BOTTOM + 2]);
      expect(buildings.flatMap(({ drop = [] }) => drop.map(({ any, points, harm }) => [any, points, harm]))).toEqual([[true, 1, Infinity]]);
      expect(fuel.some((c) => BEAM_CELLS.includes(c))).toBe(false);
    }
  });

  it('has room for every vehicle under the beam, and each drives through under it', () => {
    const { terrain } = world(1);
    expect(BEAM_BOTTOM - OPEN_GROUND).toBeGreaterThanOrEqual(HEADROOM);
    for (const id of Object.keys(VEHICLES) as VehicleId[]) {
      const other = { ...createVehicle('computer', 'mortar', terrain), x: -50, z: -50 };
      const v = { ...createVehicle('player', id, terrain), x: ONTO.x, z: AVENUE[1] - 2.5, yaw: Math.PI };
      for (let i = 0; i < 1200 && v.z > BEAM[2] - 2; i++) drive(v, other, terrain, 0, -1, 1 / 60);
      expect(v.z, id).toBeLessThanOrEqual(BEAM[2] - 2);
    }
  });

  it('drops at a shell and at a Molotov, and then lies as cover of three points, with a way on both sides', () => {
    for (const shell of ['shell', 'molotov'] as const) {
      const duel = duelOn(1, shell);
      const { state } = duel;
      const events = throwOnto(duel, 'player', [ONTO]);
      expect(ofType(events, 'slabFell').map(({ cells }) => cells), shell).toEqual([BEAM_CELLS]);
      expect(ofType(events, 'damage').filter(({ cause }) => cause === 'crushed')).toEqual([]);
      expect(state.terrain.roof!.slabs.some(({ model }) => model === 'steelBeam')).toBe(false);
      for (const c of BEAM_CELLS) expect([state.terrain.height[c], state.terrain.kind[c]]).toEqual([OPEN_GROUND + 2, Block.Metal]);
      expect(startsConnected({ ...world(1), terrain: state.terrain }), `${shell}: a way`).toBe(true);

      // It takes three points as any building does; a Molotov takes none off those.
      if (shell === 'molotov') continue;
      for (const [n, side] of (['computer', 'player', 'computer'] as const).entries()) {
        // Onto what of it still stands: the shot that leaves it one point bites a part out.
        const at = BEAM_CELLS.find((c) => state.terrain.kind[c] === Block.Metal);
        expect(at, `before hit ${n}`).toBeDefined();
        throwOnto(duel, side, [{ x: xOf(at!) + 0.5, y: OPEN_GROUND + 2.5, z: zOf(at!) + 0.5 }]);
      }
      expect(BEAM_CELLS.every((c) => state.terrain.kind[c] !== Block.Metal)).toBe(true);
    }
  });

  it('kills who is under it, and leaves flat rubble beside a vehicle that it would rise into', () => {
    const under = (z: number) => {
      const duel = duelOn();
      put(duel.state.computer, ONTO.x, z, duel);
      const events = throwOnto(duel, 'player', [ONTO]);
      return { duel, events, heights: [...new Set(BEAM_CELLS.map((c) => duel.state.terrain.height[c] - OPEN_GROUND))] };
    };
    const hit = under(ONTO.z);
    expect(ofType(hit.events, 'damage').map(({ side, cause }) => [side, cause])).toEqual([['computer', 'crushed']]);
    expect([hit.duel.state.computer.hp, hit.duel.state.winner]).toEqual([0, 'player']);

    const near = under(22);
    expect([ofType(near.events, 'damage'), near.heights]).toEqual([[], [0]]);
    const far = under(23);
    expect([ofType(far.events, 'damage'), far.heights]).toEqual([[], [2]]);
  });

  it('leaves the widest vehicle a way from start to start, before the beam falls, for 200 seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      // And with the beam lying.
      const height = map.terrain.height.map((h, c) => (BEAM_CELLS.includes(c) ? OPEN_GROUND + 2 : h));
      expect(startsConnected({ ...map, terrain: { ...map.terrain, height } }), `seed ${seed}`).toBe(true);
    }
  }, 120_000);

  it('has three fuel tanks: one 6 to 10 blocks from each start, one near the middle of the avenue', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const { fuel, starts } = world(seed);
      expect(fuel).toHaveLength(3);
      expect(fuel.every((c) => zOf(c) >= AVENUE[0] && zOf(c) <= AVENUE[1])).toBe(true);
      const away = (c: number, { x, z }: { x: number; z: number }) => Math.hypot(xOf(c) + 0.5 - x, zOf(c) + 0.5 - z);
      for (const start of [starts!.first, starts!.second]) {
        expect(fuel.some((c) => away(c, start) >= 6 && away(c, start) <= 10), `seed ${seed}`).toBe(true);
      }
      expect(fuel.some((c) => away(c, { x: MAP_W / 2, z: MAP_D / 2 }) <= 6), `seed ${seed}`).toBe(true);
    }
  });

  it('is the same for the same seed, and others differ', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(world(1).terrain.height).not.toEqual(world(2).terrain.height);
  });

  it('lies on a clear autumn day, with the river along the bottom and the harbour behind', () => {
    const theme = THEMES.downtown;
    expect([theme.weather, theme.look!.weathering, theme.look!.lights]).toEqual(['clear', undefined, undefined]);
    const land = { fine: true, seed: 1, snow: false, chance: () => 0.5 };
    const edge = { kind: Block.Road, h: OPEN_GROUND };
    const kindAt = (x: number, z: number) => theme.land(x, z, 20, edge, land).kind;
    expect([kindAt(30, RIVER[0] + 2), kindAt(MAP_W - 4, -40)]).toEqual([Block.Water, Block.Water]);
    expect(kindAt(EMPIRE.x, EMPIRE.z)).not.toBe(Block.Water);
    for (const at of [BRIDGE.towers[0], BRIDGE.towers[1]]) expect(at).toBeGreaterThan(MAP_D + 16);
    expect(theme.landmarks!.map(({ x, z }) => [x < MAP_W / 2, z < 0])).toEqual([[false, true], [true, true], [true, false]]);
  });

  it('holds the beam from a crane, whose jib is over the towers and whose cable ends at the hook', () => {
    const over: { x0: number; y0: number; y1: number; z0: number }[] = [];
    THEMES.downtown.dress({
      fine: true, seed: 1, snow: false, chance: () => 0.5, ground: () => OPEN_GROUND, flat() {}, stops() {},
      box: (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
        if (x1 > 0 && x0 < MAP_W && z1 > 0 && z0 < MAP_D) over.push({ x0, y0, y1, z0 });
      },
    } as Kit);
    expect(MAST.z).toBeLessThan(-16);
    expect(JIB).toBeGreaterThan(OPEN_GROUND + TOWER_HIGH[1] + 2);
    // Over the field there is the jib, the cable and hook, and the small things of the street.
    for (const { y0, y1 } of over) expect(y1 <= OPEN_GROUND + 4 || y0 >= BEAM_BOTTOM + 2).toBe(true);
    expect(over.some(({ y0 }) => y0 === BEAM_BOTTOM + 2)).toBe(true);
    expect(HYDRANTS).toHaveLength(6);
    expect(new Set(HYDRANTS.map(([x, z]) => `${MAP_W - 1 - x},${z}`))).toEqual(new Set(HYDRANTS.map(([x, z]) => `${x},${z}`))); // the same for both sides

    const { min, max } = bounds(KIT.steelBeam.build(true));
    expect([max.x - min.x, min.y, max.y, max.z - min.z]).toEqual([8, 0, 2, 1]);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'downtown', seed: 1 }).state.map).toBe('downtown');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'downtown', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 240_000);
});
