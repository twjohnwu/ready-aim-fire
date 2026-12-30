// What of a vehicle takes a fuel tank: any part of its hull, a wheel or a track that touches it, by whatever the two have come together.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { MatchState, Side, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { duelOf, isCopyOf, mapOf, type MatchSetup, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel, VEHICLES, type Duel } from '../src/sim';
import { breakFuel, FUEL_SHAPE, takeFuel } from '../src/sim/fuel';
import { footEntry } from '../src/sim/hit';
import { MAP_IDS, generateMap, startsOf } from '../src/sim/terrain';
import { mulberry32 } from '../src/sim/rng';
import { createVehicle, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, ofType, stepWhile, throwOnto } from './helpers';
import { cellOf, DROPPED, RANGE, range, ship } from './range';
import { copyOf } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const TANK = cellOf(20, 30); // far from everybody and everything
const [X, Z] = [20.5, 30.5];
const FAR = { x: 50.5, z: 30.5 };
const TOP = { x: 22.5, y: 11.6, z: 26.5 }; // onto the ship

const setupOf = (vehicle: VehicleId, other: VehicleId = 'abrams'): MatchSetup => ({
  seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle, shell: 'shell' }, computer: { vehicle: other, shell: 'shell' },
});
const duelWith = (fuel: readonly number[], vehicle: VehicleId = 'abrams', ...more: NonNullable<Parameters<typeof range>[5]>[]): Duel => {
  range([], undefined, fuel, [], undefined, ...more);
  return createDuel(duelOf(setupOf(vehicle)));
};
const put = ({ state }: Duel, side: Side, at: Partial<VehicleState>): VehicleState => {
  Object.assign(state[side], { brokenDown: false }, at);
  refreshVehicle(state[side], state.terrain);
  return state[side];
};
const taken = (events: SimEvent[]) => ofType(events, 'fuelTaken').map(({ side, cell }) => [side, cell]);

/** How far to the side the outermost part of its hull, wheels or tracks is. */
const widthOf = (id: VehicleId) => Math.max(...VEHICLES[id].parts.filter(({ role, attach }) => role !== 'deco' && attach === 'hull').map(({ center, size }) => Math.abs(center[0]) + size[0] / 2));
/** So far beside its middle may a tank lie that a vehicle of this heading just touches. */
const limitOf = (id: VehicleId, heading: number) => widthOf(id) - Math.min(...FUEL_SHAPE.x.flatMap((x) => FUEL_SHAPE.z.map((z) => x * Math.cos(heading) - z * Math.sin(heading))));

/** Drives straight past the tank, so far beside its middle; tells whether its own middle was ever on the cell. */
function past(id: VehicleId, degrees: number, beside: number, energy = 50) {
  const duel = duelWith([TANK], id);
  const heading = (degrees * Math.PI) / 180;
  const [ahead, left] = [{ x: Math.sin(heading), z: Math.cos(heading) }, { x: Math.cos(heading), z: -Math.sin(heading) }];
  const v = put(duel, 'player', { x: X - 4 * ahead.x - beside * left.x, z: Z - 4 * ahead.z - beside * left.z, heading, energy });
  const from = { x: v.x, z: v.z };
  const events: SimEvent[] = [];
  let isOver = false;
  stepWhile(() => Math.hypot(v.x - from.x, v.z - from.z) < 8, () => {
    events.push(...duel.step(1 / 60, { ...STILL, player: ahead }));
    isOver ||= cellOf(Math.floor(v.x), Math.floor(v.z)) === TANK;
  }, 'it does not get past', 600);
  return { duel, v, events, isOver };
}

