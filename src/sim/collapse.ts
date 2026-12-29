// Buildings lose points to the throws that reach them: they crack, lose a part, and come down as rubble.
import { Block, MAP_D, MAP_W } from '../contract';
import type { ShellId, Slab, Terrain, Vec3, VehicleId, VehicleState } from '../contract';
import { distanceTo, isBite, takenAt } from './bite';
import { VEHICLES } from './data';
import { hangingOf, isUp, stageOf } from './drops';
import type { Staged } from './drops';
import { mulberry32 } from './rng';
import { footingOf, LEVEL, placeOn, WIDEST_RADIUS, widthOf } from './footing';
import type { Rng } from './rng';
import { isSheltered } from './roof';
import { openedOf } from './slabplan';
import {
  cellAt, deepestAt, inMap, isTree, LARGE_CRATER_DEPTH, pathExists, PLAIN_GROUND, SHALLOW_CRATER_DEPTH, standingOnce, startsConnected, startsOf,
} from './terrain';
import type { Footing } from './footing';
import type { Bridged, Building, World3 } from './terrain';
import * as trig from './trig';
import { distanceToCell } from './vehicle';

/** Every building and cover object, whatever its size, starts with these, unless the map gives it others. */
export const BUILDING_POINTS = 3;
/** What this one starts with. */
export const pointsOf = ({ points }: Pick<Building, 'points'>): number => points ?? BUILDING_POINTS;
/** The cells that it stands on and those that its slabs are over: where a shot can come down on it. */
export const cellsOf = ({ cells, slabs = [] }: { cells: readonly number[]; slabs?: readonly Slab[] }): readonly number[] => (
  slabs.length === 0 ? cells : [...cells, ...slabs.flatMap((slab) => slab.cells)]
);
/** What one throw takes: a shell or a boulder, the 1910 bombs of a Mangonel, the 1910 of any other vehicle. */
export const SHELL_POINTS = 1;
export const SPLIT_BOMB_POINTS = 2;
export const BOMB_POINTS = 3;

export function pointsTaken(id: VehicleId, shell: ShellId): number {
  if (shell === 'bomb1910') return id === 'mangonel' ? SPLIT_BOMB_POINTS : BOMB_POINTS;
  return shell === 'shell' || shell === 'boulder' ? SHELL_POINTS : 0;
}

/** Rubble above the ground around: inside the footprint, and where it meets open ground. */
export const RUBBLE_MAX = 2;
export const RUBBLE_EDGE = 1;

/** The rubble of one turn has its own generator, so the rolls of the match stay as they are. */
export function rubbleRng(seed: number, turnNumber: number): Rng {
  return mulberry32(Math.imul(seed, 0x9e3779b1) ^ Math.imul(turnNumber + 1, 0x85ebca6b));
}

function standing({ terrain, ground }: World3, buildings: readonly Building[], building: Building): number[] {
  return building.collapsed || !isUp(buildings, building) ? [] : building.cells.filter((cell) => terrain.height[cell] > ground[cell]);
}

/** What one shot did to the buildings around it; `left` is what stands of one after the bite. */
export interface Damage {
  cracked: number[][];
  bitten: { cells: number[]; left: number[] }[];
  fallen: number[][];
  /** Those with slabs, or what is left of one, that it has reached. What they are due to lose hangs until fallOnto(). */
  roofs: Building[];
}

/** Whether an explosion gets to a slab, by the height too: to the middle of a cell of it. What stands on a deck has that and its rail between. */
export function reachesSlab({ cells, bottom, top, rides }: Slab, { x, y, z }: Vec3, radius: number): boolean {
  if (rides && y < bottom) return false;
  const rise = Math.max(bottom - y, 0, y - top);
  return cells.some((cell) => trig.hypot(distanceTo(cell, [x, z]), rise) <= radius);
}

/**
 * Whether an explosion gets to a building, by the cells of it that stand and its slabs that hang: flat, by the middle of such a cell.
 * By the height too to a slab, and from on top of one, from where what stands beside it is far below.
 */
