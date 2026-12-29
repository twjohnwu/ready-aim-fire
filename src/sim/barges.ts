// Barges stacked with containers that lie across a river for one round, every now and then: cover that comes and goes. In the rules
// they are columns of metal, so shots, beams and every forecast meet them as they do a building. When they are there, and how a map
// lays them out, is in bargeplan.ts.
import { Block } from '../contract';
import type { Barges, MatchState, Terrain, Vec3, VehicleState } from '../contract';
import { SALVO_TURNS } from './barrage';
import { bargeColumns, visitAt } from './bargeplan';
import { distanceTo } from './bite';
import type { Stage } from './damage';
import { ferryColumns, placeAt, spotAt } from './ferryplan';
import { cellAt, inMap } from './terrain';

const isThere = (barges: Barges, turn: number): boolean => visitAt(barges, turn) !== null;

/** Their cells while they are there. */
export const bargeCells = ({ barges, turnNumber }: Pick<MatchState, 'barges' | 'turnNumber'>): readonly number[] => (
  barges && isThere(barges, turnNumber) ? barges.cells : []
);

/** Whether this place is over a barge that is there, or in one: without them all of their cells are water. */
export const isAtBarge = ({ barges, terrain }: Pick<MatchState, 'barges' | 'terrain'>, { x, z }: Pick<Vec3, 'x' | 'z'>): boolean => (
  barges !== undefined && inMap(x, z) && terrain.kind[cellAt(x, z)] === Block.Metal && barges.cells.includes(cellAt(x, z))
);

const AXES = ['x', 'y', 'z'] as const;

/**
 * Where on the straight way between two places, less than a block apart, it first comes to a barge or a stack: on the very face that it meets,
 * also when it only cuts off a corner. And after how much of the way. Null when it comes to none.
 */
export function bargeContact(field: Pick<MatchState, 'barges' | 'terrain'>, from: Vec3, to: Vec3): { pos: Vec3; share: number } | null {
  let first = { pos: to, share: 1 };
  for (const z of new Set([Math.floor(from.z), Math.floor(to.z)])) {
    for (const x of new Set([Math.floor(from.x), Math.floor(to.x)])) {
      if (!isAtBarge(field, { x, z })) continue;
      const column = { x: [x, x + 1], y: [-Infinity, field.terrain.height[cellAt(x, z)]], z: [z, z + 1] };
      let [enters, leaves] = [0, first.share];
      let face: Partial<Vec3> = {};
      for (const axis of AXES) {
        const [low, high] = column[axis];
        const [at, by] = [from[axis], to[axis] - from[axis]];
        if (by === 0) {
          if (at < low || at >= high) enters = Infinity; // it goes past it
          continue;
        }
        const [near, far] = by > 0 ? [low, high] : [high, low];
        if ((near - at) / by > enters) [enters, face] = [(near - at) / by, { [axis]: near }];
        leaves = Math.min(leaves, (far - at) / by);
      }
      if (enters >= leaves) continue;
      const [px, py, pz] = AXES.map((axis) => from[axis] + (to[axis] - from[axis]) * enters);
      first = { pos: { x: px, y: py, z: pz, ...face }, share: enters };
    }
  }
  return first.share < 1 || (isAtBarge(field, to) && to.y < field.terrain.height[cellAt(to.x, to.z)]) ? first : null;
}

/** Brings the terrain in line with the turn and the stacks, tells of the cells that have changed. */
function settleBarges({ state, emit }: Stage): void {
  const { barges, stacks, terrain, turnNumber } = state;
  if (!barges || !stacks) return;
  const changed = bargeColumns(barges, isThere(barges, turnNumber) ? stacks : null)
    .filter(({ cell, height, kind }) => terrain.height[cell] !== height || terrain.kind[cell] !== kind);
  if (changed.length === 0) return;
  for (const { cell, height, kind } of changed) [terrain.height[cell], terrain.kind[cell], terrain.crater[cell]] = [height, kind, 0];
  emit({
    type: 'terrainChanged', cells: changed.map(({ cell }) => cell),
    height: changed.map(({ height }) => height), kind: changed.map(({ kind }) => kind), crater: changed.map(() => 0),
  });
}

