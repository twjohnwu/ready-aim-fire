// A building cracks at the first throw of shells or boulders that reaches it, loses a part to the second and falls at the third.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { ShellId, SimEvent, Vec3, VehicleId } from '../src/contract';
import { PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel } from '../src/sim';
import { createMatch } from '../src/sim/match';
import type { Forecast } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { SMALL_CRATER_RADIUS } from '../src/sim/terrain';
import { IDLE, land, ofType, runUntil, throwAt, throwOnto } from './helpers';
import { townOf, type Rect } from './town';

/** Set to make every generated map flat open ground with these box-shaped buildings. */
const town = vi.hoisted(() => ({ rects: null as Rect[] | null }));
vi.mock('../src/sim/terrain', async (original) => {
  const real = await original<typeof import('../src/sim/terrain')>();
  return {
    ...real,
    generateMap: (...args: Parameters<typeof real.generateMap>) => (town.rects ? townOf(town.rects) : real.generateMap(...args)),
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  town.rects = null;
});

const HOUSE: Rect = [28, 4, 6, 14, 5];
const ROOF = { x: 31, y: 9, z: 10.4 };
const EAST = Math.PI / 2; // from the player towards the computer
const STILL = { player: IDLE, computer: IDLE };

function match(playerVehicle: VehicleId, playerShell: ShellId, rects: Rect[] = [HOUSE], computerShell: ShellId = playerShell) {
  town.rects = rects;
  const make = () => createDuel({
    playerVehicle, computerVehicle: 'mangonel', playerShell, seed: 3, map: 'forest', pvp: { computerShell },
  });
  const duel = make();
  const { terrain } = duel.state;
  return { duel, make, terrain, before: terrain.height.slice(), houses: townOf(rects).buildings.map(({ cells }) => cells) };
}

const away = (cell: number, { x, z }: Vec3) => Math.hypot((cell % MAP_W) + 0.5 - x, Math.floor(cell / MAP_W) + 0.5 - z);
const told = (events: SimEvent[]) => ({
  hit: ofType(events, 'buildingHit').map((e) => e.cells), bitten: ofType(events, 'buildingBitten').length, down: ofType(events, 'collapse').map((e) => e.cells),
});

describe.each(['shell', 'boulder'] as const)('a building and a %s', (shell) => {
  it.each<[string, Rect]>([
    ['one cell', [31, 10, 1, 1, 1]], ['two cells', [31, 10, 2, 1, 1]], ['12 cells', [29, 9, 4, 3, 2]], ['84 cells', HOUSE],
    ['240 cells', [24, 4, 12, 20, 9]],
  ])('of %s cracks, loses at most half within the radius, and falls: three throws', (_name, rect) => {
    const { duel, terrain, before, houses: [cells] } = match('trebuchet', shell, [rect]);
    const spot = { x: 31.4, y: 13, z: 10.4 };
    const first = throwOnto(duel, 'player', [spot]);
    expect(told(first)).toEqual({ hit: [cells], bitten: 0, down: [] });
    expect(ofType(first, 'terrainChanged')).toEqual([]);
    expect(terrain.height).toEqual(before);
    expect([duel.save().lost, duel.state.cracked]).toEqual([[1], cells]);

    const second = throwOnto(duel, 'computer', [spot]);
    expect(told(second)).toEqual({ hit: [], bitten: 1, down: [] });
    const near = cells.filter((c) => away(c, spot) <= SMALL_CRATER_RADIUS).sort((a, b) => away(a, spot) - away(b, spot) || a - b);
    const gone = near.slice(0, Math.floor(cells.length / 2));
    const left = cells.filter((c) => !gone.includes(c));
    const [bitten] = ofType(second, 'buildingBitten');
    expect([bitten.cells, bitten.left]).toEqual([gone, left]);
    before.forEach((height, c) => expect(terrain.height[c], `${c}`).toBe(gone.includes(c) ? 3 : height));
    expect([duel.save().lost, duel.state.cracked]).toEqual([[2], left]);

    expect(told(throwOnto(duel, 'player', [{ ...spot, x: (left[0] % MAP_W) + 0.5, z: Math.floor(left[0] / MAP_W) + 0.5 }])))
      .toEqual({ hit: [], bitten: 0, down: [left] });
    for (const c of left) expect([terrain.kind[c], terrain.height[c] <= 5]).toEqual([Block.Rubble, true]);
    expect([duel.save().lost, duel.state.cracked]).toEqual([[3], []]);
  });

  it('is hit by a shot into its wall, which digs nothing', () => {
    const { duel, terrain, before, houses } = match('trebuchet', shell);
    const spot = { x: 26, y: 6, z: 10.5, vel: { x: 25, y: 0, z: 0 } };
    expect(told(throwOnto(duel, 'player', [spot]))).toEqual({ hit: houses, bitten: 0, down: [] });
    expect(terrain.height).toEqual(before);
    const [{ cells }] = ofType(throwOnto(duel, 'computer', [spot]), 'buildingBitten');
    expect(cells.length).toBeGreaterThan(4);
    before.forEach((height, c) => expect(terrain.height[c]).toBe(cells.includes(c) ? 3 : height));
  });

  it('is hit from the ground beside it, where the crater is dug as ever and takes nothing of it', () => {
    const { duel, terrain, before, houses } = match('trebuchet', shell);
    const spot = { x: 26.8, y: 5, z: 10.4 };
    expect(told(throwOnto(duel, 'player', [spot]))).toEqual({ hit: houses, bitten: 0, down: [] });
    before.forEach((height, c) => {
      expect(terrain.height[c], `${c}`).toBe(away(c, spot) <= SMALL_CRATER_RADIUS && !houses[0].includes(c) ? 2 : height);
    });
  });

  it('is not hit from more than the crater radius away', () => {
    const { duel } = match('trebuchet', shell);
    expect(told(throwOnto(duel, 'player', [{ x: 26.4, y: 5, z: 10.5 }]))).toEqual({ hit: [], bitten: 0, down: [] });
    expect(duel.save().lost).toEqual([0]);
  });

  it('is hit once by all the pellets of one throw', () => {
    const { duel, terrain, before, houses } = match('mangonel', shell);
    const spots = [5.5, 10.5, 15.5, 10.5].map((z) => ({ x: 28.5, y: 9, z }));
    expect(told(throwOnto(duel, 'player', spots))).toEqual({ hit: houses, bitten: 0, down: [] });
    for (const c of houses[0]) expect(terrain.height[c]).toBe(before[c]);
    // The second takes the part around the first pellet alone.
    const [{ cells }] = ofType(throwOnto(duel, 'computer', spots), 'buildingBitten');
    expect([...cells].sort()).toEqual(houses[0].filter((c) => away(c, spots[0]) <= SMALL_CRATER_RADIUS).sort());
    expect(duel.save().lost).toEqual([2]);
  });

  it('adds up with the 1910 of a Mangonel, whichever comes first', () => {
    const { duel, houses } = match('trebuchet', shell, [HOUSE, [28, 24, 6, 6, 5]], 'bomb1910');
    const other = { x: 31, y: 8, z: 27 };
    expect(told(throwOnto(duel, 'player', [ROOF]))).toEqual({ hit: [houses[0]], bitten: 0, down: [] });
    // Cracked and down at once; the other one is bitten, and the shell fells it.
    expect(told(throwOnto(duel, 'computer', [{ ...ROOF, y: 8 }, other]))).toEqual({ hit: [], bitten: 1, down: [houses[0]] });
    expect(duel.save().lost).toEqual([3, 2]);
    expect(told(throwOnto(duel, 'player', [{ ...other, x: 28.5, z: 24.5, y: 9 }])).down).toHaveLength(1);
  });

  it('is the same on a device that has the match from a copy, at every stage and in the middle of a throw', () => {
    for (const stage of [1, 2]) {
      const { duel, make } = match('mangonel', shell);
      const sides = ['player', 'computer', 'player'] as const;
      for (const side of sides.slice(0, stage - 1)) throwOnto(duel, side, [ROOF]);
      throwAt(duel, sides[stage - 1], [ROOF, { ...ROOF, y: 20, z: 7 }]);
      for (let i = 0; i < 60 && duel.save().lost[0] < stage; i++) duel.step(1 / 60, STILL);
      for (const midThrow of [true, false]) {
        if (!midThrow) land(duel);
        expect(duel.state.projectiles.length > 0).toBe(midThrow);
        const copy = JSON.parse(JSON.stringify(duel.save()));
        expect(readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 0, s: copy })).toMatchObject({ t: 'snap' });
        const [here, there] = [make(), make()];
        here.load(structuredClone(copy));
        there.load(structuredClone(copy));
        expect([there.hash(), there.state.cracked]).toEqual([duel.hash(), duel.state.cracked]);
        const rest = [here, there].map((d) => [
          ...land(d), ...sides.slice(stage).flatMap((side) => throwOnto(d, side, [{ ...ROOF, x: 28.5, z: side === 'player' ? 4.5 : 16.5 }])),
        ]);
        expect(rest[1]).toEqual(rest[0]);
        expect(told(rest[0]).down).toHaveLength(1);
        expect(there.hash()).toBe(here.hash());
      }
    }
  });

  it('lets the next shot through its gap, as the preview shows', () => {
    const { duel } = match('trebuchet', shell, [[24, 14, 2, 12, 6]]);
    const aim = () => {
      for (let i = 0; i < 600 && !(duel.state.turn === 'player' && duel.state.phase === 'move'); i++) duel.step(1 / 60, STILL);
      duel.endMove('player');
      duel.setAim('player', EAST, 0.05);
      const { landing } = duel.preview('player');
      duel.fire('player');
      const [{ pos }] = ofType(land(duel), 'impact');
      expect(Math.hypot(pos.x - landing!.x, pos.z - landing!.z)).toBeLessThan(0.5);
      return landing!.x;
    };
    expect(aim()).toBeLessThan(26); // cracks
    throwOnto(duel, 'computer', []);
    expect(aim()).toBeLessThan(26); // takes the wall away
    throwOnto(duel, 'computer', []);
    expect(aim()).toBeGreaterThan(26);
  });

  describe('that explodes on something else beside it', () => {
    const AT = { x: 27, z: 10.5 };
    const DOWN = { ...AT, y: 9 };
    /** The computer's vehicle beside the house, close enough for a shot into it to reach the wall. */
    function parked(playerVehicle: VehicleId, computerVehicle: VehicleId = 'mangonel', seed = 3) {
      town.rects = [HOUSE];
      const duel = createDuel({ playerVehicle, computerVehicle, playerShell: shell, seed, map: 'forest', pvp: { computerShell: shell } });
      Object.assign(duel.state.computer, AT);
      return { duel, terrain: duel.state.terrain, before: duel.state.terrain.height.slice(), houses: townOf([HOUSE]).buildings.map(({ cells }) => cells) };
    }

    it('on a vehicle: cracks, loses the part in reach, and falls, and nothing is dug', () => {
      const { duel, terrain, before, houses } = parked('howitzer', 'mangonel', 5); // no boulder of this seed ends the match
      const hit = (z = AT.z) => {
        duel.state.computer.z = z;
        duel.state.computer.hp = duel.state.computer.maxHp;
        const events = throwOnto(duel, 'player', [{ ...DOWN, z }]);
        throwOnto(duel, 'computer', []);
        const [impact] = ofType(events, 'impact');
        expect(impact.on).toBe('vehicle');
        expect(ofType(events, 'damage').map((e) => e.side)).toEqual(['computer']);
        return { ...told(events), pos: impact.pos };
      };
      const first = hit();
      expect(first).toMatchObject({ hit: houses, bitten: 0, down: [] });
      expect(terrain.height).toEqual(before);
      const second = hit();
      expect(second).toMatchObject({ hit: [], bitten: 1, down: [] });
      const gone = houses[0].filter((c) => away(c, second.pos) <= SMALL_CRATER_RADIUS);
      expect(gone.length).toBeGreaterThan(0);
      before.forEach((height, c) => expect(terrain.height[c]).toBe(gone.includes(c) ? 3 : height));
      // The rest is out of reach of the same place now.
      expect(hit(12.5)).toMatchObject({ hit: [], bitten: 0, down: [houses[0].filter((c) => !gone.includes(c))] });
      expect(terrain.crater.some(Boolean)).toBe(false);
      expect(duel.save().lost).toEqual([3]);
    });

    it('on a vehicle: a barrier beside it takes the point', () => {
      town.rects = [[45, 25, 1, 3, 1]];
      const duel = createDuel({
        playerVehicle: 'trebuchet', computerVehicle: 'quarryback', playerShell: shell, seed: 3, map: 'forest', pvp: { computerShell: 'shell' },
      });
      Object.assign(duel.state.computer, { x: 43.9, z: 25.99 });
      const events = throwOnto(duel, 'player', [{ x: 44.79, y: 9, z: 25.99 }]);
      const [{ on, pos }] = ofType(events, 'impact');
      expect([on, pos.x, pos.z]).toEqual(['vehicle', 44.79, 25.99]);
      const barrier = [25, 26, 27].map((z) => z * MAP_W + 45);
      expect(told(events)).toEqual({ hit: [barrier], bitten: 0, down: [] });
      expect(duel.state.cracked).toEqual(barrier);
    });

    it('on a tree', () => {
      const { duel, terrain, before, houses } = match('trebuchet', shell);
      const tree = 10 * MAP_W + 26;
      terrain.height[tree] = 9;
      terrain.kind[tree] = Block.Leaf;
      const events = throwOnto(duel, 'player', [{ x: 26.9, y: 12, z: 10.5 }]);
      expect(told(events)).toEqual({ hit: houses, bitten: 0, down: [] });
      expect(terrain.height).toEqual(before); // felled, and no crater
    });

    it('on a standing sword', () => {
      const { duel, houses } = match('trebuchet', shell);
      const cell = 10 * MAP_W + 26;
      duel.state.obstacles.push({ kind: 'sword', cell });
      const events = throwOnto(duel, 'player', [{ x: 26.9, y: 12, z: 10.5 }]);
      expect(ofType(events, 'swordBroken').map((e) => e.cell)).toEqual([cell]);
      expect(told(events)).toEqual({ hit: houses, bitten: 0, down: [] });
    });

    it('takes one point for all the pellets of a throw, on the vehicle, the roof and the ground', () => {
      const { duel, houses } = parked('mangonel');
      const events = throwOnto(duel, 'player', [DOWN, ROOF, { x: 26.8, y: 5, z: 6 }, DOWN]);
      expect(ofType(events, 'impact').map((e) => e.on).sort()).toEqual(['ground', 'ground', 'vehicle', 'vehicle']);
      expect(told(events)).toEqual({ hit: houses, bitten: 0, down: [] });
      expect(duel.save().lost).toEqual([1]);
    });

    it('takes nothing when the gun or a dodge stops it, or in water', () => {
      const seen = new Set<string>();
      for (const [id, stop] of [['abrams', 'blocked'], ['mortar', 'dodged']] as const) {
        for (let seed = 1; seed <= 60; seed++) {
          const { duel } = parked('trebuchet', id, seed);
          const events = throwOnto(duel, 'player', [DOWN]);
          const stopped = ofType(events, stop).length > 0;
          if (stopped) seen.add(stop);
          expect([ofType(events, 'impact').length, duel.save().lost]).toEqual(stopped ? [0, [0]] : [1, [1]]);
        }
      }
      expect([...seen]).toEqual(['blocked', 'dodged']);
      const { duel, terrain } = match('trebuchet', shell);
      terrain.kind[10 * MAP_W + 27] = Block.Water;
      expect(told(throwOnto(duel, 'player', [{ x: 27.4, y: 9, z: 10.5 }]))).toEqual({ hit: [], bitten: 0, down: [] });
    });

    it('hurts by where the vehicles stood before anything came down', () => {
      const { duel } = parked('howitzer');
      for (const side of ['player', 'computer'] as const) throwOnto(duel, side, [{ ...ROOF, z: 5 }]);
      // On the roof, too high to be hurt by the shot into the other one below, which brings the house down.
      Object.assign(duel.state.player, { x: 30, y: 8, z: 10.5 });
      const events = throwOnto(duel, 'player', [DOWN]);
      expect(told(events).down).toHaveLength(1);
      expect(duel.state.player.y).toBeLessThan(6);
      expect(ofType(events, 'damage').map((e) => e.side)).toEqual(['computer']);
    });
  });

  it('that breaks is out of the way of the later pellets in what the computer foresees too', () => {
    const forecasts: Forecast[] = [];
    const { evasion } = Tactician.prototype;
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation(function (this: Tactician, usual, forecast) {
      forecasts.push(forecast());
      return evasion.call(this, null, forecast);
    });
    let brought = 0;
    for (let seed = 1; seed <= 12; seed++) {
      town.rects = [[26, 12, 1, 16, 4]];
      const sim = createMatch({
        playerVehicle: 'mangonel', computerVehicle: 'howitzer', playerShell: shell, seed, map: 'forest', difficulty: 'hard',
      }, mulberry32(seed));
      for (let shot = 0; shot < 3; shot++) {
        runUntil(sim, () => sim.state.turn === 'player' && sim.state.phase === 'move');
        sim.state.player.hp = sim.state.player.maxHp;
        sim.state.computer.hp = sim.state.computer.maxHp;
        sim.state.computer.energy = 0; // it stays where it is
        sim.endMove();
        sim.setAim(EAST, 0.09);
        forecasts.length = 0;
        sim.fire();
        const events = runUntil(sim, () => sim.state.projectiles.length === 0);
        brought += told(events).bitten + told(events).down.length;
        const real = ofType(events, 'impact').map((e) => e.pos);
        const foreseen = forecasts[0].impacts.map((e) => e.pos);
        expect(foreseen, `seed ${seed}`).toHaveLength(real.length);
        foreseen.forEach((pos, i) => {
          expect(Math.hypot(pos.x - real[i].x, pos.z - real[i].z), `seed ${seed}`).toBeLessThan(0.5);
        });
      }
    }
    expect(brought).toBeGreaterThan(6);
  });
});

