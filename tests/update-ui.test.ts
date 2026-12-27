import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang, t } from '../src/i18n';
import { COUNTDOWN, createUpdatePolicy, RELOAD_WAIT, type UpdateActions } from '../src/pwa/update';
import { createUi, type OverlayHandlers } from '../src/ui';
import { markUpdated, takeUpdated } from '../src/ui/updated';
import { install } from './fakedom';
import { sheet } from './sheet';

vi.mock('../src/ui/record', () => ({ loadRecord: () => ({ wins: 0, losses: 0 }), addResult: () => ({ wins: 1, losses: 0 }) }));

/** The connection screens stand still here; `link` hands them one, as a scan or a paste would in the end. */
const pairing = vi.hoisted(() => ({ link: null as ((link: unknown) => void) | null }));
vi.mock('../src/ui/pairing', () => ({
  createPairing: (_role: string, onLink: (link: unknown) => void) => {
    pairing.link = onLink;
    return { render: () => {}, stop: () => {} };
  },
}));

/** The overlay with the update policy behind it, as main.ts wires them. */
function load() {
  const page = install();
  setLang('en-US');
  const handlers = {
    onStart: vi.fn(), onRestart: vi.fn(), onResultMenu: vi.fn(), onQuit: vi.fn(), onMute: vi.fn(),
    pairing: { onPairing: vi.fn(), onLink: vi.fn() },
    audio: {
      sound: { volume: () => 50, setVolume: () => {}, sample: () => {} },
      music: { on: () => true, setOn: () => {}, volume: () => 50, setVolume: () => {} },
    },
  };
  const ui = createUi(page.root as unknown as HTMLElement, handlers as unknown as OverlayHandlers);
  const reload = vi.fn();
  const actions: UpdateActions = { reload, notify: vi.fn(), leave: () => null, lock: ui.lock, busy: ui.updating, offer: ui.offerUpdate, stayed: () => {} };
  const updates = createUpdatePolicy(actions);
  const one = (name: string) => page.root.all(name)[0];
  const press = (name: string) => void page.click(one(name));
  const bar = () => !one('raf-updating').hidden;
  const box = () => one('raf-update');
  const result = () => ui.showResult('player', [], { vehicle: 'howitzer', shell: 'shell' });
  return { page, ui, updates, handlers, reload, one, press, bar, box, result };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the bar of an update', () => {
  it('runs over the menus from its discovery, and never over a match', () => {
    const { ui, updates, bar, one } = load();
    ui.showTitle();
    expect(bar()).toBe(false);
    updates.found();
    expect(bar()).toBe(true);
    expect(one('raf-updating').textContent).toBe('Updating…');
    setLang('zh-TW');
    expect(one('raf-updating').textContent).toBe('正在更新…');
    ui.showHud();
    updates.at('match');
    expect(bar()).toBe(false);
    ui.showTitle();
    expect(bar()).toBe(true);
    updates.failed();
    expect(bar()).toBe(false);
  });
});

describe('the bar once the version has taken over', () => {
  it('is gone from the result, which says that the version is ready', () => {
    const { ui, updates, bar, box, result } = load();
    ui.showHud();
    updates.at('match');
    updates.found();
    updates.ready();
    result();
    updates.at('result');
    expect(bar()).toBe(false);
    expect(box().hidden).toBe(false);
  });
});

