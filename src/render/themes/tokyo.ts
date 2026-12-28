import { Block, MAP_D, MAP_W } from '../../contract';
import { ROAD, TRACK_LANES } from '../../sim/maps/tokyo';
import { CHRISTMAS } from '../looks';
import { G, type Kit, POLE, ringRoad, STEEL, town, townhouses } from '../outskirts';
import { skin } from '../skins';
import { clearOf, lattice, slab, solid, steps, type Theme } from './parts';

const LATTICE = { x: 45, z: -23 };
const MAST = { x: 12, z: MAP_D + 25 };
const RED = skin(0xe0502c, 0);
const WHITE = skin(0xf0ece4, 0);
const PALE = skin(0xc4d2dc, 0);
const WALLS = [0xd8d4cc, 0xb8b4b0, 0xc4b49c, 0x9aa4ac];
const RAIL = skin(0xaab4c0, 0);
const SLEEPER = skin(0x5a4030, 2);
const YELLOW = skin(0xf6c22e, 0);
const BLACK = skin(0x2b2b2e, 0);
const LAMP = skin(0xffe2a0, 0);
const LANES = Object.values(TRACK_LANES);
const [NORTH, SOUTH] = [TRACK_LANES.upper[0], TRACK_LANES.lower[1] + 1];
/** The middles of the pavement cells beside the road. */
const [WEST_SIDE, EAST_SIDE] = [ROAD[0] - 0.5, ROAD[1] + 1.5];

function redAndWhite(kit: Kit): void {
  const { x, z } = LATTICE;
  const y = kit.ground(x, z);
  lattice(kit, x, z, y, y + 14, 5.5, 2, 0.4375, 6, [RED, RED, WHITE], 1.5);
  solid(kit, x, z, y + 14, y + 16, 2.75, 2.75, WHITE, RED, true); // the lower deck
  lattice(kit, x, z, y + 16, y + 27, 1.875, 0.875, 0.25, 6, [RED, WHITE], 1.2);
  solid(kit, x, z, y + 27, y + 28.25, 1.375, 1.375, WHITE, RED, true);
  steps(kit, x, z, y + 28.25, [[3, 0.5], [6, 0.375], [10, 0.1875]], RED);
}

/** The tall broadcasting mast: a slim trunk with two round decks near its top. */
function mast(kit: Kit): void {
  const { x, z } = MAST;
  const y = kit.ground(x, z);
  lattice(kit, x, z, y, y + 24, 3, 1.5, 0.375, 10, [PALE], 1.4);
  slab(kit, x, z, y, y + 26, 0.875, 0.875, STEEL);
  steps(kit, x, z, y + 26, [[1, 2.25], [2.5, 2.75], [6, 1.25], [7.5, 2.125], [13, 0.625], [18, 0.25]], PALE);
}

/** The lines run on past both ends of the map, under rails like those on it. */
function linesOutside(kit: Kit): void {
  for (const [first, last] of LANES) {
    const middle = (first + last + 1) / 2;
    for (const [from, to] of [[-300, 0], [MAP_W, MAP_W + 300]]) {
      for (const z of [middle - 0.875, middle + 0.75]) kit.box(from, to, G, G + 0.1875, z, z + 0.125, RAIL);
      const near = from < 0 ? -48 : MAP_W;
      for (let x = near; kit.fine && x < near + 48; x++) kit.box(x + 0.125, x + 0.375, G, G + 0.0625, middle - 1.125, middle + 1.125, SLEEPER);
    }
  }
}

// What stands on the field here is picture only: shots and vehicles pass through it.

/** A post with yellow and black bands and a red head. */
function barrierPost(kit: Kit, x: number, z: number): void {
  for (let n = 0; n < 4; n++) slab(kit, x, z, G + n * 0.375, G + (n + 1) * 0.375, 0.125, 0.125, n % 2 === 0 ? BLACK : YELLOW);
  slab(kit, x, z, G + 1.5, G + 1.8125, 0.1875, 0.1875, RED, RED, true);
}

