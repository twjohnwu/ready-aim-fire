import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, type VehicleId, type VehicleState } from '../src/contract';
import { THEMES } from '../src/render/themes';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import {
  SCAFFOLDS, SIGN_BOTTOM, SIGN_HARM, SIGN_ROWS, SIGNS, STALLS, STREET, TANKS, TRAM_LANES,
} from '../src/sim/maps/hongkong';
import { mulberry32 } from '../src/sim/rng';
import { firstSlab, HEADROOM } from '../src/sim/roof';
import { cellAt, generateMap, type GeneratedMap, nearStart, pathExists, standing, startsConnected } from '../src/sim/terrain';
import { createVehicle, drive, refreshVehicle } from '../src/sim/vehicle';
import { ofType, throwOnto } from './helpers';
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
const world = (seed: number) => generateMap('hongkong', mulberry32(seed));
const signCells = ({ x }: (typeof SIGNS)[number]) => cellsOf([x, x, ...SIGN_ROWS]);
const lyingCells = ({ x, lies }: (typeof SIGNS)[number]) => cellsOf([x, x, ...lies]);

/** Whether the widest vehicle gets from start to start with these cells walled off. */
function isWay({ terrain, starts }: GeneratedMap, gone: (cell: number) => boolean): boolean {
  const fits = standing({ ...terrain, height: terrain.height.map((h, c) => (gone(c) ? 255 : h)) }, WIDEST);
  const [from, to] = [starts!.first, starts!.second].map(({ x, z }) => cellAt(x, z));
  const been = new Set([from]);
  for (const cell of been) { // grows as it goes
    const [x, z] = [xOf(cell), zOf(cell)];
    for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
      const next = cellOf(nx, nz);
      if (nx >= 0 && nx < MAP_W && nz >= 0 && nz < MAP_D && fits(nx, nz)) been.add(next);
    }
  }
  return been.has(to);
}

const put = (v: VehicleState, x: number, z: number, duel: Duel) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, duel.state.terrain);
};