describe('the room for the bar', () => {
  const rules = [...sheet().replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)];
  /** The classes a selector asks for, which is its weight here: none of these has an id or an element. */
  const weight = (selector: string) => selector.match(/\.[\w-]+|\[[^\]]*\]/g)?.length ?? 0;
  const selectors = (list: string) => list.split(/,(?![^(]*\))/).map((s) => s.trim());

  it('is given by a rule that no other padding of a menu or pairing screen outweighs', () => {
    const [bar] = rules.filter(([, list]) => list.includes('.raf-updating:not([hidden])'));
    expect(bar[2]).toMatch(/padding-top: calc\(var\(--safe-t\) \+ 26px\)/);
    const upright = selectors(bar[1]).find((s) => s.startsWith('.raf-upright '))!;
    // The rules that pad a screen itself, not something on it.
    const screens = rules
      .filter(([rule, , body]) => rule !== bar[0] && /(^|[;\s])padding(-top)?:/.test(body))
      .flatMap(([, list]) => selectors(list))
      .filter((s) => /\.raf-(screen|pairing|title|result|select|awards|versus)(:[\w-]+(\([^)]*\))?)*$/.test(s));
    expect(screens).toContain('.raf-upright .raf-pairing:has(> .raf-qr)');
    for (const selector of screens) expect(weight(upright), selector).toBeGreaterThan(weight(selector));
  });
});

describe('how long a message stays', () => {
  it('is longer for one that asks for it, fade included, and as ever for the others', () => {
    const { ui, page } = load();
    ui.toast('Updated to 9.9.9 · 2030-01-01 00:00', 'page', 4500);
    ui.toast('Updated to 9.9.9 · 2030-01-01 00:00', 'page');
    const [long, usual] = page.root.all('raf-toast');
    expect(long.style.animationDuration).toBe('4500ms');
    expect(usual.style.animationDuration).toBeUndefined();
    vi.advanceTimersByTime(4499);
    expect(page.root.all('raf-toast')).toContain(long);
    vi.advanceTimersByTime(1);
    expect(page.root.all('raf-toast')).not.toContain(long);
  });
});

