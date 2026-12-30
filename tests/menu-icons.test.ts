import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCounts, forPvp, medalWaits, resetAwards } from '../src/awards/store';
import { createSound } from '../src/game/sound';
import { setLang } from '../src/i18n';
import { button } from '../src/ui/dom';
import { createMenus, type Menus } from '../src/ui/menus';
import { setMotion } from '../src/ui/motion';
import { createSettings } from '../src/ui/settings';
import { install, type FakeElement } from './fakedom';
import { sheet as readSheet } from './sheet';

vi.mock('../src/ui/pairing', () => ({ createPairing: () => ({ render: () => {}, stop: () => {} }) }));

const OPEN_MS = 300;
const SWEEP_MS = 500;
const WAITING = 'raf-award-waiting';
const MOVING = ['raf-book-opening', 'raf-book-closing', 'raf-cup-sweep', 'raf-cup-glint', 'raf-cup-waiting'];
/** Enough for a first level. */
const MEDAL = { add: { 'shell.shell': 10 }, min: {} };

/** The pitches of the tones and the number of the bursts of noise that were asked for. */
let tones: number[];
let bursts: number;

const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {} });
const node = () => ({ gain: param(), frequency: param(), buffer: null, type: '', connect() {}, disconnect() {}, start() {}, stop() {} });
class FakeContext {
  state = 'suspended';
  sampleRate = 8;
  currentTime = 0;
  destination = {};
  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
  createOscillator = () => ({ ...node(), frequency: { ...param(), setValueAtTime: (hz: number) => void tones.push(hz) } });
  createBufferSource = () => ({ ...node(), stop: () => void bursts++ });
  createGain = node;
  createBiquadFilter = node;
  createDynamicsCompressor = node;
  createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
}

let page: ReturnType<typeof install>;
let root: FakeElement;
let menus: Menus;
let store: Map<string, string>;
let still: boolean; // the phone reduces motion

const one = (name: string) => root.all(name)[0];
const screen = () => one('raf-screen');
const shows = (name: string) => screen().classes().includes(name);
const click = (target: FakeElement) => void page.click(target);
const trophy = () => one('raf-to-awards');
const book = () => one('raf-to-guide');
/** The button that closes the guidebook or the awards, on that screen. */
const icon = () => screen().all('raf-open')[0];
const state = (target: FakeElement) => target.all('raf-art')[0].classes().filter((n) => /^raf-(book|cup)-/.test(n));
const back = () => click(icon());
const moving = () => root.all().flatMap((n) => n.classes()).filter((n) => MOVING.includes(n));

/** A page as it is loaded anew: what is stored stays. */
function load({ sound = false } = {}): void {
  page = install({
    reducedMotion: () => still, rect: { width: 10, height: 10 },
    storage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => void store.set(key, value) },
  });
  setMotion('follow');
  setLang('en-US');
  root = page.root;
  const parent = root as unknown as HTMLElement;
  if (sound) {
    vi.stubGlobal('AudioContext', FakeContext);
    createSound(parent);
  }
  const installer = { mode: () => 'none', install: () => {} } as never;
  menus = createMenus(parent, () => {}, () => {}, installer);
  const nothing = () => {};
  createSettings(parent, button('raf-tool raf-settings', '', parent), {
    audio: {
      sound: { volume: () => 50, setVolume: nothing, sample: nothing },
      music: { on: () => true, setOn: nothing, volume: () => 50, setVolume: nothing },
    },
    onMute: nothing, onFullscreen: null, onDirection: nothing, onToggle: nothing, busy: () => menus.busy(),
    guide: { available: menus.hasGuide, open: menus.openGuide },
  });
  menus.onScreen(() => {});
  menus.showTitle();
}

beforeEach(() => {
  vi.useFakeTimers();
  still = false;
  store = new Map();
  tones = [];
  bursts = 0;
});
afterEach(() => {
  vi.useRealTimers();
  page?.reset();
  vi.unstubAllGlobals();
});

