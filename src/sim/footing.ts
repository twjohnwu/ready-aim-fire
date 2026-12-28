// Where vehicles fit as they stand in the middle of a cell, and where they can drive to from there, for every width of hull at once
// and for a ground that changes a little from one look to the next: a map is looked at so again for each cover object that it tries.
import { Block, MAP_D, MAP_W } from '../contract';
import type { Terrain, VehicleState } from '../contract';
import { VEHICLES } from './data';
import { deckTop, isBarred, isTooLow } from './deck';
import * as trig from './trig';

/** The hull radii of the vehicles, the widest first. */
const RADII = [...new Set(Object.values(VEHICLES).map((v) => v.radius))].sort((a, b) => b - a);
export const WIDEST_RADIUS = RADII[0];
const CELLS = MAP_W * MAP_D;

/** The number in WIDTHS of the ways that a hull of this radius has. */
export const widthOf = (r: number): number => WIDTHS.findIndex((width, i) => r <= width && !(r <= WIDTHS[i + 1]));

/** The places on the ground, and as many again on the decks: see Footing. */
export const LEVEL = CELLS;

/** The place of a vehicle in the arrays of a Footing. */
export const placeOn = ({ x, z, deck }: Pick<VehicleState, 'x' | 'z' | 'deck'>): number => (
  Math.floor(z) * MAP_W + Math.floor(x) + (deck === undefined ? 0 : CELLS)
);

/** A cell under the hull of a vehicle in the middle of one, as an offset from that, with the rise that it may have and how far off it is. */
type Under = readonly [dx: number, dz: number, rise: number, distance: number];

/** Those of a vehicle of radius `r`, the nearest first. */
export function hullOf(r: number): Under[] {
  const reach = Math.ceil(r);
  const hull: Under[] = [];
  for (let dz = -reach; dz <= reach; dz++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const distance = trig.hypot(Math.max(Math.abs(dx) - 0.5, 0), Math.max(Math.abs(dz) - 0.5, 0));
      if (distance < r) hull.push([dx, dz, 1 + Math.floor(distance), distance]);
    }
  }
  return hull.sort((a, b) => a[3] - b[3]);
}

const HULL = hullOf(WIDEST_RADIUS);
const REACH = Math.max(...HULL.map(([dx]) => dx));
/**
 * The radii that differ in where they fit, the widest first and each for all those below it down to the next: hulls that are over the
 * same cells from the middle of every one of them, and as far from the edge of the map, have the same ways.
 */
export const WIDTHS: readonly number[] = RADII.filter((r, i) => (
  i === 0 || hullOf(r).length < hullOf(RADII[i - 1]).length || Math.ceil(r - 0.5) < Math.ceil(RADII[i - 1] - 0.5)
));
/** The widest of them that keeps clear of something so far from the middle of its cell, by its place; their number when none does. */
const clearOf = (distance: number): number => {
  const width = WIDTHS.findIndex((r) => r <= distance);
  return width < 0 ? WIDTHS.length : width;
};
const CLEAR = HULL.map(([, , , distance]) => clearOf(distance));
/** In place of such a number, of a place that nobody has asked for yet. */
const UNKNOWN = 255;

/** For each cell, the widest hull whose middle may be on that of the cell and which keeps clear of all of these, by its number in WIDTHS. */
export function roomBeside(cells: readonly number[]): Uint8Array {
  const room = new Uint8Array(CELLS);
  for (const cell of cells) {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    HULL.forEach(([dx, dz], i) => {
      if (x + dx < 0 || x + dx >= MAP_W || z + dz < 0 || z + dz >= MAP_D) return;
      const near = cell + dz * MAP_W + dx;
      room[near] = Math.max(room[near], CLEAR[i]);
    });
  }
  return room;
}

