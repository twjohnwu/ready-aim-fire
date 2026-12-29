// A ferry that goes to and fro between two piers, over water that has no other way across. Its deck is a piece of level ground, columns
// of the terrain, that is one place on with every step of a crossing; who is on it goes with it. Where it is follows from the turn
// alone (ferryplan.ts), so that a match keeps no more of it than who is aboard.
import type { MatchState, Side, VehicleState } from '../contract';
import { otherSide } from './damage';
import type { Arena } from './damage';
import { VEHICLES } from './data';
import { raisedWalls } from './drawbridge';
import { deckAt, ferryColumns, hasSailed, isDocked, spotAt } from './ferryplan';
import { breakOnCells, trample } from './obstacles';
import type { Spot } from './terrain';
import * as trig from './trig';
import { isHullOver, refreshVehicle } from './vehicle';

const isAt = (v: Spot, { x, z }: Spot): boolean => v.x === x && v.z === z;

type Ferried = Pick<MatchState, 'ferry' | 'aboard' | 'turnNumber'>;

/** Whether this side is aboard and cannot drive now: while the ferry is on the water, and for the rest of the turn in which it has boarded. */
export function isHeld({ ferry, aboard, turnNumber }: Ferried, v: VehicleState): boolean {
  return ferry !== undefined && aboard?.side === v.side && (!isDocked(turnNumber) || aboard.since === turnNumber);
}

/** The deck where it is now, for drive(): no cells on a map without a ferry. */
export const deckNow = ({ ferry, turnNumber }: Ferried): readonly number[] => (ferry ? deckAt(ferry, turnNumber) : []);

/** Whether driving costs this side no energy: aboard it does not, so that it can always get off. */
export const drivesFree = ({ aboard }: Ferried, { side }: VehicleState): boolean => aboard?.side === side;

/**
 * Whether this side may drive onto the ferry: it takes one vehicle at a time, and that needs the middle of the deck clear of the other
 * one. The computer never boards.
 */
export function mayBoard({ ferry, aboard, turnNumber, pvp, ...sides }: Ferried & Pick<MatchState, 'pvp' | Side>, side: Side): boolean {
  if (!ferry || aboard || !isDocked(turnNumber) || (side === 'computer' && !pvp)) return false;
  const spot = spotAt(ferry, turnNumber);
  const other = sides[otherSide(side)];
  return trig.hypot(spot.x - other.x, spot.z - other.z) >= VEHICLES[sides[side].id].radius + VEHICLES[other.id].radius;
}

/** The cells that no way of this side leads over, whatever their height: the raised halves of a drawbridge, and a ferry that it may not board. */
export function wallsFor(state: MatchState, side: Side): readonly number[] {
  const walls = raisedWalls(state);
  const { ferry, aboard, turnNumber } = state;
  if (!ferry || aboard?.side === side || mayBoard(state, side)) return walls;
  return [...walls, ...deckAt(ferry, turnNumber)];
}

/** What it does as a turn begins: it stays, or it goes on with who is aboard. A sword that stands on the deck is lost. */
export function runFerry(arena: Arena): void {
  const { state, emit } = arena;
  const { ferry, aboard, terrain, turnNumber: now } = state;
  if (!ferry || !hasSailed(now)) return;
  const from = deckAt(ferry, now - 1);
  breakOnCells(arena, from);
  const changed = ferryColumns(ferry, now).filter(({ cell, height, kind }) => terrain.height[cell] !== height || terrain.kind[cell] !== kind);
  for (const { cell, height, kind } of changed) [terrain.height[cell], terrain.kind[cell], terrain.crater[cell]] = [height, kind, 0];
  emit({
    type: 'terrainChanged', cells: changed.map(({ cell }) => cell),
    height: changed.map(({ height }) => height), kind: changed.map(({ kind }) => kind), crater: changed.map(() => 0),
  });
  if (aboard) {
    Object.assign(state[aboard.side], spotAt(ferry, now));
    refreshVehicle(state[aboard.side], terrain);
  }
  emit({
    type: 'ferryMoved', from: [...from], to: [...deckAt(ferry, now)],
    ...(isDocked(now - 1) && { leaves: true as const }), ...(isDocked(now) && { arrives: true as const }), ...(aboard && { aboard: aboard.side }),
  });
}

/** The middle of the deck for a vehicle that ends its drive here with any of its hull over that; null for one that is clear of it. */
export function restOf({ ferry, turnNumber }: Ferried, v: VehicleState): Spot | null {
  return ferry && isHullOver(v, deckAt(ferry, turnNumber)) ? spotAt(ferry, turnNumber) : null;
}

/** Puts it in the middle of the deck, where it stays until it drives off. */
function settle(arena: Arena, v: VehicleState, spot: Spot): void {
  const { state, emit } = arena;
  const from = { x: v.x, y: v.y, z: v.z };
  Object.assign(v, spot);
  refreshVehicle(v, state.terrain);
  trample(arena, v);
  emit({ type: 'boarded', side: v.side, from, to: { x: v.x, y: v.y, z: v.z } });
}

/**
 * After a vehicle has driven, or has become narrower: keeps who is on the ferry, which is who has any of its hull over the deck. Whether
 * it has come aboard by that: then it is in the middle of the deck at once, and goes no farther in this turn.
 */
export function comeAboard(arena: Arena, v: VehicleState): boolean {
  const { state } = arena;
  const { aboard, turnNumber } = state;
  const spot = restOf(state, v);
  if (!spot && aboard?.side === v.side) state.aboard = null;
  if (!spot || aboard) return false; // on land, or on its way off
  state.aboard = { side: v.side, since: turnNumber };
  settle(arena, v, spot);
  return true;
}

/** Its move or its dodge is over: with any of its hull still over the deck it rolls back to the middle. */
export function stopAboard(arena: Arena, v: VehicleState): void {
  const spot = restOf(arena.state, v);
  if (spot && !isAt(v, spot)) settle(arena, v, spot);
}
