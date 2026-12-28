// What hangs over a map as it is laid out: the slabs, drop tables and dormant buildings that it has declared (maps/builder.ts),
// checked and made into the buildings that the match goes by (roof.ts, drops.ts). Every question of a way is answered here: a match
// looks for none as something falls.
import { Block, MAP_D, MAP_W } from '../contract';
import type { Slab } from '../contract';
import type { Builder, DropPlan } from './maps/builder';
import { reachesTrack, SPAN_POINTS, SPAN_POINTS_MAX } from './maps/builder';
import { FUEL_MAX, FUEL_SCATTERED, fuelUnderTree } from './fuel';
import { isCoveredBy, RUBBLE_EDGE, RUBBLE_MAX } from './collapse';
import { hangingOf, stagesOf, strandedBy } from './drops';
import type { Rise, Stage } from './drops';
import { footingOf, LEVEL, roomBeside, WIDEST_RADIUS, WIDTHS } from './footing';
import type { Footing } from './footing';
import { isHazard } from './kinds';
import { HEADROOM, renewRoof } from './roof';
import { CELL_MAX } from './snapshot';
import { cellAt, middleOf, startsOf } from './terrain';
import type { Building, World3 } from './terrain';
import { distanceToCell } from './vehicle';

/** The most points that a building with slabs may have; a slab that declares none has as many as a building. */
export const SLAB_POINTS_MAX = SPAN_POINTS_MAX;

/** More of these than any map needs: each is a search over all of the map for every width of hull, and that again for each cover that is tried. */
const STANDS_MAX = 1024;
/** And with more drop tables than this none of it is looked at by one state after the other: see waysThrough(). */
const TABLES_MAX = 4;

type Laid = Pick<Builder, 'slabs' | 'riders' | 'holds' | 'drops' | 'dormants' | 'fuel' | 'scenery' | 'tracks' | 'bigTree'>;

const refuse = (what: string, cell?: number): never => {
  throw new Error(`the map has ${what}${cell === undefined ? '' : `, at cell ${cell}`}`);
};

/**
 * The buildings that all of this is, once the map has laid all else out: over open ground only, and away from the starts. The slabs
 * come first, each table with the first one of its own, then the dormant buildings, and last what stands on the decks; `rises.by` and
 * `on` go by the places in this list.
 */
export function laySlabs(world: World3, laid: Laid, isNearStart: (cell: number) => boolean): Building[] {
  const { terrain, ground, spans = [], deep = [] } = world;
  const { slabs, drops, dormants } = laid;
  const covered = new Set<number>();
  const wet = new Set([...deep, ...spans.flatMap(({ cells }) => cells)]);
  for (const slab of slabs) {
    for (const cell of slab.cells) {
      if (covered.has(cell)) refuse('a slab over another one', cell);
      if (wet.has(cell) || terrain.kind[cell] === Block.Water) refuse('a slab over water or a bridge', cell);
      if (terrain.height[cell] > ground[cell]) refuse('a slab over a tree or something built', cell);
      if (slab.bottom <= ground[cell]) refuse('a slab that is no higher than the ground', cell);
      if (isNearStart(cell)) refuse('a slab near a start', cell);
      covered.add(cell);
    }
  }
  for (const { cells, height } of dormants) {
    for (const cell of cells) {
      if (wet.has(cell) || terrain.kind[cell] === Block.Water) refuse('a dormant building on water or a bridge', cell);
      if (terrain.height[cell] > ground[cell]) refuse('a dormant building on a tree or something built', cell);
      if (height < ground[cell] + 2) refuse('a dormant building that is too low to stand in the way', cell);
      if (height > CELL_MAX) refuse('a dormant building that is too high for a copy of the match', cell);
      if (isNearStart(cell)) refuse('a dormant building near a start', cell);
      if (isOnTracks(laid, cell)) refuse('a dormant building on a track', cell);
    }
  }
  const twice = slabs.findIndex((_, i) => drops.filter((stages) => stages.some((stage) => stage.falls?.includes(i))).length > 1);
  if (twice >= 0) refuse('a slab in two drop tables', slabs[twice].cells[0]);
  const falls = (i: number) => drops.findIndex((stages) => stages.some((stage) => stage.falls?.includes(i)));
  const buildings: Building[] = [];
  const later: Building[] = [];
  const claimed = new Map<number, number>(); // the cells of the dormant buildings, each with the place of its table
  slabs.forEach((slab, i) => {
    const table = falls(i);
    const { points, ...plain } = slab;
    if (table < 0) return void buildings.push({ cells: [], collapsed: false, points: points ?? SPAN_POINTS, slabs: [plain] });
    if (points !== undefined) refuse(`points for slab ${i}, whose drop table says what brings it down`);
    if (slabs.findIndex((_, k) => falls(k) === table) < i) return; // it is a part of that building
    const [carrier, ...others] = layDrop(world, laid, drops[table], buildings.length, isNearStart, wet);
    for (const cell of new Set([carrier, ...others].flatMap(({ cells }) => cells))) {
      if (claimed.has(cell)) refuse('dormant buildings of two drop tables on one cell', cell);
      claimed.set(cell, table);
    }
    buildings.push(carrier);
    later.push(...others);
  });
  const idle = drops.findIndex((_, table) => !slabs.some((__, i) => falls(i) === table));
  if (idle >= 0) refuse('a drop table with no slab that falls');
  const unused = dormants.findIndex((_, i) => !drops.some((stages) => stages.some(({ stands }) => stands?.includes(i))));
  if (unused >= 0) refuse('a dormant building that no stage lets stand', dormants[unused].cells[0]);
  const tanks = drops.flatMap((stages, table) => stages.flatMap((stage) => (stage.tanks ?? []).map((cell) => ({ cell, table }))));
  const onto = tanks.find(({ cell }, i) => tanks.findIndex((other) => other.cell === cell) < i);
  if (onto) refuse('a fuel tank that drops onto another one, of another drop table', onto.cell);
  const into = tanks.find(({ cell, table }) => claimed.has(cell) && claimed.get(cell) !== table);
  if (into) refuse('a fuel tank that drops into a dormant building of another drop table', into.cell);
  const carried = layDecks(world, laid, falls);
  // No deck is a part of a drop table: each is a building of its own, with the one slab.
  const placeOf = (deck: number) => buildings.findIndex(({ slabs: own = [] }) => own.some(({ deck: isDeck, cells }) => isDeck && cells === slabs[deck].cells));
  for (const { deck, cells } of laid.holds) {
    const building = buildings[placeOf(deck)];
    building.holds = [...new Set([...building.holds ?? [], ...cells])].sort((a, b) => a - b);
  }
  const most = tanks.length + (laid.fuel ? new Set(laid.fuel).size : FUEL_SCATTERED);
  if (tanks.length > 0 && most > FUEL_MAX) refuse(`${most} fuel tanks with those that drop, more than ${FUEL_MAX}`);
  const all = [...buildings, ...later, ...carried.map(({ deck, points: own, slab }): Building => (
    { cells: [], collapsed: false, points: own, slabs: [slab], on: placeOf(deck) }
  ))];
  const climbed = climbedOf(world, all);
  if (climbed !== undefined) refuse('a dormant building that can be climbed', climbed);
  return all;
}

