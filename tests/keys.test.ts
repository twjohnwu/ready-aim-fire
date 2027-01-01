// The layer on top has the keys to itself: each press does one thing, and one that is held down answers and closes nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, Sim } from '../src/contract';
import { startGame } from '../src/game/game';
import { setLang } from '../src/i18n';
import { createUi, type OverlayHandlers, type OverlayUi } from '../src/ui';
import { setDirection } from '../src/ui/direction';
import { LAYERS } from '../src/ui/keys';
import { install, type FakeElement } from './fakedom';
import { rig } from './helpers';
import { sheet } from './sheet';

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(): void {}
  },
}));
vi.mock('../src/render/portraits', () => ({ createPortraits: () => () => new Promise(() => {}) }));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1';

let page: ReturnType<typeof install>;
let ui: OverlayUi;
let phone: EventTarget & { matches: boolean };
const onQuit = vi.fn();
const onEndMove = vi.fn();

const one = (name: string): FakeElement => page.root.all(name)[0];
const press = (name: string) => void page.click(one(name));
/** The dialog that has something of this class or text in it. */
const dialog = (mark: string) => page.root.all('raf-confirm').find((n) => n.all(mark).length > 0 || n.textContent.includes(mark))!;
const settings = () => one('raf-settings-dialog');
const quit = () => dialog('Abandon this match?');
const leave = () => dialog('Disconnect? This match');
const levels = () => dialog('raf-levels');
const reset = () => dialog('Erase all award progress?');
const steps = () => page.root.all('raf-confirm').find((n) => n.all('raf-hint').length > 0 && !n.classes().includes('raf-over-settings'))!;
const isGuide = () => !one('raf-screen').hidden && one('raf-screen').classes().includes('raf-guide');
const isAwards = () => one('raf-screen').classes().includes('raf-awards');
const held = (code: string, times = 3) => {
  for (let i = 0; i < times; i++) page.key(code, { repeat: true });
};
/** Enter goes down on what has the focus, or repeats: a browser then presses that button, unless it is told not to. */
function enter(repeat = false, code = 'Enter'): void {
  const at = page.focused;
  if (!page.key(code, { repeat }).defaultPrevented && at?.tag === 'button') page.click(at);
}
/**
 * Space goes down where the focus is, `come` happens, repeats arrive, then the release. A browser presses a button as
 * Space is let go, if a keydown that reached it was not cancelled.
 */
function holdSpace(come: () => void, repeats = 1): void {
  const armed = new Set<FakeElement>();
  const down = (repeat: boolean) => {
    const at = page.document.activeElement;
    if (!page.key('Space', { repeat }).defaultPrevented) armed.add(at);
  };
  down(false);
  come();
  for (let i = 0; i < repeats; i++) down(true);
  const at = page.document.activeElement;
  if (!page.send(at, 'keyup', { code: 'Space' }).defaultPrevented && at.tag === 'button' && armed.has(at)) page.click(at);
}
/** What Tab can come to, in the order of the page. */
function reachable(): FakeElement[] {
  const isOut = (n: FakeElement | null): boolean => !!n && (n.hidden || n.inert || isOut(n.parent));
  return page.root.all().filter((n) => (['button', 'input', 'a'].includes(n.tag) || n.hasAttribute('tabindex')) && !n.disabled && !isOut(n));
}
/** A whole press, down and up, with what a browser does then unless it is told not to: Tab goes on to the next control, Enter presses a button as it goes down, Space as it is let go. */
function type(code: string, fields: { shiftKey?: boolean } = {}): void {
  const at = page.focused;
  const down = page.key(code, fields);
  if (!down.defaultPrevented && code === 'Tab') {
    const all = reachable();
    if (fields.shiftKey) all.reverse();
    (all[all.indexOf(at!) + 1] ?? all[0]).focus();
  }
  if (!down.defaultPrevented && code === 'Enter' && at?.tag === 'button') page.click(at);
  const up = page.send(page.document.activeElement, 'keyup', { code, ...fields });
  if (![down, up].some((e) => e.defaultPrevented) && code === 'Space' && at?.tag === 'button' && page.focused === at) page.click(at);
}
/** A match in its move phase, with the shells open. */
function openShells(): void {
  ui.showHud();
  const { state } = rig('ballista', 'tiger2').sim;
  ui.updateHud({
    turn: 'player', phase: 'move', player: { ...state.player }, computer: { ...state.computer },
    playerShell: 'shell', computerShell: 'shell', shellChangesLeft: 1, yawDeg: 0, pitchDeg: 0, canDrive: true, canAim: false,
    quietTurns: 0, beamCooldown: 0, canPass: false, difficulty: 'easy', pvp: false,
  } as unknown as HudView);
  press('raf-shell');
}
function turn(upright: boolean): void {
  phone.matches = upright;
  phone.dispatchEvent(new Event('change'));
}

