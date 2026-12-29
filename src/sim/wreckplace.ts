// Where the wreck of a helicopter comes to lie: on the nearest place where it shuts nobody in.
import { Block, MAP_D, MAP_W } from '../contract';
import type { Terrain, VehicleState } from '../contract';
import { isBarred, isTooLow } from './deck';
import { WIDEST_RADIUS } from './footing';
import { type Found, Looks } from './looks';
import { cellAt, inMap, standingOnce } from './terrain';
import type { World3 } from './terrain';
import * as trig from './trig';
import { VEHICLES } from './data';
import { canStand, distanceToCell } from './vehicle';

/** What a wreck is: its cells about the middle one, and how high all of them are. */
export interface WreckShape { cells: readonly (readonly [dx: number, dz: number])[]; top: number }

/** Tells the first place at which a wreck is under none of these and shuts none of them in; null for none. */
export type FindPlace = (vehicles: readonly VehicleState[]) => number | null;

/**
 * What a hull of one radius can be at and get along between. The places where it has room are none at the edge of the field, so that each step leads to one. The wreck
 * that is asked about lies about `middle`.
 */
interface Lattice {
  size: number;
  /** From each place to those beside it. */
  steps: readonly number[];
  hasRoom(place: number): boolean;
  /** How high it stands there. */
  levelOf(place: number): number;
  /** Whether it gets past that wreck straight to the place that the step with this number leads to; both have room. */
  isWay(from: number, step: number, middle: number): boolean;
  /** Whether it got there straight without any wreck, if only along a line with nothing to spare. */
  wasWay(from: number, step: number): boolean;
  /** Those with room without that wreck at which it is too near to it. */
  takenBy(middle: number): number[];
  /** Whether its hull is over that wreck there, and wherever else it has room so near by: that is still the ground of the wreck itself. */
  isOver(place: number, middle: number): boolean;
  /** Whether somebody of this piece can get down a ledge near that wreck, to where no way leads back from. */
  hasLedge(middle: number, piece: number, highest: number, pieceOf: (place: number) => number): boolean;
}

/** One place for a wreck, and what that does to a lattice, whoever is there. `edge`: what is right beside all that it takes, by its piece. */
interface Bite { taken: ReadonlySet<number>; edge: ReadonlyMap<number, readonly number[]> }

/** So many blocks farther off than a hull can touch the wreck one looks for where a ledge that is only a way down leads to. */
const LEDGE_REACH = 2;
/** After so many places looked at for one wreck, whatever for, there is none: a field that takes longer is as good as full, and a step has to end. */
export const LOOKS_MAX = 30_000;
/** From one that stands where none of the half blocks around it is within its reach a wreck keeps so far off: whom it shuts in there cannot be told. */
const UNSURE = 2;