/** The crossing sign: two boards crossed on a pole. */
function crossingSign(kit: Kit, x: number, z: number): void {
  slab(kit, x, z, G, G + 2.25, 0.0625, 0.0625, STEEL);
  for (let n = -2; n <= 2; n++) {
    for (const side of n === 0 ? [1] : [-1, 1]) {
      const y = G + 2.625 + side * n * 0.1875;
      slab(kit, x + n * 0.1875, z, y - 0.125, y + 0.125, 0.125, 0.0625, YELLOW, YELLOW, true);
    }
  }
}

function crossing(kit: Kit): void {
  for (const z of [NORTH - 0.5, SOUTH + 0.5]) for (const x of [WEST_SIDE, EAST_SIDE]) barrierPost(kit, x, z);
  // Each on the right of whoever comes up to the crossing.
  crossingSign(kit, WEST_SIDE, NORTH - 1.5);
  crossingSign(kit, EAST_SIDE, SOUTH + 1.5);
}

/** Lamps along the road, and poles with their wire along the fronts of the blocks. */
function streetThings(kit: Kit): void {
  for (const z of [5.5, MAP_D - 5.5]) {
    for (const [x, out] of [[ROAD[0] - 0.75, 1], [ROAD[1] + 1.75, -1]]) {
      slab(kit, x, z, G, G + 3.25, 0.0625, 0.0625, STEEL);
      slab(kit, x + out * 0.375, z, G + 3.125, G + 3.25, 0.375, 0.0625, STEEL, STEEL, true);
      slab(kit, x + out * 0.625, z, G + 2.875, G + 3.125, 0.1875, 0.125, LAMP, LAMP, true);
    }
  }
  if (!kit.fine) return;
  for (const z of [12.5, MAP_D - 12.5]) {
    for (const from of [2.5, 39.5]) {
      for (let n = 0; n < 3; n++) slab(kit, from + n * 11, z, G, G + 4, 0.0625, 0.0625, POLE);
      kit.box(from, from + 22, G + 3.75, G + 3.8125, z - 0.0625, z, BLACK, BLACK, true);
    }
  }
}

const TRACKS_OUT = [-300, 400, NORTH - 1, SOUTH + 1] as const;
const free = clearOf([LATTICE.x - 8, LATTICE.x + 8, LATTICE.z - 7, 0], [MAST.x - 6, MAST.x + 6, MAP_D, MAST.z + 6], TRACKS_OUT);
const streets = town((x) => x >= ROAD[0] && x <= ROAD[1]);

export const tokyo: Theme = {
  mood: [0xa9b6c8, 0xf0f0fa, 1.6, 0x7c8290],
  weather: 'snow',
  landmarks: [{ ...LATTICE, top: G + 38.25 }, { ...MAST, top: G + 44 }],
  look: {
    weathering: 'snow', lights: CHRISTMAS,
    walls: { [Block.Brick]: WALLS, [Block.Concrete]: [0xdcd8d0, 0xc0c4c8, 0xb0a89c], [Block.Metal]: [0x6f98b0, 0x7a8a9c] },
    roofs: [0x5c6470, 0x7a7c80, 0x48505c], plain: true,
    signs: [0xf0384a, 0x2f8fe0, 0xf6c22e, 0xe85aa8],
    low: {
      [Block.Brick]: { body: 0xc83c28, band: 0xf0e8d8, top: [0x3a4048, 0x2e3440] },
      [Block.Metal]: { body: 0x2f6f9a, band: 0x39475a, top: [0xdfe4e6, 0xc9ced2] }, // the cars
    },
  },
  land(x, z, d, edge, noise) {
    // The ballast of the two lines runs on both ways.
    if ((x < 0 || x >= MAP_W) && LANES.some(([first, last]) => z >= first && z < last + 1)) return { kind: Block.Stone, h: G };
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    redAndWhite(kit);
    mast(kit);
    townhouses(kit, 4, 13, [0, 1, 2], { walls: WALLS, free });
    ringRoad(kit, { free: clearOf(TRACKS_OUT) });
    linesOutside(kit);
    crossing(kit);
    streetThings(kit);
  },
};
