import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, PITCH_MAX, PITCH_MIN, type VehicleState } from '../src/contract';
import type { Kit } from '../src/render/outskirts';
import { BoxTerrain } from '../src/render/boxes';
import { Lights, MAX_BULBS } from '../src/render/lights';
import { Res } from '../src/render/res';
import { THEMES } from '../src/render/themes';
import { BARGES, FERRY, OPENER, RIVER as BEYOND, TWIST } from '../src/render/themes/shanghai';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import {
  CAR, CLOCK, CLOCK_HEIGHT, CROSSING, FERRY as DECK, OLD, PEARL, PEARL_BOTTOM, PEARL_POINTS, PEARL_TOP, PIERS, PLANE_COLUMNS, PLANE_ROW, RIVER, ROADS,
  TANKS, TOWER_SIDE, TOWERS,
} from '../src/sim/maps/shanghai';
import { mulberry32 } from '../src/sim/rng';
import { HEADROOM } from '../src/sim/roof';
import { cellAt, generateMap, isTree, nearStart, pathExists, startsConnected, startsOf } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { IDLE, ofType, type Spot, throwOnto } from './helpers';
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
