// Changes to a copy of a match, as a device that does not keep to the rules, or a damaged message, could have them.
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Side } from '../src/contract';
import type { Duel, Snapshot } from '../src/sim';
import { takenAt } from '../src/sim/bite';
import { FALL_DAMAGE } from '../src/sim/deck';
import { stagesAt } from '../src/sim/drops';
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

/** The same for the roof of a map with a single one, which is the last of its buildings. */
export const ROOF_TAMPERS: Record<string, Tamper> = {
  'a roof with a point less': (s) => void (s.lost[s.lost.length - 1] += 1),
  'a roof with a point more': (s) => void (s.lost[s.lost.length - 1] = Math.max(0, s.lost[s.lost.length - 1] - 1)),
  'one that is down, or up again, by the list alone': (s) => {
    const last = s.lost.length - 1;
    s.collapsed = s.collapsed.includes(last) ? s.collapsed.filter((i) => i !== last) : [...s.collapsed, last];
  },
  'one that has fallen on nothing': (s, { buildings }) => {
    const { points = 0 } = buildings[buildings.length - 1];
    if (s.lost[s.lost.length - 1] === points) return;
    s.lost[s.lost.length - 1] = points;
    s.collapsed = [...new Set([...s.collapsed, s.lost.length - 1])];
  },
  'rubble under one that hangs, or none under one that fell': (s, world, dice) => {
    const [slab] = world.buildings.at(-1)!.slabs!;
    const cell = pick(slab.cells, dice)!;
    if (at(s, 'kind', cell) === Block.Rubble) rebuild(s, world, [cell]);
    else put(s, 'kind', [cell], Block.Rubble);
  },
  'rubble that is piled up': (s, { buildings }, dice) => {
    const cell = pick(buildings.at(-1)!.slabs![0].cells.filter((of) => at(s, 'kind', of) === Block.Rubble), dice);
    if (cell !== undefined) put(s, 'height', [cell], at(s, 'height', cell) + 1 + Math.floor(dice() * 2));
  },
  'a roof more or less among what was reached': (s) => {
    const [struck] = s.shots.struck;
    if (!struck) return;
    const last = s.lost.length - 1;
    if (struck.includes(last)) struck.splice(struck.indexOf(last), 1);
    else struck.push(last);
  },
};

