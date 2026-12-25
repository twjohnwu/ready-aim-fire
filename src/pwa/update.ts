// When to load a new version of the game, and when to look for one. No browser globals of
// its own, so the rules can be tested without one.

/** Where the game is; the menus count as 'title'. */
export type Screen = 'title' | 'match' | 'result';

export const CHECK_EVERY = 30 * 60 * 1000; // ms

/** Reloads for a new version at once, but never in the middle of a match. */
export function createUpdatePolicy(actions: { reload(): void; notify(): void }) {
  let screen: Screen = 'title';
  let waiting = false; // a new version is held back until the title
  let reloaded = false;
  const reload = () => {
    reloaded = true;
    actions.reload();
  };
  return {
    /** A new version has taken over; safe to call more than once. */
    ready(): void {
      if (reloaded || waiting) return;
      if (screen !== 'match') return reload();
      waiting = true;
      actions.notify();
    },
    at(next: Screen): void {
      screen = next;
      if (waiting && !reloaded && next === 'title') reload();
    },
  };
}

/** Looks for a new version now, on every return to the page and every CHECK_EVERY. */
export function checkForUpdates(
  registration: { update(): Promise<unknown> },
  page: EventTarget & { visibilityState: string },
  view: EventTarget,
): void {
  // Offline, or the server is away: the next check will do.
  const check = () => void registration.update().catch(() => {});
  page.addEventListener('visibilitychange', () => {
    if (page.visibilityState === 'visible') check();
  });
  view.addEventListener('pageshow', check);
  setInterval(check, CHECK_EVERY);
  check();
}
