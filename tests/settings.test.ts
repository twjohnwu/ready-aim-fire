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
async function load({ userAgent = '', api = true, motion = false } = {}): Promise<void> {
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
    expect(sound.all('raf-audio-row').map((n) => n.children[0].textContent)).toEqual(['Sound on', 'Music on']);
    expect(sound.all('raf-audio-row').map((n) => n.children[1].attributes['aria-label'])).toEqual(['Sound volume', 'Music volume']);
    expect(screen.all('raf-btn').map((n) => n.textContent)).toEqual(
      ['Full screen', 'Landscape only', 'Follow the phone', 'Follow phone', 'On', 'Off'],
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
    expect(foot()).toEqual(['Guidebook', 'Close']); // the guide of the menus, as before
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
    const hint = root.all('raf-confirm').find((n) => n.all('raf-hint').length > 0)!;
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