export function isReached(terrain: Terrain, cells: readonly number[], slabs: readonly Slab[], pos: Vec3, radius: number): boolean {
  const isOver = inMap(pos.x, pos.z) && isSheltered(terrain, cellAt(pos.x, pos.z), pos.y);
  const away = (cell: number, rise: number) => trig.hypot(distanceTo(cell, [pos.x, pos.z]), rise);
  return cells.some((cell) => (isOver ? away(cell, Math.max(0, pos.y - terrain.height[cell])) : distanceTo(cell, [pos.x, pos.z])) <= radius)
    || slabs.some((slab) => reachesSlab(slab, pos, radius));
}

/**
 * Takes points off each building that isReached() within `radius`, once for a whole throw: `struck` has the
 * places in the list of those that the throw has reached already. With one point left it loses the part around the
 * shot, with none it comes down; a slab does neither before fallOnto(). `inAir`: it is only near enough to slabs.
 */
export function strikeBuildings(
  world: World3, buildings: readonly Building[], pos: Vec3, radius: number, points: number, struck: Set<number>,
  vehicles: readonly VehicleState[], rng: Rng, inAir = false,
): Damage {
  const cracked: number[][] = [];
  const bitten: Damage['bitten'] = [];
  const broken: Building[] = [];
  const roofs: Building[] = [];
  buildings.forEach((building, i) => {
    if (struck.has(i)) return;
    const cells = standing(world, buildings, building);
    if (!isReached(world.terrain, inAir ? [] : cells, hangingOf(building), pos, radius)) return;
    struck.add(i);
    building.lost = Math.min(pointsOf(building), (building.lost ?? 0) + points);
    const left = pointsOf(building) - building.lost;
    if (building.slabs) roofs.push(building);
    else if (left === 0) broken.push(building);
    else if (left === 1) bitten.push(bite(world, cells, pos, radius));
    else cracked.push(cells);
  });
  return { cracked, bitten, fallen: bringDown(world, buildings, broken, vehicles, rng), roofs };
}

/** Takes the columns around the shot down to the ground. */
function bite({ terrain, ground }: World3, cells: number[], { x, z }: Vec3, radius: number): Damage['bitten'][number] {
  const gone = takenAt([x, z], radius, cells);
  for (const cell of gone) {
    terrain.height[cell] = ground[cell];
    terrain.kind[cell] = Block.Rubble;
  }
  return { cells: gone, left: cells.filter((cell) => !gone.includes(cell)) };
}

/** Whether a crater cell is as deep, and as black, as digCrater() leaves it; `deepest` is that of deepestAt(). */
const isDug = ({ height, kind }: Terrain, ground: Uint8Array, cell: number, deepest: (cell: number) => number): boolean => (
  kind[cell] === Block.Scorched
    && [SHALLOW_CRATER_DEPTH, LARGE_CRATER_DEPTH].some((depth) => depth <= deepest(cell) && height[cell] === Math.max(1, ground[cell] - depth))
);

/**
 * Whether the terrain can have come of an earlier one of the same match. Nothing is ever built or filled up: a cell stays
 * as it is unless it becomes a crater, and that for good, a tree on it is felled, or it is one of `struck`, the cells of the
 * buildings that have been bitten or brought down since. Only there a column may rise, to the rubble of one that stood.
 * Under the slabs that have fallen since, `buried`, the ground is rubble as high as it was, but for the craters there.
 * And only what is `sunk`, the cells of the spans of bridges that have fallen since, has become water, whatever was on it.
 * The cells of `moving`, those of a drawbridge and its boats, and of a ferry, are not looked at here. What stages have made of `staged` is for
 * areStagesLeft() to say, but for a crater that is gone: something has to have risen there.
 */
