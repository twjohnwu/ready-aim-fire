import { describe, expect, it, vi } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, PITCH_MAX, PITCH_MIN, type SimEvent, type VehicleId, type VehicleState } from '../src/contract';
import type { Kit } from '../src/render/outskirts';
import { BoxTerrain } from '../src/render/boxes';
import { Lights, MAX_BULBS } from '../src/render/lights';
import { Res } from '../src/render/res';
import { THEMES } from '../src/render/themes';
import { BARGES, FERRY, OPENER, RIVER as BEYOND, TWIST } from '../src/render/themes/shanghai';
import { duelOf, isCopyOf, mapOf, type MatchSetup } from '../src/net/protocol';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { isHarmedBy } from '../src/sim/drops';
import { wallsFor } from '../src/sim/ferry';
import { FAR_PIER, ferryColumns, placeAt } from '../src/sim/ferryplan';
import { WIDTHS } from '../src/sim/footing';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import {
  CAR, CLOCK, CLOCK_HEIGHT, CROSSING, FALLEN, FERRY as DECK, OLD, PEARL, PEARL_BOTTOM, PEARL_POINTS, PEARL_TOP, PIERS, PLANE_COLUMNS, PLANE_ROW, RIVER, ROADS,
  TANKS, TOWER_SIDE, TOWERS,
} from '../src/sim/maps/shanghai';
import { type Forecast, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { HEADROOM } from '../src/sim/roof';
import { Tactician } from '../src/sim/tactics';
import { cellAt, generateMap, isTree, nearStart, pathExists, startsConnected, startsOf } from '../src/sim/terrain';
import { canStand, createVehicle, drive, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, ofType, type Spot, stepWhile, throwAt, throwOnto } from './helpers';
import { playScript, SELECTABLE } from './script';
import { copyOf, flatten } from './tamper';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
type Area = readonly [x0: number, x1: number, z0: number, z1: number];
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const CELLS = Array.from({ length: MAP_W * MAP_D }, (_, c) => c);
const within = ([x0, x1, z0, z1]: Area) => (c: number) => xOf(c) >= x0 && xOf(c) <= x1 && zOf(c) >= z0 && zOf(c) <= z1;
const cellsOf = (area: Area) => CELLS.filter(within(area));
const world = (seed: number) => generateMap('shanghai', mulberry32(seed));
const isRiver = (c: number) => zOf(c) >= RIVER[0] && zOf(c) <= RIVER[1];
const onPier = (c: number) => PIERS.some((pier) => within(pier)(c));

/** Over the top of the Pearl Tower, in the middle of it. */
const ONTO = { x: 25, y: OPEN_GROUND + PEARL_TOP + 0.6, z: 9 };

const put = (v: VehicleState, x: number, z: number, duel: Duel) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, duel.state.terrain);
};
const duelOn = (seed = 1): Duel => createDuel({
  seed, map: 'shanghai', playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' },
});
/** So many shells onto one place, the two in turns, `from` so many that have been fired; all that comes of them. */
function hit(duel: Duel, times: number, from = 0, spot: Spot = ONTO) {
  const events: ReturnType<typeof throwOnto> = [];
  for (let n = from; n < from + times; n++) events.push(...throwOnto(duel, n % 2 === 0 ? 'player' : 'computer', [spot]));
  return events;
}

/**
 * Where the widest vehicle can drive to from where one stands, by the rule of the match and by quarters of a block: beside what has fallen
 * its way goes along the edges of cells and not over their middles, by which `footingOf()` goes. `by`: only over such places.
 */
function waysOf(terrain: Duel['state']['terrain'], start: VehicleState, by: (place: readonly [x: number, z: number]) => boolean = () => true) {
  const id = SELECTABLE.find((one) => VEHICLES[one].radius === WIDEST)!;
  const v = createVehicle(start.side, id, terrain);
  const gone = { ...v, x: -50, z: -50 };
  const keyOf = (x: number, z: number) => z * 4 * MAP_W * 4 + x * 4;
  const seen = new Set([keyOf(start.x, start.z)]);
  const queue: [x: number, z: number][] = [[start.x, start.z]];
  for (const [x, z] of queue) {
    Object.assign(v, { x, z });
    refreshVehicle(v, terrain);
    for (const [toX, toZ] of [[x + 0.25, z], [x - 0.25, z], [x, z + 0.25], [x, z - 0.25]]) {
      if (toX < 0 || toZ < 0 || toX > MAP_W || toZ > MAP_D || seen.has(keyOf(toX, toZ)) || !by([toX, toZ]) || !canStand(v, gone, terrain, [], toX, toZ)) continue;
      seen.add(keyOf(toX, toZ));
      queue.push([toX, toZ]);
    }
  }
  return (x: number, z: number) => seen.has(keyOf(x, z));
}

