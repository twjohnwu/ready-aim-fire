// @ts-expect-error: this project has no types for Node
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang, TABLES, type Lang, type MessageKey } from '../src/i18n';
import { SHOW_MS } from '../src/ui/art';
import { button } from '../src/ui/dom';
import { createMenus, type Menus } from '../src/ui/menus';
import { createSettings } from '../src/ui/settings';

vi.mock('../src/ui/pairing', () => ({ createPairing: () => ({ render: () => {}, stop: () => {} }) }));

/** As much of an element as the title screen and the panels touch. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  innerHTML = '';
  hidden = false;
  disabled = false;
  value = '';
  scrollTop = 0;
  style = { setProperty: () => {} };
  attributes: Record<string, string> = {};
  private text = '';
  constructor(readonly tag: string) {
    super();
  }
  classList = {
    toggle: (name: string, on: boolean) => {
      this.className = [...this.classes().filter((n) => n !== name), ...(on ? [name] : [])].join(' ');
    },
  };
  classes = () => this.className.split(' ');
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = [];
  }
  appendChild(child: Node): void {
    this.children.push(child);
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  }
  matches = () => true;
  focus(): void {
    focused = this;
  }
  all(name: string): Node[] {
    const own = this.classes().includes(name) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
}

let focused: Node | null;
let still: boolean; // prefers-reduced-motion
let installMode: string;
let root: Node;
let menus: Menus;
const onPairing = vi.fn();
const onToggle = vi.fn();
const onInstall = vi.fn();

const one = (name: string) => root.all(name)[0];
/** As the keyboard and a finger both end on a button. */
const click = (node: Node) => void node.dispatchEvent(Object.assign(new Event('click'), { detail: 0 }));
const text = (key: MessageKey, lang: Lang = 'en-US') => TABLES[lang][key];
const nameOf = (node: Node) => node.attributes['aria-label'] ?? node.textContent;
const screen = () => one('raf-screen');
const dialog = () => one('raf-levels');
const open = () => root.all('raf-confirm').filter((n) => !n.hidden);