export function isWornFrom(
  { ground, spans, landings, ferry }: Pick<World3, 'ground' | keyof Bridged>, then: Terrain, now: Terrain, struck: ReadonlySet<number>, sunk: ReadonlySet<number> = new Set(),
  moving: ReadonlySet<number> = new Set(), buried: ReadonlySet<number> = new Set(), staged: ReadonlyMap<number, Staged> = new Map(),
): boolean {
  const deepest = deepestAt({ spans, landings, ferry });
  return now.height.every((height, cell) => {
    if (moving.has(cell)) return true;
    if (sunk.has(cell)) return now.kind[cell] === Block.Water;
    if (height === then.height[cell] && now.kind[cell] === then.kind[cell] && now.crater[cell] === then.crater[cell]) return true;
    const since = staged.get(cell);
    if (since) {
      if (since.risen) return true;
      if (now.crater[cell]) return isDug(now, ground, cell, deepest);
      return !then.crater[cell] && now.kind[cell] === Block.Rubble && height === (since.sunk ? ground[cell] : then.height[cell]);
    }
    const was = then.kind[cell];
    if (was === Block.Water) return false;
    const tree = isTree({ terrain: then, ground }, cell);
    const stood = then.height[cell] > ground[cell] && !tree && (was !== Block.Rubble || struck.has(cell)); // a pile may be a building too
    if (stood && !struck.has(cell)) return false;
    if (now.crater[cell]) return height <= then.height[cell] && isDug(now, ground, cell, deepest);
    if (then.crater[cell]) return false;
    if (stood) return now.kind[cell] === Block.Rubble && height <= ground[cell] + RUBBLE_MAX;
    if (buried.has(cell)) return now.kind[cell] === Block.Rubble && height === then.height[cell];
    return tree && height === ground[cell] && PLAIN_GROUND.includes(now.kind[cell]);
  });
}

/**
 * Whether the terrain can be what is left of a building of this map, as generated, that has `lost` so many points. A bite
 * has to be what one explosion takes, with one of the `radii` that the throws of the match have. A slab loses no part, tells
 * nothing of the ground under it before it falls, and leaves flat rubble there; what stood on a deck leaves nothing.
 */
export function isLeftOf(
  { terrain: whole, ground, spans, landings, ferry }: World3, building: Building, lost: number, terrain: Terrain, radii: readonly number[],
): boolean {
  const { cells, slabs, on } = building;
  if (on !== undefined) return true;
  const deepest = deepestAt({ spans, landings, ferry });
  const isDown = (cell: number, rubble: number) => {
    const rise = terrain.height[cell] - ground[cell];
    if (!terrain.crater[cell]) return terrain.kind[cell] === Block.Rubble && rise >= 0 && rise <= rubble;
    return isDug(terrain, ground, cell, deepest);
  };
  if (lost === pointsOf(building)) {
    return cells.every((cell) => isDown(cell, RUBBLE_MAX)) && (slabs ?? []).every((slab) => slab.cells.every((cell) => isDown(cell, 0)));
  }
  if (slabs) return true;
  const gone = cells.filter((cell) => (
    (['height', 'kind', 'crater'] as const).some((layer) => terrain[layer][cell] !== whole[layer][cell])
  ));
  if (lost === 0 || lost < pointsOf(building) - 1) return gone.length === 0;
  const taken = new Set(gone);
  return gone.every((cell) => isDown(cell, 0))
    && isBite(gone, cells.filter((cell) => !taken.has(cell)), radii);
}

/**
 * Whether the terrain can be what the stages of this building have left by now, in the list as withLosses() has it: under what has
 * fallen flat rubble, or a crater, unless a dormant building stands there. That is whole, just as the map has it, or has never risen
 * and is flat, with nothing in between, and those of one stage have all risen or none of them has; only one that has risen loses points,
 * and with those what any other building does. `radiiOf`: as for isLeftOf(), of the building with this place.
 */
