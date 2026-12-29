// An honest copy of a match on Paris or Dubai is taken in the very turns in which what a map brings is told of, comes and is over.
import { describe, expect, it } from 'vitest';
import type { MapId } from '../src/contract';
import { SALVO_TURNS } from '../src/sim/barrage';
import { SPELL_TURNS } from '../src/sim/spells';
import { honest } from './events';

describe('an honest copy', () => {
  it.each<[MapId, string[]]>([['paris', ['fireworks']], ['dubai', ['storm', 'fountain']]])('on %s is taken in the turns that begin and end %s', (map, kinds) => {
    const seen = new Map<string, number>();
    const due = new Map<string, string>(); // of the turns to come, by match
    let match: unknown;
    honest(map, 24, 16, ({ duel: { state }, setup }) => { // which throws at one that is refused
      if (match !== setup) due.clear();
      match = setup;
      const note = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);
      const begins = map === 'paris' ? [state.salvos.at(-1)?.lands] : [state.storm?.begins, state.fountain?.begins];
      for (const [i, at] of begins.entries()) {
        if (at === undefined || at - SALVO_TURNS !== state.turnNumber) continue;
        note(`${kinds[i]} told`);
        due.set(`${kinds[i]} ${at}`, `${kinds[i]} there`).set(`${kinds[i]} ${at + SPELL_TURNS}`, `${kinds[i]} over`); // the fire burns as long
      }
      for (const kind of kinds) {
        const what = due.get(`${kind} ${state.turnNumber}`);
        if (what) note(what);
      }
    });
    for (const kind of kinds) for (const when of ['told', 'there', 'over']) expect(seen.get(`${kind} ${when}`), `${kind} ${when}`).toBeGreaterThan(10);
  }, 120_000);
});