it.each(['lance', 'rooster', 'mjolnir', 'sword', 'molotov'] as const)('a %s does nothing to a building', (shell) => {
  const { duel, terrain, before } = match('mangonel', shell);
  const spots = [ROOF, { x: 26.8, y: 5, z: 10 }, { x: 26, y: 6, z: 6, vel: { x: 25, y: 0, z: 0 } }];
  for (const side of ['player', 'computer'] as const) {
    const events = throwOnto(duel, side, spots);
    expect(ofType(events, 'impact').length).toBeGreaterThan(2);
    expect(told(events)).toEqual({ hit: [], bitten: 0, down: [] });
  }
  expect(terrain.height).toEqual(before);
  expect(duel.save().lost).toEqual([0]);
});

it('the beam does nothing to a building', () => {
  const { duel, terrain, before } = match('trebuchet', 'beam', [[24, 14, 2, 12, 6]]);
  duel.endMove('player');
  duel.setAim('player', EAST, 0);
  duel.fire('player');
  const events = duel.step(1 / 60, STILL);
  expect(ofType(events, 'beam')[0].result).toBe('terrain');
  expect(told(events)).toEqual({ hit: [], bitten: 0, down: [] });
  expect([terrain.height, duel.save().lost]).toEqual([before, [0]]);
});
