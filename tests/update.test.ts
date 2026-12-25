import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_EVERY, checkForUpdates, createUpdatePolicy } from '../src/pwa/update';

function policy() {
  const actions = { reload: vi.fn(), notify: vi.fn() };
  return { ...actions, updates: createUpdatePolicy(actions) };
}

describe('a new version', () => {
  it('reloads once outside a match', () => {
    for (const screen of ['title', 'result'] as const) {
      const { updates, reload, notify } = policy();
      updates.at(screen);
      updates.ready();
      updates.ready();
      updates.at('title');
      expect(reload).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
    }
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

  it('does nothing when there is none', () => {
    const { updates, reload, notify } = policy();
    updates.at('match');
    updates.at('title');
    expect(reload).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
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