/**
 * The first cell of a dormant building onto which a vehicle could drive from beside it: from the ground, or a structure that itself can be
 * driven onto, that is no more than a block lower, from a deck within one block, or from another dormant building within one block that can
 * stand at the same time. Rubble is such a structure as well, as high as the fall of any building there, or of another dormant one by then, can
 * leave it: see heapOf(). A roof leaves none that is higher than its ground. No question of a way knows of one on top of such a building: see
 * waysThrough().
 */
export function climbedOf(world: World3, buildings: readonly Building[]): number | undefined {
  const { terrain, ground } = world;
  const dormants = buildings.flatMap(({ cells, rises }, place) => (rises ? [{ cells, rises, table: rises.by ?? place }] : []));
  if (dormants.length === 0) return undefined;
  const decks = new Map(buildings.flatMap((building) => deckOf(building) ?? []).flatMap(({ cells, top }) => cells.map((cell) => [cell, top] as const)));
  const isBuilt = (cell: number) => terrain.height[cell] > ground[cell];
  // Only what adjoins one of them, itself or by others that do, can lead onto it: this is asked again of each piece of cover that is tried.
  const near = new Set(dormants.flatMap(({ cells }) => cells));
  const heap = heapOf(world, [...near]);
  for (const cell of near) for (const beside of aroundOf(cell)) if (isBuilt(beside)) near.add(beside);
  const built = [...near].filter(isBuilt);
  /** The highest rubble that there may be on each cell; 0 where nothing can come down. */
  const rubble = new Uint8Array(LEVEL);
  for (const cell of built) rubble[cell] = heap(cell);
  /** The highest that one can stand on each cell; 0 where one cannot. */
  const stood: Uint8Array = Uint8Array.from(terrain.height, (height, cell) => (!isBuilt(cell) && terrain.kind[cell] !== Block.Water ? height : 0));
  const leadsUp = (cell: number, height: number, from = stood) => (
    aroundOf(cell).some((beside) => from[beside] >= height - 1 || (decks.has(beside) && Math.abs(decks.get(beside)! - height) <= 1))
  );
  /** Finds how high one gets on these cells, and on all to which that leads. */
  const climb = (cells: readonly number[], on: Uint8Array) => {
    const next = [...cells];
    for (const cell of next) {
      const heights = isBuilt(cell) ? [terrain.height[cell]] : [];
      for (let height = rubble[cell]; height >= Math.max(1, ground[cell]); height--) heights.push(height);
      const highest = Math.max(0, ...heights.filter((height) => height > on[cell] && leadsUp(cell, height, on)));
      if (highest === 0) continue;
      on[cell] = highest;
      next.push(...aroundOf(cell).filter((beside) => rubble[beside] > 0 && on[beside] < Math.max(rubble[beside], isBuilt(beside) ? terrain.height[beside] : 0)));
    }
  };
  climb(built, stood);
  const known = new Map<string, Uint8Array>();
  for (const { cells, rises, table } of dormants) {
    const others = dormants.filter((other) => other.rises !== rises && (other.table !== table || (other.rises.from < rises.to && rises.from < other.rises.to)));
    const beside = others.filter((other) => Math.abs(other.rises.height - rises.height) <= 1);
    // What is left of a wreck is flat: only the next stage breaks it.
    const broken = others.filter((other) => other.rises.by !== null).flatMap((other) => other.cells);
    const key = broken.join();
    let on: Uint8Array | undefined = broken.length > 0 ? known.get(key) : stood;
    if (!on) {
      known.set(key, on = stood.slice());
      for (const cell of broken) rubble[cell] = heap(cell);
      climb(broken, on);
      for (const cell of broken) rubble[cell] = 0;
    }
    const climbed = cells.find((cell) => leadsUp(cell, rises.height, on) || aroundOf(cell).some((from) => beside.some((other) => other.cells.includes(from))));
    if (climbed !== undefined) return climbed;
  }
  return undefined;
}

/**
 * Tells how high the rubble on a cell can be once what stands there has come down: as collapse.ts piles it up, on the edge of open ground no
 * more than a block. What of these cells is `later` built on may be so by then, and is no open ground. A tree leaves none.
 */
function heapOf({ terrain, ground }: World3, later: readonly number[]): (cell: number) => number {
  const rises = new Set(later);
  const isOpen = (cell: number) => terrain.height[cell] <= ground[cell] && !rises.has(cell);
  return (cell) => {
    if (terrain.kind[cell] === Block.Leaf && !rises.has(cell)) return ground[cell];
    return ground[cell] + (besideOf(cell).some(isOpen) ? RUBBLE_EDGE : RUBBLE_MAX);
  };
}

/** What is so low stands in nobody's way. */
const RIDER_LEAST = 2;

/** Checks the decks and what the map has put on them, and makes what stands there into slabs that go on from their tops. */
function layDecks({ ground }: World3, laid: Laid, falls: (slab: number) => number): { deck: number; points: number; slab: Slab }[] {
  const { slabs, riders, holds, tracks, fuel = [], scenery } = laid;
  slabs.forEach(({ deck, cells, bottom, top }, i) => {
    if (!deck) return;
    if (falls(i) >= 0) refuse('a deck in a drop table', cells[0]);
    if (top > CELL_MAX) refuse('a deck that is too high for a copy of the match', cells[0]);
    for (const cell of cells) {
      if (bottom - ground[cell] < HEADROOM) refuse('a deck without room for a vehicle under it', cell);
      if (isOnTracks({ tracks }, cell)) refuse('a deck over a track', cell);
    }
  });
  const isOn = (deck: number, cell: number) => slabs[deck]?.deck === true && slabs[deck].cells.includes(cell);
  const held = holds.flatMap(({ deck, cells }) => cells.map((cell) => ({ deck, cell })));
  for (const { deck, cell } of held) {
    if (!isOn(deck, cell)) refuse('a fuel tank or scenery on a deck that is not there', cell);
    const pieces = scenery.filter((one) => one.cell === cell);
    if (pieces.length === 0 && !fuel.includes(cell)) refuse('nothing for a deck to hold', cell);
    if (pieces.some(({ kind }) => isHazard(kind))) refuse('an animal on a deck', cell);
  }
  const taken = new Set<number>();
  return riders.map(({ deck, cells, height, kind, points = SPAN_POINTS }) => {
    for (const cell of cells) {
      if (!isOn(deck, cell)) refuse('something that stands only partly on its deck', cell);
      if (height < slabs[deck].top + RIDER_LEAST) refuse('something on a deck that is too low to stand in the way', cell);
      if (taken.has(cell)) refuse('two things on one cell of a deck', cell);
      if (held.some((one) => one.cell === cell)) refuse('a fuel tank or scenery under what stands on its deck', cell);
      taken.add(cell);
    }
    return { deck, points, slab: { cells, bottom: slabs[deck].top, top: height, kind, rides: true } };
  });
}

