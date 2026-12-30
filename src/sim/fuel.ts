// The fuel tanks that lie flat on the ground, one to a cell. MatchState.fuel has the cells of those that are left, in their
// order. Nothing stands in the way there: they are driven over, shot over, and are no cover; a 1910 shell that touches one is lit by it.
import { Block, MAP_W } from '../contract';
import type { MatchState, Vec3, VehicleId, VehicleState } from '../contract';
import type { Stage } from './damage';
import { deckTop, isHeldUp, isLevelWith, levelAt, lyingOn } from './deck';
import type { Level } from './deck';
import { footEntry, footReach } from './hit';
import { isSheltered } from './roof';
import { cellAt, isTree, middleOf, withinBlast } from './terrain';
import type { Spot, World3 } from './terrain';
import * as trig from './trig';
import { START_ENERGY } from './vehicle';

/** The most that a map with tanks that come down in stages may have, those that lie there and all that fall: as many as are drawn. */
export const FUEL_MAX = 256;
/** So many are scattered on a map that lays out none. */
export const FUEL_SCATTERED = 3;

/** What a vehicle gains that touches one. */
export const FUEL_ENERGY = 10;

/** What one takes up about that place, as it is drawn: from where to where along x and z, and how high. */
export const FUEL_SHAPE = { x: [-0.55, 0.4], z: [-0.29, 0.29], high: 0.4 } as const;

/** Where the one on this cell lies: in its middle, on the ground as it is now, under a tree that stands there, or on the deck that holds it. */
export const fuelAt = (world: World3, cell: number): Vec3 => ({ ...middleOf(cell), y: lyingOn(world, cell) });

/**
 * Whether one that comes down may lie on this cell: on no water, where nothing is that is in its way, no sword, no animal, no other
 * piece of scenery and no other tank, and on ground that does not burn. Nothing of that can come to a cell with a tank on it later, so a
 * copy of a match is asked for it as well.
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

/** The shares of a way at which one coordinate enters and leaves the block that begins at `lo`. */
function across(start: number, way: number, lo: number): [enters: number, leaves: number] {
  if (way === 0) return start >= lo && start < lo + 1 ? [-Infinity, Infinity] : [Infinity, -Infinity];
  const [a, b] = [(lo - start) / way, (lo + 1 - start) / way];
  return way > 0 ? [a, b] : [b, a];
}

/** Each with the share of the way at which that comes over its cell. */
function passed({ fuel }: Pick<MatchState, 'fuel'>, from: Spot, to: Spot): { cell: number; enters: number }[] {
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

/** A tank so much higher or lower than what a vehicle stands on is out of its touch, but for one that its middle comes over. */
const TOUCH_RISE = 1;
const CORNER = trig.exactly(() => trig.hypot(Math.max(...FUEL_SHAPE.x.map(Math.abs)), Math.max(...FUEL_SHAPE.z.map(Math.abs))));

/** No tank whose place is farther than this from the middle of the hull touches the vehicle. */
export const fuelReach = (id: VehicleId): number => footReach(id) + CORNER;

/** A place on the way of a vehicle, and the height of what it stands on there. */
type Stand = Spot & Pick<Level, 'y'>;

/**
 * The tanks that a vehicle, headed as it is, touches on a straight way with any of its hull, a wheel or a track, in the order in which it
 * comes to them, or of their cells: each on its own level, from under a deck none that is on it, nor the other way round. It stands as high
 * as where it comes from until its middle is on the cell on which it ends, from that very moment on as high as there, and only what it
 * touches while it stands so counts for that.
 */
function touched(state: Pick<MatchState, 'fuel' | 'terrain'>, v: VehicleState, from: Stand, to: Stand): number[] {
  const { fuel, terrain } = state;
  const reach = fuelReach(v.id);
  const near = fuel.filter((cell) => {
    const { x, z } = middleOf(cell);
    return x >= Math.min(from.x, to.x) - reach && x <= Math.max(from.x, to.x) + reach && z >= Math.min(from.z, to.z) - reach && z <= Math.max(from.z, to.z) + reach;
  });
  if (near.length === 0) return [];
  const under = new Map(passed({ fuel: near }, from, to).map(({ cell, enters }) => [cell, enters]));
  const steps = from.y === to.y ? 1 : Math.min(1, Math.max(0, across(from.x, to.x - from.x, Math.floor(to.x))[0], across(from.z, to.z - from.z, Math.floor(to.z))[0]));
  const last = { y: to.y, within: [from.y === to.y ? 0 : steps, 1] as const };
  const parts = from.y === to.y ? [last] : [{ y: from.y, within: [0, steps] as const }, last];
  return near.flatMap((cell) => {
    const { x, z } = middleOf(cell);
    const top = isHeldUp(terrain, cell) ? deckTop(terrain, cell) : terrain.height[cell];
    const [[x0, x1], [z0, z1]] = [FUEL_SHAPE.x, FUEL_SHAPE.z];
    const over = under.get(cell) ?? Infinity;
    let enters = Infinity;
    for (const part of parts) {
      const { y, within } = part;
      if (!isLevelWith(terrain, cell, y)) continue;
      const met = Math.abs(top - y) <= TOUCH_RISE ? footEntry(v, from, to, { x: [x + x0, x + x1], z: [z + z0, z + z1] }, within) : null;
      for (const at of [met ?? Infinity, over]) if (at >= within[0] && (at < within[1] || part === last)) enters = Math.min(enters, at);
    }
    return enters < Infinity ? [{ cell, enters }] : [];
  }).sort((a, b) => a.enters - b.enters || a.cell - b.cell).map(({ cell }) => cell);
}

/**
 * After a vehicle has moved or turned, by whatever did that, or a tank has come down: those that it touches are used up one after the other, by a
 * full one too. `way` has the places it was moved straight between, the first and the last one included; without any it is asked where it stands.
 * `began`: what it stood on at the first of them. From there it has come from one level to the next as refreshVehicle() has it.
 */
export function takeFuel({ state, emit }: Stage, v: VehicleState, way: readonly Spot[], began: Level = v): void {
  if (state.fuel.length === 0) return; // asked at every step of a drive
  const stands: Stand[] = [];
  let level = began;
  for (const [i, { x, z }] of way.entries()) {
    if (i === way.length - 1) level = v;
    else if (i > 0) level = levelAt(state.terrain, cellAt(x, z), level);
    stands.push({ x, z, y: level.y });
  }
  const met = stands.length > 1 ? stands.slice(1).flatMap((to, i) => touched(state, v, stands[i], to)) : touched(state, v, v, v);
  for (const cell of met) {
    if (!remove(state, cell)) continue;
    const had = v.energy;
    v.energy = Math.min(START_ENERGY, had + FUEL_ENERGY);
    emit({ type: 'fuelTaken', side: v.side, cell, energy: v.energy - had });
  }
}