export function areStagesLeft(
  { ground, spans, landings, ferry }: World3, buildings: readonly Building[], carrier: Building, terrain: Terrain, radiiOf: (place: number) => readonly number[],
): boolean {
  const deepest = deepestAt({ spans, landings, ferry });
  const isDown = (cell: number, rubble: number) => (terrain.crater[cell]
    ? isDug(terrain, ground, cell, deepest)
    : terrain.kind[cell] === Block.Rubble && terrain.height[cell] >= ground[cell] && terrain.height[cell] <= ground[cell] + rubble);
  const stage = stageOf(carrier);
  const dormants = buildings.filter(({ rises }) => rises && (rises.by === null ? carrier.rises === rises : buildings[rises.by] === carrier));
  const standing = new Set<number>();
  const risen = new Map<number, boolean>(); // whether those of each stage have
  const isAsOthers = (from: number, has: boolean) => {
    if (!risen.has(from)) risen.set(from, has);
    return risen.get(from) === has;
  };
  for (const building of dormants) {
    const { cells, rises, lost = 0, collapsed } = building;
    const { from, height, kind } = rises!;
    if (!isUp(buildings, building)) {
      if (building === carrier || lost === 0) continue; // what is gone by now does not tell
      if (stage < from || !isAsOthers(from, true)) return false;
      continue;
    }
    for (const cell of cells) standing.add(cell);
    if (building !== carrier && collapsed) {
      if (!cells.every((cell) => isDown(cell, RUBBLE_MAX)) || !isAsOthers(from, true)) return false;
      continue;
    }
    const isWhole = (cell: number) => terrain.height[cell] === height && terrain.kind[cell] === kind && !terrain.crater[cell];
    const gone = cells.filter((cell) => !isWhole(cell));
    if (!gone.every((cell) => isDown(cell, 0)) || !isAsOthers(from, gone.length < cells.length || (building !== carrier && lost > 0))) return false;
    if (building !== carrier && lost > 0 && lost === pointsOf(building) - 1) {
      if (!isBite(gone, cells.filter(isWhole), radiiOf(buildings.indexOf(building)))) return false;
    } else if (gone.length > 0 && (gone.length < cells.length || (building !== carrier && lost > 0))) return false;
  }
  return (carrier.drop ?? []).slice(0, stage).every(({ cells }) => cells.every((cell) => standing.has(cell) || isDown(cell, 0)));
}

/** All that stands. */
export const standingCells = (world: World3, buildings: readonly Building[]): number[] => (
  buildings.flatMap((building) => standing(world, buildings, building))
);

/** What stands of the buildings that have lost points. */
export const crackedCells = (world: World3, buildings: readonly Building[]): number[] => (
  buildings.filter(({ lost }) => lost).flatMap((building) => standing(world, buildings, building))
);

/** Turns these buildings to rubble; returns the cells of each. */
function bringDown(
  world: World3, buildings: readonly Building[], broken: readonly Building[], vehicles: readonly VehicleState[], rng: Rng,
): number[][] {
  const fallen = broken.map((building) => standing(world, buildings, building));
  for (const building of broken) building.collapsed = true;
  // All of them first, so that one falling building is not a wall to the rubble of the next.
  for (const cells of fallen) {
    for (const cell of cells) {
      world.terrain.height[cell] = world.ground[cell];
      world.terrain.kind[cell] = Block.Rubble;
    }
  }
  if (fallen.length > 0) heap(world, buildings, fallen, vehicles, rng);
  return fallen;
}

/**
 * What is left of slabs that no longer hang lies flat on the ground under them: that becomes rubble as high as it was, and a crater
 * stays one. So a fall shuts nobody in and lifts nobody. Returns the cells that have changed.
 */
export function fallOnto({ terrain }: Pick<World3, 'terrain'>, slabs: readonly Pick<Slab, 'cells'>[]): number[] {
  const under = slabs.flatMap(({ cells }) => cells.filter((cell) => !terrain.crater[cell]));
  for (const cell of under) terrain.kind[cell] = Block.Rubble;
  return under;
}

/** A dormant building stands from now on, all of it at its height, over rubble and craters; not one that isHeldDown(). */
export function rise({ terrain }: Pick<World3, 'terrain'>, { cells, rises }: Building): void {
  for (const cell of cells) [terrain.height[cell], terrain.kind[cell], terrain.crater[cell]] = [rises!.height, rises!.kind, 0];
}

/**
 * Whether one of these vehicles keeps the dormant buildings of a stage from rising, which have these cells: the hull of one that is not
 * destroyed would be over any of them if it were the widest there is, whichever it is. Then none of them rises, now or later, so nobody is
 * lifted, and no wall comes to stand around who is beside another one. The map is checked by the same: see isCoveredBy().
 */
