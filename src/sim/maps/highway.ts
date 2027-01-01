import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import { Builder, OPEN_GROUND } from './builder';

// From north to south: road, bridge, gap, bridge, road. From west to east: hill, bridges, hill. Each end is the other one turned
// by half a turn: what is told below of the north and the west holds mirrored for the south and the east.

/** The rows of the two bridges, both ends included: 7 wide, so that the widest vehicle drives along the three in the middle. */
export const BRIDGES = [[9, 15], [24, 30]] as const;
/** And those of the two roads outside of them. */
export const ROADS = [[0, 8], [31, MAP_D - 1]] as const;
/** The columns of the two hills, 8 of 64 each. */
export const HILLS = [[0, 7], [56, MAP_W - 1]] as const;
/** The three pieces of each bridge, from hill to hill. */
export const PIECES = [[8, 23], [24, 39], [40, 55]] as const;
export const DECK_TOP = OPEN_GROUND + 5;
export const PIECE_POINTS = 3;
/** The top of a car and of a truck, over what it stands on. */
export const CAR_HIGH = 2;
export const TRUCK_HIGH = 3;
const CAR_LONG = 3;
const TRUCK_LONG = 6;
/** Every vehicle is 2 wide. */
const WIDE = 2;
/** The hills reach a row beyond both bridges, and a ramp leads down from each to the road: one row for each block. */
export const HILL_ROWS = [7, 32] as const;
const STARTS = { first: { x: 2.5, z: 12.5, height: DECK_TOP }, second: { x: MAP_W - 2.5, z: MAP_D - 12.5, height: DECK_TOP } };
/** The first rows of the three lanes of the north road, one row left free between two: too narrow for any vehicle. */
const ROAD_LANES = [0, 3, 6] as const;
/** And of those of the north bridge. */
const DECK_LANES = [9, 12, 14] as const;
/** The wreck on the north bridge, and the tank behind it, away from the enemy. */
const WRECK = { x: 19, z: 13 };
const TANK = { x: 17, z: 13 };
/** The tank under the north bridge, to which one gets once a jam is shot open; the other place for it is that turned around. */
const UNDER = { x: 31, z: 12 };

/** An area on the north and west half, or the same turned around. */
function turned(half: number, x0: number, x1: number, z0: number, z1: number): [number, number, number, number] {
  return half === 0 ? [x0, x1, z0, z1] : [MAP_W - 1 - x1, MAP_W - 1 - x0, MAP_D - 1 - z1, MAP_D - 1 - z0];
}
const cellOf = (half: number, x: number, z: number): number => {
  const [cx, , cz] = turned(half, x, x, z, z);
  return cz * MAP_W + cx;
};

/**
 * The columns that the jams at the two ends of the north road reach up to. Each is right at the foot of a ramp, across the whole road from the edge
 * of the map to the bridge, so that no way leads from there to anywhere else until a shell has made one. The column left free between ramp and
 * jam is too narrow for any vehicle, and keeps those on the ramp, which is as high as a car there, from driving onto the roofs.
 */
export const JAMS = [HILLS[0][1] + 2, HILLS[1][0] - 2] as const;

/** A jam across all lanes of a bridge, two cars and a truck: nobody gets past until a shell has made a way. */
function jam(rng: Rng, lanes: readonly number[], from: number, to: number, put: (x: number, z: number, long: number, high: number) => void): void {
  const x = randInt(rng, from, to);
  const truck = randInt(rng, 0, lanes.length - 1);
  lanes.forEach((z, i) => {
    if (i === truck) put(x - 1, z, TRUCK_LONG, TRUCK_HIGH);
    else put(x + randInt(rng, 0, 1), z, CAR_LONG, CAR_HIGH);
  });
}

/** Two highway bridges over the ground from hill to hill, a road outside of each, and traffic stuck on all four: on the roads at the foot of every ramp. */
export function highway(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  for (const [z0, z1] of ROADS) b.land(0, MAP_W - 1, z0, z1, OPEN_GROUND, Block.Road);
  for (const [z0, z1] of BRIDGES) b.land(0, MAP_W - 1, z0, z1, OPEN_GROUND, Block.Concrete);
  HILLS.forEach(([x0, x1]) => {
    b.land(x0, x1, ...HILL_ROWS, DECK_TOP, Block.Grass);
    for (const [z0, z1] of BRIDGES) b.land(x0, x1, z0, z1, DECK_TOP, Block.Road);
    for (let step = 1; step < DECK_TOP - OPEN_GROUND; step++) {
      for (const z of [HILL_ROWS[0] - step, HILL_ROWS[1] + step]) b.land(x0, x1, z, z, DECK_TOP - step, Block.Road);
    }
  });
  b.starts = STARTS;

  const fuel: number[] = [];
  for (const half of [0, 1]) {
    const [z0, z1] = BRIDGES[half];
    const pieces = PIECES.map(([x0, x1]) => b.slab(x0, x1, z0, z1, { kind: Block.Road, deck: true, points: PIECE_POINTS }));
    // The pieces are numbered from the west; the south half counts them from the east.
    const [near, middle, far] = half === 0 ? pieces : [...pieces].reverse();
    const rider = (deck: number) => (x: number, z: number, long: number, high: number) => {
      b.on(deck, ...turned(half, x, x + long - 1, z, z + WIDE - 1), { kind: Block.Metal, height: DECK_TOP + high });
    };
    rider(near)(WRECK.x, WRECK.z, CAR_LONG, CAR_HIGH);
    jam(rng, DECK_LANES, 29, 32, rider(middle));
    rider(far)(randInt(rng, 43, 45), DECK_LANES[randInt(rng, 0, 1) * 2], TRUCK_LONG, TRUCK_HIGH);
    const tank = cellOf(half, TANK.x, TANK.z);
    b.hold(near, [tank]);
    fuel.push(tank);

    const parked = (x: number, z: number, long: number, high: number) => {
      b.fill(...turned(half, x, x + long - 1, z, z + WIDE - 1), OPEN_GROUND + high, Block.Metal, { openable: true });
    };
    for (const [end, front] of JAMS.entries()) {
      const truck = randInt(rng, 0, ROAD_LANES.length - 1);
      ROAD_LANES.forEach((z, i) => {
        const [long, high] = i === truck ? [TRUCK_LONG, TRUCK_HIGH] : [CAR_LONG, CAR_HIGH];
        parked(end === 0 ? front : front - long + 1, z, long, high);
      });
    }
    parked(randInt(rng, 18, 23), ROAD_LANES[randInt(rng, 0, 2)], CAR_LONG, CAR_HIGH);
    parked(randInt(rng, 30, 39), ROAD_LANES[randInt(rng, 0, 2)], TRUCK_LONG, TRUCK_HIGH);
  }
  b.fuel = [...fuel, cellOf(randInt(rng, 0, 1), UNDER.x, UNDER.z)];
  // All the cover of this map is laid out: none is scattered.
  for (let cell = 0; cell < MAP_W * MAP_D; cell++) b.keepClear.push(cell);
  return b;
}