const HALVES = 2 * MAP_W + 1;
const HALF_PLACES = HALVES * (2 * MAP_D + 1);
/** Parts of a block in which the places are told that a hull passes from one half block to the next: exact in binary. */
const PARTS = 16;
/** One of them aside, to one of these four, all of a way has to be free: nobody drives along a line so exactly that a gap just as wide as the hull is one. */
const ASIDE = [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const;

/** The cells under a hull of this radius, whose middle is so many PARTS into its own cell, with the rise that each may have: as canStand() has it. */
const hulls = new Map<number, Int16Array[]>();
function hullAt(r: number, px: number, pz: number): Int16Array {
  let all = hulls.get(r);
  if (!all) hulls.set(r, all = []);
  return all[pz * PARTS + px] ??= Int16Array.from([-2, -1, 0, 1, 2].flatMap((dz) => [-2, -1, 0, 1, 2].flatMap((dx) => {
    const distance = distanceToCell(px / PARTS, pz / PARTS, dx, dz);
    return distance < r ? [dz * MAP_W + dx, 1 + Math.floor(distance)] : [];
  })));
}

/** How high a hull of this radius has to stand to get over a wreck so near by: `off` tells how far each of its cells is; 0 where it does not touch it. */
const needsOver = ({ cells, top }: WreckShape, r: number, off: (dx: number, dz: number) => number): number => (
  cells.reduce((most, [dx, dz]) => (off(dx, dz) < r ? Math.max(most, top - 1 - Math.floor(off(dx, dz))) : most), 0)
);

/** From the middle of a cell to that of the next one, as pathExists() has it. */
function cellsFor({ height }: Terrain, r: number, fits: (x: number, z: number) => boolean, shape: WreckShape, looks: Looks): Lattice {
  const reach = Math.ceil(r);
  const [wide, deep] = [0, 1].map((axis) => reach + Math.max(...shape.cells.map((cell) => Math.abs(cell[axis]))));
  const shadow: (readonly [dx: number, dz: number, needs: number])[] = [];
  for (let dz = -deep; dz <= deep; dz++) {
    for (let dx = -wide; dx <= wide; dx++) {
      const needs = needsOver(shape, r, (x, z) => distanceToCell(dx + 0.5, dz + 0.5, x, z));
      if (needs > 0) shadow.push([dx, dz, needs]);
    }
  }
  const hasRoom = (cell: number) => fits(cell % MAP_W, Math.floor(cell / MAP_W));
  const own = new Set(shadow.map(([dx, dz]) => dz * MAP_W + dx));
  return {
    size: height.length, steps: [1, -1, MAP_W, -MAP_W], hasRoom, levelOf: (cell) => height[cell], isWay: () => true, wasWay: () => true, hasLedge: () => false,
    isOver: (cell, middle) => own.has(cell - middle),
    takenBy(middle) {
      looks.spend(shadow.length);
      return shadow.flatMap(([dx, dz, needs]) => {
        const cell = middle + dz * MAP_W + dx;
        return inMap((middle % MAP_W) + dx, Math.floor(middle / MAP_W) + dz) && hasRoom(cell) && height[cell] < needs ? [cell] : [];
      });
    },
  };
}

/** For each cell the highest within two cells across and along of it: where that is no step up every hull has room. */
function highestAround({ height, kind, roof }: Terrain): Uint8Array {
  const own = height.map((level, cell) => (kind[cell] === Block.Water || (roof !== undefined && roof.top[cell] > 0) ? 255 : level));
  const [across, around] = [new Uint8Array(own.length), new Uint8Array(own.length)];
  for (let cell = 0; cell < own.length; cell++) {
    const x = cell % MAP_W;
    for (let dx = -Math.min(2, x); dx <= Math.min(2, MAP_W - 1 - x); dx++) across[cell] = Math.max(across[cell], own[cell + dx]);
  }
  for (let cell = 0; cell < own.length; cell++) {
    for (let next = cell % MAP_W + Math.max(0, Math.floor(cell / MAP_W) - 2) * MAP_W; next < own.length && next <= cell + 2 * MAP_W; next += MAP_W) {
      around[cell] = Math.max(around[cell], across[next]);
    }
  }
  return around;
}

/**
 * The same by the middles, edges and corners of the cells: where there is a way for a hull at all it leads over these at its narrowest, as walls stand on whole cells.
 * One on an edge is as high as the highest cell beside it. Two of them with room count as joined; past a wreck only as far as each
 * place between them has room as well, and some to spare. So what is not certain makes a wreck lie somewhere else.
 */
function halvesFor(terrain: Terrain, r: number, around: Uint8Array, shape: WreckShape, looks: Looks): Lattice {
  const { height, kind, roof } = terrain;
  /** The cell that it is on, the highest one of those that meet there; in PARTS. */
  const cellOf = (x: number, z: number): number => {
    const at = Math.floor(z / PARTS) * MAP_W + Math.floor(x / PARTS);
    let most = at;
    if (x % PARTS === 0 && height[at - 1] > height[most]) most = at - 1;
    if (z % PARTS === 0) {
      if (height[at - MAP_W] > height[most]) most = at - MAP_W;
      if (x % PARTS === 0 && height[at - MAP_W - 1] > height[most]) most = at - MAP_W - 1;
    }
    return most;
  };
  const isIn = (x: number, z: number) => x >= r * PARTS && x <= (MAP_W - r) * PARTS && z >= r * PARTS && z <= (MAP_D - r) * PARTS;
  const fits = (x: number, z: number): boolean => {
    const own = cellOf(x, z);
    const level = height[own];
    if (around[own] <= level + 1) return true;
    const at = Math.floor(z / PARTS) * MAP_W + Math.floor(x / PARTS);
    const hull = hullAt(r, x % PARTS, z % PARTS);
    for (let i = 0; i < hull.length; i += 2) {
      const [cell, rise] = [at + hull[i], hull[i + 1]];
      if (kind[cell] === Block.Water) return false;
      if (roof === undefined || roof.top[cell] === 0) {
        if (height[cell] > level + rise) return false;
      } else if (isBarred(terrain, cell, level, rise, false) || isTooLow(terrain, cell, level, rise)) return false;
    }
    return true;
  };
  const PART = PARTS / 2; // of a half block
  const xOf = (place: number) => (place % HALVES) * PART;
  const zOf = (place: number) => Math.floor(place / HALVES) * PART;
  const told = new Int8Array(HALF_PLACES);
  const hasRoom = (place: number): boolean => {
    if (told[place] === 0) told[place] = isIn(xOf(place), zOf(place)) && fits(xOf(place), zOf(place)) ? 1 : -1;
    return told[place] > 0;
  };
  const levels = new Int16Array(HALF_PLACES).fill(-1);
  const levelOf = (place: number): number => {
    if (levels[place] < 0) levels[place] = height[cellOf(xOf(place), zOf(place))];
    return levels[place];
  };

  // How high it has to stand to get over a wreck, by where it is about the middle of that, in PARTS; looked for as it is asked for.
  const [wide, deep] = [0, 1].map((axis) => Math.ceil((Math.max(...shape.cells.map((cell) => Math.abs(cell[axis]))) + 0.5 + r) * PARTS));
  const row = 2 * wide + 1;
  const needs = new Int8Array(row * (2 * deep + 1)).fill(-1);
  const needAt = (x: number, z: number): number => {
    if (Math.abs(x) > wide || Math.abs(z) > deep) return 0;
    const at = (z + deep) * row + x + wide;
    if (needs[at] < 0) needs[at] = needsOver(shape, r, (dx, dz) => distanceToCell(x / PARTS + 0.5, z / PARTS + 0.5, dx, dz));
    return needs[at];
  };
  const middleOfWreck = (middle: number): [x: number, z: number] => [((middle % MAP_W) + 0.5) * PARTS, (Math.floor(middle / MAP_W) + 0.5) * PARTS];

  const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const;
  /** By the place and the number of the step: a bit for each of ASIDE that has been looked at, and four up one more when that is free without the wreck. */
  const ways = new Uint8Array(HALF_PLACES * STEPS.length);
  const isAlong = (from: number, step: number, aside: number | null, isClear: (x: number, z: number) => boolean): boolean => {
    const [dx, dz] = STEPS[step];
    const [asideX, asideZ] = aside === null ? [0, 0] : ASIDE[aside];
    const [x, z] = [xOf(from) + asideX, zOf(from) + asideZ];
    for (let part = 0; part <= PART; part += 2) if (!isClear(x + dx * part, z + dz * part)) return false;
    return true;
  };
  const isOpen = (x: number, z: number) => isIn(x, z) && fits(x, z);
  const isFree = (from: number, step: number, aside: number): boolean => {
    const way = from * STEPS.length + step;
    if ((ways[way] & (1 << aside)) === 0) ways[way] |= (isAlong(from, step, aside, isOpen) ? 17 : 1) << aside;
    return (ways[way] & (16 << aside)) !== 0;
  };
  return {
    size: HALF_PLACES, hasRoom, levelOf, steps: STEPS.map(([dx, dz]) => dz * HALVES + dx),
    isWay(from, step, middle) {
      const [mx, mz] = middleOfWreck(middle);
      const isNear = Math.abs(xOf(from) - mx) <= wide + PARTS && Math.abs(zOf(from) - mz) <= deep + PARTS;
      const isPast = (x: number, z: number) => {
        const over = needAt(x - mx, z - mz);
        return over === 0 || height[Math.floor(z / PARTS) * MAP_W + Math.floor(x / PARTS)] >= over;
      };
      for (let aside = 0; aside < ASIDE.length; aside++) if (isFree(from, step, aside) && (!isNear || isAlong(from, step, aside, isPast))) return true;
      return false;
    },
    wasWay: (from, step) => ASIDE.some((_, aside) => isFree(from, step, aside)) || isAlong(from, step, null, isOpen),
    isOver(place, middle) {
      const [mx, mz] = middleOfWreck(middle);
      const [x, z] = [xOf(place), zOf(place)];
      if (needAt(x - mx, z - mz) === 0) return false;
      for (let dz = -PART; dz <= PART; dz += 2) {
        for (let dx = -PART; dx <= PART; dx += 2) if (needAt(x + dx - mx, z + dz - mz) === 0 && isOpen(x + dx, z + dz)) return false;
      }
      return true;
    },
    takenBy(middle) {
      const [mx, mz] = middleOfWreck(middle);
      const taken: number[] = [];
      for (let hz = Math.max(0, Math.ceil((mz - deep) / PART)); hz <= Math.min(2 * MAP_D, (mz + deep) / PART); hz++) {
        looks.spend(Math.ceil((2 * wide) / PART));
        for (let hx = Math.max(0, Math.ceil((mx - wide) / PART)); hx <= Math.min(2 * MAP_W, (mx + wide) / PART); hx++) {
          const place = hz * HALVES + hx;
          const over = needAt(hx * PART - mx, hz * PART - mz);
          if (over > 0 && hasRoom(place) && levelOf(place) < over) taken.push(place);
        }
      }
      return taken;
    },
    hasLedge(middle, piece, highest, pieceOf) {
      const [mx, mz] = middleOfWreck(middle);
      const [farX, farZ] = [wide, deep].map((far) => far + (LEDGE_REACH + 1) * PARTS);
      let least = Infinity; // of all the ground there: mostly nothing lies so low
      for (let z = Math.max(0, Math.floor((mz - farZ) / PARTS) - 1); z <= Math.min(MAP_D - 1, (mz + farZ) / PARTS); z++) {
        looks.spend(1); // a row of cells takes no longer than one place
        for (let x = Math.max(0, Math.floor((mx - farX) / PARTS) - 1); x <= Math.min(MAP_W - 1, (mx + farX) / PARTS); x++) least = Math.min(least, height[z * MAP_W + x]);
      }
      if (least >= highest - 1) return false;
      let [high, low] = [0, Infinity]; // of this piece, and of any other
      for (let hz = Math.max(0, Math.ceil((mz - farZ) / PART)); hz <= Math.min(2 * MAP_D, (mz + farZ) / PART); hz++) {
        looks.spend(Math.ceil((2 * farX) / PART));
        for (let hx = Math.max(0, Math.ceil((mx - farX) / PART)); hx <= Math.min(2 * MAP_W, (mx + farX) / PART); hx++) {
          const place = hz * HALVES + hx;
          const other = pieceOf(place);
          if (other === piece) high = Math.max(high, levelOf(place));
          else if (other > 0) low = Math.min(low, levelOf(place));
          if (low < high - 1) return true;
        }
      }
      return false;
    },
  };
}

const NOBODY = 0xffff;
/** The pieces of one lattice, all that hangs together, by numbers; each is looked at only once it is asked for. */
class Land {
  private readonly pieces: Uint16Array;
  private count = 0;
  private readonly highest: number[] = []; // place of each piece
  private readonly begun = new Map<number, Found<number>>(); // the pieces, by the place from which each was looked at
  private readonly found: Found<number>[] = []; // the same by their numbers
  private readonly splits = new Map<number, Found<boolean>>();
  private readonly seen: Uint32Array; // by the number of the look
  private readonly queue: Uint16Array;
  private readonly owner: Uint16Array; // from which place of an edge one has come there
  private look = 0;

  constructor(readonly lattice: Lattice, private readonly looks: Looks) {
    const { size } = lattice;
    [this.pieces, this.seen, this.queue, this.owner] = [new Uint16Array(size), new Uint32Array(size), new Uint16Array(size), new Uint16Array(size)];
  }

  /** 0 where it has no room. */
  pieceOf(place: number): number {
    const { pieces, looks, begun, found } = this;
    if (pieces[place] > 0) looks.use(found[pieces[place]]);
    else if (this.lattice.hasRoom(place)) found[looks.once(begun, place, () => this.pieceFrom(place))] = begun.get(place)!;
    return pieces[place];
  }

  /** Gives all that hangs together with this place the next number, or none of it when there is too much of it to look at. */
  private pieceFrom(place: number): number {
    const { pieces, queue, looks, lattice: { steps, hasRoom, levelOf } } = this;
    const piece = this.count + 1;
    let [most, end] = [0, 1];
    [queue[0], pieces[place]] = [place, piece];
    for (let head = 0; head < end; head++) {
      if (!looks.has(1)) for (const one of queue.subarray(0, end)) pieces[one] = 0;
      looks.spend(1);
      const from = queue[head];
      most = Math.max(most, levelOf(from));
      for (const step of steps) {
        const to = from + step;
        if (pieces[to] > 0 || !hasRoom(to)) continue;
        pieces[to] = piece;
        queue[end++] = to;
      }
    }
    this.count = piece;
    this.highest[piece] = most;
    return piece;
  }

  private biteAt(middle: number): Bite {
    const { seen, looks, lattice: { steps, takenBy } } = this;
    const places = takenBy(middle);
    const edge = new Map<number, number[]>();
    const look = ++this.look;
    for (const place of places) seen[place] = look;
    looks.spend(places.length);
    for (const place of places) {
      for (const step of steps) {
        const to = place + step;
        const piece = seen[to] === look ? 0 : this.pieceOf(to);
        if (piece === 0) continue;
        seen[to] = look;
        const all = edge.get(piece);
        if (all) all.push(to);
        else edge.set(piece, [to]);
      }
    }
    return { taken: new Set(places), edge };
  }

  /**
   * Whether any piece no longer hangs together past a wreck there: what is around that does, as soon as all of its edge does.
   * With a ledge near by it is taken for one that does not, as who gets down there may have come past the wreck.
   */
  isSplitAt(middle: number): boolean {
    return this.looks.once(this.splits, middle, () => {
      const bite = this.biteAt(middle);
      return [...bite.edge.keys()].some((piece) => (
        this.search(middle, bite, piece) || this.lattice.hasLedge(middle, piece, this.highest[piece], (place) => this.pieceOf(place))
      ));
    });
  }

  /**
   * Goes out from all of the edge at once, so that it is soon told of a small pocket that it is one: as soon as there is nowhere left to go to from it. Such a one is
   * parted from the rest by the wreck only if it was one with that before: two places with room beside each other may have a wall between them.
   */
  private search(middle: number, { taken, edge }: Bite, piece: number): boolean {
    const { pieces, queue, seen, owner, looks, lattice: { steps, isWay, isOver } } = this;
    const places = edge.get(piece) ?? [];
    const look = ++this.look;
    for (const place of taken) [seen[place], owner[place]] = [look, NOBODY];
    places.forEach((place, one) => { [seen[place], owner[place], queue[one]] = [look, one, place]; });
    const joined = places.map((_, one) => one); // to which other one each has come
    const waiting = places.map(() => 1);
    const rootOf = (one: number): number => {
      let root = one;
      while (joined[root] !== root) root = joined[root] = joined[joined[root]];
      return root;
    };
    let apart = places.length;
    let end = apart;
    let head = 0;
    while (apart > 1) {
      looks.spend(1);
      const from = queue[head++];
      const mine = rootOf(owner[from]);
      for (let step = 0; step < steps.length; step++) {
        const to = from + steps[step];
        if (seen[to] === look) {
          const other = owner[to] === NOBODY ? mine : rootOf(owner[to]);
          if (other === mine || !isWay(from, step, middle)) continue;
          joined[other] = mine;
          waiting[mine] += waiting[other];
          apart--;
        } else if (pieces[to] === piece && isWay(from, step, middle)) {
          [seen[to], owner[to]] = [look, mine];
          waiting[mine]++;
          queue[end++] = to;
        }
      }
      if (--waiting[mine] > 0) continue;
      looks.spend(end);
      const pocket = Array.from(queue.subarray(0, end)).filter((place) => rootOf(owner[place]) === mine);
      if (!pocket.every((place) => isOver(place, middle)) && this.wasJoined(pocket, piece, taken)) return true;
      apart--; // that pocket is all on the wreck, or never was one with the rest
    }
    return false;
  }

  /** Whether one got from this pocket, over what the wreck takes, to any other place of the piece as long as that was not there. */
  private wasJoined(pocket: readonly number[], piece: number, taken: ReadonlySet<number>): boolean {
    const { pieces, looks, lattice: { steps, wasWay } } = this;
    const [own, reached] = [new Set(pocket), new Set(pocket)];
    for (const from of reached) {
      looks.spend(1);
      for (let step = 0; step < steps.length; step++) {
        const to = from + steps[step];
        if (reached.has(to) || pieces[to] !== piece || !wasWay(from, step)) continue;
        if (!own.has(to) && !taken.has(to)) return true;
        reached.add(to);
      }
    }
    return false;
  }
}

const DRIVEN = 0.1; // blocks between two checks, as for one that drives
/**
 * Finds the first of the places `near`, each the middle of a wreck on level ground, on the ground of this moment. A wreck parts no ground there that hangs together
 * for a hull as wide as one of those on the field, whoever it is that gets there: neither along the middles of the cells nor along the edges between them, nor along
 * the middles for the widest hull there is. So each of them still gets to all that it got to before, but for what is too near to the wreck itself, once
 * it has a way off beside it. The answer is by the ground, the places and the vehicles alone, however often and in whatever order it is asked for.
 */
export function placeFinder({ terrain }: World3, shape: WreckShape, near: readonly number[], most = LOOKS_MAX): FindPlace {
  const looks = new Looks(most);
  const fits = standingOnce(terrain);
  let around: Uint8Array | null = null;
  const lands = new Map<string, Land>();
  const landOf = (key: string, lattice: () => Lattice): Land => {
    if (!lands.has(key)) lands.set(key, new Land(lattice(), looks));
    return lands.get(key)!;
  };
  const byCells = (r: number): Land => landOf(`cells ${r}`, () => cellsFor(terrain, r, fits(r), shape, looks));
  const byHalves = (r: number): Land => landOf(`halves ${r}`, () => halvesFor(terrain, r, around ??= highestAround(terrain), shape, looks));

  /** Whether it gets straight to a half block, step by step as one that drives, by what each step from one place to the next has to be. */
  const goes = (v: VehicleState, place: number, isFree: (from: VehicleState, x: number, z: number) => boolean): boolean => {
    const at = { ...v };
    const [x, z] = [(place % HALVES) / 2, Math.floor(place / HALVES) / 2];
    const steps = Math.ceil(trig.hypot(x - v.x, z - v.z) / DRIVEN);
    looks.spend(steps);
    for (let step = 1; step <= steps; step++) {
      const [px, pz] = step === steps ? [x, z] : [v.x + ((x - v.x) * step) / steps, v.z + ((z - v.z) * step) / steps];
      if (!isFree(at, px, pz)) return false;
      [at.x, at.z, at.y] = [px, pz, terrain.height[cellAt(px, pz)]];
    }
    return true;
  };
  /** The half blocks right around it at which it has room, by the piece that each is of, and whether it gets there straight; that is looked at as it is asked for. */
  interface Exits { byPiece: ReadonlyMap<number, readonly number[]>; isOpen(place: number): boolean }
  const exitsOf = (v: VehicleState): Exits => {
    const land = byHalves(VEHICLES[v.id].radius);
    const far = { ...v, x: -1000 };
    const byPiece = new Map<number, number[]>();
    for (const dz of [-1, 0, 1]) {
      for (const dx of [-1, 0, 1]) {
        const place = (Math.round(2 * v.z) + dz) * HALVES + Math.round(2 * v.x) + dx;
        if (land.lattice.hasRoom(place)) byPiece.set(land.pieceOf(place), [...byPiece.get(land.pieceOf(place)) ?? [], place]);
      }
    }
    const open = new Map<number, Found<boolean>>();
    return { byPiece, isOpen: (place) => looks.once(open, place, () => goes(v, place, (from, x, z) => canStand(from, far, terrain, [], x, z))) };
  };
  const reach = Math.max(...shape.cells.flat().map(Math.abs)) + 0.5; // of a wreck from the middle of its own
  /**
   * Whether it is clear of a wreck there and gets off beside it to each piece of the land that it got to; where that cannot be told it has to be well clear of
   * it. The `exits` are without that.
   */
  const getsOff = (v: VehicleState, exits: () => Exits, middle: number): boolean => {
    const { radius } = VEHICLES[v.id];
    const [mx, mz] = [middle % MAP_W, Math.floor(middle / MAP_W)];
    if (Math.max(Math.abs(v.x - mx - 0.5), Math.abs(v.z - mz - 0.5)) > reach + radius + UNSURE) return true;
    const gap = Math.min(...shape.cells.map(([dx, dz]) => distanceToCell(v.x, v.z, mx + dx, mz + dz)));
    if (gap < radius || gap > radius + UNSURE) return gap > radius;
    const isPast = (_: VehicleState, x: number, z: number) => (
      terrain.height[cellAt(x, z)] >= needsOver(shape, radius, (dx, dz) => distanceToCell(x, z, mx + dx, mz + dz))
    );
    const { lattice } = byHalves(radius);
    const { byPiece, isOpen } = exits();
    let isTold = false;
    for (const places of byPiece.values()) {
      if (places.some((place) => !lattice.isOver(place, middle) && goes(v, place, isPast) && isOpen(place))) isTold = true;
      else if (places.some(isOpen)) return false;
    }
    return isTold;
  };

  /** Whether one there gets off beside a wreck on each middle that has been asked for: mostly just one of the two has moved since the last time. */
  type Asked = (middle: number) => boolean;
  const asked = new Map<string, Asked>();
  const askedBy = (v: VehicleState): Asked => {
    const key = `${v.id} ${v.x} ${v.y} ${v.z} ${v.deck}`;
    let known = asked.get(key);
    if (!known) {
      const [exits, told] = [new Map<number, Found<Exits>>(), new Map<number, Found<boolean>>()];
      const there = { ...v };
      const exitsThere = () => looks.once(exits, 0, () => exitsOf(there));
      asked.set(key, known = (middle) => looks.once(told, middle, () => getsOff(there, exitsThere, middle)));
    }
    return known;
  };

  return (vehicles) => looks.answer(() => {
    const there = vehicles.filter(({ x, z }) => inMap(x, z));
    const getOff = there.map(askedBy);
    // Where it parts nothing for hulls like these: that takes longer, but not for one that is asked about again.
    const parted = [byCells(WIDEST_RADIUS), ...[...new Set(there.map(({ id }) => VEHICLES[id].radius))].map(byHalves)];
    return near.find((middle) => !parted.some((land) => land.isSplitAt(middle)) && getOff.every((isOff) => isOff(middle))) ?? null;
  });
}