/** The same for the decks of a map, and for who and what is on them. */
export const DECK_TAMPERS: Record<string, Tamper> = {
  'a vehicle on the deck that it is under, or under the one that it is on': (s, world, dice) => {
    const v = s.state[dice() < 0.5 ? 'player' : 'computer'];
    const cell = Math.floor(v.z) * MAP_W + Math.floor(v.x);
    const i = decksOf(world).find((of) => world.buildings[of].slabs![0].cells.includes(cell));
    if (v.deck !== undefined) (delete v.deck, v.y = at(s, 'height', cell));
    else if (i !== undefined) Object.assign(v, { deck: i, y: world.buildings[i].slabs![0].top });
  },
  'a vehicle on another deck': (s, world, dice) => {
    const v = s.state[dice() < 0.5 ? 'player' : 'computer'];
    if (v.deck !== undefined) v.deck = pick(decksOf(world).filter((of) => of !== v.deck), dice)!;
  },
  'a vehicle on something that is no deck': (s, world, dice) => void (s.state[dice() < 0.5 ? 'player' : 'computer'].deck = pick([0, world.buildings.length - 1, world.buildings.length], dice)),
  'a stale deck level': (s, world, dice) => { // of one that is on the ground, as if it had yet to be told
    const v = s.state[dice() < 0.5 ? 'player' : 'computer'];
    if (v.deck === undefined) v.deck = pick(decksOf(world), dice)!;
  },
  'an unsupported piece still standing': (s, world) => {
    const { buildings } = world;
    const i = decksOf(world).find((of) => s.collapsed.includes(of) && s.lost[of] < (buildings[of].points ?? 3));
    if (i === undefined) return;
    s.collapsed = s.collapsed.filter((of) => of !== i && (buildings[of].on !== i || s.lost[of] === (buildings[of].points ?? 3)));
    rebuild(s, world, buildings[i].slabs![0].cells);
  },
  'a vehicle higher than what it stands on': (s, _world, dice) => void (s.state[dice() < 0.5 ? 'player' : 'computer'].y += 1),
  'a vehicle that is still up after the fall': (s, world, dice) => {
    const fallen = decksOf(world).filter((of) => s.collapsed.includes(of));
    const v = s.state[dice() < 0.5 ? 'player' : 'computer'];
    const cell = Math.floor(v.z) * MAP_W + Math.floor(v.x);
    const i = fallen.find((of) => world.buildings[of].slabs![0].cells.includes(cell));
    if (i !== undefined) Object.assign(v, { deck: i, y: world.buildings[i].slabs![0].top });
  },
  'a deck with a point less': (s, world, dice) => void (s.lost[pick(decksOf(world), dice)!] += 1),
  'a deck that is down, or up again, by the list alone': (s, world, dice) => toggle(s, pick(decksOf(world), dice)!),
  'what stands on a deck gone, or there again, by the list alone': (s, world, dice) => {
    const i = pick(world.buildings.flatMap(({ on }, of) => (on === undefined ? [] : [of])), dice);
    if (i !== undefined) toggle(s, i);
  },
  'a point off what has gone with its deck': (s, { buildings }, dice) => {
    const i = pick(buildings.flatMap(({ on }, of) => (on !== undefined && s.collapsed.includes(on) && s.lost[of] < 2 ? [of] : [])), dice);
    if (i !== undefined) s.lost[i] += 1;
  },
  'what a deck held there again after the fall': (s, { buildings, fuel }, dice) => {
    const gone = decksOf({ buildings }).filter((of) => s.collapsed.includes(of)).flatMap((of) => buildings[of].holds ?? []);
    const cell = pick(fuel.filter((of) => gone.includes(of) && !s.state.fuel.includes(of)), dice);
    if (cell !== undefined) s.state.fuel = [...s.state.fuel, cell].sort((a, b) => a - b);
  },
  'rubble under a deck that hangs, or none under one that fell': (s, world, dice) => {
    const cell = pick(world.buildings[pick(decksOf(world), dice)!].slabs![0].cells, dice)!;
    if (at(s, 'kind', cell) === Block.Rubble) rebuild(s, world, [cell]);
    else put(s, 'kind', [cell], Block.Rubble);
  },
  'a fall that did not hurt, and a bridge down for it': (s, world, dice) => {
    const v = s.state[dice() < 0.5 ? 'player' : 'computer'];
    const [span] = world.spans ?? [];
    if (!span || s.spans[0] === span.points || v.hp === 0 || v.hp + FALL_DAMAGE > v.maxHp) return;
    v.hp += FALL_DAMAGE;
    s.spans[0] = span.points;
    span.cells.forEach((cell, i) => put(s, 'height', [cell], span.under[i]));
    put(s, 'kind', span.cells, Block.Water);
    put(s, 'crater', span.cells, 0);
  },
  'a crater where a deck is driven onto': (s, { landings = [], ground }, dice) => {
    const cell = pick(landings, dice);
    if (cell === undefined) return;
    put(s, 'height', [cell], ground[cell] - 1);
    put(s, 'kind', [cell], Block.Scorched);
    put(s, 'crater', [cell], 1);
  },
};
const decksOf = ({ buildings }: Pick<GeneratedMap, 'buildings'>): number[] => buildings.flatMap(({ slabs }, i) => (slabs?.[0].deck ? [i] : []));
const toggle = (s: Snapshot, i: number): void => {
  s.collapsed = s.collapsed.includes(i) ? s.collapsed.filter((of) => of !== i) : [...s.collapsed, i].sort((a, b) => a - b);
};

