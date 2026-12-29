// The helicopters that hover over the Airport and drop its bombs. Each stands still in the air, nose to +z, over a place that the map
// has kept free; one hit brings it down, and what is left of it is a wreck: cover with points of its own, as a building has.
// They come and go by a timer of whole rounds, and every roll is one of the match's own generator.
import { Block, MAP_D, MAP_W } from '../contract';
import type { Helicopter, Helicopters, HelicopterWreck, MatchState, Salvo, SimEvent, Terrain, Vec3, VehicleState } from '../contract';
import { type Barrage, ROUND_TURNS, type Running, SALVO_TURNS, targetsOf } from './barrage';
import { distanceTo } from './bite';
import { BUILDING_POINTS, isUnderHull } from './collapse';
import type { Arena } from './damage';
import { OPEN_GROUND } from './maps/builder';
import { randInt } from './rng';
import type { Rng } from './rng';
import { middleOf, nearStart } from './terrain';
import type { GeneratedMap, World3 } from './terrain';
import * as trig from './trig';
import { placeFinder } from './wreckplace';

export { HOVER, HOVER_TOP, helicopterOn } from './hover';
export type { InAir, Sky } from './hover';

export const HELICOPTERS_MAX = 3;
/** From one arrival to the next while there are fewer, and from the round in which one is shot down to that in which another comes. */
export const ARRIVAL_TURNS = 2 * ROUND_TURNS;
/** On hell all of them change their places every so often. */
export const MOVE_TURNS = 3 * ROUND_TURNS;
/** Blocks between the middle of its place and that of a cell that its bomb comes down on, at most. */
export const BOMB_REACH = 5;
/** Blocks between the places of any two, middle to middle, at least: no two of them touch, or drop onto each other's wreck. */
export const APART = 8;
/** None hovers so near to a start; its wreck may lie there. */
const START_RADIUS = 5;

export const WRECK_POINTS = BUILDING_POINTS;
export const WRECK_TOP = OPEN_GROUND + 2;
/** As far from where it hovered the wreck may come to lie, middle to middle, when something is in its way there. */
export const WRECK_REACH = 6;
/** What is left of one, about its middle: boom, cabin and half of the nose, as HELICOPTER_WRECK of the map has it. */
const WRECK_SHAPE = [[0, -2], [0, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1], [-1, 2], [0, 2]] as const;
const WRECK = { cells: WRECK_SHAPE, top: WRECK_TOP };

const offset = (cell: number, dx: number, dz: number): number => cell + dz * MAP_W + dx;
const away = (a: number, b: number): number => {
  const { x, z } = middleOf(b);
  return distanceTo(a, [x, z]);
};
const inOrder = (cells: readonly number[]): number[] => [...cells].sort((a, b) => a - b);

/** The cells of a wreck whose middle is on this one. */
export const wreckCells = (cell: number): number[] => WRECK_SHAPE.map(([dx, dz]) => offset(cell, dx, dz));

/** The cells under all of what one takes up that hovers here. */
export const under = (cell: number): number[] => [-2, -1, 0, 1, 2].flatMap((dz) => [-1, 0, 1].map((dx) => offset(cell, dx, dz)));

type Places = Record<'hover' | 'lie', readonly number[]>;
/** The ground of a map never changes, nor does what is built on it: so its places are looked for once. */
const known = new WeakMap<Uint8Array, Places>();

function lookFor(world: World3): Places {
  const found = known.get(world.ground);
  if (found) return found;
  const { ground, buildings, fuel } = world as GeneratedMap;
  const taken = new Set([...fuel, ...buildings.flatMap(({ cells, slabs = [] }) => [...cells, ...slabs.flatMap((slab) => slab.cells)])]);
  const isFree = (one: number) => ground[one] === OPEN_GROUND && !taken.has(one);
  const [hover, lie]: number[][] = [[], []];
  for (let z = 2; z < MAP_D - 2; z++) {
    for (let x = 1; x < MAP_W - 1; x++) {
      const cell = z * MAP_W + x;
      if (!wreckCells(cell).every(isFree)) continue;
      lie.push(cell);
      if (!nearStart(world, x + 0.5, z + 0.5, START_RADIUS) && under(cell).every(isFree)) hover.push(cell);
    }
  }
  const places = { hover, lie };
  known.set(world.ground, places);
  return places;
}

