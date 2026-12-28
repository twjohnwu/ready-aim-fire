// Changes to a copy of a match, as a device that does not keep to the rules, or a damaged message, could have them.
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Side } from '../src/contract';
import type { Duel, Snapshot } from '../src/sim';
import { takenAt } from '../src/sim/bite';
import { MEDIUM_CRATER_RADIUS, SMALL_CRATER_RADIUS, type GeneratedMap } from '../src/sim/terrain';

const BASE = 48; // as snapshot.ts packs a cell
const LAYERS = ['height', 'kind', 'crater'] as const;

/** The match as the other device gets it. */
export const copyOf = (duel: Duel): Snapshot => JSON.parse(JSON.stringify(duel.save())) as Snapshot;

export const at = (s: Snapshot, layer: (typeof LAYERS)[number], cell: number): number => s.terrain[layer].charCodeAt(cell) - BASE;

export function put(s: Snapshot, layer: (typeof LAYERS)[number], cells: readonly number[], value: number): void {
  const text = [...s.terrain[layer]];
  for (const cell of cells) text[cell] = String.fromCharCode(BASE + value);
  s.terrain[layer] = text.join('');
}

/** Takes the columns on these cells down, as a bite does. */
export function flatten(s: Snapshot, { ground }: GeneratedMap, cells: readonly number[]): void {
  for (const cell of cells) put(s, 'height', [cell], ground[cell]);
  put(s, 'kind', cells, Block.Rubble);
  put(s, 'crater', cells, 0);
}

/** Puts these cells back to what they were at the start of the match. */
export function rebuild(s: Snapshot, { terrain }: GeneratedMap, cells: readonly number[]): void {
  for (const cell of cells) for (const layer of LAYERS) put(s, layer, [cell], terrain[layer][cell]);
}

/** Those of the cells of a building that no longer stand. */
export const goneOf = (s: Snapshot, { ground }: GeneratedMap, cells: readonly number[]): number[] => (
  cells.filter((cell) => at(s, 'height', cell) <= ground[cell])
);

type Tamper = (s: Snapshot, world: GeneratedMap, dice: () => number) => void;