function load(upright = false): void {
  phone = Object.assign(new EventTarget(), { matches: upright });
  page = install({
    userAgent: IPHONE, touchPoints: 5,
    matchMedia: (query) => (query.includes('orientation') ? phone : { matches: query.includes('reduced-motion'), addEventListener() {} }),
  });
  Object.assign(document, { fullscreenEnabled: false }); // as on an iPhone: the button for it shows the steps
  setLang('en-US');
  const nothing = () => {};
  ui = createUi(page.root as unknown as HTMLElement, {
    onStart: nothing, onRestart: nothing, onMute: nothing, onEndMove, onFire: nothing, onPass: nothing, onAimDelta: nothing,
    onChangeShell: nothing, onQuit,
    audio: {
      sound: { volume: () => 50, setVolume: nothing, sample: nothing },
      music: { on: () => true, setOn: nothing, volume: () => 50, setVolume: nothing },
    },
  } as unknown as OverlayHandlers);
  ui.showTitle();
}

beforeEach(() => {
  onQuit.mockClear();
  onEndMove.mockClear();
  load();
  setDirection('landscape'); // kept from test to test, and the button of the prompt changes it
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

/** Each thing that Escape closes: how it is opened, and whether it is open. */
const CLOSED_BY_ESCAPE: Record<string, { open(): void; isOpen(): boolean }> = {
  Settings: { open: () => press('raf-settings'), isOpen: () => !settings().hidden },
  'the question before a new match': {
    open() {
      ui.showHud();
      press('raf-settings');
      press('raf-settings-quit');
    },
    isOpen: () => !quit().hidden,
  },
  'the question before disconnecting': {
    open() {
      ui.showHud(true);
      press('raf-settings');
      press('raf-settings-quit');
    },
    isOpen: () => !leave().hidden,
  },
  'the question whether a match goes on': { open: () => ui.askResume(() => {}), isOpen: () => !one('raf-resume').hidden },
  'the steps for the home screen': {
    open() {
      press('raf-settings');
      press('raf-full');
    },
    isOpen: () => !steps().hidden,
  },
  'the difficulties': { open: () => void page.click(one('raf-modes-label').all('raf-info')[0]), isOpen: () => !levels().hidden },
  'the guidebook': { open: () => press('raf-to-guide'), isOpen: isGuide },
  'the guidebook over a match': {
    open() {
      ui.showHud();
      press('raf-settings');
      press('raf-settings-book');
    },
    isOpen: isGuide,
  },
  'the shells': { open: openShells, isOpen: () => !one('raf-picker').hidden },
  'the awards': { open: () => press('raf-to-awards'), isOpen: isAwards },
  'the question before the awards are reset': {
    open() {
      press('raf-to-awards');
      press('raf-reset');
    },
    isOpen: () => !reset().hidden,
  },
};

describe.each(Object.entries(CLOSED_BY_ESCAPE))('%s', (_, { open, isOpen }) => {
  it('is closed by Escape, not by one that was held down before it opened', () => {
    open();
    expect(isOpen()).toBe(true);
    held('Escape');
    expect(isOpen()).toBe(true);
    page.key('Escape');
    expect(isOpen()).toBe(false);
  });

  it('hears no Escape under the prompt to turn the phone', () => {
    open();
    turn(true);
    page.key('Escape');
    expect(isOpen()).toBe(true);
    turn(false);
    page.key('Escape');
    expect(isOpen()).toBe(false);
  });

  it('keeps Tab from switching sides', () => {
    open();
    const onSwitch = vi.fn();
    ui.offerSwitch(onSwitch);
    page.key('Tab');
    page.key('Tab', { shiftKey: true });
    expect([onSwitch.mock.calls.length, isOpen()]).toEqual([0, true]);
    page.key('Escape');
    if (!settings().hidden || isAwards()) return; // one more layer
    page.key('Tab');
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });
});

describe('an Escape that is held down', () => {
  it('closes Settings once, and neither answers the question that comes then nor closes what is opened next', () => {
    press('raf-settings');
    page.key('Escape');
    expect(settings().hidden).toBe(true);
    const answer = vi.fn();
    ui.askResume(answer);
    held('Escape');
    expect([one('raf-resume').hidden, answer.mock.calls.length]).toEqual([false, 0]);
    page.key('Escape');
    expect(answer.mock.calls).toEqual([[false]]);
    press('raf-settings');
    held('Escape');
    expect(settings().hidden).toBe(false);
  });
});

describe('two layers', () => {
  it('are closed by two presses of Escape: Settings, then the question under it', () => {
    ui.showHud();
    press('raf-settings');
    press('raf-settings-quit');
    press('raf-settings'); // the click itself: no pointer and no key gets to the gear there
    expect([settings().hidden, quit().hidden]).toEqual([false, false]);
    page.key('Escape');
    expect([settings().hidden, quit().hidden]).toEqual([true, false]);
    page.key('Escape');
    expect([quit().hidden, onQuit.mock.calls.length]).toEqual([true, 0]);
  });

  it('are closed by two presses of Escape: the question about the awards, then those', () => {
    press('raf-to-awards');
    press('raf-reset');
    page.key('Escape');
    expect([reset().hidden, isAwards()]).toEqual([true, true]);
    page.key('Escape');
    expect(isAwards()).toBe(false);
  });

  it('are closed by two presses of Escape: Settings, which opens as the page is left, then the shells under it', () => {
    openShells();
    const picker = one('raf-picker');
    page.send(page.window, 'pagehide');
    expect([settings().hidden, picker.hidden]).toEqual([false, false]);
    type('Escape');
    expect([settings().hidden, picker.hidden]).toEqual([true, false]);
    held('Escape');
    expect(picker.hidden).toBe(false);
    type('Escape');
    expect(picker.hidden).toBe(true);
  });

  it('are never the guidebook and the shells, which would lie over it: those close as it opens', () => {
    openShells();
    page.send(page.window, 'pagehide');
    one('raf-settings-book').focus();
    type('Enter');
    expect([isGuide(), one('raf-picker').hidden]).toEqual([true, true]);
    type('Escape');
    expect([isGuide(), one('raf-picker').hidden, ui.paused()]).toEqual([false, true, false]);
  });
});

describe('the list of layers', () => {
  const code = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
  const heights = new Map([...code.matchAll(/(--z-[\w-]+): (\d+);/g)].map(([, name, value]) => [name, Number(value)]));
  /** What the last rule for each selector says. */
  const zIndex = new Map([...code.matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, names, body]) => {
    const [, value] = /z-index: ([^;]+);/.exec(body) ?? [];
    return value ? names.split(',').map((name) => [name.trim(), value] as const) : [];
  }));
  const heightOf = (selector: string) => heights.get(/^var\((.+)\)$/.exec(zIndex.get(selector) ?? '')?.[1] ?? '');
  /** Settings makes no layer of its own, so that the gear can lie over its panel. */
  const PANELS: Record<string, string> = { '.raf-settings-dialog': '.raf-settings-panel' };

  it('is in the order in which the stylesheet paints them', () => {
    const painted = LAYERS.map((layer) => heightOf(PANELS[layer] ?? layer));
    expect(painted).not.toContain(undefined);
    expect(painted).toEqual([...new Set(painted)].sort((a, b) => b! - a!)); // from the top down, no two at one height
    for (const layer of Object.keys(PANELS)) expect(zIndex.get(layer)).toBe('auto');
  });

  it('has everything in it that the stylesheet lifts over the screens', () => {
    const PARTS = ['.raf-settings-dialog', '.raf-settings-dialog::before', '.raf-settings-panel', '.raf-settings.raf-open', '.raf-paused-label'];
    const lifted = [...zIndex.keys()].filter((name) => zIndex.get(name) !== 'var(--z-corner)' && !PARTS.includes(name));
    expect(lifted.sort()).toEqual(LAYERS.filter((name) => !(name in PANELS)).sort());
  });
});