const isOnTracks = ({ tracks }: Pick<Laid, 'tracks'>, cell: number): boolean => {
  const { x, z } = middleOf(cell);
  return tracks.some((track) => reachesTrack(track, Math.floor(x), Math.floor(z)));
};

/** The building of one table, and the dormant ones that rise with its stages. */
function layDrop(
  { terrain, ground }: World3, laid: Laid, plan: DropPlan, place: number, isNearStart: (cell: number) => boolean, wet: ReadonlySet<number>,
): Building[] {
  const { slabs, dormants, fuel = [] } = laid;
  const own = plan.flatMap(({ falls = [] }) => falls);
  const standing = plan.flatMap(({ stands = [] }) => stands);
  if (new Set(own).size < own.length || own.some((i) => !slabs[i])) refuse('a drop table with a slab that falls twice, or that is not there');
  if (new Set(standing).size < standing.length || standing.some((i) => !dormants[i])) {
    refuse('a drop table with a dormant building that rises twice, or that is not there');
  }
  const clearing = plan.flatMap(({ clears = [] }) => clears);
  const standsAt = (i: number) => plan.findIndex(({ stands = [] }) => stands.includes(i));
  const clearedAt = (i: number) => plan.findIndex(({ clears = [] }) => clears.includes(i));
  if (new Set(clearing).size < clearing.length || clearing.some((i) => standsAt(i) < 0 || standsAt(i) >= clearedAt(i))) {
    refuse('a drop table that clears away a dormant building twice, or one that no stage before has let stand');
  }
  const points = plan.reduce((sum, stage) => sum + stage.points, 0);
  if (points > SLAB_POINTS_MAX) refuse(`a drop table with ${points} points`);
  const fallsAt = (i: number) => plan.findIndex(({ falls = [] }) => falls.includes(i));
  // It is drawn as one thing, by one model that goes with it from stage to stage.
  if (own.filter((i) => slabs[i].model).length > 1) refuse('a drop table with more than one slab that has a model');

  const risen = plan.flatMap(({ stands = [] }, at) => stands.map((i) => {
    const { cells, height, kind, wreck, points: declared } = dormants[i];
    const mine = new Set(cells);
    const over = own.filter((slab) => slabs[slab].cells.some((cell) => mine.has(cell)));
    for (const slab of over) {
      if (fallsAt(slab) > at && slabs[slab].bottom < height) refuse('a dormant building that is as high as what hangs over it', cells[0]);
    }
    const strange = slabs.find((slab, k) => !own.includes(k) && slab.cells.some((cell) => mine.has(cell)));
    if (strange) refuse('a dormant building under a slab of something else', cells[0]);
    const crushing = plan.findIndex(({ falls = [] }, k) => k > at && falls.some((slab) => over.includes(slab)));
    if (crushing >= 0) {
      const down = new Set((plan[crushing].falls ?? []).flatMap((slab) => slabs[slab].cells));
      if (!cells.every((cell) => down.has(cell))) refuse('a dormant building with only a part of it under what falls', cells[0]);
    }
    if (wreck && at + 1 >= plan.length) refuse('a wreck that no stage breaks', cells[0]);
    if (wreck && over.some((slab) => fallsAt(slab) > at)) refuse('a wreck under a part of it that hangs', cells[0]);
    const cleared = clearedAt(i);
    if (cleared >= 0 && ((wreck && cleared !== at + 1) || (crushing >= 0 && cleared > crushing))) refuse('a dormant building that is gone before it is cleared away', cells[0]);
    const goes = wreck ? at + 1 : cleared >= 0 ? cleared : crushing;
    const rises: Rise = { by: wreck ? null : place, from: at + 1, to: goes >= 0 ? goes + 1 : Infinity, height, kind };
    return { cells, rises, ...(declared !== undefined && { points: declared }) };
  }));
  risen.forEach((one, i) => {
    const twice = risen.slice(0, i).find(({ cells, rises }) => (
      rises.to > one.rises.from && one.rises.to > rises.from && cells.some((cell) => one.cells.includes(cell))
    ));
    if (twice) refuse('two dormant buildings that stand on one cell', one.cells[0]);
  });
  const wrecks = risen.filter(({ rises }) => rises.by === null);
  if (wrecks.length > 1) refuse('a drop table with two wrecks');

  const tanks = plan.flatMap((stage) => stage.tanks ?? []);
  const drop = plan.map((stage, at): Stage => {
    const { falls = [], stands = [], clears = [], tanks: dropped = [], any, harm = falls.length > 0 ? 'kill' : 0 } = stage;
    const hangs = own.filter((slab) => fallsAt(slab) >= at);
    // Each piece harms by its own height: a stack from under the lowest slab that hangs over it, wherever its table has others.
    const over = (one: { cells: readonly number[] }) => hangs.filter((slab) => slabs[slab].cells.some((cell) => one.cells.includes(cell)));
    const parts = [
      ...falls.map((slab) => ({ cells: slabs[slab].cells, bottom: slabs[slab].bottom })),
      ...risen.filter(({ rises }) => rises.from === at + 1).map((one) => ({ cells: one.cells, bottom: Math.min(...over(one).map((slab) => slabs[slab].bottom)) })),
    ];
    const cells = [...new Set(parts.flatMap((part) => part.cells))].sort((a, b) => a - b);
    if (harm !== 0 && (cells.length === 0 || hangs.length === 0)) refuse(`a stage ${at + 1} that harms with nothing that falls`);
    // A wreck has never stood where a hull was in its way: what comes once only that is left may never come, and nothing may hang on it.
    const isStruck = hangs.length > 0 || wrecks.some(({ rises }) => rises.from === at);
    if (!isStruck && [stands, clears, dropped].some(({ length }) => length > 0)) refuse(`a stage ${at + 1} with nothing left that a shot could strike for it`);
    if (hangs.length === 0 && dropped.length > 0) refuse(`a stage ${at + 1} that drops fuel tanks when only a wreck is left, which may not be there`);
    // It would be as if the tree had fallen onto one that has only come down since.
    const byTree = laid.bigTree === undefined ? [] : fuelUnderTree({ terrain: { ...terrain, roof: undefined, kind: terrain.kind.slice().fill(Block.Dirt) }, ground, bigTree: laid.bigTree }, tanks);
    for (const cell of dropped) {
      if (wet.has(cell)) refuse('a fuel tank that drops onto water or a bridge', cell);
      if (slabs.some((slab) => slab.deck && slab.cells.includes(cell))) refuse('a fuel tank that drops onto a deck', cell);
      if (byTree.includes(cell)) refuse('a fuel tank that drops beside its big tree', cell);
      if (terrain.kind[cell] === Block.Water || terrain.height[cell] > ground[cell]) refuse('a fuel tank that drops off open ground', cell);
      if (isNearStart(cell) || isOnTracks(laid, cell)) refuse('a fuel tank that drops near a start or on a track', cell);
      if (fuel.includes(cell) || tanks.filter((other) => other === cell).length > 1) refuse('a fuel tank that drops onto another one', cell);
      if (risen.some((one) => one.rises.from <= at + 1 && one.rises.to > at + 1 && one.cells.includes(cell))) refuse('a fuel tank that drops into a dormant building', cell);
    }
    return {
      points: stage.points, slabs: falls.map((slab) => own.indexOf(slab)), harm: harm === 'kill' ? Infinity : harm, parts, cells,
      tanks: [...dropped].sort((a, b) => a - b),
      ...(any && { any }),
    };
  });
  const parts = own.map((i) => {
    const { points: _, ...slab } = slabs[i];
    return slab;
  });
  return [
    { cells: wrecks[0]?.cells ?? [], collapsed: false, points, slabs: parts, drop, stage: 0, ...(wrecks[0] && { rises: wrecks[0].rises }) },
    ...risen.filter(({ rises }) => rises.by !== null).map(({ cells, ...one }) => ({ cells, collapsed: false, ...one })),
  ];
}