export const isHeldDown = (vehicles: readonly VehicleState[], { cells }: { cells: readonly number[] }): boolean => {
  const living = vehicles.filter(({ hp }) => hp > 0);
  return cells.some((cell) => isUnderHull(living, cell, () => WIDEST_RADIUS));
};

/** The cells, 1 for each, on which every vehicle keeps down what has `cells`, wherever on the cell its middle is: looked at by the quarter. */
export function isCoveredBy(cells: readonly number[]): Uint8Array {
  const covered = new Uint8Array(MAP_W * MAP_D);
  const reach = Math.ceil(WIDEST_RADIUS);
  const far = (from: number, to: number) => Math.max(to - from, from + 0.5 - (to + 1), 0); // of the half cell from `from` on, off the cell `to`
  const around = new Set(cells.flatMap((cell) => {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    const near: number[] = [];
    for (let nz = Math.max(0, z - reach); nz <= Math.min(MAP_D - 1, z + reach); nz++) {
      for (let nx = Math.max(0, x - reach); nx <= Math.min(MAP_W - 1, x + reach); nx++) near.push(nz * MAP_W + nx);
    }
    return near;
  }));
  for (const cell of around) {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    const isHeld = (qx: number, qz: number) => cells.some((one) => (
      trig.hypot(far(x + qx, one % MAP_W), far(z + qz, Math.floor(one / MAP_W))) < WIDEST_RADIUS
    ));
    if ([0, 0.5].every((qx) => [0, 0.5].every((qz) => isHeld(qx, qz)))) covered[cell] = 1;
  }
  return covered;
}

/** What stands on these cells, or lies there as rubble, is flat rubble from now on; a crater stays one. */
export function crush({ terrain, ground }: World3, cells: readonly number[]): void {
  for (const cell of cells) {
    if (terrain.crater[cell]) continue;
    [terrain.height[cell], terrain.kind[cell]] = [ground[cell], Block.Rubble];
  }
}

/** Whether the hull of one of them is over this cell, each by its own radius unless another one is said. */
export const isUnderHull = (
  vehicles: readonly VehicleState[], cell: number, radiusOf = (v: VehicleState): number => VEHICLES[v.id].radius,
): boolean => (
  vehicles.some((v) => distanceToCell(v.x, v.z, cell % MAP_W, Math.floor(cell / MAP_W)) < radiusOf(v))
);

/**
 * Piles rubble on the level footprints, as high as leaves every way open that is open without it. Where the map has cover that is openable,
 * that goes too for the ways there will be once all of it is shot away, those from each vehicle to the starts among them.
 */
function heap(world: World3, buildings: readonly Building[], fallen: number[][], vehicles: readonly VehicleState[], rng: Rng): void {
  const { terrain, ground } = world;
  const cells = fallen.flat();
  const limits = fallen.flatMap((building) => rubbleLimits(world, building, vehicles));
  const rises = limits.map((limit) => Math.min(limit, Math.floor(rng() * (RUBBLE_MAX + 1))));
  const footing = terrain.roof?.decks ? footingOf(terrain) : null; // one for all that is tried: it looks again only where something has changed
  const barring = buildings.filter(({ openable }) => openable);
  const opened = barring.length > 0 ? openedOf(world, standingCells(world, barring)) : null;
  const footingOpened = opened && footing && footingOf(opened.world.terrain);
  const ways = (): boolean[] => {
    opened?.renew();
    return [...openWays(world, vehicles, footing, false, opened !== null), ...(opened ? openWays(opened.world, vehicles, footingOpened, true, true) : [])];
  };
  const open = ways();
  for (let cap = RUBBLE_MAX; cap >= 0; cap--) {
    cells.forEach((cell, i) => (terrain.height[cell] = ground[cell] + Math.min(rises[i], cap)));
    if (ways().every((way, i) => way || !open[i])) return;
  }
}