describe('the prompt to turn the phone', () => {
  const play = () => one('raf-play-upright');
  const prompt = () => one('raf-rotate');

  it('has the focus and keeps it, and gives it back to Settings as the phone is turned', () => {
    press('raf-settings');
    type('Tab');
    const at = page.focused!;
    expect(settings().contains(at)).toBe(true);
    turn(true);
    expect(page.focused).toBe(play());
    for (const shiftKey of [false, true, false]) {
      type('Tab', { shiftKey });
      expect(page.focused).toBe(play());
    }
    type('Escape');
    expect([prompt().hidden, settings().hidden]).toEqual([false, false]);
    turn(false);
    expect(page.focused).toBe(at);
    type('Escape');
    expect(settings().hidden).toBe(true);
  });

  it.each(['Enter', 'Space'])('is closed by %s on its button, over Settings in a match', (code) => {
    ui.showHud();
    press('raf-settings');
    const at = page.focused;
    turn(true);
    type(code);
    expect([prompt().hidden, settings().hidden, page.focused === at]).toEqual([true, false, true]);
  });

  it('leaves the focus nowhere where what had it is gone, and Tab then comes back into the panel', () => {
    press('raf-settings');
    page.click(settings().all('raf-info')[0]);
    turn(true); // closes the hint
    expect(page.focused).toBe(play());
    turn(false);
    expect(page.focused).toBeNull();
    type('Tab');
    expect(settings().contains(page.focused)).toBe(true);
  });

  it('has the focus and Tab also on a page that is opened upright', () => {
    load(true);
    for (let i = 0; i < 2; i++) {
      expect(page.focused).toBe(play());
      type('Tab');
    }
    turn(false);
    press('raf-settings');
    expect(settings().contains(page.focused)).toBe(true);
  });

  it('keeps the focus from what opens or closes under it', () => {
    ui.showHud();
    turn(true);
    page.send(page.window, 'pagehide'); // opens Settings
    expect([settings().hidden, page.focused === play()]).toEqual([false, true]);
    type('Tab');
    expect(page.focused).toBe(play());
    turn(false);
    type('Tab');
    expect(settings().contains(page.focused)).toBe(true);
    turn(true);
    ui.showTitle();
    ui.askResume(() => {}); // closes Settings
    expect([settings().hidden, page.focused === play()]).toEqual([true, true]);
    turn(false);
    expect(page.focused).toBe(one('raf-resume').all('raf-yes')[0]);
  });
});

