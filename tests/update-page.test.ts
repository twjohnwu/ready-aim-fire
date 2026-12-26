import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLang } from '../src/i18n';
import { RELOAD_WAIT } from '../src/pwa/update';

/** The entry point on stand-ins for the game and the service worker. */
const seen = vi.hoisted(() => ({
  toasts: [] as string[],
  lasts: [] as (number | undefined)[],
  onScreen: null as ((screen: string, players?: string) => void) | null,
  updates: null as { ready(): void } | null,
  offer: null as { failed?: boolean; update(): void } | null,
}));

vi.mock('../src/game/game', () => ({
  startGame: (_canvas: unknown, _root: unknown, onScreen: (screen: string) => void) => {
    seen.onScreen = onScreen;
    onScreen('title'); // before the page has what it can show
    const toast = (text: string, ms?: number) => {
      seen.toasts.push(text);
      seen.lasts.push(ms);
    };
    return { toast, updating: () => {}, offerUpdate: (offer: typeof seen.offer) => void (seen.offer = offer), lock: () => {}, leave: () => null };
  },
}));
vi.mock('../src/pwa/register', () => ({
  registerUpdates: (updates: { ready(): void }) => void (seen.updates = updates),
}));

const store = new Map<string, string>();

/** A page load; returns what it said. */
async function load(reload = () => {}, lang = 'en-US'): Promise<string[]> {
  vi.resetModules();
  seen.toasts = [];
  seen.lasts = [];
  vi.stubGlobal('window', { location: { reload } });
  vi.stubGlobal('document', { querySelector: () => ({}), documentElement: {} });
  vi.stubGlobal('navigator', { language: 'en-US' });
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} });
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  await import('../src/main');
  return seen.toasts;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  store.clear();
});

describe('the title after an update', () => {
  it('says the version once, and nothing after a plain load', async () => {
    setLang('en-US');
    const reload = vi.fn();
    expect(await load(reload)).toEqual([]);
    seen.updates!.ready();
    expect(reload).toHaveBeenCalledTimes(1);
    const { versionLine } = await import('../src/ui/menus');
    expect(versionLine()).not.toBe('');
    expect(await load()).toEqual([`Updated to ${versionLine()}`]);
    expect(seen.lasts[0]).toBeGreaterThanOrEqual(4000);
    expect(await load()).toEqual([]);
  });
});

describe('a reload that does not come', () => {
  it('leaves no word for the next plain load, and a retry that comes is told once', async () => {
    setLang('en-US');
    vi.useFakeTimers();
    const reload = vi.fn(); // called off: the page stays
    await load(reload);
    seen.updates!.ready();
    expect(store.size).toBe(1);
    vi.advanceTimersByTime(RELOAD_WAIT);
    expect(store.size).toBe(0);
    expect(await load()).toEqual([]);

    await load(reload);
    seen.updates!.ready();
    vi.advanceTimersByTime(RELOAD_WAIT);
    expect(seen.offer?.failed).toBe(true);
    seen.offer!.update(); // the next try, which comes
    expect(store.size).toBe(1);
    expect(reload).toHaveBeenCalledTimes(3);
    const { versionLine } = await import('../src/ui/menus');
    expect(await load()).toEqual([`Updated to ${versionLine()}`]);
    expect(await load()).toEqual([]);
  });
});

describe('the word during a match that a new version waits', () => {
  it.each([
    ['en-US', 'single', 'New version ready: it updates after this match'],
    ['en-US', 'two', 'New version: “Update now” after the match'],
    ['zh-TW', 'single', '新版本已就緒：本場結束後更新'],
    ['zh-TW', 'two', '新版本：本場結束後可按「立即更新」'],
  ])('is true in %s for a %s match', async (lang, players, words) => {
    const toasts = await load(undefined, lang);
    seen.onScreen!('match', players);
    seen.updates!.ready();
    expect(toasts).toEqual([words]);
    expect(seen.lasts).toEqual([undefined]); // as long as any other message
  });
});
