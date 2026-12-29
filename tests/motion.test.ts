// The setting "Menu animations": who decides whether the menus hold still, and that all of them follow it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error: this project has no types for Node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { TABLES } from '../src/i18n';
import type { OverlayUi } from '../src/ui';
import { install, type FakeElement } from './fakedom';
import { sheet } from './sheet';

let page: ReturnType<typeof install>;
let root: FakeElement;
let ui: OverlayUi;
let store: Map<string, string>;
/** The phone's own setting. */
let phone: EventTarget & { matches: boolean };

const one = (name: string) => root.all(name)[0];
const touch = (node: FakeElement) => page.release(node);
const click = (node: FakeElement) => void page.click(node);
const choices = () => root.all('raf-motion');
const chosen = () => choices().filter((n) => n.attributes['aria-pressed'] === 'true').map((n) => n.textContent);
const marked = () => (document.documentElement as unknown as FakeElement).attributes['data-motion'];
/** A user chooses in the panel of Settings, and closes it again with the gear. */
function choose(name: string): void {
  touch(one('raf-settings'));
  touch(choices().find((n) => n.textContent === name)!);
  touch(one('raf-settings'));
}
function phoneReduces(on: boolean): void {
  phone.matches = on;
  phone.dispatchEvent(new Event('change'));
}
const chosenScreen = () => root.all('raf-select').length;

/** A fresh page load, on the title; what is stored stays. */
async function load(): Promise<void> {
  vi.resetModules();
  page = install({
    setTimeout, clearTimeout, rect: { width: 10, height: 10 },
    matchMedia: (query: string) => (query.includes('reduced-motion') ? phone : Object.assign(new EventTarget(), { matches: false })),
    storage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => void store.set(key, value) },
  });
  root = page.root;
  const { createUi } = await import('../src/ui');
  const nothing = () => {};
  ui = createUi(root as unknown as HTMLElement, {
    onStart: nothing, onEndMove: nothing, onAimDelta: nothing, onFire: nothing, onPass: nothing,
    onChangeShell: nothing, onRestart: nothing, onQuit: nothing, onMute: nothing,
    audio: {
      sound: { volume: () => 50, setVolume: nothing, sample: nothing },
      music: { on: () => true, setOn: nothing, volume: () => 50, setVolume: nothing },
    },
  });
  ui.showTitle();
}

beforeEach(() => {
  vi.useFakeTimers();
  store = new Map();
  phone = Object.assign(new EventTarget(), { matches: false });
});
afterEach(() => {
  vi.useRealTimers();
  page.reset();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the setting Menu animations', () => {
  it('lets all move where the phone cannot be asked', async () => {
    await load();
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.resetModules();
    const { motionReduced } = await import('../src/ui/motion');
    expect(motionReduced()).toBe(false);
  });

  it.each([[false, 'full'], [true, 'reduced']])('follows the phone at first (it reduces: %s)', async (reduces, mark) => {
    phone.matches = reduces;
    await load();
    expect(chosen()).toEqual(['Follow phone']);
    expect(marked()).toBe(mark);
  });

  it('On moves also on a phone that reduces motion', async () => {
    phone.matches = true;
    await load();
    choose('On');
    expect([chosen(), marked()]).toEqual([['On'], 'full']);
  });

  it('Off holds still also on a phone that does not', async () => {
    await load();
    choose('Off');
    expect([chosen(), marked()]).toEqual([['Off'], 'reduced']);
  });

  it('is stored, and there again after a reload', async () => {
    await load();
    choose('Off');
    expect(store.get('raf-motion')).toBe('off');
    await load();
    expect([chosen(), marked()]).toEqual([['Off'], 'reduced']);
  });

  it('counts anything else stored as following the phone', async () => {
    store.set('raf-motion', 'sometimes');
    phone.matches = true;
    await load();
    expect([chosen(), marked()]).toEqual([['Follow phone'], 'reduced']);
  });

  it("follows the phone's setting as it changes, only while it is to follow", async () => {
    await load();
    phoneReduces(true);
    expect(marked()).toBe('reduced');
    phoneReduces(false);
    expect(marked()).toBe('full');
    choose('On');
    phoneReduces(true);
    expect(marked()).toBe('full');
    choose('Follow phone');
    expect(marked()).toBe('reduced');
  });

  it('lets Start act at once with Off', async () => {
    await load();
    choose('Off');
    click(one('raf-start'));
    expect(chosenScreen()).toBe(1);
  });

  it('lets Start put on its show with On, on a phone that reduces', async () => {
    phone.matches = true;
    await load();
    choose('On');
    click(one('raf-start'));
    expect(one('raf-start').classes()).toContain('raf-showing');
    expect(chosenScreen()).toBe(0);
    vi.runAllTimers();
    expect(chosenScreen()).toBe(1);
  });

  it('ends a show that is running as soon as the phone reduces, and acts once', async () => {
    await load();
    const start = one('raf-start');
    click(start);
    expect(start.classes()).toContain('raf-showing');
    phoneReduces(true);
    expect(start.classes()).not.toContain('raf-showing');
    expect(chosenScreen()).toBe(1);
    const screen = one('raf-screen').children[0];
    vi.runAllTimers();
    expect(one('raf-screen').children[0]).toBe(screen); // not drawn a second time
  });

  it('ends a show that is running when Off is chosen', async () => {
    await load();
    const { setMotion } = await import('../src/ui/motion');
    click(one('raf-start'));
    setMotion('off'); // the gear itself does not open during a show
    expect(chosenScreen()).toBe(1);
  });

  it('has its texts in both languages', () => {
    const texts = (lang: 'zh-TW' | 'en-US') =>
      (['settings.motion', 'motion.follow', 'motion.on', 'motion.off'] as const).map((key) => TABLES[lang][key]);
    expect(texts('zh-TW')).toEqual(['選單動畫', '跟隨手機', '開啟', '關閉']);
    expect(texts('en-US')).toEqual(['Menu animations', 'Follow phone', 'On', 'Off']);
  });
});

describe('the stylesheet and the scripts', () => {
  const SRC = new URL('../src/', import.meta.url);

  it('ask the phone in one place only', () => {
    const asking = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((file) => statSync(new URL(file, SRC)).isFile())
      .filter((file) => readFileSync(new URL(file, SRC), 'utf8').includes('prefers-reduced-motion'));
    expect(asking).toEqual(['ui/motion.ts']);
  });

  it('hold still by the mark on the root element', () => {
    const rules = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    for (const part of ['.raf-updating-track i', '.raf-movement.raf-wheel-flash']) {
      expect(rules).toContain(`:where([data-motion='reduced']) ${part} {\n  animation: none;`);
    }
    for (const part of ['.raf-start:not(.raf-showing)', '.raf-chosen .raf-rays', '.raf-gear', '.raf-open .raf-wrench']) {
      expect(rules).toContain(`:where(:root:not([data-motion='reduced'])) ${part}`);
    }
  });
});