/** Every cell on which something may stand or lie only later: cover and tanks keep off them. */
export const heldBack = (buildings: readonly Building[]): number[] => (
  buildings.flatMap(({ cells, rises, drop = [] }) => [...(rises ? cells : []), ...drop.flatMap(({ tanks }) => tanks)])
);

const deckOf = ({ slabs = [] }: Building): Slab | undefined => slabs.find(({ deck }) => deck);

const besideOf = (cell: number): number[] => {
  const x = cell % MAP_W;
  return [...(x > 0 ? [cell - 1] : []), ...(x < MAP_W - 1 ? [cell + 1] : []), cell - MAP_W, cell + MAP_W].filter((to) => to >= 0 && to < LEVEL);
};

/** The cells all around one, over the corners too. */
const aroundOf = (cell: number): number[] => {
  const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
  return [-1, 0, 1].flatMap((dz) => [-1, 0, 1].flatMap((dx) => (
    (dx === 0 && dz === 0) || x + dx < 0 || x + dx >= MAP_W || z + dz < 0 || z + dz >= MAP_D ? [] : [cell + dz * MAP_W + dx]
  )));
};

/**
 * The cells that are a way only for now: those of the spans that can fall, and of these by their numbers, the halves of a drawbridge. What is
 * told of a deck has to hold without them.
 */
export const passingOf = ({ spans = [] }: Pick<World3, 'spans'>, moving: readonly number[] = []): number[] => (
  spans.flatMap(({ cells, unbreakable }, i) => (unbreakable && !moving.includes(i) ? [] : cells))
);

/** The ways of a map under these buildings as they are, over the ground that it has now. */
function footingUnder({ terrain }: Pick<World3, 'terrain'>, buildings: readonly Building[], walls: readonly number[] = []): Footing {
  const hung = { ...terrain };
  renewRoof(hung, buildings);
  return footingOf(terrain, walls, hung);
}

/** Whether every vehicle gets from any place on these cells of one deck or two where it fits to any other one, without leaving them. */
const isOnePiece = (footing: Footing, cells: readonly number[]): boolean => WIDTHS.every((_, width) => {
  const left = new Set(cells.filter((cell) => footing.fits(cell + LEVEL, width)));
  const [first] = left;
  if (first === undefined) return false;
  const next = [first];
  left.delete(first);
  for (const cell of next) for (const to of besideOf(cell)) if (left.delete(to)) next.push(to);
  return left.size === 0;
});

/**
 * Checks how the decks lie to the ground, before any cover is on that, and finds how one gets off each: see Leads. One that stands never
 * limits who is on the ground, and what stands on it does not either, so that the ways there are the same whatever has fallen. A way from
 * one deck to the ground, or to the next one, is looked for with nothing else up, and so is there as long as those are; and with all that is
 * `passing` gone, to ground from which one gets to a start: so no span that sinks later takes a way off away, and strandedBy() asks for none.
 * What limits who is on the ground is looked for with the cover on `openable` cells gone, or nothing would be told of the ground that it shuts off.
 */
export function layLeads(world: World3, laid: readonly Building[], passing: readonly number[] = passingOf(world), openable: readonly number[] = []): void {
  const decks = laid.flatMap((building, place) => {
    const deck = deckOf(building);
    return deck ? [{ building, place, ...deck, own: new Set(deck.cells), beside: new Set(deck.cells.flatMap(besideOf)) }] : [];
  });
  if (decks.length === 0) return;
  const { ground } = world;
  for (const { top, own, beside } of decks) {
    const over = decks.find((other) => other.own !== own && other.cells.some((cell) => beside.has(cell) && Math.abs(ground[cell] - top) <= 1));
    if (over) refuse('a deck over the way onto another one', over.cells.find((cell) => beside.has(cell) && Math.abs(ground[cell] - top) <= 1));
    // With both of those gone, who is in the corner between them has a rail on two sides, and gets away from neither without coming nearer to the other.
    const meets = (step: number) => decks.some((other) => other.own !== own && Math.abs(other.top - top) <= 1 && other.cells.some((cell) => own.has(cell - step) || own.has(cell + step)));
    if (meets(1) && meets(MAP_W)) refuse('decks that meet at a corner, where they may join in a straight line only', [...own][0]);
  }
  const alone = (places: readonly number[], walls = passing, on = world) => (
    footingUnder(on, laid.map((one, i) => ({ ...one, collapsed: one.on !== undefined || (deckOf(one) !== undefined && !places.includes(i)) })), walls)
  );
  const open = openable.length > 0 ? openedOf(world, openable).world : world;
  const [all, none] = [footingUnder(open, laid), alone([], [], open)];
  const [start, second] = [startsOf(world).player, startsOf(world).computer].map(({ x, z }) => cellAt(x, z));
  for (const width of WIDTHS.keys()) {
    const limited = none.from(start, width).findIndex((isWay, cell) => isWay === 1 && !all.fits(cell, width)); // nobody gets onto the top of a wall
    if (limited >= 0) refuse('a deck, or something on one, in the way of who is on the ground beside it', limited);
  }
  const dry = passing.length > 0 || open !== world ? alone([]) : none;
  const isReached = (cell: number) => dry.from(start, 0)[cell] === 1 || dry.from(second, 0)[cell] === 1; // without its bridges a river may part the two
  for (const { building, place, cells, top, own, beside } of decks) {
    const footing = alone([place]);
    const onto = cells.filter((cell) => footing.fits(cell + LEVEL, 0)).flatMap((cell) => (
      besideOf(cell).filter((to) => !own.has(to) && isReached(to) && Math.abs(ground[to] - top) <= 1)
    ));
    building.leads = {
      ground: isOnePiece(footing, cells) ? [...new Set(onto)] : [],
      to: decks.filter((other) => other.place !== place && Math.abs(other.top - top) <= 1 && other.cells.some((cell) => beside.has(cell)))
        .filter((other) => isOnePiece(alone([place, other.place]), [...cells, ...other.cells])).map((other) => other.place),
    };
  }
}

