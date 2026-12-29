// What the check of a copy (protocol.ts) asks of the ground that fireworks have lit.
import type { BurningCell, Salvo, Terrain } from '../contract';
import type { Snapshot } from '../sim';
import { mayBeNext, mayFollow, ROUND_TURNS, runningIn, SALVO_TURNS, targetsOf } from '../sim/barrage';
import { BURNING_TURNS, isGrass } from '../sim/burning';
import { litBy } from '../sim/fireworks';
import type { GeneratedMap } from '../sim/terrain';

/** What is known of an earlier moment. `nextSalvos`: null at the beginning, of which only the map is known. */
interface Known { turnNumber: number; salvos: readonly Salvo[]; nextSalvos: readonly number[] | null }

/**
 * Whether fireworks can have lit this cell since `then`: it is nobody's, and one that was on its way came down on it or beside it with
 * the turn in which it was lit, or one that can have been drawn since, by what was known of the next draw then and is now. All that nobody has lit
 * in that turn is of the same few of those, and all the grass that these have come to burns.
 */
export function isByFireworks(
  world: GeneratedMap, now: Terrain, { cell, until, by }: BurningCell, { state, nextSalvos }: Snapshot, then: Known,
): boolean {
  const lit = until - BURNING_TURNS;
  if (by !== undefined || lit <= then.turnNumber || lit > state.turnNumber || lit % ROUND_TURNS !== 1) return false;
  const drawn = lit - SALVO_TURNS;
  const known = then.nextSalvos !== null && drawn <= then.turnNumber;
  if (known) return then.salvos.some(({ fires, lands, cells }) => fires && lands === lit && canLight(cells, cells.length, [cell]));
  const running = runningIn(world.barrages, state);
  const alone = running.every(({ fires }) => fires); // else a tank that a shell of the map has broken may have lit some of it
  return running.some((barrage, i) => {
    if (!barrage.fires) return false;
    const due = then.nextSalvos?.[i];
    if (drawn !== due && !mayFollow(barrage, due ?? 1 - SALVO_TURNS, drawn)) return false;
    const pending = state.salvos.find((salvo) => salvo.barrage === barrage.id);
    const isLast = (draw: number) => (pending ? draw === pending.lands - SALVO_TURNS : draw + SALVO_TURNS <= state.turnNumber);
    if (!mayBeNext(barrage, drawn, nextSalvos[i], isLast)) return false;
    const together = state.burning.filter((one) => one.until === until && one.by === undefined).map((one) => one.cell);
    // Each lights itself and the four beside it at most. A longer list is refused here, before the costly search for where they came down.
    if (alone && together.length > 5 * barrage.shells) return false;
    const targets = targetsOf(world, barrage, lit);
    const places = targets.filter((at) => isAllLit(now, state, at, until));
    return places.length >= Math.min(barrage.shells, targets.length) && canLight(places, barrage.shells, alone ? together : [cell]);
  });
}

/** Whether so many of them, each down on one of these places, can light all of these cells: one of those near the first cell has lit that. */
function canLight(places: readonly number[], shells: number, [first, ...rest]: readonly number[]): boolean {
  if (first === undefined) return true;
  return shells > 0 && litBy(first).some((at) => { // as near the one way as the other
    const lights = litBy(at);
    return places.includes(at) && canLight(places, shells - 1, rest.filter((cell) => !lights.includes(cell)));
  });
}

/** Whether all the grass that one lights which comes down here burns, until this turn or longer. */
const isAllLit = (now: Terrain, { burning }: Snapshot['state'], at: number, until: number): boolean => (
  litBy(at).every((cell) => !isGrass(now, cell) || burning.some((lit) => lit.cell === cell && lit.until >= until))
);

/** Whether all grass burns, for as long as it has to, that fireworks known `then` have lit since. */
export function areFireworksLit(now: Terrain, state: Snapshot['state'], then: Known): boolean {
  const { turnNumber } = state;
  return then.salvos.every(({ fires, lands, cells }) => !fires || lands > turnNumber || lands + BURNING_TURNS <= turnNumber
    || cells.every((cell) => isAllLit(now, state, cell, lands + BURNING_TURNS)));
}