describe('Tab', () => {
  it.each([
    ['the question before a new match', () => [quit().all('raf-no')[0], quit().all('raf-yes')[0]]],
    ['the question before the awards are reset', () => [reset().all('raf-no')[0], reset().all('raf-yes')[0]]],
    ['the question whether a match goes on', () => [one('raf-resume').all('raf-no')[0], one('raf-resume').all('raf-yes')[0]]], // it begins on Resume
    ['the steps for the home screen', () => steps().all('raf-btn')],
    ['the difficulties', () => [levels().all('raf-levels-body')[0], levels().all('raf-btn')[0]]], // it begins on Close
  ])('goes round inside %s, and comes back to it', (name, stops) => {
    CLOSED_BY_ESCAPE[name].open();
    for (const node of [...stops(), ...stops()]) {
      expect(page.key('Tab').defaultPrevented).toBe(true);
      expect(page.focused).toBe(node);
    }
    one('raf-settings').focus();
    page.key('Tab');
    expect(page.root.all('raf-confirm').find((n) => !n.hidden)!.contains(page.focused)).toBe(true);
  });
});

describe('the shells', () => {
  it('keep Tab to themselves, either way round', () => {
    openShells();
    ui.offerSwitch(vi.fn());
    const picker = one('raf-picker');
    const all = picker.all('raf-btn').filter((n) => !n.disabled);
    for (const shiftKey of [false, true]) {
      one('raf-shell').focus(); // under them
      const order = shiftKey ? [...all].reverse() : all;
      for (const node of [...order, order[0]]) {
        type('Tab', { shiftKey });
        expect(page.focused).toBe(node);
      }
    }
  });

  it.each(['Enter', 'Space'])('let %s press nothing under them, and their own buttons', (code) => {
    openShells();
    const onSwitch = vi.fn();
    ui.offerSwitch(onSwitch);
    const under = page.root.all('raf-tool').find((n) => n.textContent === 'Switch side')!;
    under.focus();
    type(code);
    one('raf-settings').focus();
    type(code);
    expect([onSwitch.mock.calls.length, settings().hidden, one('raf-picker').hidden]).toEqual([0, true, false]);
    one('raf-picker').all('raf-back')[0].focus();
    type(code);
    expect(one('raf-picker').hidden).toBe(true);
    under.focus();
    type(code);
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });
});