/**
 * The cells over which one may hover, as the map has them: with nothing under all of what one takes up but level ground on which
 * the map has built nothing, hung nothing and laid no fuel tank, and not near a start.
 */
export const placesOf = (world: World3): readonly number[] => lookFor(world).hover;

/** Those on which a wreck may lie: the same, but near a start too, and only its own cells have to be free. */
export const wreckPlacesOf = (world: World3): readonly number[] => lookFor(world).lie;

/** Whether these cells of such places are clear level ground now as well: without a wreck that stands there, and without a crater. */
const isClear = ({ height, crater }: Terrain, cells: readonly number[]): boolean => cells.every((cell) => height[cell] === OPEN_GROUND && !crater[cell]);

/** As a match with them begins: the first one comes with its first turn. */
export const noHelicopters = (): Helicopters => ({ up: [], wrecks: [], next: 1 });

/** The turn as which begins a new one comes for one that was shot down in this turn, or when that is due already. */
export const replacedAt = (turn: number): number => turn - ((turn + 1) % ROUND_TURNS) + ARRIVAL_TURNS;

/** Whether all of them change their places as this turn begins, on hell. */
const isMove = (turn: number): boolean => turn > 1 && (turn - 1) % MOVE_TURNS === 0;

/** What a place has to have between it and each of the others. */
export const isApartFrom = (cell: number, others: readonly Pick<Helicopter, 'cell'>[]): boolean => others.every((other) => away(cell, other.cell) >= APART);

/** What comes before the shells of a turn are drawn: on hell all move, then a new one arrives if one is due. It comes a round later when there is no place for it now. */
export function runHelicopters({ state, world, rng, emit }: Arena): void {
  const { helicopters, turnNumber: turn } = state;
  if (!helicopters) return;
  const draw = (others: readonly Helicopter[], not?: number): number | undefined => {
    const free = placesOf(world).filter((cell) => cell !== not && isApartFrom(cell, others) && isClear(world.terrain, under(cell)));
    return free.length > 0 ? free[randInt(rng, 0, free.length - 1)] : undefined;
  };
  let { up, next } = helicopters;
  const moved: SimEvent[] = [];
  if (state.difficulty === 'hell' && !state.pvp && isMove(turn)) {
    for (const one of up) {
      const to = draw(up.filter((other) => other !== one), one.cell);
      if (to === undefined) continue;
      moved.push({ type: 'helicopterMoved', from: one.cell, to });
      up = up.map((other) => (other === one ? { cell: to, bomb: null } : other));
    }
  }
  if (next !== null && next <= turn) {
    const cell = draw(up);
    if (cell !== undefined) {
      moved.push({ type: 'helicopterArrived', cell });
      up = [...up, { cell, bomb: null }];
    }
    if (cell === undefined) next = turn + ROUND_TURNS;
    else next = up.length < HELICOPTERS_MAX ? turn + ARRIVAL_TURNS : null;
  }
  state.helicopters = { ...helicopters, up, next };
  for (const event of moved) emit(event);
}

/** The cells that the bomb of one that hovers here may come down on with this turn. */
export const bombCells = (world: World3, barrage: Barrage, cell: number, lands: number): number[] => (
  targetsOf(world, barrage, lands).filter((at) => away(at, cell) <= BOMB_REACH)
);

/** Those that the bomb meant for the player may come down on; none in a match in which there is no such bomb. */
export function aimedCells({ pvp, difficulty, player }: Pick<MatchState, 'pvp' | 'difficulty' | 'player'>, world: World3, barrage: Barrage, lands: number): number[] {
  const near = pvp ? undefined : barrage.nearPlayer?.[difficulty];
  return near === undefined ? [] : targetsOf(world, barrage, lands).filter((at) => distanceTo(at, [player.x, player.z]) <= near);
}

