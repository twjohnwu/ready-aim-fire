// What a map lets begin by itself and last for one round, on a schedule as that of a barrage: a sandstorm (sandstorm.ts), or a fountain show
// (fountain.ts). Drawn as a
// turn begins, it comes SALVO_TURNS later. The matches of a map without any have none of this, nor of its rolls.
import type { MatchState, Spell, SpellKind } from '../contract';
import { firstDraw, nextDraw, ROUND_TURNS, type Running, runningIn, SALVO_TURNS, type Scheduled } from './barrage';
import type { Arena } from './damage';
import type { Snapshot } from './snapshot';
import type { GeneratedMap } from './terrain';

/** So many turns one lasts: each side has one of them. */
export const SPELL_TURNS = ROUND_TURNS;

/** In the order in which they are drawn, and by what a copy of a match has the turn of the next draw. */
export const NEXT_OF = { storm: 'nextStorm', fountain: 'nextFountain' } as const satisfies Record<SpellKind, keyof Snapshot>;
export const SPELL_KINDS = Object.keys(NEXT_OF) as readonly SpellKind[];

/** Whether it is there in this turn. */
export const isOn = (spell: Spell | null | undefined, { turnNumber }: Pick<MatchState, 'turnNumber'>): boolean => (
  !!spell && spell.begins <= turnNumber && turnNumber < spell.begins + SPELL_TURNS
);

/** The one of this kind that comes in this match, if any does. */
export const spellOf = (world: GeneratedMap, kind: SpellKind, state: Pick<MatchState, 'pvp' | 'difficulty'>): Running<Scheduled> | undefined => {
  const declared = world[kind];
  return runningIn(declared ? [declared] : [], state).at(0);
};

/** Has the wall of a fountain show stand in the terrain, or not, as the match has it by now. */
function renewFountain({ fountain }: GeneratedMap, state: MatchState): void {
  if (fountain && isOn(state.fountain, state)) state.terrain.fountain = fountain.wall;
  else delete state.terrain.fountain;
}

/** Has those of a map come and go. The least rounds from one to the next are two, so that each is over before the next is drawn. */
export class Spells {
  private readonly clocks: { kind: SpellKind; of: Running<Scheduled>; next: number }[];

  constructor(private readonly arena: Arena, private readonly world: GeneratedMap) {
    const { state, rng } = arena;
    this.clocks = SPELL_KINDS.flatMap((kind) => {
      const of = spellOf(world, kind, state);
      if (!of) return [];
      state[kind] = null;
      return [{ kind, of, next: firstDraw(of, rng) }];
    });
  }

  /** As a turn begins, before all that can end the match: what is over goes, and what is due is there. */
  age(): void {
    const { state, emit } = this.arena;
    for (const { kind } of this.clocks) {
      const spell = state[kind];
      if (!spell) continue;
      if (spell.begins + SPELL_TURNS <= state.turnNumber) {
        state[kind] = null;
        emit({ type: 'spell', kind, stage: 'over' });
      } else if (spell.begins === state.turnNumber) emit({ type: 'spell', kind, stage: 'begun' });
    }
    renewFountain(this.world, state);
  }

  /** And after that the next ones are drawn, if their turn has come. */
  draw(): void {
    const { state, rng, emit } = this.arena;
    for (const clock of this.clocks) {
      const { kind, of } = clock;
      if (clock.next !== state.turnNumber) continue;
      state[kind] = { begins: state.turnNumber + SALVO_TURNS, hidden: of.hidden };
      if (!of.hidden) emit({ type: 'spell', kind, stage: 'announced', turns: SALVO_TURNS });
      clock.next = nextDraw(of, state.turnNumber, rng);
    }
  }

  save(): Partial<Snapshot> {
    return Object.fromEntries(this.clocks.map(({ kind, next }) => [NEXT_OF[kind], next]));
  }

  load(snapshot: Snapshot): void {
    for (const clock of this.clocks) clock.next = snapshot[NEXT_OF[clock.kind]] ?? clock.next;
    renewFountain(this.world, this.arena.state);
  }
}