describe('Enter and Space', () => {
  it.each(['Enter', 'Space'])('press the tabs and the book of the guidebook over a match (%s)', (code) => {
    CLOSED_BY_ESCAPE['the guidebook over a match'].open();
    const tabs = () => one('raf-screen').querySelectorAll('[role="tab"]');
    tabs()[1].focus();
    type(code);
    expect(tabs().map((n) => n.attributes['aria-selected'])).toEqual(tabs().map((_, i) => String(i === 1)));
    one('raf-to-guide').focus();
    type(code);
    expect(isGuide()).toBe(false);
  });

  it('press nothing under a question', () => {
    ui.showHud();
    one('raf-settings').focus();
    press('raf-settings');
    press('raf-settings-quit');
    expect(page.focused).toBe(one('raf-settings')); // as it is opened from the keyboard
    enter();
    expect([settings().hidden, quit().hidden]).toEqual([true, false]);
    for (const type of ['keydown', 'keyup']) expect(page.send(one('raf-settings'), type, { code: 'Space' }).defaultPrevented).toBe(true);
    page.key('Tab');
    enter();
    expect([quit().hidden, onQuit.mock.calls.length]).toEqual([true, 0]);
  });

  it('reach the buttons of a question over a match, which are let go of in peace', () => {
    ui.showHud();
    press('raf-settings');
    press('raf-settings-quit');
    const [no] = quit().all('raf-no');
    for (const type of ['keydown', 'keyup']) expect(page.send(no, type, { code: 'Space' }).defaultPrevented).toBe(false);
  });

  it('do one thing for as long as Enter is held: open Settings, close it, or bring up a question', () => {
    const muted = () => settings().all('raf-off').length;
    const gear = one('raf-settings');
    gear.focus();
    enter();
    for (let i = 0; i < 3; i++) enter(true);
    expect([settings().hidden, muted()]).toEqual([false, 0]);
    settings().all('raf-btn').at(-1)!.focus();
    enter();
    for (let i = 0; i < 3; i++) {
      enter(true);
      expect([settings().hidden, page.focused === gear]).toEqual([true, true]);
    }
    const answer = vi.fn();
    ui.askResume(answer);
    enter(true);
    expect(answer).not.toHaveBeenCalled();
    enter();
    expect(answer.mock.calls).toEqual([[true]]);
  });

  /** The switch of the effects, which keeps the focus as it is pressed; `muted` counts the switches that are off. */
  function onMute(): () => number {
    press('raf-settings');
    settings().all('raf-audio-switch')[0].focus();
    return () => settings().all('raf-off').length;
  }

  it('press a button that keeps the focus once, however long Enter is held on it', () => {
    const muted = onMute();
    enter();
    for (let i = 0; i < 3; i++) {
      enter(true);
      expect(muted()).toBe(1);
    }
  });

  it('press it once, as it is let go, however long Space is held on it', () => {
    const muted = onMute();
    holdSpace(() => expect(muted()).toBe(0), 3);
    expect(muted()).toBe(1);
  });

  it('take NumpadEnter for Enter: held, it presses nothing in what took the focus, and afresh it does', () => {
    const answer = vi.fn();
    enter(false, 'NumpadEnter');
    ui.askResume(answer);
    enter(true, 'NumpadEnter');
    page.send(page.document.activeElement, 'keyup', { code: 'NumpadEnter' });
    expect(answer).not.toHaveBeenCalled();
    enter(false, 'NumpadEnter');
    expect(answer.mock.calls).toEqual([[true]]);
  });
});