describe('Shanghai', () => {
  it('has deep water across the whole middle, with a wooden pier out from each bank, the ferry at the old one and no bridge', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const { terrain, deep = [], spans } = map;
      expect([spans, map.drawbridge]).toEqual([undefined, undefined]);
      for (const c of CELLS) {
        const wet = isRiver(c) && !onPier(c);
        expect([terrain.kind[c] === Block.Water, deep.includes(c)], `${seed}: ${xOf(c)}, ${zOf(c)}`).toEqual([wet && !within(DECK)(c), wet]);
      }
      const far: Area = [DECK[0], DECK[1], DECK[2] + CROSSING, DECK[3] + CROSSING];
      expect([map.ferry?.places[0], map.ferry?.places.at(-1)]).toEqual([cellsOf(DECK), cellsOf(far)]);
      expect([DECK[3] + 1, far[2] - 1]).toEqual([PIERS[1][2], PIERS[0][3]]); // it touches the one pier, and then the other
      for (const c of PIERS.flatMap(cellsOf)) expect([terrain.kind[c], terrain.height[c]]).toEqual([Block.Wood, OPEN_GROUND]);
    }
  });

  it('starts the player on the old bank and the computer on the new one, more than 5 blocks from water and all that stands', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const map = world(seed);
      const { player, computer } = startsOf(map);
      expect(player.z).toBeGreaterThan(RIVER[1] + 1);
      expect(computer.z).toBeLessThan(RIVER[0]);
      for (const c of CELLS.filter((c) => nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5))) {
        expect([map.terrain.height[c], map.terrain.roof!.top[c], map.terrain.kind[c] === Block.Water], `${seed}: ${c}`)
          .toEqual([OPEN_GROUND, 0, false]);
      }
    }
  });

  it('has the ferry as the only way from one bank to the other, and one along each bank for the widest', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect([startsConnected(map), startsConnected({ ...map, ferry: undefined })], `seed ${seed}`).toEqual([true, false]);
      const { player, computer } = startsOf(map);
      for (const [start, rows] of [[player, ROADS[1]], [computer, ROADS[0]]] as const) {
        const from = cellAt(start.x, start.z);
        const to = cellOf(start === player ? 50 : 18, rows[1] + (start === player ? 2 : 0));
        expect(pathExists(map.terrain, from, to, WIDEST), `seed ${seed}: ${to}`).toBe(true);
      }
    }
  });

  it('has old stone fronts, a clock tower higher than them, old cars and plane trees below the river', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const { terrain } = map;
      const built = OLD.flatMap(cellsOf).filter((c) => terrain.height[c] > OPEN_GROUND);
      expect(built.length).toBeGreaterThan(OLD.flatMap(cellsOf).length / 2);
      for (const c of built) expect(terrain.kind[c]).toBe(Block.Concrete);
      for (const c of cellsOf(CLOCK)) expect(terrain.height[c]).toBe(OPEN_GROUND + CLOCK_HEIGHT);
      expect(Math.max(...built.map((c) => terrain.height[c]))).toBeLessThan(OPEN_GROUND + CLOCK_HEIGHT);
      const cars = cellsOf([0, MAP_W - 1, ...ROADS[1]]).filter((c) => terrain.kind[c] === Block.Metal);
      expect(cars).toHaveLength(4 * CAR.long * CAR.wide);
      for (const c of cars) expect(terrain.height[c]).toBe(OPEN_GROUND + 2);
      for (const x of PLANE_COLUMNS) expect(isTree(map, cellOf(x, PLANE_ROW))).toBe(true);
    }
  });

  it('has glass towers above the river, each taller than the old fronts, and buildings of the usual points', () => {
    for (const seed of SEEDS) {
      const { terrain, buildings } = world(seed);
      for (const [x, z] of TOWERS) {
        for (const c of cellsOf([x, x + TOWER_SIDE - 1, z, z + TOWER_SIDE - 1])) {
          expect([terrain.kind[c], terrain.height[c] >= OPEN_GROUND + 9], `${seed}: ${x}, ${z}`).toEqual([Block.Metal, true]);
        }
      }
      for (const { points, slabs } of buildings) if (!slabs) expect(points).toBeUndefined();
    }
  });

  it('hangs the Pearl Tower of 6 points high enough to drive under', () => {
    for (const seed of SEEDS) {
      const { terrain, ground } = world(seed);
      expect(terrain.roof!.slabs.map((slab) => [slab.points, slab.cells])).toEqual([[PEARL_POINTS, cellsOf(PEARL)]]);
      for (const c of cellsOf(PEARL)) {
        expect([ground[c], terrain.height[c], terrain.roof!.bottom[c], terrain.roof!.top[c]], `${seed}: ${c}`)
          .toEqual([OPEN_GROUND, OPEN_GROUND, OPEN_GROUND + PEARL_BOTTOM, OPEN_GROUND + PEARL_TOP]);
      }
    }
    expect(PEARL_BOTTOM).toBeGreaterThanOrEqual(HEADROOM);
  });

  it('falls with the 6th point and kills who is under it, into flat rubble', () => {
    const duel = duelOn();
    put(duel.state.computer, ONTO.x, ONTO.z, duel);
    const first = hit(duel, 5);
    expect([ofType(first, 'slabFell'), ofType(first, 'damage')]).toEqual([[], []]);
    const last = hit(duel, 1, 5);
    expect(ofType(last, 'slabFell')).toHaveLength(1);
    expect(ofType(last, 'damage').map(({ side, cause }) => [side, cause])).toEqual([['computer', 'crushed']]);
    expect(duel.state.computer.hp).toBe(0);
    for (const c of cellsOf(PEARL)) expect([duel.state.terrain.height[c], duel.state.terrain.kind[c]]).toEqual([OPEN_GROUND, Block.Rubble]);
  });

  it('falls along its bank, in two pieces of 3 points that lie there as cover with a way for the widest on both sides', () => {
    const duel = duelOn();
    const { state } = duel;
    expect(FALLEN.flatMap(([area]) => cellsOf(area)).map((c) => state.terrain.height[c]).every((height) => height === OPEN_GROUND)).toBe(true);
    const events = hit(duel, 6);
    expect(ofType(events, 'slabFell')).toHaveLength(1);
    for (const [area, height, kind] of FALLEN) {
      for (const c of cellsOf(area)) expect([state.terrain.height[c], state.terrain.kind[c]], `${c}`).toEqual([OPEN_GROUND + height, kind]);
      expect([area[0] > PEARL[1], area[2] >= PEARL[2], area[3] <= PEARL[3]]).toEqual([true, true, true]);
    }
    expect(state.stacks!.length).toBeGreaterThan(0);
    const { player, computer } = state;
    // On the side of the river, and on that of the edge of the map.
    const isBeside = ([x]: readonly [number, number]) => x >= FALLEN[0][0][0] && x <= FALLEN[1][0][1] + 1;
    expect(waysOf(state.terrain, computer, (at) => !isBeside(at) || at[1] > 9.5)(20, 8.5)).toBe(true);
    expect(waysOf(state.terrain, computer, (at) => !isBeside(at) || at[1] < 9.5)(20, 8.5)).toBe(true);
    expect([player.hp, computer.hp]).toEqual([player.maxHp, computer.maxHp]);
    // Each is a building of its own from now on.
    const [first] = FALLEN;
    const spot = { x: first[0][0] + 2, y: OPEN_GROUND + first[1] + 0.6, z: first[0][2] + 1.5 };
    hit(duel, 3, 0, spot);
    expect(cellsOf(first[0]).every((c) => state.terrain.height[c] < OPEN_GROUND + first[1])).toBe(true);
    expect(cellsOf(FALLEN[1][0]).every((c) => state.terrain.height[c] === OPEN_GROUND + FALLEN[1][1])).toBe(true);
  });

  it('leaves the widest vehicle its way from each start to the ferry at the pier of that bank once it has fallen', () => {
    expect(WIDTHS[0]).toBe(WIDEST);
    for (const seed of SEEDS) {
      const duel = duelOn(seed);
      const { player, computer, terrain, ferry } = duel.state;
      hit(duel, 6);
      for (const [area, height] of FALLEN) expect(cellsOf(area).every((c) => terrain.height[c] === OPEN_GROUND + height), `seed ${seed}`).toBe(true);
      for (const [start, place, middle] of [[player, 0, 21], [computer, FAR_PIER, 18]] as const) {
        const docked = { ...terrain, height: terrain.height.slice(), kind: terrain.kind.slice() };
        const turn = [1, 2, 3, 4, 5, 6, 7, 8].find((n) => placeAt(n) === place)!;
        for (const { cell, height, kind } of ferryColumns(ferry!, turn)) [docked.height[cell], docked.kind[cell]] = [height, kind];
        const goes = waysOf(docked, start);
        // Onto the middle of the deck, and to both ends of its bank, past what has fallen.
        for (const [x, z] of [[32.5, middle + 0.5], [16.5, start === player ? 32 : 13], [46.5, start === player ? 32 : 13]]) {
          expect(goes(x, z), `seed ${seed}: ${start.side} to ${x}, ${z}`).toBe(true);
        }
      }
    }
  });

  it.each(['hard', 'hell'] as const)('leaves the computer of %s with the widest vehicle a way past what has fallen that it finds by itself', (level) => {
    const id = SELECTABLE.find((one) => VEHICLES[one].radius === WIDEST)!;
    for (const seed of SEEDS) {
      const duel = createDuel({ seed, map: 'shanghai', playerVehicle: 'howitzer', computerVehicle: id, playerShell: 'shell', pvp: { computerShell: 'shell' } });
      hit(duel, 6);
      const { pvp: _, ...rest } = duel.state;
      const state = { ...rest, difficulty: level };
      // From beside its eastern end, along the bank, to where it is behind all of that from the player that has hit it.
      put(state.player, 46.5, 6.5, duel);
      put(state.computer, 38.5, 12.5, duel);
      Object.assign(state.computer, { energy: 100, brokenDown: false });
      expect(FALLEN.every(([[, x1, , z1]]) => x1 < 38.5 && z1 < 12.5), 'it stands past the end of both').toBe(true);
      const tactician = new Tactician(level, state, mulberry32(1));
      Object.assign(tactician, { wasHit: true });
      const way = tactician.planDrive();
      expect(way, `seed ${seed}`).not.toBeNull();
      drive(state.computer, state.player, state.terrain, way!.x, way!.z, way!.distance / state.computer.speed, undefined, wallsFor(state, 'computer'));
      expect(state.computer.x, `seed ${seed}`).toBeLessThan(FALLEN[0][0][0]);
    }
  });

  it('kills whose hull is in the gap between its two pieces, so that both of them come to lie there', () => {
    const duel = duelOn();
    const { state } = duel;
    put(state.computer, 31.5, 8.5, duel);
    expect(FALLEN.flatMap(([area]) => cellsOf(area)).includes(cellAt(31.5, 8.5))).toBe(false);
    const setup: MatchSetup = {
      seed: 1, map: 'shanghai', host: 'player', delay: 6, player: { vehicle: 'howitzer', shell: 'shell' }, computer: { vehicle: 'abrams', shell: 'shell' },
    };
    hit(duel, 5);
    throwOnto(duel, 'computer', []); // at nothing, so that the last one is of the player
    const events = hit(duel, 1);
    expect(ofType(events, 'damage').map(({ side, cause }) => [side, cause])).toEqual([['computer', 'crushed']]);
    for (const [area, height] of FALLEN) expect(cellsOf(area).every((c) => state.terrain.height[c] === OPEN_GROUND + height)).toBe(true);
    expect([state.phase, state.winner]).toEqual(['over', 'player']);
    expect(isCopyOf(copyOf(duel), setup, 'shanghai', mapOf(setup))).toBe(true);
  });

  it.each(SELECTABLE)('lets no %s that lives on keep its pieces from coming to lie there, nor the bike of a Runner', (id) => {
    const duel = createDuel({ seed: 1, map: 'shanghai', playerVehicle: 'howitzer', computerVehicle: id, playerShell: 'shell', pvp: { computerShell: 'shell' } });
    const { state } = duel;
    const copy = copyOf(duel);
    copy.lost[world(1).buildings.findIndex(({ drop }) => drop)] = PEARL_POINTS - 1;
    let [killed, spared] = [0, 0];
    for (let x = 25; x <= 38; x += 0.5) {
      for (const z of [6, 6.5, 8.5, 11, 12.5]) {
        duel.load(structuredClone(copy));
        put(state.computer, x, z, duel);
        hit(duel, 1);
        const lies = FALLEN.every(([area, height]) => cellsOf(area).every((c) => state.terrain.height[c] === OPEN_GROUND + height));
        expect(lies, `${x}, ${z}: ${state.computer.hp}`).toBe(true);
        expect([state.computer.maxHp, 0], `${x}, ${z}`).toContain(state.computer.hp);
        if (state.computer.hp === 0) killed++;
        else spared++;
      }
    }
    expect([killed > 20, spared > 20]).toEqual([true, true]);
  });

  const RUNNER: MatchSetup = {
    seed: 1, map: 'shanghai', host: 'player', delay: 6, player: { vehicle: 'howitzer', shell: 'shell' }, computer: { vehicle: 'runner', shell: 'shell' },
  };
  /** The tower with its last point left, a shell of the player in the air over it, and a Runner that cannot drive at this place. */
  function lastShot({ x, z }: { x: number; z: number }): Duel {
    const duel = createDuel(duelOf(RUNNER));
    hit(duel, 5);
    throwOnto(duel, 'computer', []);
    put(duel.state.computer, x, z, duel);
    Object.assign(duel.state.computer, { energy: 0 });
    throwAt(duel, 'player', [ONTO]);
    return duel;
  }

  it.each([['in the gap between its pieces', 31.5, 8.5], ['where the sphere comes to lie', 28.5, 9], ['where the shafts do', 34, 9], ['under what hangs', 24.5, 8.5]] as const)(
    'takes both lives of a Runner %s, and a copy in which that goes on as a bike is refused', (_, x, z) => {
      const duel = lastShot({ x, z });
      const { state } = duel;
      const before = copyOf(duel);
      const events: SimEvent[] = [];
      stepWhile(() => state.phase === 'flight', () => events.push(...duel.step(1 / 60, { player: IDLE, computer: IDLE })));
      expect(ofType(events, 'damage').map(({ side, cause }) => [side, cause])).toEqual([['computer', 'crushed'], ['computer', 'crushed']]);
      expect([state.phase, state.winner, state.computer.id, state.computer.hp]).toEqual(['over', 'player', 'runnerBike', 0]);
      for (const [area, height] of FALLEN) expect(cellsOf(area).every((c) => state.terrain.height[c] === OPEN_GROUND + height)).toBe(true);
      const map = mapOf(RUNNER);
      const after = copyOf(duel);
      for (const then of [undefined, before]) expect(isCopyOf(after, RUNNER, 'shanghai', map, then)).toBe(true);
      const bike = structuredClone(after);
      Object.assign(bike.state, { phase: 'flight', winner: null });
      Object.assign(bike.state.computer, { hp: VEHICLES.runnerBike.maxHp });
      expect(isCopyOf(bike, RUNNER, 'shanghai', map, before), 'a bike that lives on').toBe(false);
      flatten(bike, map, FALLEN.flatMap(([area]) => cellsOf(area)));
      for (const then of [undefined, before]) expect(isCopyOf(bike, RUNNER, 'shanghai', map, then), 'and holds both pieces down').toBe(false);
    },
  );

  it('spares a Mortar that stands clear of the sphere, but nearer to it than the hull of a wider vehicle could', () => {
    const duel = createDuel({ seed: 1, map: 'shanghai', playerVehicle: 'howitzer', computerVehicle: 'mortar', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    const { state } = duel;
    hit(duel, 5);
    throwOnto(duel, 'computer', []);
    put(state.computer, 28.5, 11.2, duel);
    expect(ofType(hit(duel, 1), 'damage')).toEqual([]);
    expect([state.phase === 'over', state.computer.hp]).toEqual([false, state.computer.maxHp]);
    for (const [area, height] of FALLEN) expect(cellsOf(area).every((c) => state.terrain.height[c] === OPEN_GROUND + height)).toBe(true);
  });

  it.each(Object.keys(VEHICLES) as VehicleId[])('kills a %s just where its own hull is in the way of a piece, in the match, as foretold and in a copy, and who lives can drive on', (id) => {
    const { radius } = VEHICLES[id];
    const setup: MatchSetup = { ...RUNNER, computer: { vehicle: id === 'runnerBike' ? 'runner' : id, shell: 'shell' } };
    const map = mapOf(setup);
    const duel = createDuel(duelOf(setup));
    const { state } = duel;
    hit(duel, 5);
    throwOnto(duel, 'computer', []);
    Object.assign(state.computer, { id, hp: VEHICLES[id].maxHp, maxHp: VEHICLES[id].maxHp, wheelsHit: Array(VEHICLES[id].wheels).fill(false) });
    throwAt(duel, 'player', [ONTO]);
    const flying = structuredClone(duel.save());
    const { step } = Projectiles.prototype;
    let foretold: Forecast | null = null;
    vi.spyOn(Projectiles.prototype, 'step').mockImplementation(function (this: Projectiles, dt) {
      if (!foretold && state.projectiles.length > 0) {
        foretold = {} as Forecast; // its own steps are none of the match
        foretold = this.forecast(1 / 60);
      }
      step.call(this, dt);
    });
    const lies = (terrain: Duel['state']['terrain']) => FALLEN.every(([area, height, kind]) => cellsOf(area).every((c) => terrain.height[c] === OPEN_GROUND + height && terrain.kind[c] === kind));
    const wrong: string[] = [];
    let [killed, near] = [0, 0];
    for (let x = PEARL[1] + 1 - 2; x <= FALLEN[1][0][1] + 1 + 2.25; x += 0.25) {
      for (let z = FALLEN[0][0][2] - 2.25; z <= FALLEN[0][0][3] + 1 + 2.25; z += 0.25) {
        duel.load(structuredClone(flying));
        put(state.computer, x, z, duel);
        state.computer.energy = 0; // so that a copy tells where it was
        const before = copyOf(duel);
        const was = { ...state.computer };
        foretold = null;
        stepWhile(() => state.projectiles.length > 0, () => duel.step(1 / 60, { player: IDLE, computer: IDLE }));
        const away = Math.min(...FALLEN.map(([[x0, x1, z0, z1]]) => Math.hypot(Math.max(x0 - x, 0, x - x1 - 1), Math.max(z0 - z, 0, z - z1 - 1))));
        const isUnder = within(PEARL)(cellAt(x, z));
        const isDead = isUnder || away < radius;
        const { falls, after } = foretold as unknown as Forecast;
        const note = (what: string, is: boolean) => {
          if (!is) wrong.push(`${x}, ${z}: ${what}`);
        };
        note('killed or not', (state.computer.hp === 0) === isDead && (isDead || state.computer.hp === state.computer.maxHp));
        note('foretold', falls.length === 1 && isHarmedBy({ ...falls[0], harm: Infinity }, was) === isDead);
        note('both pieces', lies(state.terrain) && lies(after));
        const copy = copyOf(duel);
        note('its copy', isCopyOf(copy, setup, 'shanghai', map, before));
        if (isDead) {
          killed++;
          const alive = structuredClone(copy);
          Object.assign(alive.state, { phase: 'flight', winner: null });
          alive.state.computer.hp = 1;
          note('a copy in which it lives', !isCopyOf(alive, setup, 'shanghai', map, before));
          continue;
        }
        if (away < WIDEST) near++;
        // As one that comes there from elsewhere may stand there, over nothing that is in its way.
        const v = { ...state.computer, energy: 100 };
        const gone = { ...state.player, x: -50, z: -50 };
        note('stands clear', canStand({ ...v, x: -20, z: -20 }, gone, state.terrain, [], x, z));
        const ways = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]].map(([dx, dz]) => drive({ ...v }, gone, state.terrain, dx, dz, 2 / v.speed));
        note('drives on', Math.max(...ways) > 1.9);
      }
    }
    vi.restoreAllMocks();
    expect(wrong).toEqual([]);
    expect([killed > 300, near > 10 || radius === WIDEST], `${killed}, ${near}`).toEqual([true, true]);
  }, 60_000);

  it('is foretold with both pieces lying there, whether a Runner of the player is in the gap or not', () => {
    for (const x of [31.5, 12]) {
      const setup: MatchSetup = { ...RUNNER, player: RUNNER.computer, computer: RUNNER.player };
      const duel = createDuel(duelOf(setup));
      hit(duel, 5);
      throwOnto(duel, 'computer', []);
      put(duel.state.player, x, 8.5, duel);
      throwAt(duel, 'player', [ONTO]);
      const { step } = Projectiles.prototype;
      let foretold: Forecast | null = null;
      const spy = vi.spyOn(Projectiles.prototype, 'step').mockImplementationOnce(function (this: Projectiles, dt) {
        foretold = this.forecast(dt);
        step.call(this, dt);
      });
      duel.step(1 / 60, { player: IDLE, computer: IDLE });
      spy.mockRestore();
      const { after, falls } = foretold as unknown as Forecast;
      for (const [area, height] of FALLEN) expect(cellsOf(area).map((c) => after.height[c]), `${x}`).toEqual(cellsOf(area).map(() => OPEN_GROUND + height));
      expect(falls.map(({ lands }) => lands)).toEqual([true]);
    }
  });

  it('is feared by the computer wherever a hull would be in the way of its pieces, and no farther off', () => {
    const sim = createSim({ playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', map: 'shanghai', seed: 1, difficulty: 'hell' });
    const { state } = sim;
    Object.assign(state.computer, { x: 31.5, z: 8.5 });
    refreshVehicle(state.computer, state.terrain);
    const drop = state.terrain.roof!.falls.find(({ staged }) => staged)!;
    expect(isHarmedBy(drop, state.computer)).toBe(true);
    for (const [x, z, is] of [[31.5, 10.5, true], [31.5, 11.5, true], [31.5, 11.6, false], [25, 11.4, false], [38, 8.5, false]] as const) {
      expect(isHarmedBy(drop, { ...state.computer, x, z }), `${x}, ${z}`).toBe(is);
    }
  });

  it.each(FALLEN.map(([area]) => area))('kills who is where it comes to lie: columns %i to %i', (x0, x1, z0, z1) => {
    const duel = duelOn();
    put(duel.state.computer, (x0 + x1 + 1) / 2, (z0 + z1 + 1) / 2, duel);
    const events = hit(duel, 6);
    expect(ofType(events, 'damage').map(({ side, cause }) => [side, cause])).toEqual([['computer', 'crushed']]);
    expect(duel.state.computer.hp).toBe(0);
  });

  /** A shot that flies level and fast to the east, three blocks on from here, through this place. */
  const through = (x: number, y: number, z: number): Spot => ({ x: x - 3, y, z, vel: { x: 30, y: 0, z: 0 } });

  it.each([
    ['past the upper sphere, over a corner of its cells', 23.5, 15, 7.5],
    ['through the line of its mast', 25, 14, 9],
  ] as const)('lets a shot pass high up %s', (_, x, y, z) => {
    const events = throwOnto(duelOn(), 'player', [through(x, OPEN_GROUND + y, z)]);
    expect([ofType(events, 'slabHit'), ofType(events, 'slabFell')]).toEqual([[], []]);
    const onTower = ofType(events, 'impact').filter(({ pos }) => pos.x >= PEARL[0] && pos.x <= PEARL[1] + 1
      && pos.z >= PEARL[2] && pos.z <= PEARL[3] + 1);
    expect(onTower).toEqual([]);
  });

  it('is hit by a shot into its lower sphere, and falls to 6 of them', () => {
    const duel = duelOn();
    const spot = through(25, OPEN_GROUND + 6, 9);
    const first = hit(duel, 1, 0, spot);
    expect(ofType(first, 'slabHit').map(({ left }) => left)).toEqual([PEARL_POINTS - 1]);
    expect(ofType(hit(duel, 4, 1, spot), 'slabFell')).toEqual([]);
    expect(ofType(hit(duel, 1, 5, spot), 'slabFell')).toHaveLength(1);
  });

  it('loses a shot that comes down in the river', () => {
    const duel = duelOn();
    const before = duel.state.terrain.height.slice();
    const events = throwOnto(duel, 'player', [{ x: 12.5, y: OPEN_GROUND + 2, z: 20.5 }]);
    expect(ofType(events, 'terrainChanged')).toEqual([]);
    expect(duel.state.terrain.height).toEqual(before);
  });

  it.each(SELECTABLE)('lets %s reach the far bank from either start', (id) => {
    for (const side of ['player', 'computer'] as const) {
      let reached = false;
      for (let step = 0; step <= 40 && !reached; step++) {
        const duel = createDuel({
          seed: 1, map: 'shanghai', playerVehicle: id, computerVehicle: id, playerShell: 'shell', pvp: { computerShell: 'shell' },
        });
        if (side === 'computer') { // hand the turn over
          duel.endMove('player');
          duel.fire('player');
          for (let t = 0; t < 2000 && duel.state.turn !== 'computer'; t++) duel.step(1 / 30, { player: IDLE, computer: IDLE });
        }
        duel.endMove(side);
        const { yaw } = duel.state[side];
        duel.setAim(side, yaw, PITCH_MIN + ((PITCH_MAX - PITCH_MIN) * step) / 40);
        duel.fire(side);
        const events = [];
        for (let t = 0; t < 2000; t++) events.push(...duel.step(1 / 30, { player: IDLE, computer: IDLE }));
        reached = ofType(events, 'impact').some(({ pos }) => (side === 'player' ? pos.z < RIVER[0] : pos.z > RIVER[1] + 1));
      }
      expect(reached, side).toBe(true);
    }
  }, 60_000);

  it('has 4 fuel tanks, two on each bank, one of them 6 to 10 blocks from its start', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.fuel).toEqual(TANKS.map(([x, z]) => cellOf(x, z)).sort((a, b) => a - b));
      const { player, computer } = startsOf(map);
      for (const [{ x, z }, own] of [[computer, TANKS.slice(0, 2)], [player, TANKS.slice(2)]] as const) {
        const far = Math.hypot(own[0][0] + 0.5 - x, own[0][1] + 0.5 - z);
        expect(far).toBeGreaterThanOrEqual(6);
        expect(far).toBeLessThanOrEqual(10);
        for (const [tx, tz] of own) {
          expect(pathExists(map.terrain, cellAt(x, z), cellOf(tx, tz), WIDEST), `${seed}: ${tx}, ${tz}`).toBe(true);
        }
      }
    }
  });

  it('has its declared cover only, none scattered by chance', () => {
    for (const seed of SEEDS) expect(world(seed).cover, `seed ${seed}`).toEqual([]);
  });

  it('is the same for the same seed, and others differ', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(world(1).terrain.height).not.toEqual(world(2).terrain.height);
  });

  it('is a clear night with the river on past the field, the tall towers above and a boat moored', () => {
    const { weather, mood, look, land, dress, landmarks } = THEMES.shanghai;
    expect([weather, look?.weathering]).toEqual(['clear', undefined]);
    expect(mood[0] & 0xff).toBeLessThan(0x80); // a dark blue sky
    expect(look?.lights?.length).toBeGreaterThan(0);
    expect([BEYOND.z0, BEYOND.z1]).toEqual([RIVER[0], RIVER[1] + 1]);
    const noise = { fine: true, seed: 1, snow: false, chance: () => 0.5 };
    const edge = { kind: Block.Concrete, h: OPEN_GROUND };
    for (const x of [-40, MAP_W + 40]) expect(land(x, 20, 40, edge, noise).kind).toBe(Block.Water);
    expect(landmarks).toHaveLength(2);
    expect([TWIST.z < 0, OPENER.z < 0, FERRY.x < 0, BARGES.every((x) => x > MAP_W)]).toEqual([true, true, true, true]);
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

  it.each(['high', 'low'] as const)('hangs strings of lights on its houses on %s quality, within the budget', (quality) => {
    for (const seed of [1, 7, 42]) {
      const { terrain } = world(seed);
      const res = new Res();
      const view = new BoxTerrain(res);
      view.load(terrain, THEMES.shanghai.look);
      const lights = new Lights(res, quality);
      lights.load(terrain, view, THEMES.shanghai.look?.lights);
      expect(lights.live, `${seed}`).toBeGreaterThan(MAX_BULBS[quality] / 3);
      expect(lights.live, `${seed}`).toBeLessThanOrEqual(MAX_BULBS[quality]);
    }
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'shanghai', seed: 1 }).state.map).toBe('shanghai');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'shanghai', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 120_000);
});