/** The same map with what stands on these cells shot away, and all else as it is at each renew(). */
export function openedOf(world: World3, openable: readonly number[]): { world: World3; renew: () => void } {
  const { terrain, ground } = world;
  const height = new Uint8Array(LEVEL);
  const renew = () => {
    height.set(terrain.height);
    for (const cell of openable) height[cell] = ground[cell];
  };
  renew();
  return { world: { ...world, terrain: { ...terrain, height } }, renew };
}

/** What stands up in one stage of a drop table, or the part of it that is still there later. */
interface Wall {
  cells: readonly number[];
  /** Where every vehicle keeps all of that stage down: see isCoveredBy(). */
  covered: Uint8Array;
  /** See roomBeside(). */
  room: Uint8Array;
}

interface Ground {
  footing: Footing;
  /** For each corner, edge and middle of a cell, half a block apart, whether the widest vehicle is over none of what stands: see placesOff(). */
  free: Uint8Array;
}

/** What stands at one time, of all drop tables. */
interface Walled { walls: readonly Wall[]; ground: Ground }

/**
 * Tells what the fall of the decks and the stages of the drop tables of a map can do to the ways of all vehicles, in whatever order they
 * come and whether what a stage lets stand has risen or been kept down, as the ground is now: null when they leave them all of those. They
 * must not cut the starts off from each other for the widest vehicle, nor shut in who is anywhere: wherever a vehicle of any width can have
 * driven to from a start, there still is a way to the starts. It costs a few searches over the map, however many decks and tables there are,
 * as each question is put to the worst case:
 *
 * - The decks: one that stands limits nobody on the ground (layLeads()), so the ways there are the fewest with all of them down, and
 *   the places that one can have come to are the most with all of them up and nothing on them. From all of those, and from all
 *   under a deck where one that falls with it can come to stand, there has to be a way over the ground alone. On a deck nobody is
 *   shut in: it has a way off, or it falls (strandedBy()). All of that is asked once more with what is `passing` gone, and then of the ways
 *   to either start: a bridge that falls may part those two, but no deck may count on it. Nor may a part of a deck that something on that
 *   shuts off from the rest: see partsOf().
 * - The tables: with all up that any stage lets stand there are the fewest ways. Who is where a stage keeps down what it brings, wherever
 *   on that cell, is asked with that stage left out. Beside a wall one is off the middle of the cell: see shutIn(). When the walls of one
 *   table are too many together, though they never stand at the same time, that one is looked at stage by stage, with all others up; and
 *   when that is not enough either, a map of few tables by every way in which those can stand: see everyStand().
 *
 * All that a stage lets stand is whole here or not there at all, and no way leads over it: a shot at it only opens more ways. `plain`: that of
 * the ground before any of it.
 *
 * What stands on `openable` cells may bar the way between the starts until it is shot away. All of the above is asked with it gone, and then
 * once more as it stands, with this difference for the decks alone: the starts need no way to each other, a deck needs one onto it from either
 * of them, and who is anywhere has to get to one of them or to the one place under the decks that it may shut off, of which the way on has been
 * found with it gone. The drop tables make no such difference: with one, no such cover may part the starts.
 */