describe('the book of the guide button', () => {
  beforeEach(() => load());

  it('opens as the guidebook is shown, stays open, and closes on the way back', () => {
    expect(state(book())).toEqual(['raf-book-closed']);
    click(book());
    expect(shows('raf-guide')).toBe(true); // in the same tick
    expect(state(icon())).toEqual(['raf-book-opening']);
    vi.advanceTimersByTime(OPEN_MS - 1);
    expect(state(icon())).toEqual(['raf-book-opening']);
    vi.advanceTimersByTime(1);
    expect(state(icon())).toEqual(['raf-book-open']);
    click(screen().all('raf-guide-tab')[1]); // drawn again: it does not open again
    expect(state(icon())).toEqual(['raf-book-open']);
    back();
    expect(state(book())).toEqual(['raf-book-closing']);
    vi.advanceTimersByTime(OPEN_MS);
    expect(state(book())).toEqual(['raf-book-closed']);
  });

  it('does the same where the guidebook is opened from Settings', () => {
    click(one('raf-settings'));
    page.press(one('raf-settings-guide'));
    expect(shows('raf-guide')).toBe(true);
    expect(state(icon())).toEqual(['raf-book-opening']);
    back();
    expect(state(book())).toEqual(['raf-book-closing']);
  });

  it('is closed on a title that another screen led to', () => {
    click(book());
    menus.showTitle();
    expect(state(book())).toEqual(['raf-book-closed']);
    vi.advanceTimersByTime(5000);
    expect(state(book())).toEqual(['raf-book-closed']);
  });
});

describe('the trophy of the awards button', () => {
  beforeEach(() => load());

  it('is swept as the awards are shown, glints while they are open, and is still after', () => {
    expect(state(trophy())).toEqual(['raf-cup-still']);
    click(trophy());
    expect(shows('raf-awards')).toBe(true); // in the same tick
    expect(state(icon())).toEqual(['raf-cup-sweep']);
    vi.advanceTimersByTime(SWEEP_MS - 1);
    expect(state(icon())).toEqual(['raf-cup-sweep']);
    vi.advanceTimersByTime(1);
    expect(state(icon())).toEqual(['raf-cup-glint']);
    menus.redraw();
    expect(state(icon())).toEqual(['raf-cup-glint']);
    back();
    expect(state(trophy())).toEqual(['raf-cup-still']);
  });
});

describe('with motion reduced', () => {
  it('has plain pictures: an open book, a still trophy, and a dot while a medal waits', () => {
    still = true;
    load();
    click(book());
    expect(state(icon())).toEqual(['raf-book-open']);
    expect(moving()).toEqual([]);
    back();
    expect(state(book())).toEqual(['raf-book-closed']);
    click(trophy());
    expect(state(icon())).toEqual(['raf-cup-lit']); // not as it stands on the title
    expect(moving()).toEqual([]);
    back();
    expect(state(trophy())).toEqual(['raf-cup-still']);
    addCounts(MEDAL);
    menus.showTitle();
    expect(state(trophy())).toEqual(['raf-cup-noted']);
    expect(moving()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('follows the setting as it changes under an open screen', () => {
    load();
    click(trophy());
    vi.advanceTimersByTime(SWEEP_MS);
    setMotion('off');
    expect(state(icon())).toEqual(['raf-cup-lit']);
    setMotion('on');
    expect(state(icon())).toEqual(['raf-cup-glint']);
  });
});

describe('a new medal that waits', () => {
  it.each([['against the computer', MEDAL], ['of two players', forPvp(MEDAL)]])('shines on the title, %s, until the awards are opened', (_, delta) => {
    load();
    expect(medalWaits()).toBe(false);
    expect(addCounts(delta).length).toBeGreaterThan(0);
    expect(store.get(WAITING)).toBe('1');
    page.reset();
    load(); // a reload
    expect(state(trophy())).toEqual(['raf-cup-waiting']);
    click(book()); // another screen leaves it
    back();
    expect(state(trophy())).toEqual(['raf-cup-waiting']);
    click(trophy());
    expect(medalWaits()).toBe(false);
    back();
    expect(state(trophy())).toEqual(['raf-cup-still']);
  });

  it('is not raised by a count that earns nothing', () => {
    load();
    addCounts({ add: { 'shell.shell': 1 }, min: {} });
    expect(medalWaits()).toBe(false);
  });

  it('is cleared by a reset, which leaves the other keys as they were', () => {
    load();
    addCounts(MEDAL);
    resetAwards();
    expect(medalWaits()).toBe(false);
    expect(JSON.parse(store.get('raf-awards')!)).toEqual({ v: 1, counts: {} });
    expect(JSON.parse(store.get('raf-award-floors')!)).toEqual({ v: 1, floors: {} });
  });

  it.each(['', 'true', '0', '{', '{"v":1}', 'null', '11'])('does not wait by the stored %j', (value) => {
    store.set(WAITING, value);
    load();
    expect(medalWaits()).toBe(false);
    expect(state(trophy())).toEqual(['raf-cup-still']);
  });

  it('does not wait, and nothing throws, where storage is blocked', () => {
    load();
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } });
    expect(medalWaits()).toBe(false);
    expect(() => menus.redraw()).not.toThrow();
  });
});

