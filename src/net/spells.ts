// What the check of a copy (protocol.ts) asks of what a map lets come for a round (sim/spells.ts).
import type { Spell, SpellKind } from '../contract';
import type { Snapshot } from '../sim';
import { mayBeNext, ROUND_TURNS, SALVO_TURNS, type Scheduled } from '../sim/barrage';
import { NEXT_OF, SPELL_KINDS, SPELL_TURNS, spellOf } from '../sim/spells';
import type { GeneratedMap } from '../sim/terrain';

/** What is known of them at an earlier moment, a kind that does not come left out; null at the beginning, of which only the map is known. */
export type KnownSpells = Partial<Record<SpellKind, { spell: Spell | null; next: number }>> | null;

export const spellsKnown = (then: Snapshot): KnownSpells => Object.fromEntries(SPELL_KINDS.flatMap((kind) => {
  const next = then[NEXT_OF[kind]];
  return next === undefined ? [] : [[kind, { spell: then.state[kind] ?? null, next }]];
}));

/** As isOnSchedule() of protocol.ts. */
type OnSchedule = (of: Scheduled, state: Snapshot['state'], next: number, comes: number | undefined, due: number | null) => boolean;

/**
 * Whether each kind is just as its schedule has it by now: told of as the difficulty has it, one that was known the same one, one for each
 * draw that is not over yet, and none for no draw. A kind that does not come in this match has no record at all.
 */
export function areSpellsOf(world: GeneratedMap, snapshot: Snapshot, then: KnownSpells, isOnSchedule: OnSchedule): boolean {
  const { state } = snapshot;
  const { turnNumber: now } = state;
  return SPELL_KINDS.every((kind) => {
    const of = spellOf(world, kind, state);
    const [spell, next] = [state[kind], snapshot[NEXT_OF[kind]]];
    if (!of || spell === undefined || next === undefined) return !of && spell === undefined && next === undefined;
    const was = then?.[kind];
    if (then && !was) return false;
    const [least, most] = of.rounds.map((n) => n * ROUND_TURNS);
    const first = 1 - SALVO_TURNS;
    const drawn = spell && spell.begins - SALVO_TURNS;
    if (!isOnSchedule(of, state, next, spell && spell.begins > now ? spell.begins : undefined, was?.next ?? null) || next < first + least) return false;
    const lasts = (draw: number) => draw + SALVO_TURNS + SPELL_TURNS > now;
    if (!spell || drawn === null) {
      if (was && next === was.next) return !was.spell || !lasts(was.spell.begins - SALVO_TURNS);
      // The last draw before `next` has to be long over, one that can have come after what was known, or there has been none yet.
      return mayBeNext(of, was?.next ?? first, next, (draw) => !lasts(draw) || (!was && draw === first));
    }
    if (spell.hidden !== of.hidden || drawn % ROUND_TURNS !== 1 || !lasts(drawn) || drawn > now) return false;
    if (drawn < first + least || next < drawn + least || next > drawn + most) return false;
    if (!was) return true;
    if (drawn < was.next) return next === was.next && was.spell !== null && was.spell.begins === spell.begins && was.spell.hidden === spell.hidden;
    return drawn === was.next || drawn >= was.next + least;
  });
}