describe('driving past one', () => {
  const KINDS = ['ballista', 'runnerBike', 'trebuchet', 'abrams', 'tiger2'] as const satisfies readonly VehicleId[];
  const WAYS = KINDS.flatMap((id) => [0, 45, 90, 135].map((degrees) => [id, degrees] as const));

  it.each(WAYS.filter(([id]) => id !== 'runnerBike'))('%s at %i degrees takes the one under its wheels or its track, though its middle never comes over the cell', (id, degrees) => {
    const wheel = VEHICLES[id].parts.find(({ role, center }) => role === 'wheel' && center[0] > 0)!;
    for (const beside of [wheel.center[0], -wheel.center[0]]) {
      const { duel, events, isOver } = past(id, degrees, beside);
      expect([isOver, taken(events), duel.state.fuel]).toEqual([false, [['player', TANK]], []]);
    }
  });

  it.each(WAYS)('%s at %i degrees takes one that it only clips, and none that lies just beside it', (id, degrees) => {
    const limit = limitOf(id, (degrees * Math.PI) / 180);
    const [clips, misses] = [-0.05, 0.05].map((more) => past(id, degrees, limit + more));
    expect([taken(clips.events), clips.duel.state.fuel]).toEqual([[['player', TANK]], []]);
    expect([taken(misses.events), misses.duel.state.fuel]).toEqual([[], [TANK]]);
  });

  it('gives as much as ever, and is used up by a full one too', () => {
    const { v, events } = past('abrams', 0, 1.6);
    expect(ofType(events, 'fuelTaken')).toMatchObject([{ energy: 10 }]);
    expect(v.energy).toBeCloseTo(50 - 8 + 10, 0);
    const { state } = duelWith([TANK]);
    const told: SimEvent[] = [];
    takeFuel({ state, emit: (e) => told.push(e) }, { ...state.player, x: X + 1.6, z: Z, heading: 0, energy: 100 }, []);
    expect([state.fuel, told]).toEqual([[], [{ type: 'fuelTaken', side: 'player', cell: TANK, energy: 0 }]]);
  });

  it('the gun over one takes nothing: it is not on the ground', () => {
    const duel = duelWith([TANK]);
    const v = put(duel, 'player', { x: X, z: Z - 3, heading: Math.PI / 2, yaw: 0 }); // the barrel points right over it
    const told: SimEvent[] = [];
    takeFuel({ state: duel.state, emit: (e) => told.push(e) }, v, []);
    expect([duel.state.fuel, told]).toEqual([[TANK], []]);
  });

  it('one that turns against a wall takes what its corner swings onto', () => {
    const duel = duelWith([TANK]);
    const { terrain } = duel.state;
    // A wall to the east that it is against; across the way it reaches farther than to its sides.
    for (let z = 24; z < 38; z++) terrain.height[cellOf(24, z)] = 9;
    const v = put(duel, 'player', { x: 24 - VEHICLES.abrams.radius, z: Z, heading: 0, energy: 50 });
    duel.state.fuel = [TANK]; // 1.9 from its middle to the west, and it is 1.4 wide to each side and 1.85 long
    const events: SimEvent[] = [];
    for (let i = 0; i < 30; i++) events.push(...duel.step(1 / 60, { ...STILL, player: { x: 1, z: 0 } }));
    expect([v.x, v.energy > 50, taken(events)]).toEqual([24 - VEHICLES.abrams.radius, true, [['player', TANK]]]);
  });

  it('one at the foot of a ledge is out of touch, one that lies a block lower is not', () => {
    for (const [rise, isTaken] of [[0, true], [1, true], [2, false], [-1, true], [-2, false]] as const) {
      const { state } = duelWith([TANK]);
      const v = { ...state.player, x: X + 1.6, z: Z, y: state.terrain.height[TANK] + rise, heading: 0 };
      takeFuel({ state, emit: () => {} }, v, []);
      expect(state.fuel, `${rise}`).toEqual(isTaken ? [] : [TANK]);
    }
  });

  describe('over an edge within one tick', () => {
    const PATCH = { x: FUEL_SHAPE.x.map((x) => X + x) as [number, number], z: FUEL_SHAPE.z.map((z) => Z + z) as [number, number] };

    /**
     * Drives for one tick over the edge between two levels, so many blocks over the tank, from many places and in many directions. `isMeant` picks those to
     * look at by where it touches the tank, seen from above: where it starts, as its middle comes to the edge, and where it ends.
     */
    function over(edge: number, before: number, after: number, isMeant: (start: boolean, atEdge: boolean, end: boolean) => boolean) {
      const found: boolean[] = [];
      for (const id of ['abrams', 'ballista', 'mortar'] as const) {
        const duel = duelWith([TANK], id);
        const { terrain } = duel.state;
        for (let z = 20; z < MAP_D - 1; z++) for (let x = 12; x < 30; x++) terrain.height[cellOf(x, z)] = 3 + (z < edge ? before : after);
        terrain.height[TANK] = 3;
        const saved = duel.save();
        for (let degrees = -60; degrees <= 60; degrees += 3) {
          const heading = (degrees * Math.PI) / 180;
          const way = { x: Math.sin(heading), z: Math.cos(heading) };
          for (let i = 0; i < 48; i++) {
            const [beside, back] = [((i % 8) - 3.5) / 2, (Math.floor(i / 8) + 0.5) * 0.016];
            const start = { x: X + beside, z: edge - back };
            const long = VEHICLES[id].speed / 60;
            if (back >= long * way.z) continue; // it does not get there
            const v = { ...duel.state.player, id, heading };
            const touches = (far: number) => {
              const at = { x: start.x + way.x * far, z: start.z + way.z * far };
              return footEntry(v, at, at, PATCH) !== null;
            };
            if (!isMeant(touches(0), touches(back / way.z), touches(long))) continue;
            duel.load(saved);
            const driven = put(duel, 'player', { ...start, heading, energy: 50 });
            duel.state.fuel = [TANK];
            const events = duel.step(1 / 60, { ...STILL, player: way });
            expect([driven.y, Math.hypot(driven.x - start.x, driven.z - start.z)]).toEqual([3 + after, expect.closeTo(long, 6)]);
            found.push(taken(events).length > 0);
          }
        }
      }
      expect(found.length).toBeGreaterThan(3);
      return new Set(found);
    }

    it('takes none that it has left behind, two blocks below, before it goes down to a block above it', () => {
      expect(over(32, 2, 1, (start, atEdge, end) => start && !atEdge && !end)).toEqual(new Set([false]));
    });

    it('takes one a block below that it touches before it goes up to two', () => {
      expect(over(29, 1, 2, (start, atEdge) => !start && atEdge)).toEqual(new Set([true]));
    });

    it('takes one that it is still over as it has gone down, and none that it comes to only once it has gone up', () => {
      expect(over(32, 2, 1, (_, atEdge, end) => atEdge && end)).toEqual(new Set([true]));
      expect(over(29, 1, 2, (start, atEdge, end) => !start && !atEdge && end)).toEqual(new Set([false]));
    });

    /** Moves it aslant so that its middle comes to the edge, and its side first to the tank, at those shares of its way; tells whether it takes that. */
    function sideways(edge: number, touch: number, before: number, after: number) {
      const { state } = duelWith([TANK]);
      const { terrain } = state;
      for (let z = 20; z < MAP_D - 1; z++) for (let x = 12; x < 30; x++) terrain.height[cellOf(x, z)] = z < 31 ? before : after;
      terrain.height[TANK] = 3;
      // At most headings the two are not at one share down to the last digit.
      for (let i = 0; i < 5000; i++) {
        const v = { ...state.player, heading: i / 50_000, y: after };
        const to = { x: X - 1.8, z: 31 + (1 - edge) / 4 };
        const from = { x: to.x - 0.25, z: 31 - edge / 4 };
        for (let n = 0; n < 12; n++) { // the same way, but begun a block before and gone on with for one more
          const late = ((footEntry(v, { x: from.x - 1, z: from.z - 1 }, { x: to.x + 1, z: to.z + 1 }, PATCH) ?? NaN) * 9 - 4 - touch) / 4;
          [from.x, to.x] = [from.x + late, to.x + late];
        }
        const met = footEntry(v, from, to, PATCH);
        if (met === null || (touch === edge ? met !== edge : Math.abs(met - touch) > 1e-9)) continue;
        takeFuel({ state, emit: () => {} }, v, [from, to], { y: before });
        return state.fuel.length === 0;
      }
      throw new Error('it never touches it just then');
    }

    it('takes none a block below that it first touches at the very moment at which it goes up to two', () => {
      expect([0.375, 0.5, 0.625].map((touch) => sideways(0.5, touch, 4, 5))).toEqual([true, false, false]);
      expect([0.875, 1].map((touch) => sideways(1, touch, 4, 5)), 'at the end of the way').toEqual([true, false]);
      expect([0.375, 0.5, 0.625].map((touch) => sideways(0.5, touch, 5, 4)), 'going down to one').toEqual([true, true, true]);
      expect(sideways(1, 1, 5, 4), 'at the end of the way down').toBe(true);
    });
  });

  it('a tank that a blast has broken gives nothing to who drives over the place', () => {
    const duel = duelWith([TANK]);
    expect(breakFuel({ state: duel.state, emit: () => {} }, [TANK])).toEqual([TANK]);
    const v = put(duel, 'player', { x: X + 1.6, z: Z - 3, heading: 0, energy: 50 });
    const events: SimEvent[] = [];
    for (let i = 0; i < 60; i++) events.push(...duel.step(1 / 60, { ...STILL, player: { x: 0, z: 1 } }));
    expect([taken(events), v.energy < 48]).toEqual([[], true]);
  });

  it('nobody touches one where a match begins, on any map', () => {
    for (const map of MAP_IDS) {
      for (let seed = 1; seed <= 5; seed++) {
        const world = generateMap(map, mulberry32(seed));
        for (const side of ['player', 'computer'] as const) {
          for (const id of Object.keys(VEHICLES) as VehicleId[]) {
            const state = { fuel: [...world.fuel], terrain: world.terrain } as MatchState;
            takeFuel({ state, emit: () => {} }, createVehicle(side, id, world.terrain, startsOf(world, 'player')), []);
            expect(state.fuel, `${map} ${seed} ${side} ${id}`).toEqual(world.fuel);
          }
        }
      }
    }
  });
});

