// A bridge that opens for boats. Its middle part is two spans, one for each half (span.ts), and the water of the lane is that
// of the map: here is what the cells of both are while it is open, who slides off it, and when. An opening is drawn and
// announced as a salvo is (barrage.ts). How a map lays one out is in bridgeplan.ts, what becomes of a boat in boat.ts.
import { Block } from '../contract';
import type { Boat, Drawbridge, MatchState, Opening, Passage, Side, Span, VehicleState } from '../contract';
import { OPEN_TURNS } from './bridgeplan';
import { isBurning } from './burning';
import { applyDamage, otherSide } from './damage';
import type { Arena, Stage } from './damage';
import { VEHICLES } from './data';
import { loseFuel, takeFuel } from './fuel';
import { breakOnCells, touchedBy } from './obstacles';
import { breakScenery, driveThrough } from './scenery';
import { bankFor, pointsLeft } from './span';
import { cellAt, heightAt, inMap, middleOf, standing } from './terrain';
import type { Spot, World3 } from './terrain';
import { isClear, isOnTrack } from './train';
import type { Track } from './train';
import * as trig from './trig';
import { refreshVehicle } from './vehicle';

/** With so many of them sunk in a match it opens no more. */
export const BOATS_MAX = 3;
/** What a vehicle loses that slides off it, but never its last hit point. */
export const SLIDE_DAMAGE = 1000;

type Bridged = Pick<MatchState, 'drawbridge' | 'passage' | 'spans' | 'turnNumber'>;

/** The opening that lasts in this turn; none while the bridge is closed. */
export const openIn = ({ openings }: Pick<Passage, 'openings'>, turn: number): Opening | undefined => (
  openings.find(({ opens }) => opens <= turn && turn < opens + OPEN_TURNS)
);

export const isOpen = ({ passage, turnNumber }: Pick<MatchState, 'passage' | 'turnNumber'>): boolean => (
  passage !== undefined && openIn(passage, turnNumber) !== undefined
);

/** The two spans that are its halves. */
export const halvesOf = ({ halves }: Drawbridge, spans: readonly Span[]): [Span, Span] => [spans[halves[0].span], spans[halves[1].span]];

/** Those of its halves that stand upright: nothing takes points off them. */
export const raisedSpans = ({ drawbridge, passage, spans = [], turnNumber }: Bridged): readonly Span[] => (
  drawbridge && isOpen({ passage, turnNumber }) ? halvesOf(drawbridge, spans) : []
);

const NO_WALLS: readonly number[] = [];
/** The cells on which one of its halves stands upright: a wall that no vehicle climbs, even where the road beside it is as high. */
export function raisedWalls(state: Bridged): readonly number[] {
  const { drawbridge, spans = [] } = state;
  if (!drawbridge || !isOpen(state)) return NO_WALLS;
  return drawbridge.halves.flatMap(({ span, hinge }) => (pointsLeft(spans[span]) > 0 ? hinge : NO_WALLS));
}

/** Whether this place is on its middle part, whatever is left of that. */
export const isOnMiddle = (bridge: Drawbridge, spans: readonly Span[], { x, z }: Spot): boolean => (
  inMap(x, z) && halvesOf(bridge, spans).some(({ cells }) => cells.includes(cellAt(x, z)))
);

export const isAfloat = ({ boat: { points } }: Drawbridge, boat: Boat | null): boat is Boat => boat !== null && boat.lost < points;

/** The places a boat has in the turns of an opening, by how many have begun since it opened. */
export const placeOfBoat = ({ boat: { places } }: Drawbridge, { opens }: Opening, turn: number): readonly number[] => places[turn - opens];

/** What a cell is at a moment. */
export interface Column { cell: number; height: number; kind: Block }

/**
 * What every cell of the middle part and of the lane is, open or closed, with this boat. A raised half is a wall on its hinge,
 * as tall as the half is long; the rest of it, and all of a half that has fallen, is the water under it. No rule changes these
 * cells in any other way but the fall of a span, so a copy of a match is checked by this too.
 */
export function columnsOf({ halves, boat: { lane, under, top } }: Drawbridge, spans: readonly Span[], open: boolean, afloat: Boat | null): Column[] {
  const columns = new Map<number, Column>();
  const put = (cell: number, height: number, kind: Block) => void columns.set(cell, { cell, height, kind });
  lane.forEach((cell, i) => put(cell, under[i], Block.Water));
  for (const { span: of, hinge, top: wall, height, kind } of halves) {
    const span = spans[of];
    span.cells.forEach((cell, i) => {
      if (pointsLeft(span) === 0) put(cell, span.under[i], Block.Water);
      else if (!open) put(cell, height[i], kind[i]);
      else if (hinge.includes(cell)) put(cell, wall, Block.Metal);
      else put(cell, span.under[i], Block.Water);
    });
  }
  for (const cell of afloat?.cells ?? []) put(cell, top, Block.Metal);
  return [...columns.values()].sort((a, b) => a.cell - b.cell);
}