beforeEach(() => {
  vi.useFakeTimers();
  still = false;
  focused = null;
  installMode = 'none';
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    setTimeout, clearTimeout, matchMedia: (query: string) => ({ matches: query.includes('reduced-motion') && still }),
  }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('document', { createElement: (tag: string) => new Node(tag) });
  setLang('en-US');
  onPairing.mockClear();
  onToggle.mockClear();
  onInstall.mockClear();
  root = new Node('div');
  const parent = root as unknown as HTMLElement;
  const installer = { mode: () => installMode, install: onInstall } as never;
  menus = createMenus(parent, () => {}, () => {}, installer, { onPairing, onLink: () => {} });
  const nothing = () => {};
  createSettings(parent, button('raf-tool raf-settings', '', parent), {
    audio: {
      sound: { volume: () => 50, setVolume: nothing, sample: nothing },
      music: { on: () => true, setOn: nothing, volume: () => 50, setVolume: nothing },
    },
    onMute: nothing, onFullscreen: null, onDirection: nothing, onToggle, busy: () => menus.busy(),
  });
  menus.showTitle();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Not through Vite, which gives tests an empty stylesheet.
const sheet: string = readFileSync(new URL('../src/ui/ui.css', import.meta.url), 'utf8');

/** The rules of the stylesheet, also those for some screens only, as selectors and declarations. */
const RULES = [...sheet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => {
  const declared = Object.fromEntries(body.split(';').filter((d) => d.includes(':')).map((d) => {
    const colon = d.indexOf(':');
    return [d.slice(0, colon).trim(), d.slice(colon + 1).trim()];
  }));
  return selectors.split(/,(?![^(]*\))/).map((selector) => ({ selector: selector.trim(), declared }));
});
const styleOf = (selector: string): Record<string, string> =>
  Object.assign({}, ...RULES.filter((r) => r.selector === selector).map((r) => r.declared));

/** The groups of a button's picture. */
const groups = (name: string) => [...one(name).all('raf-art')[0].innerHTML.matchAll(/<g class="([^"]*)"/g)].map((m) => m[1]);

/** Each drawn button that leaves the title once its show is over, and how often it has acted. */
const LEAVING: [string, () => number][] = [
  ['raf-start', () => Number(screen().classes().includes('raf-select'))],
  ['raf-duel', () => onPairing.mock.calls.length],
];
/** The gear stays where it is, and does not wait. */
const DRAWN: [string, () => number][] = [...LEAVING, ['raf-settings', () => onToggle.mock.calls.length]];

/** The stylesheet without what is only for those who do not mind motion, and that part of it. */
const [CALM, MOTION] = (() => {
  const start = sheet.indexOf('@media (prefers-reduced-motion: no-preference) {');
  const end = sheet.indexOf('\n}\n', start);
  return [sheet.slice(0, start) + sheet.slice(end), sheet.slice(start, end)];
})();

describe('the drawn buttons', () => {
  it.each([
    ['raf-start', 'menu.start', ['raf-bare', 'raf-primary']],
    ['raf-duel', 'pvp.menu', ['raf-to-versus']],
    ['raf-to-awards', 'menu.awards', ['raf-bare', 'raf-tool', 'raf-corner']],
    ['raf-settings', 'tool.settings', ['raf-bare', 'raf-tool']],
    ['raf-info', 'levels.title', []],
  ] as [string, MessageKey, string[]][])('%s has a picture, its name in both languages and the classes of its sound', (name, key, classes) => {
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      const node = one(name);
      expect(node.tag).toBe('button');
      expect(nameOf(node)).toBe(text(key, lang));
      expect(node.classes()).toEqual(expect.arrayContaining(classes));
      for (const other of ['raf-primary', 'raf-yes', 'raf-back', 'raf-no', 'raf-leave', 'raf-mode', 'raf-fire']) {
        expect(node.classes().includes(other)).toBe(classes.includes(other)); // another sound
      }
      expect(node.all('raf-art')[0].innerHTML).toMatch(/^<svg .*aria-hidden="true".*<rect /);
    }
  });

  it.each(['raf-start', 'raf-to-awards', 'raf-settings'])('%s is seen without the box of a button', (name) => {
    const plain = { border: '0', background: 'none', 'box-shadow': 'none' };
    expect(styleOf('.raf-bare')).toMatchObject(plain);
    expect(styleOf('.raf-bare:active:not(:disabled)')).toMatchObject(plain);
    // Nothing that comes later or weighs more draws one again.
    const last = Math.max(...RULES.flatMap((r, i) => (r.selector.startsWith('.raf-bare') ? [i] : [])));
    const own = one(name).classes();
    RULES.forEach(({ selector, declared }, i) => {
      const target = selector.split(/[\s>~+]+/).pop()!;
      const classes = [...target.replace(/:.*/, '').matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
      if (classes.length === 0 || !classes.every((c) => own.includes(c)) || target.includes(':focus-visible')) return;
      if (i < last && /^\.[\w-]+(:active:not\(:disabled\))?$/.test(selector)) return; // .raf-btn and the like, overruled
      for (const [property, value] of Object.entries(declared)) {
        if (/^(background|border(?!-radius)|box-shadow)/.test(property)) expect(`${selector} ${value}`).toMatch(/ (none|0)$/);
      }
    });
  });

  it('show where the keyboard is, also those without a box', () => {
    expect(styleOf('.raf-bare:focus-visible').outline).toMatch(/^3px solid #/);
  });

  it('cross a wrench and a screwdriver behind the gear', () => {
    expect(groups('raf-settings')).toEqual(['raf-wrench', 'raf-screwdriver', 'raf-gear']); // the last is in front
    const lean = (tool: string) => styleOf(tool)['--lean'];
    expect([lean('.raf-wrench'), lean('.raf-screwdriver')]).toEqual(['-45deg', '45deg']);
    for (const tool of ['.raf-wrench', '.raf-screwdriver']) {
      expect(CALM).toMatch(new RegExp(`\\${tool}[^{}]*\\{[^}]*opacity: 0;`)); // at rest only the gear
      expect(styleOf(`.raf-open ${tool}`)).toMatchObject({ opacity: '1', transform: 'rotate(var(--lean)) scale(1)' });
    }
  });

  it('swing the tools of the gear only where motion is welcome', () => {
    for (const part of ['.raf-wrench', '.raf-screwdriver', '.raf-gear']) {
      expect(MOTION).toMatch(new RegExp(`\\${part}[^{}]*\\{[^}]*transition: transform var\\(--show\\)`));
      const moved = [...CALM.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(([, selector]) => selector.includes(part));
      for (const [, selector, body] of moved) expect(body, selector).not.toMatch(/transition|animation/);
    }
  });

  it('keep the open gear over the backdrop and the panel of Settings', () => {
    const height = (selector: string) => Number(styleOf(selector)['z-index']);
    expect(height('.raf-settings-dialog::before')).toBeGreaterThanOrEqual(height('.raf-confirm'));
    expect(height('.raf-settings.raf-open')).toBeGreaterThan(height('.raf-settings-dialog::before'));
    expect(height('.raf-settings-panel')).toBeGreaterThan(height('.raf-settings-dialog::before'));
    expect(height('.raf-settings.raf-open')).toBeGreaterThan(height('.raf-settings-panel'));
    // The other tools have no height of their own: they stay under the backdrop.
    for (const selector of ['.raf-tool', '.raf-btn', '.raf-bare']) expect(styleOf(selector)).not.toHaveProperty('z-index');
    // Neither of the boxes around them holds them in a layer of its own.
    expect(styleOf('.raf-settings-dialog')['z-index']).toBe('auto');
    for (const selector of ['.raf-tools', '.raf-screen:not([hidden]) ~ .raf-tools']) {
      for (const property of ['z-index', 'transform', 'opacity', 'filter', 'isolation']) expect(styleOf(selector)).not.toHaveProperty(property);
    }
  });

  it('start the panel of Settings below the gear, which covers none of it', () => {
    const px = (value: string) => Number(/(-?\d+)px\)?$/.exec(value)![1]);
    const reserved = styleOf('.raf-settings-dialog')['padding-top'];
    expect(reserved).toContain('var(--safe-t)');
    expect(styleOf('.raf-tools').top).toContain('var(--safe-t)');
    expect(px(reserved)).toBeGreaterThanOrEqual(px(styleOf('.raf-tools').top) + px(styleOf('.raf-btn')['min-height']));
  });

  it('let a Tiger II and an Abrams fire at each other', () => {
    expect(groups('raf-duel')).toEqual(['raf-tiger', 'raf-abrams'].flatMap((tank) => [tank, 'raf-recoil', 'raf-flash', 'raf-smoke']));
    expect(one('raf-duel').all('raf-art')[0].innerHTML).toMatch(/raf-tiger.*scale\(-1 1\)"><g class="raf-abrams"/); // face to face
  });

  it('make Start round, with a mortar that shoots at it', () => {
    const { width, height, 'border-radius': radius } = styleOf('.raf-start');
    expect(width).toBe(height);
    expect(radius).toBe('50%');
    expect(groups('raf-start')).toEqual([
      'raf-disc', 'raf-mortar', 'raf-recoil', 'raf-flash', 'raf-smoke', 'raf-landing', 'raf-bomb',
    ]);
    for (const part of ['bomb', 'flash', 'smoke', 'landing']) {
      expect(styleOf(`.raf-showing .raf-${part}`).animation).toContain(`raf-${part} var(--show)`);
      expect(RULES.some((r) => r.selector === `.raf-${part}` && r.declared.opacity === '0')).toBe(true); // not at rest
    }
  });

  it('give their moving parts names that nothing else in the game has', () => {
    const [before] = sheet.split('/* ---------- drawn buttons ---------- */');
    for (const name of ['raf-start', 'raf-duel', 'raf-settings'].flatMap(groups)) {
      expect(before).not.toMatch(new RegExp(`\\.${name}\\b(?!-)`));
    }
  });

  it('give each difficulty an icon of its own beside its name', () => {
    const icons = root.all('raf-mode').filter((n) => !n.classes().includes('raf-direction')).map((node) => {
      expect(node.textContent).toMatch(/^(Easy|Hard|Hell)$/);
      return node.all('raf-art')[0].innerHTML;
    });
    expect(icons).toHaveLength(3);
    expect(new Set(icons).size).toBe(3);
    for (const icon of icons) expect(icon).toContain('<rect ');
  });

  it.each(LEAVING)('%s acts once, after its show, however often it is pressed', (name, acted) => {
    const node = one(name);
    click(node);
    expect(node.classes()).toContain('raf-showing');
    vi.advanceTimersByTime(SHOW_MS / 2);
    click(node);
    click(node);
    vi.advanceTimersByTime(SHOW_MS / 2 - 1);
    expect(acted()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(acted()).toBe(1);
    expect(node.classes()).not.toContain('raf-showing');
    vi.advanceTimersByTime(5000);
    expect(acted()).toBe(1);
  });

  it.each(DRAWN)('%s acts at once where motion is to be reduced', (name, acted) => {
    still = true;
    const node = one(name);
    click(node);
    expect(acted()).toBe(1);
    expect(node.classes()).not.toContain('raf-showing');
    vi.advanceTimersByTime(5000);
    expect(acted()).toBe(1);
  });

  it('open the panel as the gear is pressed, while the gear and the tools move', () => {
    const gear = one('raf-settings');
    for (const calm of [false, true]) {
      still = calm;
      onToggle.mockClear();
      click(gear);
      expect(onToggle.mock.calls).toEqual([[true]]);
      expect(open()).toHaveLength(1);
      expect(gear.classes()).toContain('raf-open');
      vi.advanceTimersByTime(5000); // and stay out
      expect(gear.classes()).toContain('raf-open');
      click(gear);
      expect(onToggle.mock.calls).toEqual([[true], [false]]);
      expect(open()).toEqual([]);
      expect(gear.classes()).not.toContain('raf-open');
    }
  });

  it('follow every press of the gear, also in the middle of a swing', () => {
    const gear = one('raf-settings');
    for (let i = 0; i < 20; i++) {
      click(gear);
      vi.advanceTimersByTime((i * 70) % SHOW_MS);
      const on = i % 2 === 0;
      expect([open().length, gear.classes().includes('raf-open')]).toEqual([Number(on), on]);
    }
  });

  describe.each(LEAVING)('while the show of %s runs', (name, acted) => {
    const other = name === 'raf-start' ? 'raf-duel' : 'raf-start';

    it.each([other, 'raf-info', 'raf-settings', 'raf-to-awards', 'raf-easy', 'raf-hell', 'raf-install'])(
      'a press on %s does nothing, and the one navigation follows',
      (pressed) => {
        installMode = 'prompt';
        menus.showTitle();
        const stored = vi.spyOn(localStorage, 'setItem');
        click(one(name));
        vi.advanceTimersByTime(SHOW_MS / 2);
        const before = [screen().className, root.all('raf-showing').length];
        click(one(pressed));
        expect([screen().className, root.all('raf-showing').length]).toEqual(before);
        expect(open()).toEqual([]);
        expect([onToggle.mock.calls.length, onInstall.mock.calls.length, stored.mock.calls.length, acted()]).toEqual([0, 0, 0, 0]);
        vi.advanceTimersByTime(5000);
        expect(acted()).toBe(1);
        expect(LEAVING.map(([, count]) => count()).reduce((a, b) => a + b)).toBe(1);
        expect(open()).toEqual([]);
      },
    );

    it('a link is not followed', () => {
      const follow = () => root.all('raf-source').map((link) => link.dispatchEvent(new Event('click', { cancelable: true })));
      expect(follow()).toEqual([true, true, true]);
      click(one(name));
      expect(follow()).toEqual([false, false, false]);
    });
  });

  it.each(LEAVING)('leave the buttons working after %s has navigated', (name) => {
    click(one(name));
    vi.advanceTimersByTime(SHOW_MS);
    menus.showTitle();
    click(one('raf-info'));
    expect(open()).toHaveLength(1);
    click(one('raf-settings'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it.each(LEAVING)('leave the buttons working after the show of %s was dropped', (name, acted) => {
    for (const leave of [() => setLang('zh-TW'), () => menus.redraw(), () => menus.close()]) {
      menus.showTitle();
      click(one(name));
      vi.advanceTimersByTime(SHOW_MS / 2);
      leave();
      menus.showTitle();
      click(one('raf-info'));
      expect(open()).toHaveLength(1);
      window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Escape' }));
      click(one('raf-settings'));
      expect(open()).toHaveLength(1);
      window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Escape' }));
    }
    expect([onToggle.mock.calls.filter(([on]) => on).length, acted()]).toEqual([3, 0]);
    click(one(name));
    vi.advanceTimersByTime(SHOW_MS);
    expect(acted()).toBe(1);
  });

  it.each(LEAVING)('%s does not act once the screen was drawn again or left', (name, acted) => {
    for (const leave of [() => setLang('zh-TW'), () => menus.close()]) {
      menus.showTitle();
      click(one(name));
      vi.advanceTimersByTime(SHOW_MS / 2);
      leave();
      vi.advanceTimersByTime(5000);
      expect(acted()).toBe(0);
    }
    menus.showTitle();
    click(one(name)); // the new one does
    vi.advanceTimersByTime(SHOW_MS);
    expect(acted()).toBe(1);
  });

  it('take no longer than 350 ms', () => {
    expect(SHOW_MS).toBeLessThanOrEqual(350);
  });
});

describe('the dialog about the difficulties', () => {
  const columns = () => dialog().all('raf-level').map((n) => n.children.map((c) => c.textContent));

  it('compares the three in columns of the same lines', () => {
    expect(open()).toEqual([]);
    click(one('raf-info'));
    expect(open()).toHaveLength(1);
    expect(open()[0].all('raf-levels')).toEqual([dialog()]);
    expect(dialog().attributes.role).toBe('dialog');
    expect(columns().map(([head]) => head)).toEqual(['Easy', 'Hard', 'Hell']);
    for (const [, ...lines] of columns()) {
      expect(lines).toHaveLength(5);
      ['Aim', 'Shell choice', 'Movement', 'Its energy bar', 'Record'].forEach((label, i) => {
        expect(lines[i].startsWith(label)).toBe(true);
        expect(lines[i].length).toBeGreaterThan(label.length);
      });
    }
    expect(dialog().textContent).toContain(text('levels.same'));
  });

  it('is closed by its button, by Escape and with the title, and gives the focus back', () => {
    const close = () => dialog().all('raf-btn').find((n) => n.textContent === 'Close')!;
    for (const leave of [
      () => click(close()),
      () => window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Escape' })),
    ]) {
      click(one('raf-info'));
      expect(focused).toBe(close());
      menus.redraw(); // the button is another one now
      leave();
      expect(open()).toEqual([]);
      expect(focused).toBe(one('raf-info'));
    }
    click(one('raf-info'));
    menus.close();
    expect(open()).toEqual([]);
  });

  it('changes its language while it is open', () => {
    click(one('raf-info'));
    setLang('zh-TW');
    expect(open()).toHaveLength(1);
    expect(dialog().attributes['aria-label']).toBe(text('levels.title', 'zh-TW'));
    expect(columns().map(([head]) => head)).toEqual(['簡單', '困難', '地獄']);
    expect(dialog().all('raf-btn').map((n) => n.textContent)).toEqual(['關閉']);
    expect(dialog().textContent).not.toMatch(/[a-z]{3}/i);
  });

  it('does not give away what hell does in particular', () => {
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      expect(dialog().textContent).not.toMatch(/barrel|predict|砲管|預判/i);
    }
  });
});
