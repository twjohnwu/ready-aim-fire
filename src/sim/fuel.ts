// The fuel tanks that lie flat on the ground, one to a cell. MatchState.fuel has the cells of those that are left, in their
// order. Nothing stands in the way there: they are driven over, shot over, and are no cover; a 1910 shell that touches one is lit by it.
import { Block, MAP_W } from '../contract';
import type { MatchState, Vec3, VehicleState } from '../contract';
import type { Stage } from './damage';
import { isHeldUp, isLevelWith, lyingOn } from './deck';
import { isSheltered } from './roof';
import { cellAt, isTree, middleOf, withinBlast } from './terrain';
import type { Spot, World3 } from './terrain';
import { START_ENERGY } from './vehicle';

/** The most that a map with tanks that come down in stages may have, those that lie there and all that fall: as many as are drawn. */
export const FUEL_MAX = 256;
/** So many are scattered on a map that lays out none. */
export const FUEL_SCATTERED = 3;

/** What a vehicle gains that drives over one. */
export const FUEL_ENERGY = 10;

/** What one takes up about that place, as it is drawn: from where to where along x and z, and how high. */
export const FUEL_SHAPE = { x: [-0.55, 0.4], z: [-0.29, 0.29], high: 0.4 } as const;

/** Where the one on this cell lies: in its middle, on the ground as it is now, under a tree that stands there, or on the deck that holds it. */
export const fuelAt = (world: World3, cell: number): Vec3 => ({ ...middleOf(cell), y: lyingOn(world, cell) });

/**
 * Whether one that comes down may lie on this cell: on no water, where nothing is that is in its way, no sword, no animal, no other
 * piece of scenery and no other tank, and on ground that does not burn. Nor does one fall where a hull is, which is for the moment
 * of the fall to say: a copy of a match is asked for the rest, as nothing of that can come to a cell with a tank on it later.
 */
export function mayFallOn({ terrain, fuel, burning, scenery, obstacles }: Pick<MatchState, 'terrain' | 'fuel' | 'burning' | 'scenery' | 'obstacles'>, cell: number): boolean {
  return terrain.kind[cell] !== Block.Water && !fuel.includes(cell) && ![...burning, ...scenery, ...obstacles].some((one) => one.cell === cell);
}

/** Those whose middle is within `radius` of an explosion. */
export const fuelInBlast = (world: World3, fuel: readonly number[], pos: Vec3, radius: number): number[] => withinBlast(world, fuel, pos, radius);

/** How many cells each way from its own the big tree of a map reaches as it falls. */
const BIG_TREE_REACH = 2;

/**
 * Those within that of the cell of the big tree of the map, once that is down: it has fallen onto them, straight from above, so
 * none is among them that lies under a slab. One on a deck lies over that.
 */
export function fuelUnderTree(world: World3, fuel: readonly number[]): number[] {
  const { bigTree } = world;
  if (bigTree === undefined || isTree(world, bigTree)) return [];
  const { x, z } = middleOf(bigTree);
  return fuel.filter((cell) => (
    Math.abs(middleOf(cell).x - x) <= BIG_TREE_REACH && Math.abs(middleOf(cell).z - z) <= BIG_TREE_REACH && (!isSheltered(world.terrain, cell, Infinity) || isHeldUp(world.terrain, cell))
  ));
}

/** Those whose cells the straight way between two places passes over, however high, in the order in which it does. */
export const fuelUnder = (state: Pick<MatchState, 'fuel'>, from: Spot, to: Spot): number[] => passed(state, from, to).map(({ cell }) => cell);

/** The same for a beam, which breaks none through a slab: over such a cell it has to come in under that, or over it to one on a deck. */
export const fuelInBeam = (state: Pick<MatchState, 'fuel' | 'terrain'>, from: Vec3, to: Vec3): number[] => (
  passed(state, from, to).filter(({ cell, enters }) => {
    const { roof } = state.terrain;
    if (!roof || roof.top[cell] === 0) return true;
    const y = from.y + (to.y - from.y) * enters;
    return isHeldUp(state.terrain, cell) ? y >= roof.top[cell] : y < roof.bottom[cell];
  }).map(({ cell }) => cell)
);

/** Each with the share of the way at which that comes over its cell. */
function passed({ fuel }: Pick<MatchState, 'fuel'>, from: Spot, to: Spot): { cell: number; enters: number }[] {
  /** The shares of the way at which one coordinate enters and leaves the block that begins at `lo`. */
  const across = (start: number, way: number, lo: number): [enters: number, leaves: number] => {
    if (way === 0) return start >= lo && start < lo + 1 ? [-Infinity, Infinity] : [Infinity, -Infinity];
    const [a, b] = [(lo - start) / way, (lo + 1 - start) / way];
    return way > 0 ? [a, b] : [b, a];
  };
  return fuel.flatMap((cell) => {
    const [x0, x1] = across(from.x, to.x - from.x, cell % MAP_W);
    const [z0, z1] = across(from.z, to.z - from.z, Math.floor(cell / MAP_W));
    const enters = Math.max(0, x0, z0);
    return enters < Math.min(1, x1, z1) ? [{ cell, enters }] : []; // a corner that is only touched is not passed over
  }).sort((a, b) => a.enters - b.enters || a.cell - b.cell);
}

/** Takes one off the ground; false when none lies on the cell. */
function remove(state: Pick<MatchState, 'fuel'>, cell: number): boolean {
  const at = state.fuel.indexOf(cell);
  if (at >= 0) state.fuel.splice(at, 1);
  return at >= 0;
}

/** Breaks those that lie on these cells, and returns them: what they throw is for Projectiles to do. */
export function breakFuel({ state, emit }: Stage, cells: readonly number[]): number[] {
  return cells.filter((cell) => {
    if (!remove(state, cell)) return false;
    emit({ type: 'fuelBroken', cell });
    return true;
  });
}

/** Those that lie on these cells fall into the water: they are gone, and throw nothing. */
export function loseFuel({ state, emit }: Stage, cells: readonly number[]): void {
  for (const cell of cells) if (remove(state, cell)) emit({ type: 'fuelLost', cell });
}

/**
 * After a vehicle has moved, by whatever moved it: the tanks that the middle of its hull has come over are used up one after
 * the other, by a full one too, each on its own level: from under a deck none that is on it, nor the other way round. `way` has the places it was moved straight between, the first and the last one included.
 */
export function takeFuel({ state, emit }: Stage, v: VehicleState, way: readonly Spot[]): void {
  if (state.fuel.length === 0) return; // asked at every step of a drive
  const crossed = way.slice(1).flatMap((to, i) => fuelUnder(state, way[i], to));
  for (const cell of [...crossed, cellAt(v.x, v.z)]) { // the last one also when it has only come to the edge of it
    if (!isLevelWith(state.terrain, cell, v.y) || !remove(state, cell)) continue;
    const had = v.energy;
    v.energy = Math.min(START_ENERGY, had + FUEL_ENERGY);
    emit({ type: 'fuelTaken', side: v.side, cell, energy: v.energy - had });
  }
}