/** What they do as a turn begins: they come, each stack whole again, or go; and where that is no secret the horn sounds for the next visit. */
export function runBarges(stage: Stage): void {
  const { state, emit } = stage;
  const { barges, turnNumber: now } = state;
  if (!barges) return;
  const [was, is] = [visitAt(barges, now - 1), visitAt(barges, now)];
  if (was !== is) {
    state.stacks = barges.stacks.map(() => 0);
    settleBarges(stage);
    emit({ type: is === null ? 'bargesLeft' : 'bargesCame' });
  }
  if (!barges.hidden && visitAt(barges, now + SALVO_TURNS) === now + SALVO_TURNS) emit({ type: 'bargesAnnounced', turns: SALVO_TURNS });
}

/**
 * Takes points off each stack with a cell within `radius`, once for a whole throw: `place` is that of the first one in `struck`, after
 * the buildings, the spans and the boat. With none left it is gone until they come again; the barge under it stays.
 */
export function strikeStacks(stage: Stage, place: number, pos: Vec3, radius: number, points: number, struck: Set<number>): void {
  const { state, emit } = stage;
  const { barges, stacks: before, turnNumber } = state;
  if (!barges || !before || !isThere(barges, turnNumber)) return;
  const hit = barges.stacks.flatMap((cells, i) => (
    before[i] < barges.points && !struck.has(place + i) && cells.some((cell) => distanceTo(cell, [pos.x, pos.z]) <= radius) ? [i] : []
  ));
  if (hit.length === 0) return;
  for (const i of hit) struck.add(place + i);
  state.stacks = before.map((lost, i) => (hit.includes(i) ? Math.min(barges.points, lost + points) : lost)); // a forecast keeps its own
  settleBarges(stage);
  for (const i of hit) {
    const left = barges.points - state.stacks[i];
    if (left > 0) emit({ type: 'stackHit', stack: i, left });
    else emit({ type: 'stackGone', stack: i, cells: [...barges.stacks[i]] });
  }
}

/**
 * The terrain as it will be for the next turn, or so many `turns` from now, as far as barges come or go by then and the ferry goes on: what
 * cover a place then has. The same object when nothing does; of barges only what somebody `knows` who is not told of hidden ones.
 */
export function terrainAhead(
  { barges, ferry, turnNumber, terrain }: Pick<MatchState, 'barges' | 'ferry' | 'turnNumber' | 'terrain'>, knows: boolean, turns = 1,
): Terrain {
  const then = turnNumber + turns;
  const changed = ferry && placeAt(then) !== placeAt(turnNumber) ? ferryColumns(ferry, then) : [];
  if (barges) {
    const next = visitAt(barges, then);
    if (visitAt(barges, turnNumber) !== next && (next === null || !barges.hidden || knows)) {
      changed.push(...bargeColumns(barges, next === null ? null : barges.stacks.map(() => 0)));
    }
  }
  if (changed.length === 0) return terrain;
  const ahead = { ...terrain, height: terrain.height.slice(), kind: terrain.kind.slice() };
  for (const { cell, height, kind } of changed) [ahead.height[cell], ahead.kind[cell]] = [height, kind];
  return ahead;
}

/** Where this vehicle will be by then if it does not drive: who is aboard the ferry goes with it. The same object when it stays where it is. */
export function riderAhead({ ferry, aboard, turnNumber }: Pick<MatchState, 'ferry' | 'aboard' | 'turnNumber'>, v: VehicleState, turns = 1): VehicleState {
  if (!ferry || aboard?.side !== v.side || placeAt(turnNumber + turns) === placeAt(turnNumber)) return v;
  return { ...v, ...spotAt(ferry, turnNumber + turns) };
}
