// Rubble that comes down beside cover that has to be shot open: it leaves the ways that there will be once all of that is gone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { VehicleState } from '../src/contract';
import { BOMB_POINTS, strikeBuildings } from '../src/sim/collapse';
import { VEHICLES } from '../src/sim/data';
import { footingOf, LEVEL, placeOn, widthOf } from '../src/sim/footing';
import { mulberry32 } from '../src/sim/rng';
import { cellAt, generateMap, type GeneratedMap, OPEN_GROUND, pathExists, startsConnected } from '../src/sim/terrain';
import { createVehicle } from '../src/sim/vehicle';
import { HOUSE as RANGE_HOUSE, RANGE, range, WATER_STARTS } from './range';

afterEach(() => void vi.restoreAllMocks());

/** The columns of two walls from edge to edge, both between the usual starts. */
const [NEAR, FAR] = [28, 40];
/** The rows of the part of the near wall that is shot open, as wide as the widest vehicle needs, and those of the house beside it. */
const GAP = [18, 22] as const;
const HOUSE = [14, 25] as const;

/**
 * Two walls and a house right behind the near one, which stands for good but for a jam in it: that is the only way through. `openable`: the
 * jam is, and all of the far wall unless that is `firm`.
 */
function scene(openable = true, firm = false): GeneratedMap {
  range([], undefined, [], [], Block.Road, (b) => {
    b.land(RANGE_HOUSE.x0, RANGE_HOUSE.x0 + 7, RANGE_HOUSE.z0, RANGE_HOUSE.z0 + 3, OPEN_GROUND, Block.Road); // not a part of this
    b.fill(NEAR, NEAR, 0, GAP[0] - 1, 8, Block.Brick);
    b.fill(NEAR, NEAR, GAP[1] + 1, MAP_D - 1, 8, Block.Brick);
    b.fill(NEAR, NEAR, ...GAP, 8, Block.Metal, { ...(openable && { openable }) });
    b.fill(FAR, FAR, 0, MAP_D - 1, 8, Block.Metal, { ...(openable && !firm && { openable }) });
    b.fill(NEAR + 1, NEAR + 6, ...HOUSE, 8, Block.Brick);
    b.keepClear.push(...Array.from({ length: MAP_W * MAP_D }, (_, cell) => cell));
  });
  return generateMap(RANGE, mulberry32(1));
}
const at = (map: GeneratedMap, x: number, z: number) => map.buildings.findIndex(({ cells }) => cells.includes(z * MAP_W + x));

/** Brings down this one alone; `seed` is that of its rubble. */
function fell(map: GeneratedMap, x: number, z: number, vehicles: VehicleState[], seed: number): void {
  const place = at(map, x, z);
  const others = new Set(map.buildings.keys());
  others.delete(place);
  strikeBuildings(map, map.buildings, { x: x + 0.5, y: 3, z: z + 0.5 }, 1, BOMB_POINTS, others, vehicles, mulberry32(seed));
  expect(map.buildings[place].collapsed).toBe(true);
}
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

/** What the rubble of the house leaves open, in this order: the gap, the house, and only then the far wall. */
function played(seed: number, openable = true) {
  const map = scene(openable);
  const vehicles = [createVehicle('player', 'quarryback', map.terrain), createVehicle('computer', 'quarryback', map.terrain)];
  fell(map, NEAR, GAP[0], vehicles, seed);
  fell(map, NEAR + 1, HOUSE[0], vehicles, seed);
  const house = map.buildings[at(map, NEAR + 1, HOUSE[0])].cells.map((cell) => map.terrain.height[cell] - map.ground[cell]);
  expect(startsConnected(map)).toBe(false); // the far wall stands, so the ways of now say nothing of the gap
  fell(map, FAR, 2, vehicles, seed);
  return { map, vehicles, house };
}