describe('the button that opened a screen', () => {
  const CASES = [
    ['raf-to-guide', 'raf-guide', { 'en-US': ['Guidebook', 'Close guide'], 'zh-TW': ['指南書', '關閉指南書'] }],
    ['raf-to-awards', 'raf-awards', { 'en-US': ['Awards', 'Close awards'], 'zh-TW': ['獎章', '關閉獎章'] }],
  ] as const;
  const told = (name: string) => [one(name).attributes['aria-label'], one(name).attributes['aria-expanded']];
  beforeEach(() => load());

  it.each(CASES)('%s closes it on that screen, with no Back beside it, and has the focus after', (name, className) => {
    const place = one(name).classes();
    page.press(one(name));
    expect(shows(className)).toBe(true);
    expect(screen().all('raf-back')).toEqual([]);
    expect(root.all(name)).toHaveLength(1);
    expect(one(name).classes().filter((n) => n !== 'raf-open')).toEqual(place);
    expect(page.focused).toBe(one(name));
    page.press(one(name)); // without a time it is no double tap
    expect(shows('raf-title')).toBe(true);
    expect(one(name).classes()).toEqual(place);
    expect(page.focused).toBe(one(name));
  });

  it.each(CASES)('%s is told from the one that closes, in both languages', (name, _, words) => {
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      menus.redraw();
      expect(told(name)).toEqual([words[lang][0], 'false']);
      click(one(name));
      expect(told(name)).toEqual([words[lang][1], 'true']);
      click(one(name));
      expect(told(name)).toEqual([words[lang][0], 'false']);
    }
  });

  it.each(CASES)('%s: Escape closes the screen as well, and only that', (name, className) => {
    click(one(name));
    page.key('Escape');
    expect(shows('raf-title')).toBe(true);
    expect(page.focused).toBe(one(name));
    page.key('Escape');
    expect(shows('raf-title')).toBe(true);
    click(one(name));
    click(one('raf-settings'));
    page.key('Escape'); // the panel over it first
    expect(shows(className)).toBe(true);
    page.key('Escape');
    expect(shows('raf-title')).toBe(true);
  });

  it('leaves the vehicle screen to its own Back', () => {
    still = true; // Start acts at once
    load();
    click(one('raf-start'));
    expect(screen().all('raf-back')).toHaveLength(1);
    page.key('Escape');
    expect(shows('raf-title')).toBe(false);
  });

  it('gives the focus back to the gear where the guidebook was opened from Settings, and to the book where by that', () => {
    still = true;
    load();
    const read = (className: string) => {
      click(one('raf-settings'));
      click(one('raf-settings-guide'));
      expect(page.focused).toBe(book());
      click(screen().all('raf-guide-tab')[1]); // drawn again
      back();
      expect(shows(className)).toBe(true);
      expect(page.focused).toBe(one('raf-settings'));
    };
    read('raf-title');
    click(book());
    back();
    expect(page.focused).toBe(book());
    click(trophy());
    read('raf-awards');
    back();
    expect(page.focused).toBe(trophy());
    click(one('raf-start'));
    read('raf-select');
  });

  it.each(CASES)('%s takes the second click of a double tap for the same press, on either screen', (name, className) => {
    const tapAt = (timeStamp: number) => {
      page.release(one(name));
      page.send(one(name), 'click', { timeStamp });
    };
    tapAt(1000);
    expect(shows(className)).toBe(true);
    tapAt(1200);
    tapAt(1450); // and a third one
    expect(shows(className)).toBe(true);
    tapAt(2000);
    expect(shows('raf-title')).toBe(true);
    tapAt(2200);
    expect(shows('raf-title')).toBe(true);
    click(one(name)); // the keyboard has no double tap
    expect(shows(className)).toBe(true);
    click(one(name));
    expect(shows('raf-title')).toBe(true);
    tapAt(5000);
    const other = one('raf-open');
    page.key('Escape');
    expect(other.isConnected).toBe(false);
    page.send(one(name === 'raf-to-guide' ? 'raf-to-awards' : 'raf-to-guide'), 'click', { timeStamp: 5100 }); // another button
    expect(shows('raf-title')).toBe(false);
  });

  it('does not give the second tap that closes the guidebook to what is drawn in the first corner', () => {
    still = true; // Start acts at once
    load();
    const tapAt = (name: string, timeStamp: number) => {
      page.release(one(name));
      page.send(one(name), 'click', { timeStamp });
    };
    click(book());
    tapAt('raf-to-guide', 1000);
    expect(shows('raf-title')).toBe(true);
    tapAt('raf-to-awards', 1200); // the trophy is where the open book was
    expect(shows('raf-title')).toBe(true);
    click(one('raf-start'));
    click(one('raf-settings'));
    click(one('raf-settings-guide'));
    tapAt('raf-to-guide', 3000);
    tapAt('raf-back', 3200); // and so is Back
    expect(shows('raf-select')).toBe(true);
    tapAt('raf-back', 4000);
    expect(shows('raf-title')).toBe(true);
    tapAt('raf-to-awards', 5000);
    expect(shows('raf-awards')).toBe(true);
  });

  /** A finger's click: where and when. */
  const tap = (name: string, clientX: number, timeStamp: number) => {
    page.release(one(name));
    page.send(one(name), 'click', { clientX, clientY: 20, timeStamp });
  };
  const toPickerGuide = () => {
    click(one('raf-start'));
    click(one('raf-settings'));
    click(one('raf-settings-guide'));
  };

  it('keeps only the second tap of a close from Back, not a press elsewhere on it, and only once', () => {
    still = true; // Start acts at once
    load();
    toPickerGuide();
    tap('raf-to-guide', 9, 1000); // its left edge
    tap('raf-back', 55, 1200); // the right edge of Back
    expect(shows('raf-title')).toBe(true);
    toPickerGuide();
    tap('raf-to-guide', 30, 3000);
    tap('raf-back', 33, 3200);
    expect(shows('raf-select')).toBe(true);
    tap('raf-back', 33, 3300); // taken once
    expect(shows('raf-title')).toBe(true);
    toPickerGuide();
    tap('raf-to-guide', 30, 5000);
    click(one('raf-back')); // the keyboard passes
    expect(shows('raf-title')).toBe(true);
    toPickerGuide();
    tap('raf-to-guide', 30, 7000);
    tap('raf-back', 30, 7500); // too late to be a double tap
    expect(shows('raf-title')).toBe(true);
  });

  it('takes a quick press on the book where it has moved to, right after it was opened', () => {
    tap('raf-to-guide', 84, 1000);
    tap('raf-to-guide', 32, 1200);
    expect(shows('raf-title')).toBe(true);
  });

  it.each(CASES)('%s: Escape held down closes what lies over the screen, not the screen too', (name, className) => {
    click(one(name));
    click(one('raf-settings'));
    page.key('Escape');
    expect(one('raf-settings-dialog').hidden).toBe(true);
    page.key('Escape', { repeat: true });
    page.key('Escape', { repeat: true });
    expect(shows(className)).toBe(true);
    page.key('Escape');
    expect(shows('raf-title')).toBe(true);
  });

  it.each(['Enter', 'NumpadEnter'])('does not open and close by turns while %s is held down', (code) => {
    expect(page.key(code, { key: 'Enter' }, book()).defaultPrevented).toBe(false);
    click(book());
    expect(page.key(code, { key: 'Enter', repeat: true }).defaultPrevented).toBe(true);
  });
});

