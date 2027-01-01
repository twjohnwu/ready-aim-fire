import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, VehicleState } from '../src/contract';
import type { OverlayUi } from '../src/ui';
import { install, type FakeElement } from './fakedom';
import { rig } from './helpers';

let page: ReturnType<typeof install>;
let root: FakeElement;
const touch = (node: FakeElement) => page.release(node);
const click = (node: FakeElement) => void page.click(node);

let ui: OverlayUi;
let store: Map<string, string>;
let phone: EventTarget & { matches: boolean };
let requestFullscreen: ReturnType<typeof vi.fn>;
let orientation: { lock: ReturnType<typeof vi.fn>; unlock: ReturnType<typeof vi.fn> };
const onQuit = vi.fn();

const one = (name: string) => root.all(name)[0];
const settings = () => one('raf-settings');
const dialog = () => root.all('raf-confirm').find((n) => n.all('raf-settings-panel').length > 0)!;
const choice = (name: string) => root.all('raf-direction').find((n) => n.textContent === name)!;
const chosen = () => root.all('raf-direction').filter((n) => n.attributes['aria-pressed'] === 'true').map((n) => n.textContent);
// A user chooses a screen direction in the panel of Settings, and closes it again with the gear. Upright, the
// choice of Landscape only brings the rotate prompt over both, so the gear cannot be reached then. The
// stand-in has no layout and does not refuse a press on what is covered: a test must not call close() there.
function select(name: string): void {
  touch(settings());
  expect(dialog().hidden).toBe(false);
  touch(choice(name));
}
const close = () => touch(settings());
function choose(name: string): void {
  select(name);
  close();
}
const upright = () => one('raf').className.split(' ').includes('raf-upright');
/** What a phone held this way shows and does. */
const state = () => ({ prompt: !one('raf-rotate').hidden, paused: ui.paused(), upright: upright() });
function turn(to: 'upright' | 'sideways'): void {
  phone.matches = to === 'upright';
  phone.dispatchEvent(new Event('change'));
}

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1';

/** A fresh page load, on the title; what is stored stays. */
async function load({ userAgent = '', api = true, motion = false, vibrates = false } = {}): Promise<void> {
  vi.resetModules();
  page = install({
    // With motion the timers are the test's to run.
    setTimeout: motion ? setTimeout : () => 0, clearTimeout: motion ? clearTimeout : () => {},
    matchMedia: (query: string) => (
      query.includes('orientation') ? phone : { matches: !motion && query.includes('reduced-motion'), addEventListener() {} } // reduced motion: a press acts at once
    ),
    userAgent, touchPoints: 5, rect: { width: 10, height: 10 },
    storage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => void store.set(key, value) },
  });
  if (vibrates) Object.assign(navigator, { vibrate: () => true });
  requestFullscreen = vi.fn();
  Object.assign(document.documentElement, { requestFullscreen });
  Object.assign(document, { fullscreenEnabled: api });
  root = page.root;
  const { createUi } = await import('../src/ui');
  const nothing = () => {};
  ui = createUi(root as unknown as HTMLElement, {
    onStart: nothing, onEndMove: nothing, onAimDelta: nothing, onFire: nothing, onPass: nothing,
    onChangeShell: nothing, onRestart: nothing, onQuit, onMute: nothing,
    audio: {
      sound: { volume: () => 50, setVolume: nothing, sample: nothing },
      music: { on: () => true, setOn: nothing, volume: () => 50, setVolume: nothing },
    },
  });
  ui.showTitle();
}

beforeEach(() => {
  store = new Map();
  phone = Object.assign(new EventTarget(), { matches: false });
  orientation = { lock: vi.fn(async () => {}), unlock: vi.fn() };
  vi.stubGlobal('screen', { orientation });
});
afterEach(() => {
  vi.useRealTimers();
  page.reset();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the Settings button', () => {
  it('is on the title screen and in a match alone in the bar', async () => {
    await load();
    const shown = () => one('raf-tools').children.filter((n) => !n.hidden).map((n) => n.attributes['aria-label'] ?? n.textContent);
    expect(shown()).toEqual(['Settings']);
    ui.showHud();
    expect(shown()).toEqual(['Settings']);
    expect(dialog().hidden).toBe(true);
    touch(settings());
    expect(dialog().hidden).toBe(false);
  });

  it('opens the panel as it is pressed in a match, also with motion', async () => {
    vi.useFakeTimers();
    await load({ motion: true });
    ui.showHud();
    touch(settings());
    expect(dialog().hidden).toBe(false);
    expect(settings().className.split(' ')).toContain('raf-open');
  });

  it('has its tools out exactly while the panel is open, whatever screen comes or goes', async () => {
    await load();
    const both = () => [!dialog().hidden, settings().className.split(' ').includes('raf-open')];
    const screens: [string, () => void][] = [
      ['a match', () => ui.showHud()], ['its result', () => ui.showResult('player')], ['the title', () => ui.showTitle()],
      ['a match between two', () => ui.showHud(true)], ['the two-player screen', () => ui.showTwoPlayers([])],
    ];
    for (const [name, go] of screens) {
      touch(settings());
      go();
      const [open, out] = both();
      expect(out, name).toBe(open);
      if (open) touch(settings());
      expect(both(), name).toEqual([false, false]);
      touch(settings());
      expect(both(), name).toEqual([true, true]);
      touch(one('raf-full')); // closes the panel too
      expect(both(), name).toEqual([false, false]);
    }
  });

  it('does nothing while Start is on its way to the next screen', async () => {
    vi.useFakeTimers();
    await load({ motion: true });
    click(one('raf-start'));
    touch(settings());
    expect(dialog().hidden).toBe(true);
    expect(settings().className.split(' ')).not.toContain('raf-open');
    vi.runAllTimers();
    expect(one('raf-screen').className.split(' ')).toContain('raf-select');
    touch(settings());
    expect(dialog().hidden).toBe(false);
  });

  it('opens a panel with sound, screen and language in groups', async () => {
    await load();
    const groups = one('raf-settings-groups').children;
    expect(groups.map((g) => g.children[0].textContent)).toEqual(['Audio', 'Screen', 'Language']);
    const [sound, screen, language] = groups;
    expect(sound.all('raf-audio-row').map((n) => n.all('raf-btn')[0].attributes['aria-label'])).toEqual(['Sound on', 'Music on']);
    expect(sound.all('raf-audio-row').map((n) => n.querySelector('input')!.attributes['aria-label'])).toEqual(['Sound volume', 'Music volume']);
    expect(screen.all('raf-btn').map((n) => n.textContent)).toEqual(
      ['Full screen', 'Landscape only', 'Follow the phone', '', 'Follow phone', 'On', 'Off'], // '' is the picture-only "i" of menu animations
    );
    expect(language.all('raf-btn').map((n) => n.textContent)).toEqual(['中文 / EN']);
  });

  it('switches the language of the panel and of the screen behind it', async () => {
    await load();
    touch(settings());
    const start = () => one('raf-primary').textContent;
    expect([start(), settings().attributes['aria-label']]).toEqual(['Start game', 'Settings']);
    touch(one('raf-lang'));
    expect([start(), settings().attributes['aria-label'], chosen()]).toEqual(['開始遊戲', '設定', ['僅橫向']]);
    expect(store.get('raf-lang')).toBe('zh-TW');
    expect(dialog().hidden).toBe(false);
  });
});