/** Brings the terrain in line with the opening and the boat, tells of the cells that have changed. */
export function settleBridge({ state, emit }: Stage): void {
  const { drawbridge: bridge, passage, spans = [], terrain } = state;
  if (!bridge || !passage) return;
  const boat = isAfloat(bridge, passage.boat) ? passage.boat : null;
  const changed = columnsOf(bridge, spans, isOpen(state), boat)
    .filter(({ cell, height, kind }) => terrain.height[cell] !== height || terrain.kind[cell] !== kind);
  if (changed.length === 0) return;
  for (const { cell, height, kind } of changed) [terrain.height[cell], terrain.kind[cell], terrain.crater[cell]] = [height, kind, 0];
  emit({
    type: 'terrainChanged', cells: changed.map(({ cell }) => cell),
    height: changed.map(({ height }) => height), kind: changed.map(({ kind }) => kind), crater: changed.map(() => 0),
  });
}

/**
 * What it does as a turn begins, before anything else does: it closes, the boat goes on, or it opens. Nobody has lost by then,
 * and nobody loses by it. `starts` are those of the two sides, and on the tracks that are `due` a train comes with this turn.
 * It stays closed when somebody on it could come to rest nowhere: that opening is skipped, and no boat comes. Returns whether one was.
 */
export function runBridge(arena: Arena, starts: Record<Side, Spot>, due: readonly Track[] = []): boolean {
  const { state, emit } = arena;
  const { drawbridge: bridge, passage, turnNumber: now } = state;
  if (!bridge || !passage) return false;
  const left = passage.openings.filter(({ opens }) => now < opens + OPEN_TURNS);
  if (left.length < passage.openings.length) {
    Object.assign(passage, { openings: left, boat: null });
    // One that opens again at once is not to be crossed in between.
    if (!openIn(passage, now)) settleBridge(arena);
    emit({ type: 'bridgeClosed' });
  }
  const opening = openIn(passage, now);
  if (!opening) return false;
  if (opening.opens === now) {
    const landings = landingsOf(state, arena.world, bridge, starts, due);
    if (!landings) {
      passage.openings = passage.openings.filter((one) => one !== opening);
      emit({ type: 'bridgeSkipped' });
      return true;
    }
    open(arena, bridge, passage, landings);
  } else if (isAfloat(bridge, passage.boat)) {
    const { cells: from, lost } = passage.boat;
    const cells = [...placeOfBoat(bridge, opening, now)];
    passage.boat = { cells, lost };
    settleBridge(arena);
    emit({ type: 'boatMoved', from: [...from], to: cells });
  }
  return false;
}

/** Who slides off a bridge that opens, and where to. */
interface Landing { side: Side; to: Spot }

const deckOf = (bridge: Drawbridge, spans: readonly Span[]): number[] => halvesOf(bridge, spans).flatMap(({ cells }) => cells);

/** The boat of an opening as that begins. */
const newBoat = ({ boat: { places } }: Drawbridge): Boat => ({ cells: [...places[0]], lost: 0 });

/**
 * Where those on the middle part come to rest if it opens now, in the order in which they slide, which is that of a span that
 * falls; the second one keeps clear of the first where that has come to. Null when one of them has no place on the whole map.
 */
export function landingsOf(
  state: MatchState, world: World3, bridge: Drawbridge, starts: Record<Side, Spot>, due: readonly Track[] = [],
): Landing[] | null {
  const { spans = [], turn, terrain } = state;
  const met = [otherSide(turn), turn].filter((side) => state[side].hp > 0 && isOnMiddle(bridge, spans, state[side]));
  if (met.length === 0) return [];
  // The map as it is once it has opened, with nothing left on the deck.
  const deck = new Set(deckOf(bridge, spans));
  const opened = { ...terrain, height: terrain.height.slice(), kind: terrain.kind.slice() };
  for (const { cell, height, kind } of columnsOf(bridge, spans, true, newBoat(bridge))) [opened.height[cell], opened.kind[cell]] = [height, kind];
  const field = { ...state, terrain: opened, obstacles: state.obstacles.filter(({ cell }) => !deck.has(cell)) };
  const landings: Landing[] = [];
  for (const side of met) {
    const [first] = landings;
    const other = state[otherSide(side)];
    const to = slideTo(field, { ...world, terrain: opened }, bridge, state[side], first ? { ...other, ...first.to } : other, starts[side], due);
    if (!to) return null;
    landings.push({ side, to });
  }
  return landings;
}