/** What they drop as this turn begins, one bomb each on a cell of its own: the salvo of the barrage that they fly for. The first of them may have to aim at the player. */
export function drawBombs(state: MatchState, world: World3, barrage: Running, turn: number, rng: Rng): Salvo | null {
  const { helicopters } = state;
  if (!helicopters) return null;
  const lands = turn + SALVO_TURNS;
  const bombs: number[] = [];
  const up = helicopters.up.map(({ cell }, i) => {
    const aimed = i === 0 ? aimedCells(state, world, barrage, lands) : [];
    const left = (aimed.length > 0 ? aimed : bombCells(world, barrage, cell, lands)).filter((at) => !bombs.includes(at));
    const bomb = left.length > 0 ? left[randInt(rng, 0, left.length - 1)] : null;
    if (bomb !== null) bombs.push(bomb);
    return { cell, bomb };
  });
  state.helicopters = { ...helicopters, up };
  return bombs.length > 0 ? { barrage: barrage.id, cells: inOrder(bombs), lands, hidden: barrage.hidden } : null;
}

/** The bombs are down. */
export function forgetBombs(state: MatchState): void {
  const { helicopters } = state;
  if (helicopters) state.helicopters = { ...helicopters, up: helicopters.up.map(({ cell }) => ({ cell, bomb: null })) };
}

/** What the wrecks have lost by now is what they had lost before the throw of this turn. */
export function settleWrecks(state: MatchState): void {
  const { helicopters } = state;
  if (helicopters) state.helicopters = { ...helicopters, wrecks: helicopters.wrecks.map((wreck) => ({ ...wreck, before: wreck.lost })) };
}

/** Those of them that the one that hovers here falls on: any of their hull is under all of what it takes up, which is more than its wreck has. */
export const crushedBy = (cell: number, vehicles: readonly VehicleState[]): VehicleState[] => {
  const cells = under(cell);
  return vehicles.filter((v) => cells.some((one) => isUnderHull([v], one)));
};

/** What came of one that was shot down: the cells of its wreck, none when there was no room for that, and who was under it. */
export interface Downed { cells: number[]; under: VehicleState[] }

/** Where a wreck comes to lie with the vehicles in these places: on which cell its middle is, or null for none. */
export type Rest = (vehicles: readonly VehicleState[]) => number | null;

/**
 * Tells that of the wreck of one that hovered here, by the ground as it is now: straight under it, or on the nearest place within WRECK_REACH where no hull,
 * no other wreck and no crater is in its way and it shuts nobody in; null for none, or when `most` places looked at do not tell. Of two as near
 * it is the first one on the map.
 */
export function restsUnder(world: World3, wrecks: readonly HelicopterWreck[], from: number, most?: number): Rest {
  const taken = new Set(wrecks.flatMap(cellsOfWreck));
  const gap = (cell: number) => { // its square, in whole numbers
    const [dx, dz] = [(cell % MAP_W) - (from % MAP_W), Math.floor(cell / MAP_W) - Math.floor(from / MAP_W)];
    return dx * dx + dz * dz;
  };
  const near = wreckPlacesOf(world).filter((cell) => gap(cell) <= WRECK_REACH * WRECK_REACH).sort((a, b) => gap(a) - gap(b) || a - b)
    .filter((cell) => isClear(world.terrain, wreckCells(cell)) && wreckCells(cell).every((one) => !taken.has(one)));
  return placeFinder(world, WRECK, near, most);
}

/**
 * One is hit: it falls, its bomb does not come, and another helicopter is due. The wreck stands from now on; to tell of what that has
 * changed, and to hurt those under it, is for the caller. `choose` is for a forecast, which has the wreck lie where it says.
 */
