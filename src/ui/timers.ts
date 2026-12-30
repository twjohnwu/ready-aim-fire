// Timers of what a match shows for a moment: they stand still while the match does.

export interface MatchTimers {
  /** Runs once after `ms` of the match; the returned function calls it off. */
  after(ms: number, run: () => void): () => void;
  /** While on, no time passes for any of them. */
  hold(on: boolean): void;
}

interface Waiting { left: number; since: number; id: number; run: () => void }

export function createMatchTimers(): MatchTimers {
  const all = new Set<Waiting>();
  let held = false;

  function go(one: Waiting): void {
    one.since = performance.now();
    one.id = window.setTimeout(() => {
      all.delete(one);
      one.run();
    }, one.left);
  }

  return {
    after(ms, run) {
      const one: Waiting = { left: ms, since: 0, id: 0, run };
      all.add(one);
      if (!held) go(one);
      return () => {
        window.clearTimeout(one.id);
        all.delete(one);
      };
    },
    hold(on) {
      if (on === held) return;
      held = on;
      for (const one of all) {
        if (!on) {
          go(one);
          continue;
        }
        window.clearTimeout(one.id);
        one.left = Math.max(0, one.left - (performance.now() - one.since));
      }
    },
  };
}