const EDGE = Array.from({ length: CELLS }, (_, cell) => {
  const [x, z] = [(cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5];
  return clearOf(Math.min(x, MAP_W - x, z, MAP_D - z));
});

/**
 * A place is a cell, with a vehicle on its ground, or the same number and CELLS more, with one on the deck over it. Every array of
 * places has the upper ones only while a deck hangs.
 */
export interface Footing {
  /** Has it look at the ground as that is from now on. What it has told before is void then. */
  renew(): void;
  /** Whether a vehicle of this width, by its number in WIDTHS, fits there. */
  fits(place: number, width: number): boolean;
  /**
   * The places to which it can drive from this one, 1 for each. Where a vehicle fits, nothing beside it is more than one block higher, so
   * between two such cells every way leads back as well; onto and off a deck there is none over more than one block to begin with.
   */
  from(start: number, width: number): Uint8Array;
}

/** With `walls`, cells over which no way leads whatever the ground is there, and under what hangs in `hung` instead of now. */
export function footingOf(terrain: Terrain, walls: readonly number[] = [], hung?: Pick<Terrain, 'roof'>): Footing {
  const [height, kind] = [new Uint8Array(CELLS), new Uint8Array(CELLS)]; // as it was when last looked at
  const isWall = new Uint8Array(CELLS);
  for (const cell of walls) isWall[cell] = 1;
  let room = new Uint8Array(CELLS).fill(UNKNOWN); // the widest that fits, by its number: looked for as it is asked for
  let queue = new Uint16Array(CELLS);
  let roof: Terrain['roof'] | null = null; // of no look yet
  let above: Pick<Terrain, 'height' | 'roof'> = { height };
  let ways: { start: number; width: number; reached: Uint8Array }[] = [];
  let spare: Uint8Array[] = [];

  const look = (place: number): number => {
    const isUp = place >= CELLS;
    const cell = isUp ? place - CELLS : place;
    if (isWall[cell] || (isUp && deckTop(above, cell) === 0)) return WIDTHS.length;
    const [x, z, level] = [cell % MAP_W, Math.floor(cell / MAP_W), isUp ? deckTop(above, cell) : height[cell]];
    let widest = EDGE[cell];
    for (let i = 0; i < HULL.length && CLEAR[i] > widest; i++) {
      const [cx, cz] = [x + HULL[i][0], z + HULL[i][1]];
      if (cx < 0 || cx >= MAP_W || cz < 0 || cz >= MAP_D) continue;
      const under = cz * MAP_W + cx;
      if (isWall[under] || kind[under] === Block.Water || isBarred(above, under, level, HULL[i][2], isUp) || (roof && isTooLow(above, under, level, HULL[i][2]))) widest = CLEAR[i];
    }
    return widest;
  };

  const roomAt = (place: number): number => (room[place] === UNKNOWN ? (room[place] = look(place)) : room[place]);
  const levelOf = (place: number) => (place < CELLS ? height[place] : roof!.decks!.top[place - CELLS]);

  let isStale = true;
  const renewed = (): void => {
    isStale = false;
    const now = hung ? hung.roof : terrain.roof;
    const changed: number[] = [];
    for (let cell = 0; cell < CELLS; cell++) {
      if (height[cell] === terrain.height[cell] && kind[cell] === terrain.kind[cell]) continue;
      [height[cell], kind[cell]] = [terrain.height[cell], terrain.kind[cell]];
      changed.push(cell);
    }
    const isNew = now !== roof;
    roof = now;
    above = { height, roof };
    if (!isNew && changed.length === 0) return;
    const places = roof?.decks ? 2 * CELLS : CELLS;
    if (isNew && places !== room.length) {
      [room, queue] = [new Uint8Array(places), new Uint16Array(places)];
      [ways, spare] = [[], []];
    }
    if (isNew) room.fill(UNKNOWN);
    else {
      for (const cell of changed) {
        const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
        for (let cz = Math.max(0, z - REACH); cz <= Math.min(MAP_D - 1, z + REACH); cz++) {
          for (let cx = Math.max(0, x - REACH); cx <= Math.min(MAP_W - 1, x + REACH); cx++) {
            for (let place = cz * MAP_W + cx; place < places; place += CELLS) room[place] = UNKNOWN;
          }
        }
      }
    }
    spare.push(...ways.map(({ reached }) => reached));
    ways = [];
  };

  return {
    renew: () => void (isStale = true),
    fits(place, width) {
      if (isStale) renewed();
      return roomAt(place) <= width; // none of an upper one while no deck hangs
    },
    from(start, width) {
      if (isStale) renewed();
      const known = ways.find((way) => way.width === width && (way.start === start || (way.reached[start] === 1 && roomAt(start) <= width && roomAt(way.start) <= width)));
      if (known) return known.reached;
      const reached = spare.pop()?.fill(0) ?? new Uint8Array(room.length);
      reached[start] = 1;
      queue[0] = start;
      for (let head = 0, end = 1; head < end; head++) {
        const place = queue[head];
        const isUp = place >= CELLS;
        const cell = isUp ? place - CELLS : place;
        const x = cell % MAP_W;
        for (let way = 0; way < 4; way++) {
          if (way === 0 ? x === MAP_W - 1 : way === 1 && x === 0) continue;
          const next = cell + (way === 0 ? 1 : way === 1 ? -1 : way === 2 ? MAP_W : -MAP_W);
          if (next < 0 || next >= CELLS) continue;
          for (let to = next; to < room.length; to += CELLS) {
            if (reached[to] || (room[to] !== UNKNOWN && room[to] > width) || ((isUp || to >= CELLS) && Math.abs(levelOf(to) - levelOf(place)) > 1) || roomAt(to) > width) continue;
            reached[to] = 1;
            queue[end++] = to;
          }
        }
      }
      ways.push({ start, width, reached });
      return reached;
    },
  };
}