export function shootDown(
  { state, world, emit }: Pick<Arena, 'state' | 'world' | 'emit'>, place: number, vehicles: readonly VehicleState[],
  choose = (_from: number, rest: Rest): number | null => rest(vehicles),
): Downed {
  const { helicopters, turnNumber: turn } = state;
  if (!helicopters) return { cells: [], under: [] };
  const { cell: from, bomb } = helicopters.up[place];
  const at = choose(from, (hulls) => restsUnder(world, helicopters.wrecks, from)(hulls));
  const cells = at === null ? [] : wreckCells(at);
  state.helicopters = {
    up: helicopters.up.filter((_, i) => i !== place),
    wrecks: [...helicopters.wrecks, { from, at, turn, lost: 0, before: 0 }],
    next: helicopters.next ?? replacedAt(turn),
  };
  if (bomb !== null) {
    // Not a shell of sudden death that is aimed at the same cell: that is of another battery.
    state.salvos = state.salvos.map((salvo) => (!salvo.aimed && salvo.cells.includes(bomb) ? { ...salvo, cells: salvo.cells.filter((cell) => cell !== bomb) } : salvo))
      .filter((salvo) => salvo.cells.length > 0);
  }
  const { terrain } = world;
  for (const cell of cells) [terrain.height[cell], terrain.kind[cell]] = [WRECK_TOP, Block.Brick];
  emit({ type: 'helicopterDown', from, at, cells });
  return { cells, under: crushedBy(from, vehicles).filter((v) => v.hp > 0) };
}

/** The cells of this wreck, none when it has left nothing. */
export const cellsOfWreck = ({ at }: Pick<HelicopterWreck, 'at'>): number[] => (at === null ? [] : wreckCells(at));

/** The cells of all wrecks that stand: no crater takes them. */
export const standingWrecks = ({ helicopters }: Pick<MatchState, 'helicopters'>): number[] => (
  (helicopters?.wrecks ?? []).filter(({ lost }) => lost < WRECK_POINTS).flatMap(cellsOfWreck)
);

/**
 * Takes points off each wreck with a cell within `radius`, once for a whole throw: `first` is the place of the first wreck in `struck`. One
 * with none left becomes flat rubble. Returns those that it has reached, with what each has left.
 */
export function strikeWrecks(
  { state, world }: Pick<Arena, 'state' | 'world'>, first: number, pos: Vec3, radius: number, points: number, struck: Set<number>,
): { cells: number[]; left: number }[] {
  const { helicopters } = state;
  if (!helicopters) return [];
  const reached: { cells: number[]; left: number }[] = [];
  const wrecks = helicopters.wrecks.map((wreck, i) => {
    const cells = cellsOfWreck(wreck);
    if (wreck.lost >= WRECK_POINTS || struck.has(first + i) || !cells.some((cell) => distanceTo(cell, [pos.x, pos.z]) <= radius)) return wreck;
    struck.add(first + i);
    const lost = Math.min(WRECK_POINTS, wreck.lost + points);
    reached.push({ cells, left: WRECK_POINTS - lost });
    return { ...wreck, lost };
  });
  if (reached.length === 0) return [];
  state.helicopters = { ...helicopters, wrecks };
  const { terrain, ground } = world;
  for (const { cells, left } of reached) {
    if (left === 0) for (const cell of cells) [terrain.height[cell], terrain.kind[cell]] = [ground[cell], Block.Rubble];
  }
  return reached;
}

/** How many bombs one that hovers here now has yet to drop from here, on hell: until the next time that all of them move. */
export function dropsLeft({ bomb }: Helicopter, turn: number): number {
  let drops = bomb === null ? 0 : 1;
  for (let next = turn + 1; !isMove(next); next++) if (next % ROUND_TURNS === 1) drops++;
  return drops;
}

/** The share of the cells around one that hovers here, which its bomb may come down on, of those on which that `hurts`. */
export function bombShare(cell: number, hurts: (at: number) => boolean): number {
  const { x, z } = middleOf(cell);
  let [all, bad] = [0, 0];
  for (let cz = Math.max(0, Math.floor(z) - BOMB_REACH); cz <= Math.min(MAP_D - 1, Math.floor(z) + BOMB_REACH); cz++) {
    for (let cx = Math.max(0, Math.floor(x) - BOMB_REACH); cx <= Math.min(MAP_W - 1, Math.floor(x) + BOMB_REACH); cx++) {
      if (trig.hypot(cx + 0.5 - x, cz + 0.5 - z) > BOMB_REACH) continue;
      all++;
      if (hurts(cz * MAP_W + cx)) bad++;
    }
  }
  return bad / all;
}