export function waysThrough(
  world: World3, laid: readonly Building[], plain = footingOf(world.terrain), passing: readonly number[] = passingOf(world), openable: readonly number[] = [],
): () => string | null {
  const opened = openable.length > 0 ? openedOf(world, openable) : null;
  const harmOpened = opened && waysThrough(opened.world, laid, undefined, passing);
  const [first, second] = [startsOf(world).player, startsOf(world).computer].map(({ x, z }) => cellAt(x, z));
  const decks = laid.flatMap((building) => deckOf(building)?.cells ? [{ building, cells: deckOf(building)!.cells }] : []);
  const tables = tablesOf(laid);
  const cleared = laid.map((one) => ({ ...one, collapsed: one.on !== undefined }));
  const up = laid.some(({ on }) => on !== undefined) ? footingUnder(world, cleared) : plain;
  const fallen = laid.map((one) => ({ ...one, collapsed: one.on !== undefined || deckOf(one) !== undefined }));
  const bare = decks.length > 0 ? footingUnder(world, fallen) : plain;
  const footings = [plain, up, bare];
  // The last two with what is passing gone.
  const dry = decks.length > 0 && passing.length > 0 ? [cleared, fallen].map((of) => footingUnder(world, of, passing)) : null;
  if (dry) footings.push(...dry);
  const cutOff = dry && laid.some(({ on }) => on !== undefined) ? partsOf(world, laid, [...passing, ...tables.flatMap(({ stages }) => stages.flatMap(({ wall }) => wall?.cells ?? []))], [first, second]) : null;
  /** The cells beside each deck: over these alone one gets from it to the ground. */
  const edges = decks.flatMap(({ building, cells }) => {
    const own = new Set(cells);
    return [...new Set(cells.flatMap(besideOf))].filter((cell) => !own.has(cell)).map((cell) => ({ cell, top: deckOf(building)!.top }));
  });
  // The widest that fits on each cell of a deck: cover may not come so near.
  const above = decks.flatMap(({ cells }) => cells.map((cell) => ({ place: cell + LEVEL, width: WIDTHS.findIndex((_, width) => up.fits(cell + LEVEL, width)) }))).filter(({ width }) => width >= 0);
  const stranded = strandedBy(laid, () => false);

  const walled = (walls: readonly Wall[]): Walled => {
    const cells = walls.flatMap((wall) => wall.cells);
    const footing = footingUnder(world, fallen, cells);
    footings.push(footing);
    return { walls, ground: { footing, free: placesOff(cells) } };
  };
  const whole = tables.flatMap(({ stages }) => stages.flatMap(({ wall }) => wall ?? []));
  // The walls of a single table that never all stand at once are more than there can be: that one is for everyStand() from the first.
  const isTold = tables.length > 1 || tables.some(({ isPlain }) => isPlain);
  const most = isTold || (tables.length > 0 && decks.length > 0) ? walled(whole) : null;
  const mostDry = most && dry ? walled([...whole, { cells: passing, covered: new Uint8Array(LEVEL), room: roomBeside(passing) }]) : most;
  // What hangs so low that one gets under it only once it has fallen is for everyStand(): here it would hide where one can have come to.
  const open = isTold && footingUnder(world, fallen.map((one) => (one.drop ? { ...one, stage: one.drop.length } : one)));
  // Places that nobody comes to even then, as on top of a wall, do not count.
  const hangsLow = open && WIDTHS.some((_, width) => open.from(first, width).subarray(0, LEVEL).some((isWay, cell) => isWay === 1 && !bare.fits(cell, width)));
  // Of each table whose walls do not all stand at once: those that do after each stage, with all of the others.
  let turns: Walled[][] | undefined;
  const byStage = () => turns ??= tables.filter(({ isPlain }) => !isPlain).map((table) => {
    const others = tables.filter((other) => other !== table).flatMap(({ stages }) => stages.flatMap(({ wall }) => wall ?? []));
    return table.stands.map((walls) => walled([...walls, ...others]));
  });
  let every: ReturnType<typeof everyStand> | undefined;

  const harmOfDecks = (): string | null => {
    if (!opened && !bare.from(first, 0)[second]) return 'cut the starts off from each other';
    if (decks.length === 0) return null;
    const starts = opened ? [first, second] : [first];
    if (decks.some(({ cells }) => cells.every((cell) => starts.every((start) => !plain.from(start, 0)[cell + LEVEL]))) || above.some(({ place, width }) => !up.fits(place, width))) return 'leave no way onto it';
    if (stranded.length > 0) return `leave no way off it, at cell ${deckOf(laid[stranded[0]])!.cells[0]}`;
    const harm = harmUnder(up, bare, [...starts, ...shutOffFrom(bare)]);
    if (harm !== null || !dry) return harm;
    return isWayOffBarred(dry[1]) ? 'leave no way off a deck' : harmUnder(dry[0], dry[1], [first, second, ...shutOffFrom(dry[1])]);
  };
  /** A cell under a deck to which no way leads from a start while the openable cover stands, if there is any: all others like it have to be one place with it. */
  const shutOffFrom = (down: Footing): number[] => (
    opened ? decks.flatMap(({ cells }) => cells).filter((cell) => down.fits(cell, 0) && ![first, second].some((start) => down.from(start, 0)[cell])).slice(0, 1) : []
  );
  /** By the ways there with nothing on the decks, and with all of them down, from any of these starts. */
  const harmUnder = (clear: Footing, down: Footing, starts: readonly number[]): string | null => {
    const waysOf = (footing: Footing, width: number) => {
      const ways = footing.from(starts[0], width);
      const others = starts.slice(1).filter((start) => !ways[start]).map((start) => footing.from(start, width));
      return (place: number) => ways[place] === 1 || others.some((other) => other[place] === 1);
    };
    for (let width = 0; width < WIDTHS.length; width++) {
      const isReached = waysOf(down, width);
      for (const { cells } of decks) {
        const landing = cells.filter((cell) => down.fits(cell, width));
        if (landing.length === 0) return `leave no room under a deck, at cell ${cells[0]}`;
        const shut = landing.find((cell) => !isReached(cell));
        if (shut !== undefined) return `shut in who falls onto cell ${shut}`;
      }
      // More than that is reached with the decks up only over an edge of one: while all of those are, nothing else has to be looked for.
      if (edges.every(({ cell, top }) => Math.abs(world.terrain.height[cell] - top) > 1 || !down.fits(cell, width) || isReached(cell))) continue;
      const isBeen = waysOf(clear, width);
      for (let cell = 0; cell < LEVEL; cell++) if (isBeen(cell) && !isReached(cell)) return `shut in who is on cell ${cell}`;
    }
    return null;
  };
  /** What stands then is no more than what else there is of it: who gets out from there does so whatever else has come about. */
  const harmOf = ({ walls, ground }: Walled): string | null => {
    const { footing } = ground;
    if (!footing.from(first, 0)[second]) return 'cut the starts off from each other';
    for (let width = 0; width < WIDTHS.length; width++) {
      const [been, reached] = [bare.from(first, width), footing.from(first, width)];
      const left: number[] = [];
      for (let cell = 0; cell < LEVEL; cell++) if (been[cell] && !reached[cell]) left.push(cell);
      const shut = shutIn(left, reached, ground, width);
      for (const cell of shut) {
        const others = walls.filter(({ covered }) => !covered[cell]);
        const isIn = (other: number) => bare.fits(other, width) && others.every(({ room }) => room[other] <= width);
        if (others.length === walls.length || !getsOut(cell, isIn, (other) => been[other] === 1 && !shut.has(other))) return `shut in who is on cell ${cell}`;
      }
    }
    return null;
  };
  /** Who falls with a deck has to find room under it, and who drives off one a way on, past all that has come to stand. */
  const isWayOffBarred = (footing: Footing): boolean => decks.some(({ building: { leads }, cells }) => (
    (leads !== undefined && leads.ground.length > 0 && !leads.ground.some((cell) => footing.from(first, 0)[cell] || footing.from(second, 0)[cell])) || !cells.some((cell) => footing.fits(cell, 0))
  ));
  return () => {
    opened?.renew();
    const harm = harmOpened?.() ?? null;
    if (harm !== null) return harm;
    for (const footing of footings) footing.renew();
    const fall = harmOfDecks();
    if (fall !== null) return fall;
    const part = cutOff?.(bare, mostDry?.ground.footing ?? dry![1]);
    if (part !== undefined) return `leave no way off a part of a deck, at cell ${part}`;
    if (tables.length === 0) return null;
    if (mostDry && isWayOffBarred(mostDry.ground.footing)) return 'leave no way off a deck';
    if (most && isTold && !hangsLow) {
      const why = harmOf(most);
      if (why === null || byStage().some((stands) => stands.every((one) => harmOf(one) === null))) return null;
      if (tables.length > TABLES_MAX) return why;
    }
    every ??= everyStand(world, fallen, tables, bare, first, second);
    return every();
  };
}