describe('the panel of Settings in a match', () => {
  const book = () => one('raf-settings-book');
  const newMatch = () => one('raf-settings-quit');
  const question = (text: string) => root.all('raf-confirm').find((n) => n.textContent.includes(text))!;
  const screen = () => one('raf-screen');
  const reading = () => !screen().hidden && screen().className.split(' ').includes('raf-guide');
  const foot = () => dialog().all('raf-confirm-row')[0].children.filter((n) => !n.hidden)
    .map((n) => n.attributes['aria-label'] ?? n.textContent);

  it.each([['en-US', 'Guidebook', 'New match', 'Disconnect', 'Close'], ['zh-TW', '指南書', '新對戰', '中斷連線', '關閉']])(
    'holds the book and the way out of the match, named in %s', async (lang, guide, quit, leave, shut) => {
      store.set('raf-lang', lang);
      await load();
      ui.showHud();
      touch(settings());
      expect(foot()).toEqual([guide, quit, shut]);
      expect(book().all('raf-art-book')).toHaveLength(1);
      ui.showHud(true);
      expect(foot()).toEqual([guide, leave, shut]);
    },
  );

  it('has neither on a menu, nor once a match has been decided', async () => {
    await load();
    touch(settings());
    expect(foot()).toEqual(['Close']); // the title has a guidebook button of its own
    ui.showHud();
    expect(foot()).toEqual(['Guidebook', 'New match', 'Close']);
    expect(book().hidden).toBe(false);
    ui.showResult('player');
    expect([book().hidden, newMatch().hidden]).toEqual([true, true]);
  });

  it.each([[false, 'Abandon this match?'], [true, 'Disconnect? This match will have no result.']])(
    'asks before it gives the match up (two devices: %s)', async (two, text) => {
      await load();
      onQuit.mockClear();
      ui.showHud(two);
      touch(settings());
      touch(newMatch());
      expect(dialog().hidden).toBe(true);
      expect([question(text).hidden, ui.paused()]).toEqual([false, true]);
      touch(question(text).all('raf-no')[0]);
      expect([question(text).hidden, ui.paused(), onQuit.mock.calls.length]).toEqual([true, false, 0]);
      touch(settings());
      touch(newMatch());
      touch(question(text).all('raf-yes')[0]);
      expect(onQuit).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['its book', 'Escape'])('opens the guidebook over the match, which %s goes back to', async (way) => {
    await load();
    ui.showHud();
    touch(settings());
    touch(book());
    expect(dialog().hidden).toBe(true);
    expect(reading()).toBe(true);
    expect(screen().all('raf-back')).toHaveLength(0);
    expect(page.focused).toBe(one('raf-to-guide'));
    // The keys do not drive the match behind the book.
    page.key('KeyD');
    expect(ui.stick()).toEqual({ x: 0, y: 0 });
    touch(settings()); // the panel over the book offers no second one
    expect(book().hidden).toBe(true);
    touch(settings());
    if (way === 'Escape') page.key('Escape');
    else click(one('raf-to-guide'));
    expect(screen().hidden).toBe(true);
    expect(dialog().hidden).toBe(true);
    expect(page.focused).toBe(settings());
    page.key('KeyD');
    expect(ui.stick()).not.toEqual({ x: 0, y: 0 });
  });

  it('gives the guidebook way to a result that comes meanwhile', async () => {
    await load();
    ui.showHud();
    touch(settings());
    touch(book());
    ui.showResult('computer');
    expect(reading()).toBe(false);
    expect(screen().className.split(' ')).toContain('raf-result');
  });

  it('fits a narrow phone: its foot wraps, and the book is no smaller than a finger', async () => {
    const { sheet } = await import('./sheet');
    const code = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (selector: string) => [...code.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
      .filter(([, names]) => names.split(',').some((name) => name.trim() === selector))
      .map(([, , body]) => body).join('');
    expect(rule('.raf-settings-panel .raf-confirm-row')).toMatch(/flex-wrap: wrap;/);
    expect(rule('.raf-confirm-row .raf-btn.raf-settings-book')).toMatch(/min-width: 48px;/);
    expect(rule('.raf-btn')).toMatch(/min-height: 48px;/);
  });
});

/** The hints of the panel. `at`: which of them, where there are both. */
const HINTS = [
  {
    row: 'motion', at: 0, name: 'Menu animations', choices: ['Follow phone', 'On', 'Off'],
    words: {
      'en-US': [
        'About menu animations', 'Menu animations not moving?',
        'With "Follow phone", animations stop while the phone\'s reduce-motion setting is on. Choose "On" to always play them.',
        'iPhone: Settings → Accessibility → Motion → Reduce Motion',
        'Android: Settings → Accessibility → Color and motion → Remove animations', 'Close',
      ],
      'zh-TW': [
        '選單動畫說明', '選單動畫沒有動？',
        '選「跟隨手機」時，手機若開啟減少動態效果，動畫會停用。選「開啟」則一律播放。',
        'iPhone：設定 → 輔助使用 → 動態效果 → 減少動態效果',
        'Android：設定 → 無障礙設定 → 色彩和動態 → 移除動畫', '關閉',
      ],
    },
  },
  {
    row: 'vibration', at: 1, name: 'Vibration', choices: ['On', 'Off'],
    words: {
      'en-US': [
        'About vibration', 'No vibration?',
        'Vibration needs the phone\'s "Touch feedback" and "Media vibration" turned on.',
        'Android: Settings → Sound & vibration → Vibration & haptics',
        'No vibration in silent mode, nor for small blasts or firing your own gun.',
        'iPhone and iPad do not support vibration.', 'Close',
      ],
      'zh-TW': [
        '震動說明', '震動沒有反應？',
        '震動需要手機開啟「觸覺回饋」與「媒體震動」。',
        'Android：設定 → 音效與震動 → 震動與觸覺回饋',
        '靜音模式下不會震動。小型爆炸與自己開火時也不會震動。',
        'iPhone 與 iPad 不支援震動。', '關閉',
      ],
    },
  },
] as const;

describe.each(HINTS)('the hint about $row', ({ row, at, name, choices, words: texts }) => {
  const info = () => dialog().all('raf-info')[at];
  const hint = () => root.all('raf-over-settings')[at];
  const shut = () => hint().all('raf-btn')[0];
  const buttons = () => root.all(`raf-${row}`);
  const last = () => buttons()[choices.length - 1];
  const switches = () => buttons().map((n) => [n.textContent, n.attributes['aria-pressed']]);
  async function openSettings(): Promise<void> {
    await load({ vibrates: true });
    touch(settings());
  }

  it('has its "i" right after the title of the row', async () => {
    await openSettings();
    const title = dialog().all('raf-modes-label')[at];
    expect(title.children.map((n) => n.textContent || n.attributes['aria-label'])).toEqual([name, texts['en-US'][0]]);
    expect(title.parent!.attributes['aria-label']).toBe(name);
    expect(info().attributes['aria-haspopup']).toBe('dialog');
    expect(info().svgs()).toBe(1);
    expect(hint().hidden).toBe(true);
  });

  it.each([['a pointer', touch], ['the keyboard', click]])('is opened and closed by %s, back to Settings', async (_, press) => {
    await openSettings();
    press(info());
    expect([hint().hidden, dialog().hidden]).toEqual([false, false]);
    expect(page.focused).toBe(shut());
    press(shut());
    expect([hint().hidden, dialog().hidden]).toEqual([true, false]);
    expect(page.focused).toBe(info());
    expect(settings().className.split(' ')).toContain('raf-open');
  });

  it('is closed by Escape before Settings is', async () => {
    await openSettings();
    click(info());
    page.key('Escape');
    expect([hint().hidden, dialog().hidden]).toEqual([true, false]);
    expect(page.focused).toBe(info());
    page.key('Escape');
    expect(dialog().hidden).toBe(true);
  });

  it('follows the language, also one set while it is open', async () => {
    await openSettings();
    const words = () => [info().attributes['aria-label'], ...hint().all().filter((n) => ['h3', 'p', 'button'].includes(n.tag)).map((n) => n.textContent)];
    click(info());
    expect(words()).toEqual(texts['en-US']);
    const { setLang } = await import('../src/i18n');
    setLang('zh-TW');
    expect(hint().hidden).toBe(false);
    expect(words()).toEqual(texts['zh-TW']);
    expect(hint().children[0].attributes['aria-label']).toBe(texts['zh-TW'][1]);
  });

  it.each(['en-US', 'zh-TW'] as const)('breaks each way to a switch at its arrows only, in %s', async (lang) => {
    store.set('raf-lang', lang);
    await openSettings();
    const ways = hint().all().filter((n) => n.tag === 'p' && n.all('raf-menu-name').length > 0);
    expect(ways.map((n) => n.textContent)).toEqual(texts[lang].filter((text) => text.includes(' → ')));
    for (const way of ways) {
      const names = way.textContent.split(' → ');
      expect(way.all('raf-menu-name').map((n) => n.textContent)).toEqual(names);
      expect(way.children.map((n) => n.textContent)).toEqual(names.flatMap((part, i) => (i ? [' → ', part] : [part])));
    }
    const { sheet } = await import('./sheet');
    expect(sheet()).toMatch(/\.raf-menu-name \{\s*white-space: nowrap;/);
  });

  it('leaves the choice as it is, and the buttons of the row work as before', async () => {
    await openSettings();
    touch(info());
    touch(shut());
    expect(switches()).toEqual(choices.map((text, i) => [text, String(i === 0)]));
    expect(store.has(`raf-${row}`)).toBe(false);
    touch(last());
    expect(switches()).toEqual(choices.map((text) => [text, String(text === 'Off')]));
    expect(store.get(`raf-${row}`)).toBe('off');
  });

  it('leaves the match under Settings covered and waiting, and keeps every key from what listens after it', async () => {
    await load({ vibrates: true });
    ui.showHud();
    touch(settings());
    const other = vi.fn();
    window.addEventListener('keydown', other);
    for (const press of [() => touch(info()), () => touch(shut()), () => click(info()), () => page.key('Escape')]) {
      press();
      expect([dialog().hidden, ui.paused()]).toEqual([false, true]);
      other.mockClear();
      page.key('KeyD');
      expect(other).toHaveBeenCalledTimes(hint().hidden ? 1 : 0);
      expect(ui.stick()).toEqual({ x: 0, y: 0 });
    }
  });

  /** Every button that is on the page under the hint. */
  const beneath = () => [settings(), ...dialog().querySelectorAll('.raf-btn')].filter((n) => !n.hidden);

  /** Whether a browser would give the node no press: the stand-in does not refuse one itself. */
  const isInert = (node: FakeElement | null): boolean => !!node && (node.inert || isInert(node.parent));

  it('keeps every control under it from focus and press, and gives them back', async () => {
    await openSettings();
    click(info());
    for (const node of beneath()) {
      expect(isInert(node), node.className).toBe(true);
      node.focus();
      expect(page.focused, node.className).toBe(shut());
    }
    expect(isInert(hint())).toBe(false);
    click(shut());
    expect(beneath().filter(isInert)).toEqual([]);
    touch(last());
    expect(store.get(`raf-${row}`)).toBe('off');
    close();
    expect(dialog().hidden).toBe(true);
  });

  it('lets no press on it, down to its click, reach a control of Settings', async () => {
    await openSettings();
    click(info());
    const reached = vi.fn();
    for (const node of [dialog(), ...beneath()]) node.addEventListener('click', reached);
    page.press(hint());
    expect([hint().hidden, dialog().hidden, page.focused === shut()]).toEqual([false, false, true]);
    // The click of the finger that closes it goes to what is under it by then.
    page.touch(shut(), () => one('raf-lang'));
    expect([hint().hidden, dialog().hidden, reached.mock.calls.length]).toEqual([true, false, 0]);
    expect(store.has('raf-lang')).toBe(false);
  });

  it('keeps the focus through a press beside it, and gets it back with Tab either way', async () => {
    await openSettings();
    click(info());
    expect(page.send(hint(), 'mousedown').defaultPrevented).toBe(true); // a browser then leaves the focus
    for (const shiftKey of [true, false]) {
      shut().blur(); // one that does not
      expect(page.key('Tab', { shiftKey }).defaultPrevented).toBe(true);
      expect(page.focused).toBe(shut());
    }
    shut().blur();
    page.press(hint());
    expect(page.focused).toBe(shut());
  });

  it.each(['raf-settings', 'Close'])('goes with Settings, however that is closed (%s)', async (way) => {
    await openSettings();
    click(info());
    const node = way === 'Close' ? dialog().all('raf-btn').find((n) => n.textContent === way)! : settings();
    // The events themselves, as from a browser that knows no \`inert\`.
    for (const type of ['pointerdown', 'pointerup']) page.send(node, type);
    expect([dialog().hidden, hint().hidden]).toEqual([true, true]);
    touch(settings());
    expect([dialog().hidden, hint().hidden]).toEqual([false, true]);
    touch(last());
    expect(store.get(`raf-${row}`)).toBe('off');
  });

  it('is gone before the prompt to resume shows, which has the keys to itself', async () => {
    await openSettings();
    ui.showHud(true);
    click(info());
    ui.showTitle(); // the other device left
    const answer = vi.fn();
    ui.askResume(answer);
    const prompt = one('raf-resume');
    expect([hint().hidden, prompt.hidden, prompt.inert]).toEqual([true, false, false]);
    const [yes, no] = prompt.all('raf-btn');
    expect(page.focused).toBe(yes);
    page.key('Tab');
    expect(page.focused).toBe(no);
    expect(answer).not.toHaveBeenCalled();
  });

  it('is all that a held Escape closes: the match goes on waiting', async () => {
    await load({ vibrates: true });
    ui.showHud();
    touch(settings());
    click(info());
    const other = vi.fn();
    window.addEventListener('keydown', other);
    page.key('Escape');
    expect(other).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) page.key('Escape', { repeat: true });
    expect([hint().hidden, dialog().hidden, ui.paused()]).toEqual([true, false, true]);
    page.key('Escape');
    expect([dialog().hidden, ui.paused()]).toEqual([true, false]);
  });

  it('is not closed by a repeated Escape', async () => {
    await openSettings();
    click(info());
    page.key('Escape', { repeat: true });
    expect([hint().hidden, dialog().hidden]).toEqual([false, false]);
  });

  it('keeps Tab from switching sides in a two-player match on one page', async () => {
    await load({ vibrates: true });
    const onSwitch = vi.fn();
    ui.showHud(true);
    ui.offerSwitch(onSwitch);
    touch(settings());
    click(info());
    page.key('Tab');
    page.key('Tab', { shiftKey: true });
    shut().blur();
    page.key('Tab');
    expect([onSwitch.mock.calls.length, page.focused === shut()]).toEqual([0, true]);
    click(shut());
    page.key('Tab');
    expect(onSwitch).not.toHaveBeenCalled(); // Settings is still open
    close();
    page.key('Tab');
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });

  /** What is left of a hint that is closed: nodes that it made inert, and listeners for keys on their way down. */
  const left = () => ({
    inert: root.all().filter((n) => n.inert && !n.classes().includes('raf-resume')).length, // that one sees to its own
    keys: page.window.listeners.filter((l) => ['keydown', 'keyup'].includes(l.type) && l.capture).length,
  });
  const keyUp = (code: string) => void page.send(page.focused ?? page.root, 'keyup', { code });
  /** Enter goes down on what has the focus, or repeats: a browser then presses that button, unless it is told not to. */
  function enter(repeat = false): void {
    const at = page.focused;
    if (!page.key('Enter', { repeat }).defaultPrevented && at?.tag === 'button') page.click(at);
  }

  it('closes as the prompt to turn the phone comes over it, which then has the keys', async () => {
    await openSettings();
    const before = left();
    click(info());
    expect(left()).not.toEqual(before);
    turn('upright');
    expect([hint().hidden, dialog().hidden]).toEqual([true, false]);
    expect(page.focused).toBe(one('raf-play-upright'));
    expect(left().keys).toBe(before.keys);
    expect(beneath().filter((n) => !isInert(n))).toEqual([]); // so Tab, which is the browser's here, has nowhere else to go
    expect(page.key('Tab').defaultPrevented).toBe(false);
    click(info()); // from the keyboard, which still reaches the panel
    expect(hint().hidden).toBe(true);
    turn('sideways');
    expect(left()).toEqual(before);
    click(info());
    expect(hint().hidden).toBe(false);
  });

  it('closes with Settings before the prompt to resume, over which neither opens again', async () => {
    await openSettings();
    const before = left();
    click(info());
    const answer = vi.fn();
    ui.askResume(answer);
    const prompt = one('raf-resume');
    expect([hint().hidden, dialog().hidden, prompt.hidden]).toEqual([true, true, false]);
    expect(page.focused).toBe(prompt.all('raf-yes')[0]);
    expect(left()).toEqual(before);
    for (const press of [touch, click]) {
      press(settings());
      expect(dialog().hidden).toBe(true);
    }
    page.key('Escape');
    expect(answer.mock.calls).toEqual([[false]]);
    touch(settings());
    expect(dialog().hidden).toBe(false);
  });

  it('takes the repeats of the Escape that closed it from the prompt to resume too', async () => {
    await openSettings();
    const before = left();
    click(info());
    page.key('Escape');
    const answer = vi.fn();
    ui.askResume(answer);
    for (let i = 0; i < 3; i++) page.key('Escape', { repeat: true });
    keyUp('ShiftLeft'); // of another key
    page.key('Escape', { repeat: true });
    expect([one('raf-resume').hidden, answer.mock.calls.length]).toEqual([false, 0]);
    keyUp('Escape');
    expect(left()).toEqual(before);
    page.key('Escape');
    expect(answer.mock.calls).toEqual([[false]]);
  });

  it.each<[string, () => void]>([
    ['a match', () => ui.showHud(true)],
    ['the result of two players', () => ui.versus.showVersusResult({ won: true, record: { wins: 1, losses: 0 }, earned: [] }, { onRematch() {}, onChange() {}, onLeave() {} })],
    ['the result against the computer', () => ui.showResult('player')],
    ['the two-player screen, as the other device is gone', () => ui.showTwoPlayers([])],
    ['the title', () => ui.showTitle()],
    ['a connection screen', () => ui.showPairing('host')],
    ['the connection being made', () => ui.versus.showConnecting(() => {})],
    ['the vehicles', () => ui.versus.showPicks({ onPick() {}, onBack() {} })],
    ['the wait for the other player', () => ui.versus.showWait(() => {})],
  ])('closes as another screen comes under it: %s', async (_, change) => {
    await load({ vibrates: true });
    ui.showHud(true);
    touch(settings());
    const before = left();
    click(info());
    change();
    expect([hint().hidden, dialog().hidden]).toEqual([true, false]);
    expect(left()).toEqual(before);
    page.key('Tab');
    expect(dialog().contains(page.focused)).toBe(true);
    page.key('Escape');
    expect([dialog().hidden, isInert(one('raf-screen'))]).toEqual([true, false]);
  });

  it('stays as the screen under it is only drawn again', async () => {
    await load({ vibrates: true });
    ui.versus.showPicks({ onPick() {}, onBack() {} });
    touch(settings());
    click(info());
    ui.versus.setPeer({ ready: true, away: false });
    expect(hint().hidden).toBe(false);
  });

  it('opens at its title each time, also where Close is below the screen, and scrolls with a key that is held', async () => {
    await openSettings();
    const box = hint().children[0];
    const focus = shut().focus.bind(shut());
    shut().focus = (options?: FocusOptions) => {
      if (!options?.preventScroll) box.scrollTop = 56; // as a browser brings it into view
      focus();
    };
    for (let i = 0; i < 2; i++) {
      click(info());
      expect([box.scrollTop, page.focused === shut()]).toEqual([0, true]);
      for (const code of ['ArrowDown', 'PageDown']) {
        for (const repeat of [false, true]) expect(page.key(code, { repeat }).defaultPrevented).toBe(false);
        keyUp(code);
      }
      page.key('Tab');
      expect(box.scrollTop).toBe(56);
      click(shut());
    }
  });

  it('closes as an update is about to load the page, and as the button to try again comes', async () => {
    await openSettings();
    const before = left();
    click(info());
    ui.lock(true);
    expect([hint().hidden, dialog().hidden]).toEqual([true, false]);
    expect(left()).toEqual(before);
    click(info());
    expect(hint().hidden).toBe(false);
    ui.offerUpdate({ seconds: null, failed: true, update: () => {} });
    expect(hint().hidden).toBe(true);
    expect(left()).toEqual(before);
  });

  it('closes as an update is offered, not with each second that is counted down', async () => {
    await openSettings();
    click(info());
    ui.offerUpdate({ seconds: 5, update: () => {} });
    expect(hint().hidden).toBe(true);
    click(info());
    ui.offerUpdate({ seconds: 4, update: () => {} });
    expect(hint().hidden).toBe(false);
    ui.offerUpdate(null);
    expect(hint().hidden).toBe(false);
  });

  it('closes as an update fails that was counting down, whose button to try again can then be reached', async () => {
    await openSettings();
    ui.offerUpdate({ seconds: 5, update: () => {} });
    click(info());
    const update = vi.fn();
    ui.offerUpdate({ seconds: null, failed: true, update });
    expect([hint().hidden, dialog().hidden]).toEqual([true, false]);
    close();
    const retry = one('raf-update-retry');
    expect(isInert(retry)).toBe(false);
    page.press(retry);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('closes as the picture is lost, and as the button to load the page again comes', async () => {
    await load({ vibrates: true });
    ui.showHud();
    touch(settings());
    const before = left();
    click(info());
    ui.peerNotice('error.graphicsLost');
    expect(hint().hidden).toBe(true);
    click(info());
    ui.peerNotice(null); // between two devices the session says its own with every frame, before this
    ui.peerNotice('error.graphicsLost');
    expect(hint().hidden).toBe(false);
    ui.offerReload(true);
    expect([hint().hidden, dialog().hidden, one('raf-reload').hidden]).toEqual([true, false, false]);
    expect(left()).toEqual(before);
  });

  it('opens once as Enter is held down on its "i", and closes once', async () => {
    await openSettings();
    const before = left();
    info().focus();
    enter();
    for (let i = 0; i < 3; i++) enter(true);
    expect([hint().hidden, page.focused === shut()]).toEqual([false, true]);
    keyUp('Enter');
    enter();
    for (let i = 0; i < 4; i++) {
      expect([hint().hidden, page.focused === info()]).toEqual([true, true]);
      enter(true);
    }
    keyUp('Enter');
    expect(left()).toEqual(before);
    enter();
    expect(hint().hidden).toBe(false);
  });

  it('takes the Enter that opened it from what comes over it', async () => {
    await openSettings();
    info().focus();
    enter();
    const answer = vi.fn();
    ui.askResume(answer);
    expect(page.focused).toBe(one('raf-resume').all('raf-yes')[0]);
    enter(true);
    expect(answer).not.toHaveBeenCalled();
    enter(); // pressed anew, also where nobody has heard the release
    expect(answer.mock.calls).toEqual([[true]]);
  });

  it('leaves nothing inert and no listener behind, however it is closed', async () => {
    await load({ vibrates: true });
    ui.showHud();
    touch(settings());
    const before = left();
    const ways = [
      () => click(shut()), () => touch(shut()), () => (page.key('Escape'), keyUp('Escape')),
      () => turn('upright'), () => ui.lock(true), () => ui.offerReload(true), () => close(),
    ];
    for (const way of ways) {
      click(info());
      expect(left().keys, String(way)).toBe(before.keys + 2);
      way();
      expect([hint().hidden, left().keys], String(way)).toEqual([true, before.keys]);
      turn('sideways'); // the prompt has made inert what is under it
      expect(left(), String(way)).toEqual(before);
    }
  });

  it('lies over the panel and the gear, and its "i" keeps the title on one line with room for a finger', async () => {
    const { sheet } = await import('./sheet');
    const code = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (selector: string) => [...code.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
      .filter(([, names]) => names.split(',').some((name) => name.trim() === selector))
      .map(([, , body]) => body).join('');
    expect(rule('.raf-over-settings')).toMatch(/z-index: var\(--z-open-gear\);/);
    // A line of its own over the buttons, of one line itself: as the title of the difficulties.
    expect(rule('.raf-modes > span')).toMatch(/flex-basis: 100%;/);
    expect(rule('.raf-modes > .raf-modes-label')).toMatch(/display: flex;/);
    expect(rule('.raf-modes > .raf-modes-label')).not.toMatch(/wrap/);
    // The same size as the "i" of the title screen: nothing here takes from it.
    expect(rule('.raf-modes .raf-info')).toMatch(/min-width: 44px;\s*min-height: 44px;/);
    expect(rule('.raf-settings-groups .raf-modes .raf-info').trim()).toBe('margin-top: -10px;');
  });
});

describe('the hints of Settings', () => {
  const marks = () => dialog().all('raf-info');
  const hints = () => root.all('raf-over-settings');

  it('are two where the browser can vibrate, and the one about menu animations everywhere', async () => {
    await load({ vibrates: true });
    expect([marks().length, hints().length]).toEqual([2, 2]);
    for (const userAgent of ['', IPHONE]) {
      await load({ userAgent });
      expect(marks().map((n) => n.attributes['aria-label'])).toEqual(['About menu animations']);
      expect(hints()).toHaveLength(1);
      expect(root.all('raf-vibration')).toHaveLength(0);
    }
  });

  it.each([[0, 1], [1, 0]])('are never open together (%i, then %i), and each gives the focus back to its own "i"', async (first, second) => {
    await load({ vibrates: true });
    touch(settings());
    click(marks()[first]);
    // The events themselves, as from a browser that knows no `inert`.
    for (const type of ['pointerdown', 'pointerup']) page.send(marks()[second], type);
    expect([hints()[first].hidden, hints()[second].hidden]).toEqual([true, false]);
    expect(page.focused).toBe(hints()[second].all('raf-btn')[0]);
    expect([dialog().inert, hints()[second].inert]).toEqual([true, false]);
    page.key('Escape');
    expect([...hints().map((n) => n.hidden), dialog().hidden, dialog().inert]).toEqual([true, true, false, false]);
    expect(page.focused).toBe(marks()[second]);
    click(marks()[first]);
    page.key('Escape');
    expect(page.focused).toBe(marks()[first]);
  });

  it.each(['en-US', 'zh-TW'] as const)('name the choices of the row as its buttons do, in %s', async (lang) => {
    store.set('raf-lang', lang);
    await load();
    const [follow, on] = root.all('raf-motion').map((n) => n.textContent);
    const quoted = [...hints()[0].textContent.matchAll(/[「"](.+?)[」"]/g)].map(([, name]) => name);
    expect(quoted).toEqual([follow, on]);
  });
});

describe('the screen direction', () => {
  it('is landscape only at first: held upright, the phone shows the prompt and the match waits', async () => {
    await load();
    expect(chosen()).toEqual(['Landscape only']);
    ui.showHud();
    expect(state()).toEqual({ prompt: false, paused: false, upright: false });
    turn('upright');
    expect(state()).toEqual({ prompt: true, paused: true, upright: false });
    turn('sideways');
    expect(state()).toEqual({ prompt: false, paused: false, upright: false });
  });

  it('follows the phone once chosen, at once and during a match', async () => {
    await load();
    ui.showHud();
    touch(settings());
    touch(choice('Follow the phone'));
    expect(chosen()).toEqual(['Follow the phone']);
    turn('upright');
    expect(state()).toEqual({ prompt: false, paused: true, upright: true }); // for the panel, all along
    touch(choice('Landscape only'));
    expect(state()).toEqual({ prompt: true, paused: true, upright: false });
    turn('sideways'); // the prompt goes, and the panel under it can be reached again
    expect(state()).toEqual({ prompt: false, paused: true, upright: false });
    expect(dialog().hidden).toBe(false);
    touch(choice('Follow the phone'));
    expect(chosen()).toEqual(['Follow the phone']);
    close();
    turn('upright');
    expect(state()).toEqual({ prompt: false, paused: false, upright: true });
    turn('sideways');
    expect(state()).toEqual({ prompt: false, paused: false, upright: false });
  });

  it('can be changed from the prompt itself, with a finger or a key', async () => {
    for (const press of [touch, click]) {
      store.clear();
      phone.matches = true;
      await load();
      ui.showHud();
      expect(state()).toEqual({ prompt: true, paused: true, upright: false });
      const [button] = one('raf-rotate').all('raf-btn');
      expect(button.textContent).toBe('Play upright');
      press(button);
      expect(store.get('raf-direction')).toBe('follow');
      expect(state()).toEqual({ prompt: false, paused: false, upright: true });
      expect(chosen()).toEqual(['Follow the phone']);
    }
  });

  it('is stored, and there again after a reload; anything else stored counts as landscape only', async () => {
    await load();
    choose('Follow the phone');
    expect(store.get('raf-direction')).toBe('follow');
    phone.matches = true;
    await load();
    expect(chosen()).toEqual(['Follow the phone']);
    expect(state()).toEqual({ prompt: false, paused: false, upright: true });
    select('Landscape only');
    expect(state().prompt).toBe(true);
    await load(); // the gear is under the prompt
    expect([chosen(), state().prompt]).toEqual([['Landscape only'], true]);
    store.set('raf-direction', 'sideways');
    await load();
    expect(chosen()).toEqual(['Landscape only']);
  });

  it('drops the stick when the phone is turned', async () => {
    await load();
    choose('Follow the phone');
    ui.showHud();
    const stick = one('raf-stick');
    page.send(stick, 'pointerdown');
    page.send(stick, 'pointermove');
    page.send(stick, 'pointermove', { clientX: 90 });
    expect(ui.stick().x).toBeGreaterThan(0.9);
    turn('upright');
    expect(ui.stick()).toEqual({ x: 0, y: 0 });
  });
});

describe('the screen itself', () => {
  const settle = () => new Promise((done) => setTimeout(done, 0));
  /** What the screen was held to since the last look. */
  const held = () => orientation.lock.mock.calls.splice(0).map(([to]) => to as string);
  /** Rejections that nobody caught, which a browser reports as errors. */
  const loose: unknown[] = [];
  const node = (globalThis as unknown as { process: Record<'on' | 'off', (type: string, run: (reason: unknown) => void) => void> }).process;
  const note = (reason: unknown) => void loose.push(reason);
  beforeEach(() => {
    loose.length = 0;
    node.on('unhandledRejection', note);
  });
  afterEach(() => void node.off('unhandledRejection', note));

  it('is let go at once with Follow the phone, and held sideways again with Landscape only', async () => {
    await load();
    held();
    touch(settings());
    touch(choice('Follow the phone'));
    expect(held()).toEqual(['any']);
    touch(choice('Landscape only'));
    expect(held()).toEqual(['landscape']);
    phone.matches = true;
    await load();
    held();
    touch(one('raf-play-upright'));
    expect(held()).toEqual(['any']);
    expect(orientation.unlock).not.toHaveBeenCalled(); // back to the manifest an installed app came with
  });

  it.each([[null, 'landscape'], ['landscape', 'landscape'], ['follow', 'any']])('is held as stored (%s) from the start: %s', async (stored, to) => {
    if (stored) store.set('raf-direction', stored);
    await load();
    expect(held()).toEqual([to]);
  });

  it('is held again when the page comes back, not when it goes', async () => {
    store.set('raf-direction', 'follow');
    await load();
    held();
    Object.assign(document, { hidden: true });
    page.send(page.document, 'visibilitychange');
    expect(held()).toEqual([]);
    Object.assign(document, { hidden: false });
    page.send(page.document, 'visibilitychange');
    expect(held()).toEqual(['any']);
  });

  it.each([
    ['refuses', () => ({ lock: vi.fn(async () => Promise.reject(new Error('no'))) })],
    ['throws', () => ({ lock: vi.fn(() => { throw new Error('no'); }) })],
    ['has no lock', () => ({})],
    ['has no orientation', () => undefined],
  ])('may be one that %s: the choice counts all the same, without an error', async (_, make) => {
    vi.stubGlobal('screen', { orientation: make() });
    phone.matches = true;
    await load();
    page.send(page.document, 'visibilitychange');
    touch(one('raf-play-upright'));
    await settle();
    expect(store.get('raf-direction')).toBe('follow');
    expect(state()).toEqual({ prompt: false, paused: false, upright: true });
    expect(loose).toEqual([]);
  });

  it.each([['Landscape only', 'landscape'], ['Follow the phone', 'any']])('with %s is held to %s after going full screen', async (name, to) => {
    await load();
    touch(settings());
    touch(choice(name));
    held();
    let before: string[] = [];
    requestFullscreen.mockImplementation(async () => {
      before = held();
      Object.assign(document, { fullscreenElement: root });
    });
    touch(one('raf-full'));
    await settle();
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect([before, held()]).toEqual([[], [to]]);
    expect(dialog().hidden).toBe(true);
  });

  it('opens the steps for the home screen on an iPhone, in place of the panel', async () => {
    await load({ userAgent: IPHONE, api: false });
    const hint = root.all('raf-confirm').find((n) => n.all('raf-hint').length > 0 && !n.classes().includes('raf-over-settings'))!;
    touch(settings());
    touch(one('raf-full'));
    expect([dialog().hidden, hint.hidden, ui.paused()]).toEqual([true, false, true]);
  });
});

describe('the vehicles at the top of the match', () => {
  type Change = Partial<HudView> & { me?: Partial<VehicleState>; foe?: Partial<VehicleState> };
  const base = rig('ballista', 'tiger2').sim.state;
  let view: HudView;
  /** Puts the match on the HUD with these changes, which stay. */
  function show({ me, foe, ...rest }: Change = {}): void {
    view = { ...view, ...rest, player: { ...view.player, ...me }, computer: { ...view.computer, ...foe } };
    ui.updateHud(view);
  }
  /** Whose block is on the screen, by its label. */
  const shown = () => root.all('raf-fighter').filter((n) => !n.hidden).map((n) => n.all('raf-fighter-title')[0].children[0].textContent);

  async function begin(held: 'upright' | 'sideways'): Promise<void> {
    vi.useFakeTimers();
    await load();
    Object.assign(window, { setTimeout, clearTimeout });
    choose('Follow the phone');
    turn(held);
    ui.showHud();
    view = {
      turn: 'player', phase: 'move', player: { ...base.player }, computer: { ...base.computer },
      playerShell: 'shell', computerShell: 'shell', shellChangesLeft: 1, yawDeg: 0, pitchDeg: 0, canDrive: true, canAim: false,
      quietTurns: 0, beamCooldown: 0, canPass: false, difficulty: 'easy', pvp: false,
    } as HudView;
    show();
  }
  afterEach(() => void vi.useRealTimers());

  it('are one at a time upright: that of the side on turn', async () => {
    await begin('upright');
    expect(shown()).toEqual(['You']);
    show({ turn: 'computer' });
    expect(shown()).toEqual(['CPU']);
    show({ turn: 'player' });
    expect(shown()).toEqual(['You']);
  });

  it.each([
    ['damage', { foe: { hp: 5000 } }], ['fire', { foe: { burnStacks: 1 } }], ['a breakdown', { foe: { brokenDown: true } }],
    ['another vehicle', { foe: { id: 'runnerBike' } }], ['shields that go down', { foe: { shieldTurns: 2 } }],
  ] as [string, Change][])('change for two seconds upon %s of the other side', async (_, change) => {
    await begin('upright');
    show(change);
    expect(shown()).toEqual(['CPU']);
    vi.advanceTimersByTime(1900);
    show(); // the frames in between do not make it longer
    expect(shown()).toEqual(['CPU']);
    vi.advanceTimersByTime(200);
    expect(shown()).toEqual(['You']);
  });

  it('do not change for what is no news: energy, the side on turn, or shields counting down', async () => {
    await begin('upright');
    show({ foe: { shieldTurns: 2 } });
    vi.advanceTimersByTime(2100);
    show({ me: { hp: 4000, energy: 20 }, foe: { shieldTurns: 1, energy: 50 } });
    expect(shown()).toEqual(['You']);
    show({ foe: { shieldTurns: 0 } }); // ready again
    expect(shown()).toEqual(['CPU']);
  });

  it('show the player hit in the enemy turn, on into the own turn', async () => {
    await begin('upright');
    show({ turn: 'computer' });
    show({ me: { hp: 4000 } });
    expect(shown()).toEqual(['You']);
    show({ foe: { hp: 3000 } }); // on turn: its block is back soon anyway
    expect(shown()).toEqual(['You']);
    show({ turn: 'player' });
    vi.advanceTimersByTime(2100);
    expect(shown()).toEqual(['You']);
  });

  it.each([['player', 'You', 'CPU'], ['computer', 'CPU', 'You']] as const)(
    'show the other side when one update strikes both in the turn of the %s', async (side, own, other) => {
      await begin('upright');
      show({ turn: side });
      show({ me: { hp: 4000 }, foe: { hp: 3000 } });
      expect(shown()).toEqual([other]);
      vi.advanceTimersByTime(2100);
      expect(shown()).toEqual([own]);
    },
  );

  /** The text of each energy bar that is on the screen, with who it belongs to. */
  const energy = () => {
    const bars = (n: FakeElement): FakeElement[] => (n.hidden ? [] : [...(n.className.includes('raf-energy') ? [n] : []), ...n.children.flatMap(bars)]);
    return bars(one('raf-hud')).map((n) => n.textContent);
  };

  it('leave the own energy under the enemy while the player can drive, and only one bar of it ever', async () => {
    await begin('upright');
    show({ me: { energy: 70 } });
    expect(energy()).toEqual(['Energy 70']);
    show({ turn: 'computer', phase: 'flight', canDrive: false, foe: { energy: 45 } });
    expect([shown(), energy()]).toEqual([['CPU'], ['Energy 45']]); // the computer's own
    show({ canDrive: true, me: { energy: 60 } });
    expect([shown(), energy()]).toEqual([['CPU'], ['Energy 45', 'Energy 60']]);
    expect(one('raf-own-energy').textContent).toMatch(/^YouEnergy 60/); // how they move follows
    show({ me: { hp: 4000 } }); // its own block comes up
    expect([shown(), energy()]).toEqual([['You'], ['Energy 60']]);
    vi.advanceTimersByTime(2100);
    expect([shown(), energy()]).toEqual([['CPU'], ['Energy 45', 'Energy 60']]);
    turn('sideways');
    expect([shown(), energy()]).toEqual([['You', 'CPU'], ['Energy 60', 'Energy 45']]);
  });

  /** The energy bar of the enemy's block itself, if it is there; the player's line in that block is not it. */
  const theirs = () => one('raf-computer').children.filter((n) => n.className.includes('raf-energy') && !n.hidden);

  it.each(['easy', 'hard'] as const)("show the computer's energy under its HP on %s, sideways and upright", async (difficulty) => {
    for (const held of ['sideways', 'upright'] as const) {
      await begin(held);
      show({ difficulty, turn: 'computer', canDrive: false, foe: { energy: 80 } });
      const blocks = one('raf-computer').children;
      expect(theirs().map((n) => n.textContent)).toEqual(['Energy 80']);
      expect(blocks.indexOf(theirs()[0])).toBe(blocks.indexOf(one('raf-computer').all('raf-hp')[0]) + 1);
      show({ foe: { energy: 33.7 } });
      expect(theirs().map((n) => n.textContent)).toEqual(['Energy 33']);
    }
  });

  it.each([['on hell', { difficulty: 'hell' }], ['between two players', { pvp: true }]] as [string, Change][])(
    "show no energy of the enemy %s", async (_, change) => {
      await begin('sideways');
      show(change);
      expect(theirs()).toEqual([]);
      expect(energy()).toEqual(['Energy 100']);
    },
  );

  it('start a new match with the side on turn', async () => {
    await begin('upright');
    show({ foe: { hp: 0 } });
    ui.showHud();
    show({ foe: { hp: 10000 } });
    expect(shown()).toEqual(['You']);
  });

  it('are both there sideways, at all times, also after a turn of the phone', async () => {
    await begin('sideways');
    expect(shown()).toEqual(['You', 'CPU']);
    show({ turn: 'computer' });
    expect(shown()).toEqual(['You', 'CPU']);
    show({ me: { hp: 4000 } });
    expect(shown()).toEqual(['You', 'CPU']);
    turn('upright');
    expect(shown()).toHaveLength(1);
    turn('sideways');
    expect(shown()).toEqual(['You', 'CPU']);
  });
});