describe('rubble beside cover that is openable', () => {
  it('leaves an opened gap open for the widest vehicle while another wall still stands behind it', () => {
    for (const seed of SEEDS) {
      const { map, vehicles: [player, computer] } = played(seed);
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      expect(pathExists(map.terrain, cellAt(player.x, player.z), cellAt(computer.x, computer.z), VEHICLES.quarryback.radius)).toBe(true);
    }
  });

  it('is told of such cover by the map: with none that is openable the rubble falls as it always has, and may bar the gap', () => {
    const barred = SEEDS.filter((seed) => !startsConnected(played(seed, false).map));
    expect(barred.length).toBeGreaterThan(0);
    expect(scene(false).buildings.some((building) => 'openable' in building)).toBe(false);
    expect(scene().buildings.filter(({ openable }) => openable)).toHaveLength(2);
  });

  it('leaves the way from a vehicle to the start behind it open too, where the starts never have one to each other', () => {
    for (const seed of SEEDS) {
      const map = scene(true, true);
      const vehicles = [10.5, 30.5].map((z, i) => ({ ...createVehicle(i === 0 ? 'player' : 'computer', 'quarryback', map.terrain), x: 37.5, z }));
      fell(map, NEAR, GAP[0], vehicles, seed);
      fell(map, NEAR + 1, HOUSE[0], vehicles, seed);
      const start = cellAt(10, MAP_D / 2);
      for (const v of vehicles) expect(pathExists(map.terrain, cellAt(v.x, v.z), start, VEHICLES.quarryback.radius), `seed ${seed}`).toBe(true);
    }
  });

  /**
   * A deck with a ramp at each end, and a house before the one in the west. Once the map is made, which itself has to have a way down from
   * everywhere, walls make that the only one, and all who drive up there go over what is left of the house. The jam is far from it all and
   * bars nothing; it only makes the map one with cover that is openable.
   */
  function ramp(openable: boolean): { map: GeneratedMap; vehicles: [VehicleState, VehicleState] } {
    range([], WATER_STARTS, [], [], Block.Road, (b) => {
      for (let x = 14; x <= 19; x++) b.land(x, x, 24, 28, Math.min(x - 10, 8), Block.Wood);
      for (let x = 25; x <= 29; x++) b.land(x, x, 24, 28, 33 - x, Block.Wood);
      b.slab(20, 24, 24, 28, { kind: Block.Road, deck: true });
      b.fill(5, 9, 24, 28, 8, Block.Brick);
      b.fill(50, 51, 34, 35, 8, Block.Metal, { ...(openable && { openable }) });
      b.keepClear.push(...Array.from({ length: MAP_W * MAP_D }, (_, cell) => cell));
    });
    const map = generateMap(RANGE, mulberry32(1));
    for (const [x0, x1, z0, z1] of [[5, 15, 22, 23], [5, 15, 29, 30], [26, 26, 24, 28]]) {
      for (let z = z0; z <= z1; z++) map.terrain.height.fill(12, z * MAP_W + x0, z * MAP_W + x1 + 1);
    }
    const wide = createVehicle('player', 'quarryback', map.terrain);
    const narrow = createVehicle('computer', 'mortar', map.terrain);
    Object.assign(narrow, { x: 22.5, z: 25.5, y: 8, deck: map.terrain.roof!.decks!.of[25 * MAP_W + 22] });
    return { map, vehicles: [wide, narrow] };
  }
  /** Whether the wide one gets to beside the narrow one on the deck after the house has come down: that is a row nearer to the rail than it fits itself. */
  function getsBeside(openable: boolean, seed: number): boolean {
    const { map, vehicles } = ramp(openable);
    const [wide, narrow] = vehicles;
    fell(map, 5, 24, vehicles, seed);
    const footing = footingOf(map.terrain);
    const width = widthOf(VEHICLES.quarryback.radius);
    expect([footing.fits(placeOn(narrow), width), footing.fits(placeOn(narrow), widthOf(VEHICLES.mortar.radius))]).toEqual([false, true]);
    return footing.from(placeOn(wide), width)[26 * MAP_W + 22 + LEVEL] === 1;
  }

  it('leaves the way open up to beside a narrow vehicle near the rail of a deck, where a wide one does not fit', () => {
    for (const seed of SEEDS) expect(getsBeside(true, seed), `seed ${seed}`).toBe(true);
  });

  it('asks nothing more about a deck where no cover is openable', () => {
    expect(SEEDS.filter((seed) => !getsBeside(false, seed)).length).toBeGreaterThan(0);
  });
});