/**
 * Looks for a part of a deck, shut off by what stands on that, from which one gets to the ground only as long as what is `gone` later is a
 * way: the fall of a span would leave who is there no way off, though the deck has one. Tells a cell of it, or nothing. Asked of each deck
 * from which such a way leads, with no more decks up than hold it, as more of them only lead to more ways, and with all there that stands on
 * those: shot off, it bars fewer of them. It opens a way over the bridge to nobody either, as nothing stands so near to the end of a deck that
 * it keeps a hull off the ground beside that (layLeads()), and one a little farther off is found by the narrower ones, which it holds at the
 * very edge. `down` and `dry`: the ground without any deck, as it is and with all that gone.
 */
function partsOf(world: World3, laid: readonly Building[], gone: readonly number[], starts: readonly number[]): (down: Footing, dry: Footing) => number | undefined {
  const { ground } = world;
  /** How many cells off something may be in the way of the widest hull, and one more to where that comes from. */
  const reach = Math.ceil(WIDEST_RADIUS) + 1;
  const isGone = new Uint8Array(LEVEL);
  for (const cell of gone) isGone[cell] = 1;
  const cellsOn = (place: number) => deckOf(laid[place])!.cells;
  /** The fewest decks that hold this one, itself among them: those over which a way leads from it to the ground. */
  const heldBy = (place: number, before: readonly number[] = []): number[][] => {
    const { ground: lands = [], to = [] } = laid[place].leads ?? {};
    const all = [...before, place];
    return lands.length > 0 ? [all] : to.filter((next) => !all.includes(next)).flatMap((next) => heldBy(next, all));
  };
  const ends = laid.flatMap((building, place) => {
    const deck = deckOf(building);
    if (!deck) return [];
    const own = new Set(deck.cells);
    const exits = [...new Set(deck.cells.flatMap(besideOf))].filter((cell) => !own.has(cell) && Math.abs(ground[cell] - deck.top) <= 1);
    const held = heldBy(place).filter((decks) => laid.some(({ on }) => on !== undefined && decks.includes(on)));
    return exits.length > 0 && held.length > 0 ? [{ exits, held }] : [];
  });
  const reaches = (footing: Footing, width: number) => {
    const ways = starts.map((start) => footing.from(start, width));
    return (place: number) => ways.some((way) => way[place] === 1);
  };
  /** Whether a hull over some of what is gone comes no nearer to any of that on its way to the next cell. */
  const getsClear = (from: number, to: number, radius: number) => {
    const away = (cell: number, other: number) => distanceToCell(middleOf(cell).x, middleOf(cell).z, other % MAP_W, Math.floor(other / MAP_W));
    const [x, z] = [to % MAP_W, Math.floor(to / MAP_W)];
    for (let cz = Math.max(0, z - reach); cz <= Math.min(MAP_D - 1, z + reach); cz++) {
      for (let cx = Math.max(0, x - reach); cx <= Math.min(MAP_W - 1, x + reach); cx++) {
        const cell = cz * MAP_W + cx;
        if (isGone[cell] && away(to, cell) < Math.min(radius, away(from, cell))) return false;
      }
    }
    return true;
  };
  const shutOff = (now: Footing, later: Footing, decks: readonly number[]): number | undefined => {
    const tops = new Map(decks.flatMap((place) => cellsOn(place).map((cell) => [cell, deckOf(laid[place])!.top] as const)));
    for (const [width, radius] of WIDTHS.entries()) {
      const [isBeen, isOut] = [reaches(now, width), reaches(later, width)];
      const left = new Set([...tops.keys()].filter((cell) => isBeen(cell + LEVEL) && !isOut(cell + LEVEL)));
      for (let before = -1; before !== left.size;) {
        before = left.size;
        for (const cell of left) {
          const next = besideOf(cell).filter((to) => tops.has(to) && Math.abs(tops.get(to)! - tops.get(cell)!) <= 1 && !left.has(to) && isBeen(to + LEVEL));
          if (next.some((to) => getsClear(cell, to, radius))) left.delete(cell);
        }
      }
      if (left.size > 0) return [...left][0];
    }
    return undefined;
  };
  const looks = new Map<string, readonly [now: Footing, later: Footing]>();
  return (down, dry) => {
    for (const look of looks.values()) for (const footing of look) footing.renew();
    for (const { exits, held } of ends) {
      if (!exits.some((cell) => WIDTHS.some((_, width) => reaches(down, width)(cell) && !reaches(dry, width)(cell)))) continue;
      for (const decks of held) {
        let look = looks.get(decks.join());
        if (!look) {
          const standing = laid.map((one, place) => ({ ...one, collapsed: (one.on !== undefined || deckOf(one) !== undefined) && !decks.includes(one.on ?? place) }));
          looks.set(decks.join(), look = [footingUnder(world, standing), footingUnder(world, standing, gone)]);
        }
        const cell = shutOff(...look, decks);
        if (cell !== undefined) return cell;
      }
    }
    return undefined;
  };
}

/** A drop table as far as it can be in the way. */
interface Table {
  carrier: Building;
  stages: readonly { rising: readonly Building[]; wall: Wall | null }[];
  /** What of its walls can stand at one time: with nothing kept down, after each stage. */
  stands: readonly (readonly Wall[])[];
  /** Whether there is a time at which all of them do. */
  isPlain: boolean;
}

function tablesOf(laid: readonly Building[]): Table[] {
  return laid.filter(({ drop }) => drop).map((carrier) => {
    const dormants = laid.filter(({ rises }) => rises && (rises.by === null ? carrier.rises === rises : laid[rises.by] === carrier));
    const stages = stagesOf(carrier).map((_, i) => {
      const rising = dormants.filter(({ rises }) => rises!.from === i + 1);
      const cells = rising.flatMap((one) => one.cells);
      return { rising, wall: cells.length > 0 ? { cells, covered: isCoveredBy(cells), room: roomBeside(cells) } : null };
    });
    const stands = stages.map((_, last) => stages.slice(0, last + 1).flatMap(({ rising, wall }): Wall[] => {
      if (!wall) return [];
      const cells = rising.filter(({ rises }) => rises!.to > last + 1).flatMap((one) => one.cells);
      return cells.length === 0 ? [] : cells.length === wall.cells.length ? [wall] : [{ ...wall, cells, room: roomBeside(cells) }];
    }));
    const size = (walls: readonly Wall[]) => walls.reduce((sum, { cells }) => sum + cells.length, 0);
    return { carrier, stages, stands, isPlain: stands.some((walls) => size(walls) === size(stages.flatMap(({ wall }) => wall ?? []))) };
  });
}

/** Whether one gets from this cell, whatever is there, to one that is `out`, over those that are a way. */
function getsOut(from: number, isWay: (cell: number) => boolean, isOut: (cell: number) => boolean): boolean {
  const seen = new Set([from]);
  for (const cell of seen) {
    for (const to of besideOf(cell)) {
      if (seen.has(to) || !isWay(to)) continue;
      if (isOut(to)) return true;
      seen.add(to);
    }
  }
  return false;
}

