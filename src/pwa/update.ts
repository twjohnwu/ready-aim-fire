// When to load a new version of the game, and when to look for one. No browser globals of
// its own, so the rules can be tested without one.

/** Where the game is; the menus count as 'title'. */
export type Screen = 'title' | 'match' | 'result';

/** Who plays: one against the computer, or two humans, on linked phones or in one page. */
export type Mode = 'single' | 'two';

export const CHECK_EVERY = 30 * 60 * 1000; // ms
export const COUNTDOWN = 5; // s, from the result of a match against the computer to the new version
export const LEAVE_WAIT = 300; // ms, the longest the reload waits for the other device to be told of it
export const RELOAD_WAIT = 3000; // ms, a page still here this long after asking for the reload says so

/** What the result screen offers while a new version waits, and every menu once a reload has not come. */
export interface UpdateOffer {
  /** Seconds left until the update comes by itself; null when only the button brings it. */
  seconds: number | null;
  /** The reload was asked for and the page is still here: the button asks again. */
  failed?: boolean;
  update(): void;
}

export interface UpdateActions {
  reload(): void;
  /** A new version waits for the end of the match on screen. */
  notify(players: Mode): void;
  /**
   * Two players, before the reload: disconnects as the player would. Settles once the other device has been
   * told; null when there is none to tell.
   */
  leave(): Promise<unknown> | null;
  /** While that is under way, and from a reload on, no match may be started or joined. */
  lock(on: boolean): void;
  /** The page is still here after reload(): what that noted for the next load does not hold, for now. */
  stayed(): void;
  /** A new version is being downloaded, or no longer is. */
  busy(on: boolean): void;
  /** null takes the offer away. */
  offer(offer: UpdateOffer | null): void;
}

/** Reloads for a new version at once, but never in the middle of a match or before a result has been read. */
export function createUpdatePolicy(actions: UpdateActions) {
  let screen: Screen = 'title';
  let mode: Mode = 'single';
  let waiting = false; // a new version is held back until the title
  let reloaded = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const reload = () => {
    clearInterval(timer);
    reloaded = true;
    actions.lock(true); // a match begun now would be lost with the page
    setTimeout(stayed, RELOAD_WAIT); // never cleared: a screen change must not take the way to try again
    actions.reload();
  };
  const update = () => {
    if (!reloaded) reload();
  };
  /** The button between two humans: the other device hears of the leaving first. */
  function leaveAndUpdate(): void {
    if (reloaded) return;
    reloaded = true; // before leaving: the title that it brings up must not reload at once
    actions.lock(true);
    const told = actions.leave();
    if (!told) return reload();
    const late = new Promise((resolve) => setTimeout(resolve, LEAVE_WAIT));
    void Promise.race([told, late]).then(reloadUnlessInMatch, reloadUnlessInMatch);
  }
  /** A match that is on after all holds the update, as any match does. */
  function reloadUnlessInMatch(): void {
    if (screen !== 'match') return reload();
    reloaded = false;
    waiting = true;
    actions.offer(null);
    actions.lock(false);
    actions.notify(mode);
  }
  /**
   * The page is still here. It cannot know whether the reload failed or is only slow, and a match begun now
   * would be lost with a slow one: the lock stays, and only a press asks again.
   */
  function stayed(): void {
    actions.stayed();
    let pressed = false;
    actions.offer({
      seconds: null,
      failed: true,
      update() {
        if (pressed) return;
        pressed = true;
        actions.offer(null);
        reload();
      },
    });
  }
  /** On the result screen: against the computer the update comes by itself. */
  function offer(): void {
    if (mode === 'two') return actions.offer({ seconds: null, update: leaveAndUpdate });
    let seconds = COUNTDOWN;
    actions.offer({ seconds, update });
    timer = setInterval(() => {
      seconds -= 1;
      if (seconds > 0) actions.offer({ seconds, update });
      else reload();
    }, 1000);
  }
  return {
    /** A new version is being installed over the one that runs the page. */
    found(): void {
      if (!reloaded) actions.busy(true);
    },
    /** The new version is downloaded; it has yet to take over. */
    installed(): void {
      actions.busy(false);
    },
    /** That installation came to nothing. */
    failed(): void {
      actions.busy(false); // also while a reload is asked for, which may not happen
    },
    /** A new version has taken over; safe to call more than once. */
    ready(): void {
      if (reloaded) return;
      actions.busy(false); // downloaded; from here on only a notice speaks of it
      if (waiting) return;
      if (screen === 'title') return reload();
      waiting = true;
      if (screen === 'match') actions.notify(mode);
      else offer();
    },
    at(next: Screen, players: Mode = 'single'): void {
      screen = next;
      mode = players;
      if (reloaded) return; // what is offered stays up: the lock keeps matches closed until the page is gone
      clearInterval(timer);
      actions.offer(null);
      if (!waiting) return;
      if (next === 'title') reload();
      else if (next === 'result') offer();
    },
  };
}

/** A service worker that is being installed. */
type Installing = EventTarget & { state: string };

/**
 * Reports each installation of a new version over the one that controls the page, also one already under
 * way, its end, and its failure, also one that comes before it takes over. On the first visit nothing
 * controls the page, and nothing is reported.
 */
export function watchInstalls(
  registration: EventTarget & { installing: Installing | null },
  controlled: () => boolean,
  updates: { found(): void; installed(): void; failed(): void },
): void {
  let newest: Installing | undefined; // one that a newer one replaces is no failure
  const watch = () => {
    const worker = registration.installing;
    if (!worker || !controlled()) return;
    newest = worker;
    updates.found();
    const changed = () => {
      if (worker.state === 'installing') return;
      if (worker.state === 'installed') return updates.installed(); // may yet be dropped: still watched
      worker.removeEventListener('statechange', changed);
      if (worker.state === 'redundant' && worker === newest) updates.failed();
    };
    worker.addEventListener('statechange', changed);
  };
  registration.addEventListener('updatefound', watch);
  watch();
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
