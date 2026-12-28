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
/** The picture beside Back, on the screen that a button has opened. */
const icon = () => one('raf-menu-icon');
const state = (target: FakeElement) => target.all('raf-art')[0].classes().filter((n) => /^raf-(book|cup)-/.test(n));
const back = () => click(one('raf-back'));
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
    expect(state(icon())).toEqual(['raf-cup-still']);
    expect(moving()).toEqual([]);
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
    expect(state(icon())).toEqual(['raf-cup-still']);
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

  it('have the parts that move, the same on the button and beside Back', () => {
    load();
    expect(groups(book())).toEqual(new Set(['raf-shut', 'raf-spread', 'raf-leaf']));
    expect(groups(trophy())).toEqual(new Set(['raf-gleam', 'raf-spark', 'raf-cup-dot']));
    const drawn = book().all('raf-art')[0].innerHTML;
    click(book());
    expect(icon().all('raf-art')[0].innerHTML).toBe(drawn);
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