function open(arena: Arena, bridge: Drawbridge, passage: Passage, landings: readonly Landing[]): void {
  const { state, emit } = arena;
  const deck = deckOf(bridge, state.spans ?? []);
  breakOnCells(arena, deck, 'crater');
  breakScenery(arena, deck, 'crater', null);
  loseFuel(arena, deck);
  passage.boat = newBoat(bridge);
  settleBridge(arena);
  emit({ type: 'bridgeOpened', boat: [...passage.boat.cells] });
  for (const { side, to } of landings) {
    const v = state[side];
    const amount = Math.min(SLIDE_DAMAGE, v.hp - 1);
    if (amount > 0) applyDamage(arena, v, amount, 'bridge');
    const from = { x: v.x, y: v.y, z: v.z };
    Object.assign(v, to);
    refreshVehicle(v, state.terrain);
    emit({ type: 'slid', side, from, to: { x: v.x, y: v.y, z: v.z } });
    driveThrough(arena, v, to, null);
    takeFuel(arena, v, [to, to]);
  }
}

/**
 * Where a vehicle comes to rest that slides off the half it is on: on the road beyond the hinge of that, in the middle of the
 * nearest cell where it fits as one that comes ashore does; where it fits on none, on the road of the other side, and then
 * anywhere on land, by the same checks. Never on a track on which a train is `due`. Null when the whole map has no such cell.
 * In the very middle it goes to the side of its own start.
 */
function slideTo(
  state: MatchState, world: World3, bridge: Drawbridge, v: VehicleState, other: VehicleState, start: Spot, due: readonly Track[],
): Spot | null {
  const { along, halves } = bridge;
  const across = along === 'x' ? 'z' : 'x';
  const [low, high] = halves.map(({ hinge }) => middleOf(hinge[0])[along]);
  const centre = (low + high) / 2;
  const toLow = v[along] === centre ? start[along] <= centre : v[along] < centre;
  const rows = new Set(halves[0].hinge.map((cell) => middleOf(cell)[across]));
  const away = (cell: number) => trig.hypot(middleOf(cell).x - v.x, middleOf(cell).z - v.z);
  const onSide = (isLow: boolean) => [...state.terrain.height.keys()].filter((cell) => {
    const at = middleOf(cell);
    return rows.has(at[across]) && (isLow ? at[along] < low : at[along] > high) && state.terrain.kind[cell] !== Block.Water;
  }).sort((a, b) => away(a) - away(b) || a - b);
  const fits = standing(state.terrain, VEHICLES[v.id].radius);
  const isFree = (spot: Spot) => (
    !isBurning(state, spot) && !due.some((track) => isOnTrack(track, spot))
      && touchedBy(state, { ...v, ...spot, y: heightAt(state.terrain, spot.x, spot.z) }).length === 0
  );
  const cell = [...onSide(toLow), ...onSide(!toLow)].find((at) => {
    const spot = middleOf(at);
    const [cx, cz] = [Math.floor(spot.x), Math.floor(spot.z)];
    return fits(cx, cz) && isClear(world, v, other, cx, cz) && isFree(spot);
  });
  return cell === undefined ? bankFor(world, v, other, isFree) : middleOf(cell);
}

/** The terrain without its walls and boats, for a picture that draws those as models: the water under them. */
export function openWater({ drawbridge: bridge, spans = [] }: Pick<MatchState, 'drawbridge' | 'spans'>, { cells, height, kind, crater }: {
  cells: readonly number[]; height: readonly number[]; kind: readonly Block[]; crater: readonly number[];
}): { height: number[]; kind: Block[]; crater: number[] } {
  const seen = { height: [...height], kind: [...kind], crater: [...crater] };
  if (!bridge) return seen;
  const under = new Map(bridge.boat.lane.map((cell, i) => [cell, bridge.boat.under[i]]));
  const deck = new Map<number, number>();
  for (const { span: of, height: tops } of bridge.halves) {
    spans[of].cells.forEach((cell, i) => {
      under.set(cell, spans[of].under[i]);
      deck.set(cell, tops[i]);
    });
  }
  cells.forEach((cell, i) => {
    const water = under.get(cell);
    // A wall and a boat are higher than any deck.
    if (water === undefined || kind[i] === Block.Water || height[i] <= (deck.get(cell) ?? water)) return;
    [seen.height[i], seen.kind[i], seen.crater[i]] = [water, Block.Water, 0];
  });
  return seen;
}