describe('one that comes down', () => {
  /** The first stage of the ship lets two tanks fall, by a shot of this side. */
  function fallen(places: Partial<Record<Side, Partial<VehicleState>>>, by: Side = 'player') {
    const duel = duelWith([], 'abrams', ship());
    if (by === 'computer') throwOnto(duel, 'player', []); // off the map
    for (const side of ['player', 'computer'] as const) put(duel, side, { ...FAR, z: side === 'player' ? 34.5 : 28.5, energy: 50, ...places[side] });
    const before = copyOf(duel);
    const events = throwOnto(duel, by, [{ ...TOP, x: 26 }]);
    return { duel, before, events };
  }

  it('beside a standing vehicle, partly under it, is taken at once', () => {
    const { duel, events } = fallen({ computer: { x: 14.7, z: 26.5, heading: 0 } }); // to 16.1, and the tank from 15.95 on
    expect([ofType(events, 'fuelDropped'), taken(events)]).toEqual([[{ type: 'fuelDropped', cells: DROPPED }], [['computer', DROPPED[0]]]]);
    expect([duel.state.computer.energy, duel.state.fuel]).toEqual([60, [DROPPED[1]]]);
  });

  it('right under the middle of one, and by one that has no room for more', () => {
    const { duel, events } = fallen({ computer: { x: 16.5, z: 26.5, heading: 0, energy: 100 } });
    expect([ofType(events, 'fuelTaken'), duel.state.fuel]).toEqual([[{ type: 'fuelTaken', side: 'computer', cell: DROPPED[0], energy: 0 }], [DROPPED[1]]]);
  });

  it('just beside one lies there', () => {
    const { duel, events } = fallen({ computer: { x: 14.5, z: 26.5, heading: 0 } }); // to 15.9
    expect([taken(events), duel.state.fuel]).toEqual([[], DROPPED]);
  });

  it.each<Side>(['player', 'computer'])('onto both goes to the side whose turn it is: the %s', (by) => {
    const { duel, events } = fallen({ player: { x: 16.4, z: 24.5, heading: 0 }, computer: { x: 16.4, z: 28.5, heading: 0 } }, by);
    expect([taken(events), duel.state.fuel]).toEqual([[[by, DROPPED[0]]], [DROPPED[1]]]);
  });

  it('is taken alike on a second device, which takes a copy from after it, but not one with the tank there again', () => {
    const { duel, before } = fallen({ computer: { x: 14.7, z: 26.5, heading: 0 } });
    const setup = setupOf('abrams');
    const world = mapOf(setup);
    const s = copyOf(duel);
    const takes = (one: typeof s, then?: typeof s) => (
      readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(one) }) !== null && isCopyOf(one, setup, RANGE, world, then)
    );
    expect([takes(s), takes(s, before), takes(s, s)]).toEqual([true, true, true]);
    const again = structuredClone(s);
    again.state.fuel = [...DROPPED];
    expect(takes(again, s)).toBe(false);
    const other = createDuel(duelOf(setup));
    other.load(s);
    for (let i = 0; i < 300; i++) {
      const drives = { player: { x: 1, z: 0 }, computer: { x: Math.sin(i / 20), z: 1 } };
      expect(other.step(1 / 60, drives)).toEqual(duel.step(1 / 60, drives));
      expect(other.hash()).toBe(duel.hash());
    }
  });
});

it('one that a crater lets a vehicle down to is taken', () => {
  // On the edge of a bank, 2 blocks up, with the trail of its gun over the tank at the foot of that.
  const foot = cellOf(20, 28);
  const duel = duelWith([foot], 'howitzer', (b) => b.land(0, MAP_W - 1, 29, MAP_D - 1, 5, Block.Dirt));
  const v = put(duel, 'player', { x: 20.5, y: 5, z: 30, heading: 0, energy: 50 });
  takeFuel({ state: duel.state, emit: () => {} }, v, []);
  expect([v.y, duel.state.fuel]).toEqual([5, [foot]]);
  const events = throwOnto(duel, 'player', [{ x: 20.5, y: 5.3, z: 32.4 }]); // under its other side
  expect([duel.state.player.y, ofType(events, 'fuelBroken'), taken(events), duel.state.fuel]).toEqual([4, [], [['player', foot]], []]);
});
