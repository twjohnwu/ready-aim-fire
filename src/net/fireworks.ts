// What the check of a copy (protocol.ts) asks of the ground that fireworks have lit.
import type { BurningCell, Salvo, Terrain } from '../contract';
import type { Snapshot } from '../sim';
import { batteriesIn, landedIn, mayBeNext, mayFollow, ROUND_TURNS, SALVO_TURNS, targetsOf } from '../sim/barrage';
import { BURNING_TURNS, isGrass } from '../sim/burning';
import { litBy } from '../sim/fireworks';
import type { GeneratedMap } from '../sim/terrain';

/** What is known of an earlier moment. `nextSalvos`: null at the beginning, of which only the map is known. */
interface Known { turnNumber: number; salvos: readonly Salvo[]; nextSalvos: readonly number[] | null }

/** The latest turn until which each of these cells is written down as alight. A turn that is no number holds for none. */
const keepLatest = (untilOf: Map<number, number>, cell: number, until: number): void => {
  if (!isNaN(until)) untilOf.set(cell, Math.max(until, untilOf.get(cell) ?? until));
};

/** What is asked of the burning ground of a copy, and of where fireworks can have come down on it, for each cell again. */
interface Lawn {
  /** The latest turn until which each cell that is alight burns. */
  untilOf: Map<number, number>;
  /** The cells that are nobody's, by until when they burn, in their order. */
  together: Map<number, number[]>;
  /** Where fireworks of a barrage can have come down, by the barrage and until when they burn; null where too few places can be. */
  places: Map<string, ReadonlySet<number> | null>;
}

function lawnOf(burning: readonly BurningCell[]): Lawn {
  const lawn: Lawn = { untilOf: new Map(), together: new Map(), places: new Map() };
  for (const { cell, until, by } of burning) {
    keepLatest(lawn.untilOf, cell, until);
    if (by !== undefined) continue;
    const cells = lawn.together.get(until);
    if (cells) cells.push(cell);
    else lawn.together.set(until, [cell]);
  }
  return lawn;
}

/**
 * Whether fireworks can have lit this cell since `then`: it is nobody's, and one that was on its way came down on it or beside it with
 * the turn in which it was lit, or one that can have been drawn since, by what was known of the next draw then and is now. All that nobody has lit
 * in that turn is of the same few of those, and all the grass that these have come to burns.
 */
export function isByFireworks(world: GeneratedMap, now: Terrain, burns: BurningCell, snapshot: Snapshot, then: Known): boolean {
  return fireworksCheck(world, now, snapshot, then)(burns);
}

/**
 * isByFireworks() for one check of a copy, to be asked about cell after cell: it looks at the burning ground once. Good only as long
 * as nothing that it was made with changes.
 */
export function fireworksCheck(
  world: GeneratedMap, now: Terrain, { state, nextSalvos }: Snapshot, then: Known,
): (burns: BurningCell) => boolean {
  let lawn: Lawn | undefined; // made when it is first asked for
  return ({ cell, until, by }) => {
    const lit = until - BURNING_TURNS;
    if (by !== undefined || lit <= then.turnNumber || lit > state.turnNumber || lit % ROUND_TURNS !== 1) return false;
    const drawn = lit - SALVO_TURNS;
    const known = then.nextSalvos !== null && drawn <= then.turnNumber;
    if (known) return then.salvos.some(({ fires, lands, cells }) => fires && lands === lit && canLight(new Set(cells), cells.length, [cell]));
    const running = batteriesIn(world.barrages, state);
    const alone = landedIn(world.barrages, state).every(({ fires }) => fires); // else a tank that a shell of the map has broken may have lit some of it
    return running.some((barrage, i) => {
      if (!barrage.fires) return false;
      const due = then.nextSalvos?.[i];
      if (drawn !== due && !mayFollow(barrage, due ?? 1 - SALVO_TURNS, drawn)) return false;
      const pending = state.salvos.find((salvo) => salvo.barrage === barrage.id);
      const isLast = (draw: number) => (pending ? draw === pending.lands - SALVO_TURNS : draw + SALVO_TURNS <= state.turnNumber);
      if (!mayBeNext(barrage, drawn, nextSalvos[i], isLast)) return false;
      const { untilOf, together: nobodys, places: found } = (lawn ??= lawnOf(state.burning));
      const together = nobodys.get(until) ?? [];
      // Each lights itself and the four beside it at most. A longer list is refused here, before the costly search for where they came down.
      if (alone && together.length > 5 * barrage.shells) return false;
      const key = `${barrage.id} ${until}`;
      let places = found.get(key);
      if (places === undefined) {
        const targets = targetsOf(world, barrage, lit);
        const all = targets.filter((at) => isAllLit(now, untilOf, at, until));
        places = all.length >= Math.min(barrage.shells, targets.length) ? new Set(all) : null;
        found.set(key, places);
      }
      return places !== null && canLight(places, barrage.shells, alone ? together : [cell]);
    });
  };
}

/** Whether so many of them, each down on one of these places, can light all of these cells: one of those near the first cell has lit that. */
function canLight(places: ReadonlySet<number>, shells: number, [first, ...rest]: readonly number[]): boolean {
  if (first === undefined) return true;
  return shells > 0 && litBy(first).some((at) => { // as near the one way as the other
    const lights = litBy(at);
    return places.has(at) && canLight(places, shells - 1, rest.filter((cell) => !lights.includes(cell)));
  });
}

/** Whether all the grass that one lights which comes down here burns, until this turn or longer. */
const isAllLit = (now: Terrain, untilOf: ReadonlyMap<number, number>, at: number, until: number): boolean => (
  litBy(at).every((cell) => !isGrass(now, cell) || (untilOf.get(cell) ?? -Infinity) >= until)
);

/** Whether all grass burns, for as long as it has to, that fireworks known `then` have lit since. */
export function areFireworksLit(now: Terrain, state: Snapshot['state'], then: Known): boolean {
  const { turnNumber } = state;
  const untilOf = new Map<number, number>();
  for (const { cell, until } of state.burning) keepLatest(untilOf, cell, until);
  return then.salvos.every(({ fires, lands, cells }) => !fires || lands > turnNumber || lands + BURNING_TURNS <= turnNumber
    || cells.every((cell) => isAllLit(now, untilOf, cell, lands + BURNING_TURNS)));
}