function duelOn(seed = 1): Duel {
  return createDuel({ seed, map: 'hongkong', playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' } });
}
/** A little over the sign, above the track. */
const onto = ({ x }: (typeof SIGNS)[number]) => ({ x: x + 0.5, y: SIGN_BOTTOM + 2.6, z: 20.5 });
const above = ([x0, x1, z0, z1]: Area, top: number) => ({ x: (x0 + x1 + 1) / 2, y: top + 0.6, z: (z0 + z1 + 1) / 2 });

describe('Hong Kong', () => {
  it('starts them at the two ends of the street, on the track, with nothing standing or hanging within 5 blocks', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.starts).toEqual({ first: { x: 4.5, z: 20.5 }, second: { x: 59.5, z: 19.5 } });
      const { terrain } = map;
      for (const { x, z } of [map.starts!.first, map.starts!.second]) expect(terrain.kind[cellAt(x, z)]).toBe(Block.Rail);
      for (const c of CELLS.filter((c) => nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5))) {
        expect([terrain.height[c], terrain.roof!.top[c]], `${seed}: ${c}`).toEqual([OPEN_GROUND, 0]);
      }
    }
  });

  it('has a track down the street that nothing stands on, hangs low over or falls onto', () => {
    for (const seed of SEEDS) {
      const { terrain, buildings } = world(seed);
      const track = cellsOf([0, MAP_W - 1, ...TRAM_LANES]);
      expect(track.every((c) => terrain.kind[c] === Block.Rail && terrain.height[c] === OPEN_GROUND)).toBe(true);
      expect(track.some((c) => terrain.roof!.top[c] > 0 && terrain.roof!.bottom[c] < OPEN_GROUND + HEADROOM)).toBe(false);
      expect(buildings.some(({ cells, rises }) => rises && cells.some((c) => track.includes(c)))).toBe(false);
    }
  });

  it('leaves the widest vehicle a way down the street, and another by the side lane, for 100 seeds', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const map = world(seed);
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      // The street is walled off between the two legs of the lane, with the market.
      expect(isWay(map, within([28, 38, 0, STREET[1]])), `seed ${seed}: the lane`).toBe(true);
      expect(isWay(map, within([28, 38, 0, MAP_D - 1])), `seed ${seed}: nothing else`).toBe(false);
    }
  }, 120_000);

  it('hangs the signs across the street, 5 blocks up: high enough for every vehicle, which each drives under', () => {
    const map = world(1);
    const { terrain } = map;
    expect(SIGN_BOTTOM - OPEN_GROUND).toBe(5);
    expect(SIGN_BOTTOM - OPEN_GROUND).toBeGreaterThanOrEqual(HEADROOM);
    for (const sign of SIGNS) {
      const slab = terrain.roof!.slabs.find((one) => one.cells.includes(signCells(sign)[0]))!;
      expect([slab.cells, slab.bottom, slab.model]).toEqual([signCells(sign), SIGN_BOTTOM, sign.model]);
    }
    for (const id of Object.keys(VEHICLES) as VehicleId[]) {
      const other = { ...createVehicle('computer', 'mortar', terrain), x: -50, z: -50 };
      for (const { x } of SIGNS) {
        const v = { ...createVehicle('player', id, terrain), x: x - 2.5, z: 20 };
        for (let i = 0; i < 1200 && v.x < x + 3; i++) drive(v, other, terrain, 1, 0, 1 / 60);
        expect(v.x, `${id} under the sign at ${x}`).toBeGreaterThanOrEqual(x + 3);
      }
    }
  });

  it('hangs twelve signs, on every seed from 1 to 300, with the starts connected and every tank reachable', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const map = world(seed);
      const { terrain, fuel, starts } = map;
      expect(terrain.roof!.drops, `seed ${seed}`).toHaveLength(12);
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      for (const cell of fuel) {
        for (const { x, z } of [starts!.first, starts!.second]) {
          expect(pathExists(terrain, cellAt(x, z), cell, WIDEST), `seed ${seed}: ${xOf(cell)}, ${zOf(cell)}`).toBe(true);
        }
      }
    }
  }, 120_000);

  it('stops a high arc through a sign, and lets a flat shot pass under it', () => {
    const { terrain } = world(1);
    const { x } = SIGNS[0];
    const flat = firstSlab(terrain, { x: x - 2, y: OPEN_GROUND + 1.5, z: 20.5 }, { x: 4, y: 0, z: 0 });
    const high = firstSlab(terrain, { x: x + 0.5, y: SIGN_BOTTOM + 5, z: 20.5 }, { x: 0, y: -10, z: 0 });
    expect(flat).toBeNull();
    expect(high?.cell).toBe(cellOf(x, 20));
  });

  it('drops a sign at one hit of any shot, which then lies as low cover beside the track', () => {
    for (const sign of SIGNS) {
      const duel = duelOn();
      const { state } = duel;
      expect(state.terrain.roof!.drops!.filter(({ model }) => model === sign.model).length).toBeGreaterThan(0);
      const events = throwOnto(duel, 'player', [onto(sign)]);
      expect(ofType(events, 'slabFell').map(({ cells }) => cells)).toEqual([signCells(sign)]);
      expect(ofType(events, 'damage')).toEqual([]);
      expect(new Set(lyingCells(sign).map((c) => state.terrain.height[c]))).toEqual(new Set([OPEN_GROUND + 2]));
      for (const c of signCells(sign).filter((c) => !lyingCells(sign).includes(c))) expect(state.terrain.height[c]).toBe(OPEN_GROUND);
      expect(startsConnected({ ...world(1), terrain: state.terrain })).toBe(true);
    }
    expect(world(1).buildings.flatMap(({ drop = [] }) => drop.map((stage) => stage.any))).toEqual(SIGNS.map(() => true));
  });

  it('leaves the widest vehicle a way when all of them lie in the street', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const lying = new Set(SIGNS.flatMap(lyingCells));
      expect(isWay(world(seed), (c) => lying.has(c)), `seed ${seed}`).toBe(true);
    }
  });

  it('takes about 300 off who is under a sign as it falls, and nothing off who is beside it', () => {
    for (const sign of SIGNS) {
      for (const [dx, expected] of [[0.5, [['computer', 'fell', SIGN_HARM]]], [1.5, []]] as const) {
        const duel = duelOn();
        put(duel.state.computer, sign.x + dx, 20.5, duel);
        const events = throwOnto(duel, 'player', [{ ...onto(sign), z: sign.lies[0] + 0.5 }]);
        // A scaffold or a stall beside it may go in the same blast; no other sign does.
        const fell = ofType(events, 'slabFell').map(({ cells }) => String(cells));
        expect(SIGNS.map((one) => String(signCells(one))).filter((cells) => fell.includes(cells))).toEqual([String(signCells(sign))]);
        const harmed = ofType(events, 'damage').filter(({ cause }) => cause === 'fell');
        expect(harmed.map(({ side, cause, amount }) => [side, cause, amount]), `${sign.x} ${dx}`).toEqual(expected);
      }
    }
  });

  it('leaves a sign flat when a vehicle is where it would lie', () => {
    const sign = SIGNS[0];
    const duel = duelOn();
    put(duel.state.computer, sign.x + 0.5, sign.lies[1] + 0.5, duel);
    throwOnto(duel, 'player', [onto(sign)]);
    for (const c of lyingCells(sign)) expect(duel.state.terrain.height[c]).toBe(OPEN_GROUND);
  });

  it('has scaffolds and stalls of one point, over ground that is free, which one hit drops', () => {
    for (const [areas, top] of [[SCAFFOLDS, OPEN_GROUND + 6], [STALLS, OPEN_GROUND + 2]] as const) {
      for (const area of areas) {
        const duel = duelOn();
        const slab = duel.state.terrain.roof!.slabs.find((one) => one.cells.includes(cellsOf(area)[0]))!;
        expect([slab.cells, slab.bottom, slab.top, slab.points]).toEqual([cellsOf(area), OPEN_GROUND + 1, top, 1]);
        const events = throwOnto(duel, 'player', [above(area, top)]);
        expect(ofType(events, 'slabFell').map(({ cells }) => cells)).toContainEqual(cellsOf(area));
        for (const c of cellsOf(area)) expect([duel.state.terrain.kind[c], duel.state.terrain.height[c]]).toEqual([Block.Rubble, OPEN_GROUND]);
      }
    }
  });

  it('has three fuel tanks: one 6 to 10 blocks from each start, one in the side lane', () => {
    for (const seed of SEEDS) {
      const { fuel, starts } = world(seed);
      expect([...fuel].sort((a, b) => a - b)).toEqual(TANKS.map(([x, z]) => cellOf(x, z)).sort((a, b) => a - b));
      [starts!.first, starts!.second].forEach(({ x, z }, i) => {
        const away = Math.hypot(TANKS[i][0] + 0.5 - x, TANKS[i][1] + 0.5 - z);
        expect(away).toBeGreaterThanOrEqual(6);
        expect(away).toBeLessThanOrEqual(10);
      });
      expect(TANKS[2][1]).toBeGreaterThan(STREET[1]);
    }
  });

  it('is the same for the same seed, and others differ', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(world(1).terrain.height).not.toEqual(world(2).terrain.height);
  });

  it('lies at night after rain, its harbour along the bottom', () => {
    const theme = THEMES.hongkong;
    expect([theme.weather, theme.look!.weathering]).toEqual(['clear', 'wet']);
    const land = { fine: true, seed: 1, snow: false, chance: () => 0.5 };
    expect(theme.land(30, MAP_D + 5, 5, { kind: Block.Stone, h: OPEN_GROUND }, land).kind).toBe(Block.Water);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'hongkong', seed: 1 }).state.map).toBe('hongkong');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'hongkong', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 240_000);
});
