// Ground that is alight: grass that a fireball has come down on. MatchState.burning has its cells, in their order. It sets
// on fire who stops there (see Projectiles.stopOn() and beginTurn() in match.ts), and spreads to nothing beside it.
import { Block } from '../contract';
import type { BurningCell, MatchState, Side, VehicleState } from '../contract';
import { igniteVehicle, type Arena, type Stage } from './damage';
import { isHeldUp } from './deck';
import { breakScenery } from './scenery';
import { cellAt } from './terrain';
import type { Spot } from './terrain';

/** From the turn in which a cell is lit to the one as which begins it is out: each side has one turn with it between them. */
export const BURNING_TURNS = 3;

/** The burning ground under what is on this place, by the middle of it; none under what is on a deck. */
export function fireUnder({ burning }: Pick<MatchState, 'burning'>, { x, z, deck }: Spot & Pick<VehicleState, 'deck'>): BurningCell | undefined {
  if (burning.length === 0 || deck !== undefined) return undefined; // asked at every place that the computer considers
  const at = cellAt(x, z);
  return burning.find(({ cell }) => cell === at);
}

export const isBurning = (state: Pick<MatchState, 'burning'>, spot: Spot & Pick<VehicleState, 'deck'>): boolean => fireUnder(state, spot) !== undefined;

/** What stands on burning ground catches fire as from a fireball that lands on it, by who has lit that ground. Whether it did. */
export function igniteOnGround(arena: Arena, v: VehicleState): boolean {
  const fire = fireUnder(arena.state, v);
  if (!fire) return false;
  const { by = null } = fire;
  igniteVehicle({ ...arena, emit: (e) => arena.emit(e.type === 'burn' ? { ...e, by } : e) }, v, by ?? 'field');
  return true;
}

/** Whether it can burn: grass alone does, and not what a crater, rubble or water has made of it. */
export const isGrass = ({ kind }: Pick<MatchState['terrain'], 'kind'>, cell: number): boolean => kind[cell] === Block.Grass;

/**
 * A fireball `by` this side has come down on this cell. One that is alight already has its time from now on, and is of that
 * side; of all the fireballs of a turn it is of the first.
 */
export function lightGround(stage: Stage, cell: number, by: Side | null = null): void {
  const { state, emit } = stage;
  const until = state.turnNumber + BURNING_TURNS;
  if (!isGrass(state.terrain, cell) || state.burning.some((lit) => lit.cell === cell && lit.until === until)) return;
  state.burning = [...state.burning.filter((lit) => lit.cell !== cell), { cell, until, ...(by && { by }) }].sort((a, b) => a.cell - b.cell);
  emit({ type: 'groundLit', cells: [cell], until });
  burnScenery(stage, cell, by);
}

/** Puts out what has burnt for its time, and what is no longer grass. */
export function douseGround({ state, emit }: Stage): void {
  const { burning, terrain, turnNumber } = state;
  const left = burning.filter(({ cell, until }) => until > turnNumber && isGrass(terrain, cell));
  if (left.length === burning.length) return;
  state.burning = left;
  emit({ type: 'groundOut', cells: burning.filter((lit) => !left.includes(lit)).map(({ cell }) => cell) });
}

/** The scenery burns with the ground under it, as its cell is lit. Fire breaks nothing else that stands: no tree, building or sword. */
export function burnScenery(stage: Stage, cell: number, by: Side | null = null): void {
  if (!isHeldUp(stage.state.terrain, cell)) breakScenery(stage, [cell], 'fire', by);
}