/** The same for a map with one building that comes down in stages, and what of it stands from one of them on. */
export const DROP_TAMPERS: Record<string, Tamper> = {
  'a stage that has come on nothing': (s, world) => void (s.lost[carrierOf(world)] += 1),
  'a stage that is taken back': (s, world) => void (s.lost[carrierOf(world)] = Math.max(0, s.lost[carrierOf(world)] - 1)),
  'one that is down, or up again, by the list alone': (s, world) => {
    const i = carrierOf(world);
    s.collapsed = s.collapsed.includes(i) ? s.collapsed.filter((of) => of !== i) : [...s.collapsed, i];
  },
  'a stack where none stands': (s, world, dice) => {
    const stack = pick(stacksOf(world).filter(({ cells, rises }) => cells.every((cell) => at(s, 'height', cell) < rises!.height)), dice);
    if (!stack) return;
    put(s, 'height', stack.cells, stack.rises!.height);
    put(s, 'kind', stack.cells, stack.rises!.kind);
    put(s, 'crater', stack.cells, 0);
  },
  'a cell of a stack that is higher': (s, world, dice) => {
    const cell = standingCell(s, world, dice);
    if (cell !== undefined) put(s, 'height', [cell], at(s, 'height', cell) + 1);
  },
  'a cell of a stack that is lower': (s, world, dice) => {
    const cell = standingCell(s, world, dice);
    if (cell !== undefined) put(s, 'height', [cell], at(s, 'height', cell) - 1);
  },
  'a cell of a stack of another kind': (s, world, dice) => {
    const cell = standingCell(s, world, dice);
    if (cell !== undefined) put(s, 'kind', [cell], Block.Stone);
  },
  'a cell of a stack that is not there': (s, world, dice) => {
    const cell = standingCell(s, world, dice);
    if (cell === undefined) return;
    put(s, 'height', [cell], world.ground[cell]);
    put(s, 'kind', [cell], Block.Rubble);
  },
  'half a dormant standing': (s, world, dice) => {
    const stages = stagesAt(world.buildings[carrierOf(world)], s.lost[carrierOf(world)]);
    const { cells, rises } = pick(world.buildings.filter((one, i) => one.rises && stages >= one.rises.from && stages < one.rises.to && s.lost[i] < (one.drop ? 9 : 2)), dice) ?? {};
    if (!cells || !rises) return;
    const half = cells.slice(0, cells.length / 2);
    const isUp = cells.every((cell) => at(s, 'height', cell) === rises.height);
    put(s, 'height', half, isUp ? world.ground[half[0]] : rises.height);
    put(s, 'kind', half, isUp ? Block.Rubble : rises.kind);
    put(s, 'crater', half, 0);
  },
  'one dormant of a stage standing, another flat': (s, world, dice) => {
    const stages = stagesAt(world.buildings[carrierOf(world)], s.lost[carrierOf(world)]);
    const { cells, rises } = pick(stacksOf(world).filter((one) => stages >= one.rises!.from && stages < one.rises!.to && s.lost[world.buildings.indexOf(one)] === 0), dice) ?? {};
    if (!cells || !rises) return;
    const isUp = cells.every((cell) => at(s, 'height', cell) === rises.height);
    put(s, 'height', cells, isUp ? world.ground[cells[0]] : rises.height);
    put(s, 'kind', cells, isUp ? Block.Rubble : rises.kind);
    put(s, 'crater', cells, 0);
  },
  'a stage of which nothing has risen': (s, world) => {
    const stages = stagesAt(world.buildings[carrierOf(world)], s.lost[carrierOf(world)]);
    const all = world.buildings.filter((one, i) => one.rises && stages >= one.rises.from && stages < one.rises.to && (one.drop || s.lost[i] === 0));
    for (const { cells } of all) if (cells.some((cell) => at(s, 'height', cell) > world.ground[cell])) flatten(s, world, cells);
  },
  'a replaced dormant still standing': (s, world, dice) => {
    const stages = stagesAt(world.buildings[carrierOf(world)], s.lost[carrierOf(world)]);
    const { cells, rises } = pick(stacksOf(world).filter((one) => stages >= one.rises!.to), dice) ?? {};
    if (!cells || !rises) return;
    put(s, 'height', cells, rises.height);
    put(s, 'kind', cells, rises.kind);
    put(s, 'crater', cells, 0);
  },
  'a stack that was hit before it stood': (s, { buildings }, dice) => {
    const i = pick(buildings.flatMap(({ rises }, of) => (rises && rises.by !== null && at(s, 'height', buildings[of].cells[0]) < rises.height ? [of] : [])), dice);
    if (i !== undefined) s.lost[i] += 1;
  },
  'a tank of a stage more': (s, world, dice) => {
    const cell = pick(tanksOf(world).filter((of) => !s.state.fuel.includes(of)), dice);
    if (cell !== undefined) s.state.fuel = [...s.state.fuel, cell].sort((a, b) => a - b);
  },
  'a tank of a stage less': (s, world, dice) => {
    const cell = pick(tanksOf(world).filter((of) => s.state.fuel.includes(of)), dice);
    if (cell !== undefined) s.state.fuel = s.state.fuel.filter((of) => of !== cell);
  },
  'a tank that no stage lets fall there': (s, { ground }, dice) => {
    const cell = Math.floor(dice() * MAP_W * MAP_D);
    if (at(s, 'height', cell) !== ground[cell] || s.state.fuel.includes(cell)) return;
    s.state.fuel = [...s.state.fuel, cell].sort((a, b) => a - b);
  },
  'one more or less among what was reached': (s, world) => {
    const [struck] = s.shots.struck;
    if (!struck) return;
    const i = carrierOf(world);
    if (struck.includes(i)) struck.splice(struck.indexOf(i), 1);
    else struck.push(i);
  },
};