describe('the keys heard on the window', () => {
  const heard = () => ['keydown', 'keyup'].map((type) => page.window.listeners.filter((l) => l.type === type).length);
  const ROUNDS: Record<string, () => void> = {
    Settings() {
      press('raf-settings');
      type('Escape');
    },
    'a hint'() {
      press('raf-settings');
      page.click(settings().all('raf-info')[0]);
      type('Escape');
      type('Escape');
    },
    'the guidebook'() {
      press('raf-to-guide');
      type('Escape');
    },
    'a confirmation'() {
      CLOSED_BY_ESCAPE['the question before the awards are reset'].open();
      type('Escape');
      type('Escape');
    },
  };

  it.each(Object.entries(ROUNDS))('are no more after %s has been opened and closed 5 times', (_, round) => {
    const first = heard();
    for (let i = 0; i < 5; i++) {
      round();
      expect(heard()).toEqual(first);
    }
    expect([settings().hidden, isGuide(), isAwards(), reset().hidden]).toEqual([true, false, false, true]);
  });
});

describe('a key that scrolls', () => {
  it.each(['ArrowDown', 'PageDown', 'Space'])('is left to the guidebook also as it repeats (%s)', (code) => {
    CLOSED_BY_ESCAPE['the guidebook over a match'].open();
    for (const repeat of [false, true]) expect(page.key(code, { repeat }, one('raf-guide-body')).defaultPrevented).toBe(false);
    expect(page.send(one('raf-guide-body'), 'keyup', { code }).defaultPrevented).toBe(false);
  });
});

describe('a match of two players in one page', () => {
  type Raf = { sim: Sim & { local: string } };
  const seat = () => (page.window as unknown as { __raf: Raf }).__raf.sim.local;

  function begin(): void {
    vi.useFakeTimers();
    page = install({ search: '?pvp=loopback&seed=5&map=battlefield&q=low', rect: { width: 10, height: 10 } });
    let nextFrame: (time: number) => void = () => {};
    let now = 0;
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
    const frames = (n: number) => {
      for (let i = 0; i < n; i++) {
        vi.advanceTimersByTime(16);
        nextFrame((now += 16));
      }
    };
    setLang('en-US');
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, page.root as unknown as HTMLElement);
    frames(30);
    for (const name of ['Howitzer', 'Shell']) {
      page.click(page.root.all('raf-card').filter((c) => c.textContent.startsWith(name)).at(-1)!);
      frames(1);
    }
    frames(60);
    expect(seat()).toBe('player');
  }

  it.each([
    ['the guidebook', 'raf-settings-book', isGuide], ['the question before disconnecting', 'raf-settings-quit', () => !leave().hidden],
  ] as const)('does not change seats with Tab under %s, and does once that is closed', (_, button, isOpen) => {
    begin();
    press('raf-settings');
    page.key('Tab');
    expect(seat()).toBe('player');
    press(button);
    page.key('Tab');
    expect([isOpen(), seat()]).toEqual([true, 'player']);
    page.key('Escape');
    expect(isOpen()).toBe(false);
    page.key('Tab');
    expect(seat()).toBe('computer');
  });

  it('changes seats once for each press of Tab, however long it is held', () => {
    begin();
    page.key('Tab');
    for (let i = 0; i < 4; i++) {
      expect(page.key('Tab', { repeat: true }).defaultPrevented).toBe(true); // nor does the focus go on
      expect(seat()).toBe('computer');
    }
    page.send(page.root, 'keyup', { code: 'Tab' });
    page.key('Tab');
    expect(seat()).toBe('player');
  });

  it('changes no seats with a Tab that was pressed in a dialog which has closed since', () => {
    begin();
    press('raf-settings');
    press('raf-settings-quit');
    page.key('Tab');
    page.click(leave().all('raf-no')[0]);
    expect(leave().hidden).toBe(true);
    held('Tab');
    expect(seat()).toBe('player');
    page.send(page.root, 'keyup', { code: 'Tab' });
    page.key('Tab');
    expect(seat()).toBe('computer');
  });
});

