// The drawbridge of a map as it is laid out: what the map declares of it with Builder.drawbridge(), checked and made into
// what the match goes by (drawbridge.ts).
import { Block, MAP_D, MAP_W } from '../contract';
import type { BridgeHalf, Drawbridge, Span } from '../contract';
import type { Scheduled } from './barrage';
import { SPAN_POINTS_MAX } from './maps/builder';
import type { BridgePlan } from './maps/builder';
import type { World3 } from './terrain';

/** The drawbridge of a map with its schedule. */
export interface ScheduledBridge extends Scheduled { bridge: Drawbridge }

export const OPEN_ROUNDS = 2;
/**
 * From the turn as which begins it opens to the one as which begins it is closed again, ROUND_TURNS (barrage.ts) for each
 * round. In each of them the boat is on another place.
 */
export const OPEN_TURNS = 4;
/** A boat is so much higher than the deck: as low cover is. */
const BOAT_RISE = 1;

const refuse = (why: string): never => { throw new Error(`the map has a drawbridge ${why}`); };

/** What the map has declared of it, once it has laid all else out. */
export function layBridge({ terrain, ground }: World3, spans: readonly Span[], plan: BridgePlan, isNearStart: (cell: number) => boolean): ScheduledBridge {
  const { along, area: [x0, x1, z0, z1], rounds, modes, boat } = plan;
  const cellOf = (a: number, c: number) => (along === 'x' ? c * MAP_W + a : a * MAP_W + c); // along the road, across it
  const [[a0, a1], [c0, c1]] = along === 'x' ? [[x0, x1], [z0, z1]] : [[z0, z1], [x0, x1]];
  const [farA, farC] = along === 'x' ? [MAP_W, MAP_D] : [MAP_D, MAP_W];
  const long = (a1 - a0 + 1) / 2;
  if (rounds[0] < OPEN_ROUNDS) refuse('that opens again before it has closed');
  const deck = new Set(plan.spans.flatMap((i) => spans[i].cells));
  if ([...deck].some((cell) => terrain.height[cell] !== ground[cell] || terrain.kind[cell] === Block.Leaf)) refuse('with something built on its middle part');
  for (let c = c0; c <= c1; c++) {
    for (const [a, by] of [[a0, a0 - 1], [a1, a1 + 1]]) {
      const beside = cellOf(by, c);
      if (by < 0 || by >= farA || terrain.kind[beside] === Block.Water || Math.abs(terrain.height[beside] - terrain.height[cellOf(a, c)]) > 1) {
        refuse(`with no road beside its middle part at cell ${cellOf(a, c)}`);
      }
    }
  }
  const halves = plan.spans.map((of, i): BridgeHalf => {
    const { cells } = spans[of];
    const height = cells.map((cell) => terrain.height[cell]);
    const hinge = Array.from({ length: c1 - c0 + 1 }, (_, n) => cellOf(i === 0 ? a0 : a1, c0 + n)).sort((a, b) => a - b);
    return { span: of, kind: cells.map((cell) => terrain.kind[cell]), height, hinge, top: Math.max(...height) + long };
  }) as [BridgeHalf, BridgeHalf];

  // The lane runs across the road, so its own columns are along that.
  const { lane: [first, last], from, to, length, points } = boat;
  const way = to > from ? 1 : -1;
  const whole = Math.abs(to - from) + 1;
  const step = Math.floor((whole - length) / (OPEN_TURNS - 1));
  if (!(first <= last && first > a0 && last < a1)) refuse('with a lane that is not between its raised halves');
  if (Math.min(from, to) < 0 || Math.max(from, to) >= farC || Math.min(from, to) > c0 || Math.max(from, to) < c1) refuse('with a lane that does not lead through under it');
  if (!Number.isInteger(points) || points < 1 || points > SPAN_POINTS_MAX) refuse(`with boats of ${points} points`);
  if (length < 1 || step < 1) refuse('with a lane that is too short for its boat');
  const isLane = (a: number, c: number) => {
    if (a < 0 || a >= farA || c < 0 || c >= farC) return true;
    const cell = cellOf(a, c);
    return deck.has(cell) || (terrain.kind[cell] === Block.Water && !isNearStart(cell));
  };
  for (let c = Math.min(from, to) - 1; c <= Math.max(from, to) + 1; c++) {
    // With water all around it no vehicle can touch a boat.
    for (let a = first - 1; a <= last + 1; a++) if (!isLane(a, c)) refuse(`with a lane that is not all water, at ${a} along the road and ${c} across`);
  }
  const block = (c: number, n: number) => {
    const cells: number[] = [];
    for (let k = 0; k < n; k++) for (let a = first; a <= last; a++) cells.push(cellOf(a, c + way * k));
    return cells.sort((a, b) => a - b);
  };
  const lane = block(from, whole);
  const waterAt = new Map(plan.spans.flatMap((i) => spans[i].cells.map((cell, n) => [cell, spans[i].under[n]] as const)));
  return {
    id: 'drawbridge', rounds, modes,
    bridge: {
      along, halves,
      boat: {
        points, lane, under: lane.map((cell) => waterAt.get(cell) ?? terrain.height[cell]), direction: way,
        top: Math.max(...halves.flatMap(({ height }) => height)) + BOAT_RISE,
        places: Array.from({ length: OPEN_TURNS }, (_, n) => block(from + way * step * n, length)),
      },
    },
  };
}
