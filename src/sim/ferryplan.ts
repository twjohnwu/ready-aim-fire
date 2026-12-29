// The ferry of a map as it is laid out: what the map declares of it with Builder.ferry(), checked and made into what the match goes
// by (ferry.ts), and where it is in each turn.
import { Block, MAP_W } from '../contract';
import type { Ferry } from '../contract';
import { WIDEST_RADIUS } from './footing';
import { reachesTrack } from './maps/builder';
import type { Builder, FerryPlan } from './maps/builder';
import { cellAt, inMap, middleOf, pathExists, startsOf } from './terrain';
import type { Spot, World3 } from './terrain';

/** Its last place, at the second pier; the first one is 0, and those between are where it is in the turns of a crossing. */
export const FAR_PIER = 3;

/** Where it is in each turn from the first one on, over and over: ROUND_TURNS (barrage.ts) at a pier, as many on the water, and the same back. */
const COURSE: readonly number[] = [0, 0, 1, 2, 3, 3, 2, 1];
export const COURSE_TURNS = COURSE.length;

/** The place that it has in this turn, one of Ferry.places. */
export const placeAt = (turn: number): number => COURSE[(turn - 1) % COURSE.length];

/** Whether it waits at a pier in this turn. */
export const isDocked = (turn: number): boolean => placeAt(turn) === 0 || placeAt(turn) === FAR_PIER;

/** Whether it has come to another place as this turn began. */
export const hasSailed = (turn: number): boolean => turn > 1 && placeAt(turn) !== placeAt(turn - 1);

/** The cells of its deck in this turn. */
export const deckAt = ({ places }: Ferry, turn: number): readonly number[] => places[placeAt(turn)];

/** The middle of the deck in this turn, where who is aboard stands. */
export function spotAt(ferry: Ferry, turn: number): Spot {
  const deck = deckAt(ferry, turn);
  const [first, last] = [middleOf(deck[0]), middleOf(deck[deck.length - 1])];
  return { x: (first.x + last.x) / 2, z: (first.z + last.z) / 2 };
}

/** The cells of the pier that is beside one end of its lane; `place`: 0 or FAR_PIER. */
export function pierAt({ along, lane, places }: Ferry, place: number): number[] {
  const step = along === 'x' ? 1 : MAP_W;
  return places[place].flatMap((cell) => [cell - step, cell + step]).filter((cell) => !lane.includes(cell));
}

/** What every cell that it ever covers is in this turn. No rule changes these cells in any other way, so a copy of a match is checked by this too. */
export function ferryColumns(ferry: Ferry, turn: number): { cell: number; height: number; kind: Block }[] {
  const deck = new Set(deckAt(ferry, turn));
  return ferry.lane.map((cell, i) => (
    deck.has(cell) ? { cell, height: ferry.height, kind: ferry.kind } : { cell, height: ferry.under[i], kind: Block.Water }
  ));
}

const refuse = (why: string): never => { throw new Error(`the map has a ferry ${why}`); };

/**
 * What the map has declared of it, checked, once its water is known. From here on until lowerFerry() its whole lane is ground as high as the
 * deck: so every check of the ways of a map has the ferry as one, and what is scattered keeps clear of it.
 */