describe('Space that went down before a layer took the focus', () => {
  it('does not press the button of the prompt to turn the phone', () => {
    const store = vi.spyOn(localStorage, 'setItem');
    holdSpace(() => turn(true));
    expect([one('raf-rotate').hidden, store.mock.calls]).toEqual([false, []]);
    type('Space');
    expect([one('raf-rotate').hidden, store.mock.calls]).toEqual([true, [['raf-direction', 'follow']]]);
  });

  it('does not answer the question whether a match goes on', () => {
    const answer = vi.fn();
    holdSpace(() => ui.askResume(answer));
    expect([one('raf-resume').hidden, answer.mock.calls]).toEqual([false, []]);
    type('Space');
    expect(answer.mock.calls).toEqual([[true]]);
  });

  it('is let go without a press also where no repeat came', () => {
    page.key('Space');
    turn(true);
    expect(page.send(one('raf-play-upright'), 'keyup', { code: 'Space' }).defaultPrevented).toBe(true);
  });

  it('is not what closes a hint, whose own Space does', () => {
    press('raf-settings');
    page.click(settings().all('raf-info')[0]);
    type('Space');
    expect(page.root.all('raf-over-settings')[0].hidden).toBe(true);
  });
});

describe('the error', () => {
  it('closes the hint, which would leave all else inert', () => {
    press('raf-settings');
    page.click(settings().all('raf-info')[0]);
    ui.showError('x');
    expect(page.root.all('raf-over-settings')[0].hidden).toBe(true);
    expect(page.root.all().filter((n) => n.inert)).toEqual([]);
  });

  it('keeps the keys of a move from the match under it', () => {
    openShells();
    page.key('Escape'); // closes them again
    page.key('Enter', {}, page.document.body);
    expect(onEndMove).toHaveBeenCalledTimes(1);
    ui.showError('x');
    page.key('Enter', {}, page.document.body);
    expect(onEndMove).toHaveBeenCalledTimes(1);
    expect(page.send(page.document.body, 'keyup', { code: 'Space' }).defaultPrevented).toBe(false);
  });

  it('lets Enter follow no link under it', () => {
    const links = page.root.all().filter((n) => n.tag === 'a');
    expect(links.length).toBeGreaterThan(0);
    ui.showError('x');
    for (const link of links) expect(page.send(link, 'keydown', { code: 'Enter' }).defaultPrevented).toBe(true);
  });
});

describe('the dialog made last', () => {
  it('is on top: the question whether a match goes on, over the difficulties', () => {
    CLOSED_BY_ESCAPE['the difficulties'].open();
    const answer = vi.fn();
    ui.askResume(answer);
    page.key('Escape');
    expect([answer.mock.calls, levels().hidden]).toEqual([[[false]], false]);
  });
});

describe('a question on a page that was turned, before its prompt is up', () => {
  it('is not answered by Escape', () => {
    const answer = vi.fn();
    ui.askResume(answer);
    phone.matches = true; // no change event yet
    page.key('Escape');
    expect([one('raf-resume').hidden, answer.mock.calls]).toEqual([false, []]);
  });
});