/** How high each cell may be piled: not at all under a vehicle or at a crater, which stays climbable. */
function rubbleLimits(world: World3, cells: number[], vehicles: readonly VehicleState[]): number[] {
  const { terrain, ground } = world;
  const own = new Set(cells);
  return cells.map((cell) => {
    const x = cell % MAP_W;
    const z = Math.floor(cell / MAP_W);
    if (isUnderHull(vehicles, cell)) return 0;
    let limit = RUBBLE_MAX;
    for (let nz = Math.max(0, z - 1); nz <= Math.min(MAP_D - 1, z + 1); nz++) {
      for (let nx = Math.max(0, x - 1); nx <= Math.min(MAP_W - 1, x + 1); nx++) {
        const next = nz * MAP_W + nx;
        if (terrain.crater[next]) return 0;
        const beside = nx === x || nz === z;
        if (beside && !own.has(next) && terrain.height[next] <= ground[next]) limit = RUBBLE_EDGE;
      }
    }
    return limit;
  });
}

/**
 * The same where some lead over decks: there a vehicle counts as one that has come to the middle of its cell, and of the other's. With `besides`
 * it has come to one from beside it too, as in pathExists(): that may stand where a wider one does not fit, as at the edge of a deck. Onto and
 * off a deck that is over one block at most, down as well as up.
 */
function openWaysOnDecks(world: World3, vehicles: readonly VehicleState[], footing: Footing, toStarts: boolean, besides: boolean): boolean[] {
  footing.renew();
  const { height, roof } = world.terrain;
  const isBeside = (place: number, goal: number): boolean => {
    if (place < LEVEL && goal < LEVEL) return height[goal] <= height[place] + 1;
    const [from, to] = [place, goal].map((at) => (at < LEVEL ? height[at] : roof?.decks?.top[at - LEVEL] ?? 0));
    return to > 0 && Math.abs(to - from) <= 1; // 0: what the other one was on hangs no more
  };
  const getsTo = (reached: Uint8Array, goal: number): boolean => {
    if (reached[goal] === 1 || !besides) return reached[goal] === 1;
    const at = goal % LEVEL;
    return [at % MAP_W > 0 ? at - 1 : -1, at % MAP_W < MAP_W - 1 ? at + 1 : -1, at - MAP_W, at + MAP_W]
      .some((cell) => cell >= 0 && cell < LEVEL && [cell, cell + LEVEL].some((place) => reached[place] === 1 && isBeside(place, goal)));
  };
  const { player, computer } = startsOf(world);
  const ways = [footing.from(placeOn(player), 0)[placeOn(computer)] === 1];
  const there = vehicles.filter((v) => inMap(v.x, v.z));
  for (const v of there) for (const other of there) if (v !== other) ways.push(getsTo(footing.from(placeOn(v), widthOf(VEHICLES[v.id].radius)), placeOn(other)));
  if (toStarts) for (const v of there) for (const start of [player, computer]) ways.push(footing.from(placeOn(v), widthOf(VEHICLES[v.id].radius))[placeOn(start)] === 1);
  return ways;
}

/** Which drives are possible: from start to start, from each vehicle to the other, and, if asked for, from each vehicle to both starts. */
function openWays(world: World3, vehicles: readonly VehicleState[], footing: Footing | null, toStarts = false, besides = false): boolean[] {
  if (footing) return openWaysOnDecks(world, vehicles, footing, toStarts, besides);
  const ways = [startsConnected(world)];
  const fits = standingOnce(world.terrain);
  for (const v of vehicles) {
    for (const other of vehicles) {
      if (v === other || !inMap(v.x, v.z) || !inMap(other.x, other.z)) continue;
      ways.push(pathExists(world.terrain, cellAt(v.x, v.z), cellAt(other.x, other.z), VEHICLES[v.id].radius, fits(VEHICLES[v.id].radius)));
    }
  }
  if (toStarts) {
    const { player, computer } = startsOf(world);
    for (const v of vehicles) {
      if (!inMap(v.x, v.z)) continue;
      for (const start of [player, computer]) ways.push(pathExists(world.terrain, cellAt(v.x, v.z), cellAt(start.x, start.z), VEHICLES[v.id].radius, fits(VEHICLES[v.id].radius)));
    }
  }
  return ways;
}