export function layFerry(
  { terrain, ground, spans = [] }: World3, { area: [x0, x1, z0, z1], along, by, kind, height }: FerryPlan, isNearStart: (cell: number) => boolean,
  { bridge, slabs, dormants, drops, tracks, fuel = [], scenery }: Pick<Builder, 'bridge' | 'slabs' | 'dormants' | 'drops' | 'tracks' | 'fuel' | 'scenery'>,
): Ferry {
  const step = by / FAR_PIER;
  if (!Number.isInteger(step) || step === 0) refuse(`that cannot go ${by} cells in ${FAR_PIER} steps`);
  const [dx, dz] = along === 'x' ? [step, 0] : [0, step];
  const deckOf = (place: number): number[] => {
    const cells: number[] = [];
    for (let z = z0 + place * dz; z <= z1 + place * dz; z++) {
      for (let x = x0 + place * dx; x <= x1 + place * dx; x++) {
        if (!inMap(x, z) || terrain.kind[z * MAP_W + x] !== Block.Water || terrain.height[z * MAP_W + x] >= height) refuse(`with no water for it at ${x}, ${z}`);
        cells.push(z * MAP_W + x);
      }
    }
    return cells;
  };
  const places = Array.from({ length: FAR_PIER + 1 }, (_, place) => deckOf(place));
  const lane = [...new Set(places.flat())].sort((a, b) => a - b);
  if (lane.some(isNearStart)) refuse('near a start');
  if (Math.min(x1 - x0, z1 - z0) + 1 < 2 * WIDEST_RADIUS) refuse('that is too small for the widest vehicle');
  // Who comes ashore, or down with a deck, is set down on the nearest ground: that may not be a deck that somebody else is on.
  if (bridge || spans.some(({ unbreakable }) => !unbreakable) || slabs.some(({ deck }) => deck)) refuse('and a bridge or a raised road that can fall or open');
  const laid = [
    ...slabs.flatMap(({ cells }) => cells), ...dormants.flatMap(({ cells }) => cells), ...drops.flatMap((stages) => stages.flatMap(({ tanks = [] }) => tanks)),
    ...fuel, ...scenery.map(({ cell }) => cell),
  ];
  if (laid.some((cell) => lane.includes(cell)) || lane.some((cell) => tracks.some((track) => reachesTrack(track, cell % MAP_W, Math.floor(cell / MAP_W))))) {
    refuse('with something over its lane or on it');
  }
  // At both ends of the lane there is a pier as wide as the deck and as high, and water on all other sides.
  const own = new Set(lane);
  const [low, high] = by > 0 ? [places[0], places[FAR_PIER]] : [places[FAR_PIER], places[0]];
  const [least, most] = [middleOf(low[0])[along], middleOf(high[high.length - 1])[along]];
  for (const cell of lane) {
    const { x, z } = middleOf(cell);
    for (const [nx, nz] of [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]) {
      const next = Math.floor(nz) * MAP_W + Math.floor(nx);
      if (own.has(next)) continue;
      const at = along === 'x' ? nx : nz;
      const isEnd = at < least || at > most;
      const isWater = !inMap(nx, nz) || terrain.kind[next] === Block.Water;
      if (isWater === isEnd || (isEnd && (terrain.height[next] !== height || ground[next] !== height))) refuse(`with ${isEnd ? 'no pier at an end' : 'land beside its lane'}, at ${Math.floor(nx)}, ${Math.floor(nz)}`);
    }
  }
  const under = lane.map((cell) => terrain.height[cell]);
  for (const cell of lane) [terrain.height[cell], terrain.kind[cell], ground[cell]] = [height, kind, height];
  return { along, height, kind, lane, under, places };
}

/**
 * The last check: from one start there has to be a way for the widest vehicle onto the ferry at its first pier, and from the other start at
 * the second one. The water is water again after that, but for where the ferry waits in the first turn.
 */
export function lowerFerry(world: World3, ferry: Ferry): void {
  const { terrain } = world;
  const lay = (turn: number) => {
    for (const { cell, height, kind } of ferryColumns(ferry, turn)) [terrain.height[cell], terrain.kind[cell]] = [height, kind];
  };
  const starts = Object.values(startsOf(world));
  /** For each start whether it has a way onto the deck as that is in this turn. */
  const waysAt = (turn: number): boolean[] => {
    lay(turn);
    const { x, z } = spotAt(ferry, turn);
    return starts.map((start) => pathExists(terrain, cellAt(start.x, start.z), cellAt(x, z), WIDEST_RADIUS));
  };
  const [far, near] = [waysAt(COURSE.indexOf(FAR_PIER) + 1), waysAt(1)];
  if (!(near[0] && far[1]) && !(near[1] && far[0])) refuse('with no way from each bank onto it');
}