const carrierOf = ({ buildings }: GeneratedMap): number => buildings.findIndex(({ drop }) => drop);
const tanksOf = ({ buildings }: GeneratedMap) => buildings.flatMap(({ drop = [] }) => drop.flatMap(({ tanks }) => tanks));
const stacksOf = ({ buildings }: GeneratedMap) => buildings.filter(({ rises }) => rises);
const standingCell = (s: Snapshot, world: GeneratedMap, dice: () => number): number | undefined => (
  pick(stacksOf(world).flatMap(({ cells, rises }) => cells.filter((cell) => at(s, 'height', cell) === rises!.height && at(s, 'kind', cell) === rises!.kind)), dice)
);

/** The same for fire hydrants and the water of those that have burst. */
export const HYDRANT_TAMPERS: Record<string, Tamper> = {
  'a hydrant less': ({ state }, _world, dice) => {
    const cell = pick(state.hydrants!.whole, dice);
    state.hydrants = { ...state.hydrants!, whole: state.hydrants!.whole.filter((of) => of !== cell) };
  },
  'a hydrant that is whole again': ({ state }, { hydrants = [] }, dice) => {
    const { whole, jets } = state.hydrants!;
    const cell = pick(hydrants.filter((of) => !whole.includes(of)), dice);
    if (cell !== undefined) state.hydrants = { whole: [...whole, cell].sort((a, b) => a - b), jets: jets.filter((jet) => jet.cell !== cell) };
  },
  'a hydrant somewhere': ({ state }, _world, dice) => {
    const cell = Math.floor(dice() * MAP_W * MAP_D);
    const { whole } = state.hydrants!;
    if (!whole.includes(cell)) state.hydrants = { ...state.hydrants!, whole: [...whole, cell].sort((a, b) => a - b) };
  },
  'a jet less': ({ state }, _world, dice) => {
    const one = pick(state.hydrants!.jets, dice);
    state.hydrants = { ...state.hydrants!, jets: state.hydrants!.jets.filter((jet) => jet !== one) };
  },
  'a jet more': ({ state }, _world, dice) => {
    const { whole, jets } = state.hydrants!;
    const cell = pick(whole, dice);
    if (cell === undefined) return;
    const until = state.turnNumber + 1 + Math.floor(dice() * 3);
    state.hydrants = { whole: whole.filter((of) => of !== cell), jets: [...jets, { cell, until }].sort((a, b) => a.cell - b.cell) };
  },
  'a jet that runs longer or shorter': ({ state }, _world, dice) => {
    const one = pick(state.hydrants!.jets, dice);
    const by = dice() < 0.5 ? 1 : -1;
    state.hydrants = { ...state.hydrants!, jets: state.hydrants!.jets.map((jet) => (jet === one ? { ...jet, until: jet.until + by } : jet)) };
  },
};