// The CSS is not laid out here: what applies to the heading is worked out from the rules, by weight and order.
describe('the strip over what scrolls in the guidebook and the awards', () => {
  const plain = readSheet().replace(/\/\*[\s\S]*?\*\//g, '');
  const MEDIA = /@(?:media|supports|keyframes)[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g;
  const RULES = [...plain.replace(MEDIA, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, names, body]) => (
    names.split(',').map((name) => ({ name: name.trim(), body }))
  ));
  /** The class names of each box from the overlay in. */
  type Chain = string[][];
  /** The declarations that win on the last box of the chain; the bar of an update is there or not. */
  const styleOf = (chain: Chain, updating = false) => {
    const strip = chain.length > 1 && (chain[2]?.includes('raf-menu-strip') || chain.length === 2);
    const won: Record<string, { value: string; weight: number }> = {};
    for (const { name, body } of RULES) {
      const bare = name.replace(':has(> .raf-menu-strip)', strip ? '' : '.never')
        .replace(':has(+ .raf-updating:not([hidden]))', updating ? '' : '.never');
      if (!/^(\.[\w-]+)+(( > | )(\.[\w-]+)+)*$/.test(bare)) continue;
      const parts = bare.split(/ (?:> )?/).map((part) => part.slice(1).split('.'));
      const fits = (box: string[], part: string[]) => part.every((n) => box.includes(n));
      if (!fits(chain.at(-1)!, parts.at(-1)!)) continue;
      let at = chain.length - 2;
      const outer = parts.slice(0, -1).reverse().every((part) => {
        while (at >= 0 && !fits(chain[at], part)) at--;
        return at-- >= 0;
      });
      if (!outer) continue;
      const weight = (name.match(/\.[\w-]+|\[/g) ?? []).length;
      for (const line of body.split(';')) {
        const [property, value] = line.split(/:(.*)/s).map((s) => s.trim());
        if (value && weight >= (won[property]?.weight ?? 0)) won[property] = { value, weight };
      }
    }
    return Object.fromEntries(Object.entries(won).map(([property, { value }]) => [property, value]));
  };
  /** Pixels below the safe area of the first length in `value`. */
  const below = (value = '', stripTop = 0) => (
    [...value.replace('var(--strip-t)', `${stripTop}px`).matchAll(/(\d+)px/g)].reduce((sum, [, n]) => sum + Number(n), 0)
  );

  it('has the open book in the first corner, where the trophy is on the title, with no gap before it', () => {
    load();
    const left = (node: FakeElement) => styleOf([['raf'], screen().classes(), node.classes()]).left;
    const [first, second] = [left(trophy()), left(book())];
    expect(second).not.toBe(first);
    click(book());
    expect(left(icon())).toBe(first);
    back();
    expect([left(trophy()), left(book())]).toEqual([first, second]); // the title is as it was
    click(trophy());
    expect(left(icon())).toBe(first);
  });

  it.each([['844x390', []], ['390x844', ['raf-upright']]])('reaches below the buttons in the corners at %s, also under the bar of an update', (_, held) => {
    load();
    for (const name of ['raf-to-guide', 'raf-to-awards']) {
      click(one(name));
      const [strip] = screen().all('raf-menu-strip');
      expect(screen().children[0]).toBe(strip);
      expect(strip.contains(one(name))).toBe(true);
      const wrap = ['raf', ...held];
      const box = [wrap, screen().classes()];
      const finger = below(styleOf([wrap, ['raf-btn']])['min-height']);
      const corners = [styleOf([...box, one(name).classes()]).top, styleOf([wrap, ['raf-tools']]).top].map((top) => below(top) + finger);
      for (const updating of [false, true]) {
        const own = styleOf([...box, strip.classes()], updating);
        const top = below(own['--strip-t']);
        expect(styleOf(box, updating)['padding-top']).toBe('0'); // said, so that nothing shows over the strip: `padding` has more
        expect([own.position, own.top]).toEqual(['sticky', '0']);
        expect(own.background).toMatch(/^#[0-9a-f]{6}$/); // not see-through
        expect(own['box-sizing']).toBe('border-box');
        const bottom = below(own['min-height'], top);
        expect(bottom).toBeGreaterThan(Math.max(...corners));
        expect(own.padding.startsWith('calc(var(--strip-t) + 6px)')).toBe(true); // that of no other heading
      }
      back();
    }
  });
});

describe('the sounds of the two buttons', () => {
  const heard = () => ({ tones, bursts });
  const PAGE = { tones: [], bursts: 2 };
  const CHIME = { tones: [950, 2637, 3520], bursts: 0 };

  it.each([['raf-to-guide', PAGE], ['raf-to-awards', CHIME]])('%s is asked for once for a press, by finger or key', (name, sound) => {
    load({ sound: true });
    page.press(one(name));
    expect(heard()).toEqual(sound);
    back();
    tones = [];
    bursts = 0;
    click(one(name));
    expect(heard()).toEqual(sound);
  });

  it('is silent for the second tap of a double tap, which does nothing', () => {
    still = true;
    load({ sound: true });
    const tapAt = (name: string, timeStamp: number) => {
      page.release(one(name), { timeStamp });
      page.send(one(name), 'click', { timeStamp });
    };
    tapAt('raf-to-guide', 1000); // opens
    tones = [];
    bursts = 0;
    tapAt('raf-to-guide', 1200); // ignored on the button that the first one drew
    expect(heard()).toEqual({ tones: [], bursts: 0 });
    tapAt('raf-to-guide', 2000); // closes
    tones = [];
    bursts = 0;
    tapAt('raf-to-awards', 2200); // ignored where the screen was closed
    expect(heard()).toEqual({ tones: [], bursts: 0 });
    tapAt('raf-to-awards', 3000); // too late to be a double tap
    expect(heard()).toEqual(CHIME);
  });

  // The finger lifts inside the time of a double tap, and its click comes after it: the click is not ignored.
  it('is heard for a tap released inside that time whose click comes after it', () => {
    still = true;
    load({ sound: true });
    const tap = (name: string, released: number, clicked = released) => {
      page.release(one(name), { timeStamp: released });
      tones = [];
      bursts = 0;
      page.send(one(name), 'click', { timeStamp: clicked });
    };
    tap('raf-to-guide', 1000); // opens
    tap('raf-to-guide', 1499, 1501); // on the button that the first one drew: closes
    expect(shows('raf-title')).toBe(true);
    expect(heard()).not.toEqual({ tones: [], bursts: 0 });
    tap('raf-to-awards', 2000, 2001); // where the screen was closed: accepted
    expect(shows('raf-awards')).toBe(true);
    expect(heard()).toEqual(CHIME);
  });

  it('turns a page for the guide in Settings too', () => {
    load({ sound: true });
    click(one('raf-settings'));
    tones = [];
    page.press(one('raf-settings-guide'));
    expect(heard()).toEqual(PAGE);
  });

  it.each([['raf-muted', '1'], ['raf-sound-volume', '0']])('is silent by %s', (key, value) => {
    store.set(key, value);
    load({ sound: true });
    for (const name of ['raf-to-guide', 'raf-to-awards']) {
      page.press(one(name));
      back();
    }
    expect(heard()).toEqual({ tones: [], bursts: 0 });
  });
});

describe('the pictures', () => {
  const sheet: string = readSheet();
  const MOTION_RULE = /:where\(:root:not\(\[data-motion='reduced'\]\)\)[^{}]*\{[^{}]*\}/g;
  const groups = (target: FakeElement) => new Set([...target.all('raf-art')[0].innerHTML.matchAll(/<g class="([^"]*)"/g)].map((m) => m[1]));

  it('have the parts that move, the same on the button that opens and the one that closes', () => {
    load();
    expect(groups(book())).toEqual(new Set(['raf-shut', 'raf-spread', 'raf-leaf']));
    expect(groups(trophy())).toEqual(new Set(['raf-gleam', 'raf-spark', 'raf-cup-dot']));
    const drawn = book().all('raf-art')[0].innerHTML;
    click(book());
    expect(icon().all('raf-art')[0].innerHTML).toBe(drawn);
  });

  it('show the trophy lit while the awards are open, also without motion', () => {
    const calm = sheet.replace(MOTION_RULE, '');
    for (const name of ['raf-cup-glint', 'raf-cup-lit']) {
      expect(calm, name).toMatch(new RegExp(`\\.${name} \\.raf-spark[^{}]*\\{[^}]*opacity: 1;`));
      expect(calm, name).toMatch(new RegExp(`\\.${name} svg[^{}]*\\{[^}]*filter: [^;]*drop-shadow`));
    }
  });

  it('move only where motion is welcome', () => {
    const calm = sheet.replace(MOTION_RULE, '');
    const motion = (sheet.match(MOTION_RULE) ?? []).join('\n');
    for (const name of MOVING) expect(motion, name).toContain(`.${name}`);
    for (const [, selector, body] of calm.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      if (/\.raf-(book-|cup-|shut|spread|leaf|gleam|spark)/.test(selector)) expect(body, selector).not.toMatch(/animation|transition/);
    }
    expect(calm).toMatch(/\.raf-cup-noted \.raf-cup-dot[^{}]*\{[^}]*opacity: 1;/);
    expect(calm).toMatch(/\.raf-book-open \.raf-spread[^{}]*\{[^}]*opacity: 1;/);
  });
});