describe('the result screen with a new version waiting', () => {
  function finished(mode: 'single' | 'two' = 'single') {
    const loaded = load();
    const { ui, updates, result } = loaded;
    ui.showHud(mode === 'two');
    updates.at('match');
    updates.ready();
    const on = { onRematch: vi.fn(), onChange: vi.fn(), onLeave: vi.fn() };
    if (mode === 'two') ui.versus.showVersusResult({ won: true, record: { wins: 1, losses: 0 }, earned: [] }, on);
    else result();
    updates.at('result', mode);
    return { ...loaded, on };
  }

  it('says so, counts down the seconds and updates by itself', () => {
    const { reload, box, one, page } = finished();
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      expect(box().textContent).toBe(t('update.ready') + t('update.countdown', { seconds: COUNTDOWN }) + t('update.now'));
    }
    setLang('en-US');
    const now = one('raf-update-now');
    vi.advanceTimersByTime(1000);
    expect(one('raf-update-left').textContent).toBe(`Updating in ${COUNTDOWN - 1} s`);
    expect(page.root.all('raf-update-now')).toEqual([now]); // the same button, so a press on it holds
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(COUNTDOWN * 1000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('updates at its button', () => {
    const { reload, press } = finished();
    press('raf-update-now');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([['next battle', 0], ['change of vehicle', 1], ['title', 2]])('lets the update win over the %s', (_name, at) => {
    const { reload, handlers, one, page } = finished();
    const buttons = one('raf-result-row').children;
    page.click(buttons[at]);
    page.click(buttons[0]); // nor does a second press start anything
    expect(reload).toHaveBeenCalledTimes(1);
    expect(handlers.onStart).not.toHaveBeenCalled();
    expect(handlers.onRestart).not.toHaveBeenCalled();
    expect(handlers.onResultMenu).not.toHaveBeenCalled();
    expect(one('raf-result')).toBeDefined();
  });

  it('only offers it to two players, who may play on', () => {
    const { reload, press, one, on } = finished('two');
    expect(one('raf-update-left').hidden).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    press('raf-change');
    expect(on.onChange).toHaveBeenCalledTimes(1);
    press('raf-update-now');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('has no notice, and buttons as ever, without one', () => {
    const { ui, handlers, result, box, page, one } = load();
    ui.showHud();
    result();
    expect(box().hidden).toBe(true);
    expect(page.root.all('raf-update-now')).toEqual([]);
    page.click(one('raf-change'));
    expect(handlers.onResultMenu).toHaveBeenLastCalledWith(true);
    page.click(one('raf-screen').all('raf-back')[0]);
    expect(handlers.onResultMenu).toHaveBeenLastCalledWith(false);
    page.click(one('raf-result-row').children[0]);
    expect(handlers.onStart).toHaveBeenCalledWith('howitzer', 'shell');
  });
});

describe('the awards of a result', () => {
  const EARNED = ['mode.easy.wins', 'use.shell.shell', 'use.shell.lance', 'use.shell.boulder', 'use.vehicle.howitzer']
    .map((id) => ({ id, level: 1 }));

  it.each(['single', 'two'] as const)('scroll in their own box, with the notice and the buttons outside it, for %s', (mode) => {
    const { ui, updates, one } = load();
    ui.showHud(mode === 'two');
    updates.at('match');
    updates.ready();
    const on = { onRematch: vi.fn(), onChange: vi.fn(), onLeave: vi.fn() };
    if (mode === 'two') ui.versus.showVersusResult({ won: true, record: { wins: 1, losses: 0 }, earned: EARNED }, on);
    else ui.showResult('player', EARNED, { vehicle: 'howitzer', shell: 'shell' });
    const awards = one('raf-result-awards');
    const list = one('raf-result-list');
    expect(list.parent).toBe(awards);
    expect(list.all('raf-earned')).toHaveLength(EARNED.length);
    // The heading stays over what scrolls; the notice and the buttons are beside the box, not in it.
    expect(list.all().some((n) => n.tag === 'h3')).toBe(false);
    for (const name of ['raf-update', 'raf-result-row']) {
      expect(one(name).parent).toBe(one('raf-result'));
      expect(awards.contains(one(name))).toBe(false);
    }
  });

  it('give up their room first and show that there is more, as the stylesheet has it on every screen', () => {
    const css = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    /** The body of the first rule for just this selector, outside any media query. */
    const rule = (selector: string) => {
      const top = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
      return [...top.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, s]) => s.trim() === selector).map((m) => m[2]).join('');
    };
    expect(rule('.raf-result-awards')).toMatch(/min-height: \d+px/);
    const list = rule('.raf-result-list');
    expect(list).toMatch(/min-height: 0;/);
    expect(list).toMatch(/overflow-y: auto;/);
    expect(list).toMatch(/overscroll-behavior: contain;/);
    expect(list).toMatch(/touch-action: pan-y;/);
    expect(list).toMatch(/[^-]mask-image: linear-gradient/);
    expect(list).toMatch(/-webkit-mask-image: linear-gradient/);
  });
});

describe('while the page is about to be loaded anew', () => {
  /** A vehicle or shell card, by the name on it. */
  const card = ({ one }: ReturnType<typeof load>, name: string) => (
    // The HUD has cards of its own.
    one('raf-screen').all('raf-card').filter((c) => c.textContent.startsWith(name)).at(-1)!
  );

  it('the title does not lead on', () => {
    const { ui, page, one } = load();
    ui.showTitle();
    ui.lock(true);
    page.click(one('raf-start'));
    page.click(one('raf-to-versus'));
    vi.advanceTimersByTime(2000);
    expect(one('raf-select')).toBeUndefined();
    expect(one('raf-versus')).toBeUndefined();
    ui.lock(false);
    page.click(one('raf-start'));
    vi.advanceTimersByTime(2000);
    expect(one('raf-select')).toBeDefined();
  });

  it('neither a vehicle nor a shell can be picked', () => {
    const loaded = load();
    const { ui, page, one, handlers, result } = loaded;
    ui.showHud();
    result();
    page.click(one('raf-change'));
    ui.lock(true);
    page.click(card(loaded, 'Howitzer'));
    expect(card(loaded, 'Howitzer')).toBeDefined(); // still the vehicles
    ui.lock(false);
    page.click(card(loaded, 'Howitzer'));
    ui.lock(true);
    page.click(card(loaded, 'Shell'));
    expect(handlers.onStart).not.toHaveBeenCalled();
    ui.lock(false);
    page.click(card(loaded, 'Shell'));
    expect(handlers.onStart).toHaveBeenCalledWith('howitzer', 'shell');
  });

  it('a result starts neither the next battle nor a change of vehicle', () => {
    const { ui, page, one, handlers, result } = load();
    ui.showHud();
    result();
    ui.lock(true);
    const [next, change] = one('raf-result-row').children;
    page.click(next);
    page.click(change);
    expect(handlers.onStart).not.toHaveBeenCalled();
    expect(handlers.onResultMenu).not.toHaveBeenCalled();
    expect(one('raf-result')).toBeDefined();
    ui.lock(false);
    page.click(next);
    expect(handlers.onStart).toHaveBeenCalledTimes(1);
  });

  it('a result of two players starts neither a rematch nor new picks', () => {
    const { ui, page, one } = load();
    ui.showHud(true);
    const on = { onRematch: vi.fn(), onChange: vi.fn(), onLeave: vi.fn() };
    ui.versus.showVersusResult({ won: true, record: { wins: 1, losses: 0 }, earned: [] }, on);
    ui.lock(true);
    const [rematch, change] = one('raf-result-row').children;
    page.click(rematch);
    page.click(change);
    expect(on.onRematch).not.toHaveBeenCalled();
    expect(on.onChange).not.toHaveBeenCalled();
    ui.lock(false);
    page.click(rematch);
    page.click(change);
    expect(on.onRematch).toHaveBeenCalledTimes(1);
    expect(on.onChange).toHaveBeenCalledTimes(1);
  });

  it.each([['host', 0], ['join', 1]])('the two-player screen does not %s', (_name, at) => {
    const { ui, page, one, handlers } = load();
    ui.showTwoPlayers([]);
    handlers.pairing.onPairing.mockClear();
    ui.lock(true);
    page.click(one('raf-screen').all('raf-primary')[at]);
    expect(one('raf-pairing')).toBeUndefined();
    ui.lock(false);
    page.click(one('raf-screen').all('raf-primary')[at]);
    expect(one('raf-pairing')).toBeDefined();
    expect(handlers.pairing.onPairing).toHaveBeenCalledTimes(1);
  });

  it('a link from a scan or a paste is closed, not played', () => {
    const { ui, handlers } = load();
    ui.showPairing('guest');
    ui.lock(true);
    const link = { close: vi.fn() };
    pairing.link!(link);
    expect(link.close).toHaveBeenCalledTimes(1);
    expect(handlers.pairing.onLink).not.toHaveBeenCalled();
    ui.lock(false);
    ui.showPairing('guest');
    pairing.link!(link);
    expect(handlers.pairing.onLink).toHaveBeenCalledTimes(1);
  });

});

describe('a page that is still here after the reload was asked for', () => {
  type Loaded = ReturnType<typeof load>;
  const card = ({ one }: Loaded, name: string) => (
    one('raf-screen').all('raf-card').filter((c) => c.textContent.startsWith(name)).at(-1)!
  );
  /** The buttons of the notice that are on show. */
  const retries = ({ page }: Loaded) => page.root.all('raf-update-retry').filter((node) => {
    for (let at: typeof node | null = node; at; at = at.parent) if (at.hidden) return false;
    return true;
  });

  /** Each brings up a menu with the reload asked for, and says how to try what starts a match there. */
  const menus: [string, (all: Loaded) => () => void][] = [
    ['the title', ({ ui, updates, page, one }) => {
      ui.showTitle();
      updates.ready();
      return () => {
        page.click(one('raf-start'));
        page.click(one('raf-to-versus'));
        vi.advanceTimersByTime(2000);
        expect(one('raf-select')).toBeUndefined();
        expect(one('raf-versus')).toBeUndefined();
      };
    }],
    ['a shell picker', (all) => {
      const { ui, updates, page, one, handlers } = all;
      ui.showTitle();
      page.click(one('raf-start'));
      page.click(card(all, 'Howitzer'));
      updates.ready();
      return () => {
        page.click(card(all, 'Shell'));
        expect(handlers.onStart).not.toHaveBeenCalled();
        expect(card(all, 'Shell')).toBeDefined();
      };
    }],
    ['a result', (all) => {
      const { ui, updates, page, one, handlers, result } = all;
      ui.showHud();
      updates.at('match');
      updates.ready();
      result();
      updates.at('result');
      page.click(one('raf-update-now'));
      return () => {
        const [next] = one('raf-result-row').children;
        page.click(next);
        expect(handlers.onStart).not.toHaveBeenCalled();
        expect(one('raf-result')).toBeDefined();
      };
    }],
    ['the two-player menu', ({ ui, updates, page, one, handlers }) => {
      updates.ready();
      ui.showTwoPlayers([]);
      handlers.pairing.onPairing.mockClear();
      return () => {
        for (const button of one('raf-screen').all('raf-primary')) page.click(button);
        expect(one('raf-pairing')).toBeUndefined();
        expect(handlers.pairing.onPairing).not.toHaveBeenCalled();
      };
    }],
  ];

  it.each(menus)('says so on %s at 3 s, stays locked, and tries again only when asked', (_name, bring) => {
    const all = load();
    const { page, reload } = all;
    const tryEntries = bring(all);
    const asked = Date.now();
    expect(reload).toHaveBeenCalledTimes(1);
    tryEntries(); // on the title it takes 2 s
    vi.advanceTimersByTime(RELOAD_WAIT - 1 - (Date.now() - asked));
    expect(retries(all)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(retries(all)).toHaveLength(1);
    tryEntries();
    vi.advanceTimersByTime(60_000);
    tryEntries();
    expect(reload).toHaveBeenCalledTimes(1);
    const [retry] = retries(all);
    page.click(retry); // works while everything else is locked
    expect(reload).toHaveBeenCalledTimes(2);
    expect(retries(all)).toEqual([]);
    tryEntries();
  });

  it('closes a link that a scan or a paste brings', () => {
    const { ui, updates, handlers } = load();
    ui.showPairing('guest');
    updates.ready();
    vi.advanceTimersByTime(60_000);
    const link = { close: vi.fn() };
    pairing.link!(link);
    expect(link.close).toHaveBeenCalledTimes(1);
    expect(handlers.pairing.onLink).not.toHaveBeenCalled();
  });

  it('words the notice in both languages, wherever the player goes, and never over a match', () => {
    const all = load();
    const { ui, updates, result } = all;
    ui.showTitle();
    updates.ready();
    vi.advanceTimersByTime(RELOAD_WAIT);
    const said = () => retries(all)[0].parent!.textContent;
    expect(said()).toBe('Update did not finishTry again');
    setLang('zh-TW');
    expect(said()).toBe('更新未完成再試一次');
    setLang('en-US');
    ui.showHud();
    expect(retries(all)).toEqual([]);
    result();
    expect(said()).toBe('Update did not finishTry again');
    for (const open of [() => ui.showTitle(), () => ui.showTwoPlayers([])]) {
      open();
      expect(retries(all)).toHaveLength(1);
      expect(said()).toBe('Update did not finishTry again');
    }
  });

  it('has room under the menu that scrolls, in a layer of no number of its own', () => {
    const css = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.raf-screen:has\(~ \.raf-update-dock:not\(\[hidden\]\)\)[^{}]*\{[^}]*padding-bottom: calc\(var\(--safe-b\) \+ \d+px\)/);
    for (const [, body] of css.matchAll(/\.raf-update-dock[^{}]*\{([^{}]*)\}/g)) expect(body).not.toMatch(/z-index: \d/);
  });
});

describe('the word that a page was loaded for a new version', () => {
  it('is given once', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    });
    expect(takeUpdated()).toBe(false);
    markUpdated();
    expect(takeUpdated()).toBe(true);
    expect(takeUpdated()).toBe(false);
  });

  it('is left out where storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(markUpdated).not.toThrow();
    expect(takeUpdated()).toBe(false);
  });
});