const pick = <T>(of: readonly T[], dice: () => number): T | undefined => of[Math.floor(dice() * of.length)];
const middleOf = (cell: number) => [(cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5] as const;

/** Another bite of the building in place of the one it has, if it has one. */
function bite(s: Snapshot, world: GeneratedMap, dice: () => number, radius: number, near: boolean): void {
  const i = pick(s.lost.flatMap((points, k) => (points === 2 ? [k] : [])), dice);
  if (i === undefined) return;
  const { cells } = world.buildings[i];
  const gone = goneOf(s, world, cells);
  const cell = pick(near ? gone : cells.filter((c) => !gone.includes(c)), dice);
  if (cell === undefined) return;
  rebuild(s, world, gone);
  flatten(s, world, takenAt(middleOf(cell), radius, cells));
}

const flip = (sides: Side[], side: Side): Side[] => (sides.includes(side) ? sides.filter((of) => of !== side) : [...sides, side].sort());

/** Each changes one thing, or nothing at all where there is none to change. */
export const TAMPERS: Record<string, Tamper> = {
  'move a bite': (s, world, dice) => bite(s, world, dice, SMALL_CRATER_RADIUS, false),
  'a bite of radius 3': (s, world, dice) => bite(s, world, dice, MEDIUM_CRATER_RADIUS, true),
  'restore a column': (s, world, dice) => {
    const gone = world.buildings.flatMap(({ cells }) => goneOf(s, world, cells));
    const cell = pick(gone, dice);
    if (cell !== undefined) rebuild(s, world, [cell]);
  },
  'raise a crater': (s, _world, dice) => {
    const cell = pick([...s.terrain.crater].flatMap((c, i) => (c === '1' ? [i] : [])), dice);
    if (cell !== undefined) put(s, 'height', [cell], at(s, 'height', cell) + 1);
  },
  'fill a crater': (s, world, dice) => {
    const cell = pick([...s.terrain.crater].flatMap((c, i) => (c === '1' && !world.terrain.crater[i] ? [i] : [])), dice);
    if (cell !== undefined) rebuild(s, world, [cell]);
  },
  'dig a crater': (s, { terrain, ground }, dice) => {
    const cell = Math.floor(dice() * MAP_W * MAP_D);
    if (at(s, 'crater', cell) || terrain.kind[cell] === Block.Water || at(s, 'height', cell) !== ground[cell]) return;
    put(s, 'height', [cell], ground[cell] - 1);
    put(s, 'kind', [cell], Block.Scorched);
    put(s, 'crater', [cell], 1);
  },
  'a building more or less among those reached': (s, world, dice) => {
    const [struck] = s.shots.struck;
    if (!struck) return;
    if (struck.length > 0) struck.pop();
    else struck.push(Math.floor(dice() * world.buildings.length));
  },
  'a side more or less that a throw is done with': ({ shots }, _world, dice) => {
    if (shots.throws.length > 0) shots.throws[0] = flip(shots.throws[0], dice() < 0.5 ? 'player' : 'computer');
  },
  'other points as the turn began': (s, world, dice) => {
    const i = Math.floor(dice() * world.buildings.length);
    s.lostBefore[i] = s.lostBefore[i] === s.lost[i] ? Math.abs(s.lost[i] - 1) : s.lost[i];
  },
  'a boat that is not there among what was reached': (s) => {
    const [struck] = s.shots.struck;
    if (!struck || s.state.passage?.boat) return;
    s.boatBefore = 1;
    struck.push(s.lost.length + s.spans.length);
  },
  'another cooldown': ({ state: { beamCooldown } }, _world, dice) => {
    const side = dice() < 0.5 ? 'player' : 'computer';
    beamCooldown[side] = 1 - beamCooldown[side];
  },
  'a fuel tank less': (s, _world, dice) => {
    const cell = pick(s.state.fuel, dice);
    s.state.fuel = s.state.fuel.filter((of) => of !== cell);
  },
  'a fuel tank again': (s, { fuel }, dice) => {
    const cell = pick(fuel.filter((of) => !s.state.fuel.includes(of)), dice);
    if (cell !== undefined) s.state.fuel = [...s.state.fuel, cell].sort((a, b) => a - b);
  },
  'a fuel tank somewhere': (s, _world, dice) => {
    const cell = Math.floor(dice() * MAP_W * MAP_D);
    if (!s.state.fuel.includes(cell)) s.state.fuel = [...s.state.fuel, cell].sort((a, b) => a - b);
  },
  'a side more or less that a fuel tank has lit': ({ shots }, _world, dice) => {
    shots.fuelLit = flip(shots.fuelLit, dice() < 0.5 ? 'player' : 'computer');
  },
  'another place in the rolls': (s) => void (s.rng = (s.rng + 0x6d2b79f5) >>> 0),
  'HP lost or not': (s) => void (s.hpLost = !s.hpLost),
  'a hit point less': ({ state }) => void (state.player.hp = Math.max(1, state.player.hp - 1)),
};

/** The same for ground that is alight. */
export const FIRE_TAMPERS: Record<string, Tamper> = {
  'a burning cell less': ({ state }, _world, dice) => {
    const lit = pick(state.burning, dice);
    state.burning = state.burning.filter((of) => of !== lit);
  },
  'a burning cell somewhere': ({ state }, _world, dice) => {
    const cell = Math.floor(dice() * MAP_W * MAP_D);
    if (state.burning.some((lit) => lit.cell === cell)) return;
    const until = state.turnNumber + 1 + Math.floor(dice() * 3);
    state.burning = [...state.burning, { cell, until }].sort((a, b) => a.cell - b.cell);
  },
  'a cell that burns on': ({ state }, _world, dice) => {
    const lit = pick(state.burning, dice);
    if (lit) lit.until += 1;
  },
  'a cell that is out sooner': ({ state }, _world, dice) => {
    const lit = pick(state.burning, dice);
    if (lit) lit.until -= 1;
  },
  'a cell that another has lit': ({ state }, _world, dice) => {
    const lit = pick(state.burning, dice);
    if (!lit) return;
    const others = ([undefined, 'player', 'computer'] as const).filter((of) => of !== lit.by);
    const by = pick(others, dice);
    if (by) lit.by = by;
    else delete lit.by;
  },
  'a side more or less that the ground has lit': ({ shots }, _world, dice) => {
    shots.groundLit = flip(shots.groundLit, dice() < 0.5 ? 'player' : 'computer');
  },
  'a fire that nothing has lit': ({ state }, _world, dice) => {
    const v = state[dice() < 0.5 ? 'player' : 'computer'];
    Object.assign(v, { burnStacks: Math.min(3, v.burnStacks + 1), burnTurnsLeft: 4 });
  },
  'a side that has driven, or not': (s) => void (s.driven = !s.driven),
};

/** The same for the scenery. */
export const SCENERY_TAMPERS: Record<string, Tamper> = {
  'another kind': ({ state }, _world, dice) => {
    const one = pick(state.scenery, dice);
    if (one) one.kind = one.kind === 'bush' ? 'umbrella' : 'bush';
  },
  'a piece on another cell': ({ state }, _world, dice) => {
    const one = pick(state.scenery, dice);
    const cell = Math.floor(dice() * MAP_W * MAP_D);
    if (!one || state.scenery.some((of) => of.cell === cell)) return;
    one.cell = cell;
    state.scenery.sort((a, b) => a.cell - b.cell);
  },
  'a piece that is there again': ({ state }, { scenery = [] }, dice) => {
    const one = pick(scenery.filter(({ cell }) => !state.scenery.some((of) => of.cell === cell)), dice);
    if (one) state.scenery = [...state.scenery, { ...one }].sort((a, b) => a.cell - b.cell);
  },
  'a piece that has never been there': ({ state }, _world, dice) => {
    const cell = Math.floor(dice() * MAP_W * MAP_D);
    if (!state.scenery.some((of) => of.cell === cell)) state.scenery = [...state.scenery, { kind: 'bush' as const, cell }].sort((a, b) => a.cell - b.cell);
  },
  'a piece gone without a cause': ({ state }, _world, dice) => {
    const one = pick(state.scenery, dice);
    state.scenery = state.scenery.filter((of) => of !== one);
  },
};

/** The same for what there is on a map with tracks alone; the first of its tracks is `line()` of range.ts. */
export const TRAIN_TAMPERS: Record<string, Tamper> = {
  'a train less, or one that nobody sent': ({ state }) => {
    state.trains = state.trains.length > 0 ? [] : [{ track: 'line', direction: 1, arrives: state.turnNumber + 2, hidden: false }];
  },
  'a train the other way': ({ state: { trains: [run] } }) => {
    if (run) run.direction = run.direction === 1 ? -1 : 1;
  },
  'a train at another time': ({ state: { trains: [run] } }) => {
    if (run) run.arrives += 2;
  },
  'a train that is a secret, or no longer one': ({ state: { trains: [run] } }) => {
    if (run) run.hidden = !run.hidden;
  },
  'another next train': (s, _world, dice) => {
    const i = Math.floor(dice() * s.nextTrains.length);
    if (i < s.nextTrains.length) s.nextTrains[i] += 2;
  },
  'a vehicle that can drive again, or no longer': ({ state }, _world, dice) => {
    const v = state[dice() < 0.5 ? 'player' : 'computer'];
    v.pushed = !v.pushed;
  },
  'a vehicle pushed farther': ({ state: { player, computer } }) => {
    const v = [player, computer].find(({ pushed }) => pushed);
    if (v) v.x += v.x < MAP_W / 2 ? 1 : -1;
  },
};