/** How one drop table stands: after so many stages, and those of them, by their numbers, whose dormant buildings have risen and not yet gone. */
interface Come { stage: number; risen: readonly number[] }

/** One way in which the drop tables of a map can stand. */
interface Standing {
  come: readonly Come[];
  /** What stands and hangs then: the same one for all that look alike. */
  ground: Ground;
  /** The places of those with one stage less of one table: it comes of any of these, and they are before it. `rises`: what stands up on the way. */
  before: { place: number; rises: Uint8Array | null }[];
}

/**
 * The same for the drop tables alone, by every way in which they can stand, each after those of which it comes: just what they do, at the
 * cost of a search for each. Then who was somewhere before a wall rose is asked for that wall alone.
 */
function everyStand(world: World3, laid: readonly Building[], tables: readonly Table[], bare: Footing, first: number, second: number): () => string | null {
  const grounds = new Map<string, Ground>();
  const ways: Standing[] = [];
  const known = new Map<string, Standing>();
  const add = (come: readonly Come[], place: number, rises: Uint8Array | null) => {
    const key = come.map(({ stage, risen }) => [stage, ...risen].join()).join(' ');
    let one = known.get(key);
    if (!one) {
      if (ways.length === STANDS_MAX) refuse(`more than ${STANDS_MAX} ways in which its drop tables can stand`);
      const walls = come.flatMap(({ stage, risen }, table) => (
        risen.flatMap((of) => tables[table].stages[of - 1].rising.filter(({ rises }) => rises!.to > stage).flatMap(({ cells }) => cells))
      ));
      const look = `${[...walls].sort((a, b) => a - b).join()} ${come.map(({ stage }, table) => hangingOf(tables[table].carrier, stage).length).join()}`;
      if (!grounds.has(look)) {
        const buildings = laid.map((building) => {
          const table = tables.findIndex(({ carrier }) => carrier.drop === building.drop);
          return building.drop ? { ...building, stage: come[table].stage } : building;
        });
        grounds.set(look, { footing: place < 0 ? bare : footingUnder(world, buildings, walls), free: placesOff(walls) });
      }
      one = { come, ground: grounds.get(look)!, before: [] };
      known.set(key, one);
      ways.push(one);
    }
    if (place >= 0) one.before.push({ place, rises });
  };
  add(tables.map(() => ({ stage: 0, risen: [] })), -1, null);
  for (let place = 0; place < ways.length; place++) { // each after all those with fewer stages
    const { come } = ways[place];
    come.forEach(({ stage, risen }, table) => {
      const { stages } = tables[table];
      if (stage === stages.length) return;
      const then = (what: readonly number[]) => come.map((other, i) => (
        i === table ? { stage: stage + 1, risen: what.filter((of) => stages[of - 1].rising.some(({ rises }) => rises!.to > stage + 1)) } : other
      ));
      add(then(risen), place, null);
      const { wall } = stages[stage];
      if (wall) add(then([...risen, stage + 1]), place, wall.covered);
    });
  }

  const been = ways.map(() => WIDTHS.map(() => new Uint8Array(LEVEL))); // where each can have driven to by then
  return () => {
    for (const { footing } of grounds.values()) footing.renew();
    for (const [place, { ground, before }] of ways.entries()) {
      const { footing } = ground;
      if (!footing.from(first, 0)[second]) return 'cut the starts off from each other';
      for (let width = 0; width < WIDTHS.length; width++) {
        const reached = footing.from(first, width);
        const all = been[place][width];
        all.set(reached.subarray(0, LEVEL));
        for (const { place: earlier, rises } of before) {
          const was = been[earlier][width];
          const left: number[] = [];
          for (let cell = 0; cell < LEVEL; cell++) if (was[cell] && !reached[cell] && !rises?.[cell]) left.push(cell);
          // A place that only a hull which keeps something down has is one from off the middle of the cell, whatever came after that.
          if (rises) for (const cell of shutIn(left, reached, ground, width)) return `shut in who is on cell ${cell}`;
          for (const cell of left) all[cell] = 1;
        }
      }
    }
    return null;
  };
}

const HALVES = 2 * MAP_W + 1;
/** The places on the half blocks, by rows of `HALVES`, at which a hull as wide as the widest there is is over none of these cells. */
function placesOff(cells: readonly number[]): Uint8Array {
  const free = new Uint8Array(HALVES * (2 * MAP_D + 1)).fill(1);
  const reach = 2 * Math.ceil(WIDEST_RADIUS);
  for (const cell of cells) {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    for (let hz = Math.max(0, 2 * z - reach); hz <= Math.min(2 * MAP_D, 2 * z + 2 + reach); hz++) {
      for (let hx = Math.max(0, 2 * x - reach); hx <= Math.min(2 * MAP_W, 2 * x + 2 + reach); hx++) {
        if (distanceToCell(hx / 2, hz / 2, x, z) < WIDEST_RADIUS) free[hz * HALVES + hx] = 0;
      }
    }
  }
  return free;
}

/**
 * Those of the cells `left` from which a vehicle of this width cannot drive to those that are `reached`: from the middle of one to
 * that of the next, or over a place between them that is free. By that it still gets along a wall that has come to stand beside its cell,
 * and through a gap of four blocks, in the middle of which it is on the edge between two cells.
 */
function shutIn(left: readonly number[], reached: Uint8Array, { footing, free }: Ground, width: number): ReadonlySet<number> {
  const shut = new Set(left);
  const next: number[] = [];
  const steps = (cell: number, to: (other: number) => boolean): boolean => {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    const middle = (2 * z + 1) * HALVES + 2 * x + 1;
    for (let dz = z > 0 ? -1 : 0; dz <= (z < MAP_D - 1 ? 1 : 0); dz++) {
      for (let dx = x > 0 ? -1 : 0; dx <= (x < MAP_W - 1 ? 1 : 0); dx++) {
        if (dx === 0 && dz === 0) continue;
        const other = cell + dz * MAP_W + dx;
        const between = middle + dz * HALVES + dx;
        const isStraight = dx === 0 || dz === 0;
        const beside = dx === 0 ? 1 : HALVES;
        const isWay = free[between] === 1 || (isStraight && (free[between - beside] === 1 || free[between + beside] === 1
          || (footing.fits(cell, width) && footing.fits(other, width))));
        if (isWay && to(other)) return true;
      }
    }
    return false;
  };
  for (const cell of left) if (steps(cell, (other) => reached[other] === 1)) next.push(cell);
  for (const cell of next) shut.delete(cell);
  for (const cell of next) steps(cell, (other) => (shut.delete(other) && next.push(other), false));
  return shut;
}
