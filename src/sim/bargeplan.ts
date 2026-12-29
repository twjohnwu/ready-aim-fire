// The barges of a map as they are laid out: what the map declares of them with Builder.barges(), checked and made into what the
// match goes by (barges.ts), and when they are there. That follows from the seed and the turn alone, by a generator of its own, so
// a match keeps no more of them than what each stack has lost.
import { Block, MAP_W } from '../contract';
import type { Barges, Ferry } from '../contract';
import { GUARDED_ROUNDS, ROUND_TURNS } from './barrage';
import type { Running, Scheduled } from './barrage';
import { SPAN_POINTS_MAX } from './maps/builder';
import type { BargePlan, Builder } from './maps/builder';
import { mulberry32 } from './rng';
import { inMap } from './terrain';
import type { World3 } from './terrain';

/** They are there for one round. */
export const STAY_TURNS = ROUND_TURNS;

/** The barges of a map with their schedule. */
export interface ScheduledBarges extends Scheduled { layout: Omit<Barges, 'hidden' | 'seed' | 'rounds'> }

/** Those of one match. */
export const bargesOf = ({ layout, hidden, rounds }: Running<ScheduledBarges>, seed: number): Barges => ({ ...layout, hidden, seed, rounds });

/** A draw of its own for each number, which uses up no roll of the match. */
const drawn = (seed: number, n: number): boolean => mulberry32(Math.imul(seed, 0x9e3779b1) ^ Math.imul(n + 1, 0xc2b2ae35))() < 0.5;

/** The turn as which begins their first visit: after the rounds in which the starts are guarded from salvos. */
export const firstVisit = ({ seed, rounds: [least, most] }: Pick<Barges, 'seed' | 'rounds'>): number => (
  1 + ROUND_TURNS * Math.max(GUARDED_ROUNDS, drawn(seed, -1) ? least : most)
);

/**
 * The turn as which began the visit that lasts in this turn; null when they are not there. From one visit to the next it is the
 * least of the `rounds` or the most, and of every two one each, in an order that is drawn: so this takes no longer for a late turn.
 */
export function visitAt(barges: Pick<Barges, 'seed' | 'rounds'>, turn: number): number | null {
  const { seed, rounds: [least, most] } = barges;
  const pair = ROUND_TURNS * (least + most);
  const n = Math.floor((turn - firstVisit(barges)) / pair);
  if (n < 0) return null;
  const first = firstVisit(barges) + n * pair;
  const second = first + ROUND_TURNS * (drawn(seed, n) ? least : most);
  return [first, second].find((comes) => comes <= turn && turn < comes + STAY_TURNS) ?? null;
}

/** What each of their cells is, with these stacks lost, or null for a turn in which they are not there: then all of it is water. */
export function bargeColumns({ cells, under, deck, top, points, stacks }: Barges, lost: readonly number[] | null): { cell: number; height: number; kind: Block }[] {
  const stacked = new Set(lost ? stacks.filter((_, i) => lost[i] < points).flat() : []);
  return cells.map((cell, i) => (
    lost ? { cell, height: stacked.has(cell) ? top : deck, kind: Block.Metal } : { cell, height: under[i], kind: Block.Water }
  ));
}

const refuse = (why: string): never => { throw new Error(`the map has barges ${why}`); };

/** What the map has declared of them, checked, once its water and its ferry are known. */
export function layBarges(
  { terrain, spans = [] }: World3, { hulls, stacks, deck, top, points, rounds, modes }: BargePlan, ferry: Ferry | undefined,
  { barrages, tracks, bridge, slabs }: Pick<Builder, 'barrages' | 'tracks' | 'bridge' | 'slabs'>,
): ScheduledBarges {
  // Who is set down somewhere on land knows of no barges, nor do guns of the map's own; those of sudden death do.
  if (barrages.length > 0 || tracks.length > 0 || bridge || spans.length > 0 || slabs.some((slab) => slab.deck)) refuse('and guns, tracks, a bridge or a raised road');
  const [least, most] = rounds;
  if (!Number.isInteger(least) || !Number.isInteger(most) || least > most || ROUND_TURNS * least <= STAY_TURNS) refuse('that come again before they are gone');
  if (!Number.isInteger(points) || points < 1 || points > SPAN_POINTS_MAX) refuse(`with stacks of ${points} points`);
  const own = new Set(hulls.flat());
  if (own.size === 0 || own.size < hulls.flat().length || new Set(stacks.flat()).size < stacks.flat().length) refuse('that are over each other, or none');
  if (stacks.some((stack) => stack.length === 0 || !hulls.some((hull) => stack.every((cell) => hull.includes(cell))))) refuse('with a stack that is not all on one of them');
  const cells = [...own].sort((a, b) => a - b);
  for (const cell of cells) {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    // With water all around them no hull can touch one, on a bank, on a pier or aboard the ferry.
    for (const dz of [-1, 0, 1]) for (const dx of [-1, 0, 1]) {
      const beside = cell + dz * MAP_W + dx;
      if (!inMap(x + dx, z + dz)) continue;
      if (ferry?.lane.includes(beside)) refuse(`in the lane of the ferry or beside it, at ${x}, ${z}`);
      if (terrain.kind[beside] !== Block.Water) refuse(`that touch land, at ${x}, ${z}`);
    }
    if (terrain.height[cell] >= deck) refuse('lower than the water');
  }
  if (top <= deck) refuse('with stacks lower than their decks');
  return { id: 'barges', rounds, modes, layout: { hulls, stacks, cells, under: cells.map((cell) => terrain.height[cell]), deck, top, points } };
}
