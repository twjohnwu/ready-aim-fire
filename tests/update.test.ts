import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_EVERY, checkForUpdates, COUNTDOWN, createUpdatePolicy, LEAVE_WAIT, RELOAD_WAIT, watchInstalls,
  type UpdateOffer,
} from '../src/pwa/update';

function policy() {
  const actions = {
    reload: vi.fn(), notify: vi.fn(), leave: vi.fn((): Promise<unknown> | null => null), lock: vi.fn(), busy: vi.fn(), offer: vi.fn(),
    stayed: vi.fn(),
  };
  return { ...actions, updates: createUpdatePolicy(actions) };
}

describe('a new version', () => {
  it('reloads once on the title', () => {
    const { updates, reload, notify } = policy();
    updates.at('title');
    updates.ready();
    updates.ready();
    updates.at('title');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('waits for the title when a match is on', () => {
    const { updates, reload, notify } = policy();
    updates.at('match');
    updates.ready();
    updates.ready();
    expect(notify).toHaveBeenCalledTimes(1);
    updates.at('result');
    expect(reload).not.toHaveBeenCalled();
    updates.at('title');
    updates.at('title');
    updates.ready();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('tells the match on screen who plays it', () => {
    for (const players of ['single', 'two'] as const) {
      const { updates, notify } = policy();
      updates.at('match', players);
      updates.ready();
      expect(notify).toHaveBeenCalledWith(players);
    }
  });

  it('does nothing when there is none', () => {
    const { updates, reload, notify } = policy();
    updates.at('match');
    updates.at('title');
    expect(reload).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});

/** The offer last made or taken away. */
const offered = (offer: ReturnType<typeof policy>['offer']) => offer.mock.lastCall?.[0] as UpdateOffer | null;

describe('a new version on the result screen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('counts down against the computer, then reloads once', () => {
    const { updates, reload, offer } = policy();
    updates.at('match');
    updates.ready();
    updates.at('result');
    for (let left = COUNTDOWN; left > 0; left--) {
      expect(offered(offer)?.seconds).toBe(left);
      expect(reload).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
    }
    expect(reload).toHaveBeenCalledTimes(1);
    offered(offer)!.update();
    updates.at('title');
    vi.advanceTimersByTime(RELOAD_WAIT - 1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(offered(offer)).not.toBeNull(); // still up, so nothing starts before the page is gone
  });

  it('only offers it to two players, who may play on', () => {
    const { updates, reload, offer, notify } = policy();
    updates.at('match');
    updates.ready();
    updates.at('result', 'two');
    expect(offered(offer)?.seconds).toBeNull();
    vi.advanceTimersByTime(60_000);
    updates.at('match');
    expect(offered(offer)).toBeNull();
    updates.at('result', 'two');
    expect(reload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    offered(offer)!.update();
    offered(offer)!.update();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  /** Two players with the button pressed; leaving brings up the title, as in the game. */
  function left(told: Promise<unknown> | null) {
    const all = policy();
    const { updates, leave, reload, offer } = all;
    leave.mockImplementation(() => {
      expect(reload).not.toHaveBeenCalled();
      updates.at('title');
      return told;
    });
    updates.at('match', 'two');
    updates.ready();
    updates.at('result', 'two');
    offered(offer)!.update();
    offered(offer)?.update();
    expect(leave).toHaveBeenCalledTimes(1);
    return all;
  }

  it('leaves the other device before the reload between two players', async () => {
    let tell = () => {};
    const { reload } = left(new Promise<void>((resolve) => (tell = resolve)));
    await vi.advanceTimersByTimeAsync(LEAVE_WAIT / 3);
    expect(reload).not.toHaveBeenCalled();
    tell();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['never settles', () => new Promise(() => {})],
    ['fails', () => Promise.reject(new Error('dead link'))],
  ])('reloads all the same when the leaving %s', async (_name, told) => {
    const { reload } = left(told());
    await vi.advanceTimersByTimeAsync(LEAVE_WAIT);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads at once when there is nobody to tell', () => {
    expect(left(null).reload).toHaveBeenCalledTimes(1);
  });

  it('keeps every way to a match closed while the leaving is under way', () => {
    const { lock, leave } = left(new Promise(() => {}));
    expect(lock.mock.calls).toEqual([[true]]);
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(leave.mock.invocationCallOrder[0]);
  });

  it('holds the update when a match is on after all as the leaving ends', async () => {
    const { updates, reload, notify, lock, offer } = left(new Promise(() => {}));
    updates.at('match', 'two');
    await vi.advanceTimersByTimeAsync(LEAVE_WAIT);
    expect(reload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith('two');
    expect(lock).toHaveBeenLastCalledWith(false);
    expect(offered(offer)).toBeNull();
    updates.at('title');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('has nobody to leave against the computer', () => {
    const { updates, leave, reload, offer } = policy();
    updates.at('match');
    updates.ready();
    updates.at('result');
    offered(offer)!.update();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
  });

  it('offers one that takes over while the result is up', () => {
    const { updates, reload, offer } = policy();
    updates.at('result');
    updates.ready();
    expect(offered(offer)?.seconds).toBe(COUNTDOWN);
    expect(reload).not.toHaveBeenCalled();
  });

  it('stops counting when the screen changes', () => {
    const { updates, reload, offer } = policy();
    updates.at('result');
    updates.ready();
    updates.at('match');
    expect(offered(offer)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    updates.at('title');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('a reload that does not happen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** What a page that is still here shows. */
  const unfinished = { seconds: null, failed: true };

  it('keeps the lock and, after its wait, offers to try again, with no reload of its own', () => {
    const { updates, reload, lock, offer } = policy();
    updates.ready();
    vi.advanceTimersByTime(RELOAD_WAIT - 1);
    expect(offer).not.toHaveBeenCalledWith(expect.objectContaining(unfinished));
    vi.advanceTimersByTime(1);
    expect(offered(offer)).toMatchObject(unfinished);
    vi.advanceTimersByTime(60_000);
    for (const next of ['title', 'result', 'title'] as const) updates.at(next);
    updates.ready();
    vi.advanceTimersByTime(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(lock).not.toHaveBeenCalledWith(false);
    expect(offered(offer)).toMatchObject(unfinished); // a change of screen leaves it up
  });

  it('asks again at the button, once, and waits as long before saying so again', () => {
    const { updates, reload, lock, offer, stayed } = policy();
    updates.ready();
    vi.advanceTimersByTime(RELOAD_WAIT);
    const retry = offered(offer)!;
    retry.update();
    retry.update();
    expect(reload).toHaveBeenCalledTimes(2);
    expect(offered(offer)).toBeNull();
    vi.advanceTimersByTime(RELOAD_WAIT - 1);
    expect(offered(offer)).toBeNull();
    expect(stayed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(offered(offer)).toMatchObject(unfinished);
    expect(stayed).toHaveBeenCalledTimes(2);
    expect(lock).not.toHaveBeenCalledWith(false);
  });

  it('asks again between two players without leaving a second time', async () => {
    const { updates, reload, leave, lock, offer } = policy();
    updates.at('match', 'two');
    updates.ready();
    updates.at('result', 'two');
    offered(offer)!.update();
    await vi.advanceTimersByTimeAsync(RELOAD_WAIT);
    expect(offered(offer)).toMatchObject(unfinished);
    offered(offer)!.update();
    expect(leave).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(lock).not.toHaveBeenCalledWith(false);
  });

  it('follows the same rule after a leaving that took its whole wait', async () => {
    const { updates, reload, leave, lock, offer } = policy();
    leave.mockImplementation(() => {
      updates.at('title');
      return new Promise(() => {});
    });
    updates.at('match', 'two');
    updates.ready();
    updates.at('result', 'two');
    offered(offer)!.update();
    await vi.advanceTimersByTimeAsync(LEAVE_WAIT + RELOAD_WAIT);
    expect(offered(offer)).toMatchObject(unfinished);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(lock).not.toHaveBeenCalledWith(false);
  });

  it('does not leave the bar of a download that failed meanwhile', () => {
    const { updates, busy } = policy();
    updates.ready();
    updates.found();
    updates.ready();
    busy.mockClear();
    updates.failed();
    expect(busy).toHaveBeenLastCalledWith(false);
  });
});

describe('every reload', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  type Policy = ReturnType<typeof policy>;
  const result = ({ updates }: Policy, players: 'single' | 'two' = 'single') => {
    updates.at('match', players);
    updates.ready();
    updates.at('result', players);
  };

  it.each<[string, (all: Policy) => void]>([
    ['on the title', ({ updates }) => updates.ready()],
    ['on the way to a menu', ({ updates }) => {
      updates.at('match');
      updates.ready();
      updates.at('title');
    }],
    ['at the end of the countdown', (all) => {
      result(all);
      vi.advanceTimersByTime(COUNTDOWN * 1000);
    }],
    ['at the button against the computer', (all) => {
      result(all);
      offered(all.offer)!.update();
    }],
    ['at the button between two', (all) => {
      result(all, 'two');
      offered(all.offer)!.update();
    }],
  ])('%s locks first, and stays locked on a page that stays, with no reload after it', (_name, bring) => {
    const all = policy();
    bring(all);
    expect(all.reload).toHaveBeenCalledTimes(1);
    expect(all.lock.mock.calls[0]).toEqual([true]);
    expect(all.lock.mock.invocationCallOrder[0]).toBeLessThan(all.reload.mock.invocationCallOrder[0]);
    expect(all.stayed).not.toHaveBeenCalled();
    for (const ms of [RELOAD_WAIT, 60_000 - RELOAD_WAIT]) {
      vi.advanceTimersByTime(ms);
      expect(all.lock).not.toHaveBeenCalledWith(false);
    }
    expect(all.reload).toHaveBeenCalledTimes(1);
    expect(all.stayed).toHaveBeenCalledTimes(1);
    expect(offered(all.offer)).toMatchObject({ seconds: null, failed: true });
  });

  it('is not brought by a countdown that a change of screen has ended', () => {
    const all = policy();
    result(all);
    all.updates.at('match');
    vi.advanceTimersByTime(30_000);
    expect(all.reload).not.toHaveBeenCalled();
    expect(all.lock).not.toHaveBeenCalled();
  });
});

describe('a new version being installed', () => {
  function installation(controlled: boolean) {
    const registration = Object.assign(new EventTarget(), { installing: null as (EventTarget & { state: string }) | null });
    const updates = { found: vi.fn(), installed: vi.fn(), failed: vi.fn() };
    watchInstalls(registration, () => controlled, updates);
    const start = () => {
      registration.installing = Object.assign(new EventTarget(), { state: 'installing' });
      registration.dispatchEvent(new Event('updatefound'));
      return registration.installing;
    };
    const become = (worker: EventTarget & { state: string }, state: string) => {
      worker.state = state;
      worker.dispatchEvent(new Event('statechange'));
    };
    return { ...updates, start, become };
  }

  it('is reported over an older one, and so is its failure', () => {
    const { found, failed, start, become } = installation(true);
    become(start(), 'redundant');
    expect([found.mock.calls.length, failed.mock.calls.length]).toEqual([1, 1]);
  });

  it('is no failure when it is replaced only after it was installed', () => {
    const { failed, start, become } = installation(true);
    const worker = start();
    become(worker, 'installed');
    start(); // the one that replaces it
    become(worker, 'redundant');
    expect(failed).not.toHaveBeenCalled();
  });

  it('is not reported on the first visit', () => {
    const { found, failed, start, become } = installation(false);
    become(start(), 'redundant');
    expect(found).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  });

  it('is also seen when it was under way already', () => {
    const worker = Object.assign(new EventTarget(), { state: 'installing' });
    const found = vi.fn();
    const updates = { found, installed: vi.fn(), failed: vi.fn() };
    watchInstalls(Object.assign(new EventTarget(), { installing: worker }), () => true, updates);
    expect(found).toHaveBeenCalledTimes(1);
  });

  /** The watcher with the policy behind it. */
  function watched() {
    const all = policy();
    const registration = Object.assign(new EventTarget(), { installing: null as (EventTarget & { state: string }) | null });
    watchInstalls(registration, () => true, all.updates);
    const start = () => {
      registration.installing = Object.assign(new EventTarget(), { state: 'installing' });
      registration.dispatchEvent(new Event('updatefound'));
      return registration.installing;
    };
    const become = (worker: EventTarget & { state: string }, state: string) => {
      worker.state = state;
      worker.dispatchEvent(new Event('statechange'));
    };
    return { ...all, start, become };
  }

  it('ends its bar when the download is done, taken over or not', () => {
    const { busy, start, become } = watched();
    become(start(), 'installed');
    expect(busy).toHaveBeenLastCalledWith(false);
  });

  it('leaves no bar and no offer when it is dropped before it takes over, and a later one shows anew', () => {
    const { updates, busy, offer, reload, notify, start, become } = watched();
    updates.at('result');
    const worker = start();
    become(worker, 'installed');
    become(worker, 'redundant');
    expect(busy).toHaveBeenLastCalledWith(false);
    expect(offer.mock.calls.filter(([made]) => made !== null)).toEqual([]);
    updates.at('title');
    expect(reload).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    start();
    expect(busy).toHaveBeenLastCalledWith(true);
  });

  it('keeps the bar of a newer one when the one it replaces is dropped', () => {
    const { busy, start, become } = watched();
    const older = start();
    become(older, 'installed');
    start();
    become(older, 'redundant');
    expect(busy).toHaveBeenLastCalledWith(true);
  });

  it('ends its bar once the version has taken over, also that of a later one', () => {
    const { updates, busy } = policy();
    updates.found();
    updates.failed();
    expect(busy.mock.calls).toEqual([[true], [false]]);
    updates.at('match');
    updates.found();
    updates.ready();
    expect(busy).toHaveBeenLastCalledWith(false);
    updates.found();
    updates.failed();
    expect(busy).toHaveBeenLastCalledWith(false);
    updates.found();
    updates.ready(); // a later one that takes over too
    expect(busy).toHaveBeenLastCalledWith(false);
  });
});

describe('looking for one', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('checks at start, on return and on a timer, and ignores failures', async () => {
    const update = vi.fn(() => Promise.reject(new TypeError('offline')));
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    const view = new EventTarget();
    checkForUpdates({ update }, page, view);
    expect(update).toHaveBeenCalledTimes(1);
    page.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenCalledTimes(1);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    view.dispatchEvent(new Event('pageshow'));
    await vi.advanceTimersByTimeAsync(CHECK_EVERY); // an unhandled rejection would fail the run
    expect(update).toHaveBeenCalledTimes(4);
  });
});
