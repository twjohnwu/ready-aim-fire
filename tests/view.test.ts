// The button that switches how the player sees the own turn: from the top or from behind the gun.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sim, ViewMode } from '../src/contract';
import type { SceneRenderer } from '../src/render';
import { install, type FakeElement } from './fakedom';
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

const FRAME = 1000 / 64; // ms
const MATCH = 'vehicle=abrams&shell=beam&enemy=abrams&map=farm&seed=1&q=low';

let page: ReturnType<typeof install>;
let store: Map<string, string>;
let nextFrame: (time: number) => void;
let now: number;
let sim: Sim;
let renderer: SceneRenderer;
let canvas: EventTarget;
/** The view the picture was last given, and that in which each hit came. */
let view: ViewMode;
let hits: { mode: ViewMode; close: boolean }[];

const one = (name: string): FakeElement => page.root.all(name)[0];
const button = () => one('raf-view');
const icon = () => button().children[0].innerHTML;
const press = () => page.release(button());

function frames(n: number): void {
  for (let i = 0; i < n; i++) {
    now += FRAME;
    vi.advanceTimersByTime(FRAME);
    nextFrame(now);
  }
}

function until(done: () => boolean, most = 6000): void {
  for (let n = 0; !done(); n++) {
    if (n > most) throw new Error('condition not reached');
    frames(1);
  }
}

/** Opens the page anew, in a match unless the address names none; what is stored stays. */
async function load(storage?: Pick<Storage, 'getItem' | 'setItem'>, search = `?${MATCH}`, prepare?: () => Promise<void>): Promise<void> {
  vi.resetModules();
  await prepare?.(); // on the modules that the game is about to use
  page = install({
    search, rect: { width: 10, height: 10 },
    storage: storage ?? {
      getItem: (key) => store.get(key) ?? null, setItem: (key, value) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    } as Pick<Storage, 'getItem' | 'setItem'>,
  });
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  now = 0;
  hits = [];
  const { CameraRig } = await import('../src/render/camera');
  const { hit } = CameraRig.prototype;
  vi.spyOn(CameraRig.prototype, 'hit').mockImplementation(function (this: InstanceType<typeof CameraRig>, victim) {
    hit.call(this, victim);
    hits.push({ mode: this.mode, close: this.hitting });
  });
  const { setLang } = await import('../src/i18n');
  setLang('en-US');
  const { startGame } = await import('../src/game/game');
  canvas = Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 400 });
  startGame(canvas as HTMLCanvasElement, page.root as unknown as HTMLElement);
  if (search.includes('vehicle=')) follow();
}

/** The view in the move phase that is on, and in the aim phase after it. */
function seen(): unknown[] {
  const moving = [sim.state.phase, view];
  sim.endMove();
  frames(2);
  return [moving, [sim.state.phase, view]];
}

/** What seen() gives once the move phase was switched to the view from behind. */
const CHOSEN = [['move', 'barrel'], ['aim', 'barrel']];

/** The rules of the match that is on by now, and what its picture is given from here on. */
function follow(): void {
  ({ sim, renderer } = (page.window as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf);
  const setView = renderer.setView.bind(renderer);
  renderer.setView = (mode) => {
    view = mode;
    setView(mode);
  };
  until(() => !button().hidden);
  frames(1);
}

/** The player's next turn, the shot of this one and that of the computer going where they may. */
function nextTurn(): void {
  const { turnNumber } = sim.state;
  if (sim.state.phase === 'move') sim.endMove();
  sim.setAim(Math.PI, 0.3); // off the map
  sim.fire();
  until(() => sim.state.turnNumber > turnNumber && sim.state.turn === 'player' && !button().hidden);
}

/** The computer right in front of the gun. */
function face(): void {
  const { player, computer } = sim.state;
  Object.assign(computer, { x: player.x + 8, y: player.y, z: player.z, energy: 0 }); // nor does it drive away
  sim.setAim(Math.PI / 2, 0);
}

beforeEach(() => {
  vi.useFakeTimers();
  store = new Map();
});
afterEach(() => {
  page.reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the view of the own turn', () => {
  it('is from the top to move and from behind the gun to aim, by default', async () => {
    await load();
    expect([sim.state.phase, view]).toEqual(['move', 'top']);
    sim.endMove();
    frames(2);
    expect([sim.state.phase, view]).toEqual(['aim', 'barrel']);
  });

  it('is switched in the move phase, with the next frame, and back', async () => {
    await load();
    press();
    frames(1);
    expect(view).toBe('barrel');
    press();
    frames(1);
    expect(view).toBe('top');
  });

  it('is remembered for the move phase, in the next turn, the next match and after a reload', async () => {
    await load();
    press();
    expect([store.get('raf-view-move'), store.has('raf-view-aim')]).toEqual(['barrel', false]);
    nextTurn();
    expect(seen()).toEqual(CHOSEN);
    store.delete('raf-match');
    await load();
    expect(seen()).toEqual(CHOSEN);
  });

  it('is kept in the next match of the same visit', async () => {
    await load();
    press();
    const first = sim;
    page.release(one('raf-settings'));
    page.release(one('raf-settings-quit'));
    page.release(page.root.all('raf-confirm').find((n) => !n.hidden)!.all('raf-yes')[0]);
    page.click(one('raf-start'));
    for (let n = 0; n < 2; n++) page.click(one('raf-select').all('raf-card')[0]);
    follow();
    expect(sim).not.toBe(first);
    expect(sim.state.turnNumber).toBe(1);
    expect(seen()).toEqual(CHOSEN);
  });

  it('is kept by a match that is resumed', async () => {
    await load();
    press();
    expect(store.has('raf-match')).toBe(true);
    await load(undefined, '?q=low');
    page.release(one('raf-resume').all('raf-yes')[0]);
    follow();
    expect(seen()).toEqual(CHOSEN);
  });

  it.each([
    ['top', 'top'], ['barrel', 'top'], ['top', 'barrel'], ['hood', ''],
  ])('is from behind the gun to aim, with %s stored for the move and "%s" left over for the aim', async (move, aim) => {
    store.set('raf-view-move', move).set('raf-view-aim', aim);
    const read: string[] = [];
    await load({
      getItem: (key) => (read.push(key), store.get(key) ?? null),
      setItem: (key, value) => void store.set(key, value),
    });
    sim.endMove();
    frames(2);
    expect([sim.state.phase, view]).toEqual(['aim', 'barrel']);
    expect(read).not.toContain('raf-view-aim');
    expect(store.get('raf-view-aim')).toBe(aim);
  });

  it('falls back to the default for a stored value that is none', async () => {
    store.set('raf-view-move', 'hood');
    await load();
    expect(view).toBe('top');
  });

  it('is switched for the visit where nothing can be stored', async () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    await load({ getItem: blocked, setItem: blocked });
    expect(view).toBe('top');
    press();
    frames(1);
    expect(view).toBe('barrel');
  });

  it('is from behind the gun for a shot and the turn of the other side, whatever was chosen', async () => {
    store.set('raf-view-move', 'top');
    await load();
    sim.endMove();
    frames(2);
    expect(view).toBe('barrel');
    sim.setAim(Math.PI, 0.3);
    sim.fire();
    frames(1);
    let flown = 0;
    until(() => {
      const { turn, phase } = sim.state;
      if (turn === 'player' && phase === 'move') return true;
      expect([turn, phase, view]).toEqual([turn, phase, 'barrel']);
      flown++;
      return false;
    });
    expect(flown).toBeGreaterThan(20);
  });

  it.each([
    ['move', 'top'], ['move', 'barrel'], ['aim', 'barrel'],
  ])('stays, while a scene holds the %s phase that is seen from the %s, as it was', async (phase, chosen) => {
    store.set('raf-view-move', chosen);
    await load();
    if (phase === 'aim') {
      sim.endMove();
      frames(2);
    }
    const playing = vi.spyOn(renderer, 'collapsing').mockReturnValue(true);
    frames(2);
    expect(view).toBe(chosen);
    playing.mockReturnValue(false);
    frames(2);
    expect(view).toBe(chosen);
  });

  it('never swings to the top while a drawbridge moves in a move phase that is seen from behind', async () => {
    store.set('raf-view-move', 'barrel').set('raf-motion', 'on'); // the fake page's phone asks for none
    await load(undefined, '?vehicle=howitzer&enemy=howitzer&shell=shell&map=farm&seed=1&q=low', async () => {
      const { drawbridge, range, RANGE } = await import('./range');
      expect(RANGE).toBe('farm');
      range([], undefined, [], [], undefined, drawbridge());
    });
    const given: ViewMode[] = [];
    const setView = renderer.setView.bind(renderer);
    renderer.setView = (mode) => {
      given.push(mode);
      setView(mode);
    };
    const { state } = sim;
    const opens = 9; // see drawbridge-hold.test.ts
    for (let n = 0; state.turnNumber < opens; n++) {
      if (n > 40_000) throw new Error('no such turn');
      state.player.hp = state.player.maxHp;
      state.computer.hp = state.computer.maxHp;
      if (state.turn === 'player' && state.phase === 'move') {
        sim.endMove();
        sim.setAim(Math.PI, 0.3); // off the map
        sim.fire();
      }
      frames(1);
    }
    expect([state.turn, state.phase, renderer.moving()]).toEqual(['player', 'move', true]);
    let held = 0;
    for (; renderer.moving(); held++) frames(1);
    frames(2);
    expect(held).toBeGreaterThan(20);
    expect([...new Set(given)]).toEqual(['barrel']);
  });

  it.each(['top', 'barrel'])('gives a shot its view from behind the gun, and a hit its close look, also right after a move seen from the %s', async (chosen) => {
    store.set('raf-view-move', chosen);
    await load();
    const given: ViewMode[] = [];
    const setView = renderer.setView.bind(renderer);
    renderer.setView = (mode) => {
      given.push(mode);
      setView(mode);
    };
    // No frame between the end of the move and the shot: the picture has not yet been given the view of the aim.
    sim.endMove();
    face();
    sim.fire();
    // To the end of the shot, of its scene and of the turn of the other side.
    until(() => {
      if (sim.state.turn === 'player' && sim.state.phase === 'move') return true;
      expect(given).not.toContain('top');
      return false;
    });
    expect(given.length).toBeGreaterThan(20);
    expect(hits[0]).toEqual({ mode: 'barrel', close: true });
    expect(hits.map(({ mode }) => mode)).not.toContain('top');
  });

  it.each(['beam', 'lance'] as const)('is from behind the gun from a %s that destroys to the result, also in its scene', async (shell) => {
    store.set('raf-view-aim', 'top');
    await load();
    sim.state.playerShell = shell;
    sim.state.computer.hp = 1;
    sim.endMove();
    frames(2);
    face();
    sim.fire();
    frames(1);
    until(() => {
      expect(view).toBe('barrel');
      return page.root.all('raf-result').length > 0;
    });
    expect(sim.state.winner).toBe('player');
  });
});

describe('the view button', () => {
  it('is there only in the own move phase, and takes no focus in the aim phase', async () => {
    await load();
    expect(button().hidden).toBe(false);
    sim.endMove();
    frames(2);
    expect([sim.state.phase, button().hidden]).toEqual(['aim', true]);
    button().focus();
    expect(page.focused).not.toBe(button());
    sim.setAim(Math.PI, 0.3);
    sim.fire();
    frames(1);
    const without = new Set<string>();
    until(() => {
      const { turn, phase } = sim.state;
      if (turn === 'player' && phase === 'move') return true;
      expect(button().hidden, `${turn} ${phase}`).toBe(true);
      without.add(turn);
      return false;
    });
    expect([...without]).toEqual(['player', 'computer']);
  });

  it('goes with the match: none on its result', async () => {
    await load();
    sim.state.computer.hp = 1;
    sim.endMove();
    frames(2);
    face();
    sim.fire();
    until(() => page.root.all('raf-result').length > 0);
    expect(button().hidden).toBe(true);
  });

  it('is off while a scene holds the match', async () => {
    await load();
    const playing = vi.spyOn(renderer, 'collapsing').mockReturnValue(true);
    frames(2);
    expect(button().hidden).toBe(true);
    playing.mockReturnValue(false);
    frames(2);
    expect(button().hidden).toBe(false);
  });

  it('goes at once as the other side is taken in the same page, before the next frame', async () => {
    await load(undefined, '?pvp=loopback&seed=5&map=battlefield&q=low');
    frames(30);
    for (const name of ['Howitzer', 'Shell']) {
      page.click(page.root.all('raf-card').filter((c) => c.textContent.startsWith(name)).at(-1)!);
      frames(1);
    }
    until(() => (page.window as unknown as { __raf?: unknown }).__raf !== undefined);
    frames(60);
    if (button().hidden) page.release(switchSide()); // the other seat has the first turn
    until(() => !button().hidden);
    button().focus();
    page.release(switchSide());
    expect([button().hidden, page.focused === button()]).toEqual([true, false]);
  });

  /** What a browser without the tab order would not let through, sent all the same. */
  function expectOff(): void {
    expect(button().disabled).toBe(true);
    button().focus();
    expect(page.focused).not.toBe(button());
    page.send(button(), 'click', { detail: 0 });
    expect(store.has('raf-view-move')).toBe(false);
  }

  it.each([
    ['the shell picker', () => page.release(one('raf-shell')), () => page.key('Escape')],
    ['the panel of Settings', () => page.release(one('raf-settings')), () => page.release(one('raf-settings'))],
    ['the question about a new match', () => {
      page.release(one('raf-settings'));
      page.release(one('raf-settings-quit'));
    }, () => page.key('Escape')],
    ['the guidebook', () => {
      page.release(one('raf-settings'));
      page.release(one('raf-settings-book'));
    }, () => page.key('Escape')],
  ])('can neither be reached nor pressed behind %s', async (_, open, shut) => {
    await load();
    open();
    expectOff();
    shut();
    expect(button().disabled).toBe(false);
  });

  it('ignores a press while the picture is gone', async () => {
    await load();
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    frames(2);
    page.click(button());
    press();
    expect(store.has('raf-view-move')).toBe(false);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    frames(2);
    press();
    expect(store.get('raf-view-move')).toBe('barrel');
  });

  it('ignores a press from the moment a scene holds the match, before the overlay has heard of it', async () => {
    await load();
    const { hold } = await import('../src/game/hold').then((m) => ({ hold: m.SceneHold.prototype }));
    vi.spyOn(hold, 'on', 'get').mockReturnValue(true);
    press();
    expect(store.has('raf-view-move')).toBe(false);
  });

  it.each([
    ['the end of the move', () => page.press(one('raf-end-move')), 'aim'],
    ['a shot', () => {
      sim.endMove();
      sim.fire();
    }, 'flight'],
  ])('ignores a press that comes after %s, before the overlay has heard of it', async (_, act, phase) => {
    await load();
    act();
    press();
    expect(sim.state.phase).toBe(phase);
    expect([store.has('raf-view-move'), store.has('raf-view-aim')]).toEqual([false, false]);
  });

  const KEYS = ['Enter', 'NumpadEnter', 'Space'];
  const switchSide = () => page.root.all('raf-tool').find((n) => n.textContent === 'Switch side')!;

  it.each([
    ['view button', button], ['gear', () => one('raf-settings')], ['Switch side', switchSide],
  ])('and the other buttons of the match keep Enter and Space to themselves: the %s with the focus', async (_, node) => {
    await load();
    (page.window as unknown as { __raf: { ui: { offerSwitch(on: () => void): void } } }).__raf.ui.offerSwitch(() => {});
    for (const phase of ['move', 'aim']) {
      if (node().hidden) break; // the view button, to aim
      node().focus();
      expect(page.focused).toBe(node());
      for (const code of KEYS) {
        // Not prevented: the browser presses the button.
        expect(page.key(code).defaultPrevented, `${phase} ${code}`).toBe(false);
        expect(page.send(node(), 'keyup', { code }).defaultPrevented, `${phase} ${code}`).toBe(false);
        frames(1);
        expect(sim.state.phase).toBe(phase);
      }
      if (phase === 'move') {
        sim.endMove();
        frames(2);
      }
    }
  });

  it.each(KEYS)('lets go of the focus as the aim begins, so that %s goes to the game', async (code) => {
    await load();
    button().focus();
    expect(page.focused).toBe(button());
    sim.endMove();
    frames(2);
    expect(page.document.activeElement).toBe(page.document.body);
    expect(page.key(code).defaultPrevented).toBe(true); // heard by the game, not kept by the button
    frames(1);
    // Space fires; Enter ends a move, and there is none to end.
    expect(sim.state.phase).toBe(code === 'Space' ? 'flight' : 'aim');
  });

  /** A key as the browser takes it to a button: unless the page prevents it, the button is clicked. */
  function activate(node: FakeElement, code: string): void {
    const down = page.key(code);
    const up = page.send(node, 'keyup', { code });
    if (!down.defaultPrevented && !up.defaultPrevented) page.click(node);
    frames(1);
  }

  it.each(KEYS)('is pressed by %s with the focus, which switches the view and nothing else', async (code) => {
    await load();
    button().focus();
    activate(button(), code);
    expect([sim.state.phase, view, store.get('raf-view-move')]).toEqual(['move', 'barrel', 'barrel']);
  });

  it.each(KEYS)('leaves %s on the gear with the focus to open Settings', async (code) => {
    await load();
    one('raf-settings').focus();
    activate(one('raf-settings'), code);
    expect([sim.state.phase, one('raf-settings-dialog').hidden]).toEqual(['move', false]);
  });

  const addSwitch = () => (page.window as unknown as { __raf: { ui: { offerSwitch(on: () => void): void } } }).__raf.ui.offerSwitch(() => {});
  /** A press by pointer: a browser gives the button the focus as the pointer goes down. */
  function pointerPress(node: FakeElement): void {
    node.focus();
    page.press(node);
  }
  const closeButton = () => one('raf-settings-dialog').all().find((n) => n.tag === 'button' && n.textContent === 'Close')!;

  it('gives Enter and Space back to the game after a press by pointer', async () => {
    await load();
    pointerPress(button());
    expect(page.document.activeElement).toBe(page.document.body);
    frames(1);
    page.key('Enter');
    frames(1);
    expect(sim.state.phase).toBe('aim');
  });

  it.each([
    ['Switch side', () => pointerPress(switchSide())],
    ['the gear, pressed twice', () => {
      pointerPress(one('raf-settings'));
      pointerPress(one('raf-settings'));
    }],
    ['the gear and then Close', () => {
      pointerPress(one('raf-settings'));
      // The click comes after the panel has gone, to what is under the pointer by then.
      page.touch(closeButton(), () => page.root);
    }],
    ['the gear and then Close, with no click after the release', () => {
      pointerPress(one('raf-settings'));
      closeButton().focus();
      page.release(closeButton());
    }],
    ['the gear, pressed twice with no click after the second release', () => {
      pointerPress(one('raf-settings'));
      one('raf-settings').focus();
      page.release(one('raf-settings'));
    }],
    ['the gear and then beside the panel', () => {
      pointerPress(one('raf-settings'));
      const beside = one('raf-settings-dialog');
      page.send(beside, 'pointerdown');
      page.send(beside, 'click');
    }],
  ])('and the other buttons give Enter and Space back to the game after a press by pointer: %s', async (_, act) => {
    await load();
    addSwitch();
    act();
    expect(page.document.activeElement).toBe(page.document.body);
    frames(2);
    page.key('Enter');
    frames(2);
    expect(sim.state.phase).toBe('aim');
    act();
    expect(page.document.activeElement).toBe(page.document.body);
    frames(2);
    page.key('Space');
    frames(1);
    expect(sim.state.phase).toBe('flight');
  });

  it.each(KEYS)('presses Switch side that has the focus with %s, and nothing else', async (code) => {
    await load();
    const switched = vi.fn();
    (page.window as unknown as { __raf: { ui: { offerSwitch(on: () => void): void } } }).__raf.ui.offerSwitch(switched);
    switchSide().focus(); // as Tab leaves it in a browser
    activate(switchSide(), code);
    expect([switched.mock.calls.length, sim.state.phase]).toEqual([1, 'move']);
  });

  it('leaves Enter to the game while it does not have the focus', async () => {
    await load();
    page.key('Enter');
    frames(1);
    expect(sim.state.phase).toBe('aim');
  });

  it('shows the view that a press brings, and has its name in both languages', async () => {
    await load();
    const { setLang } = await import('../src/i18n');
    const first = icon();
    expect(first).toMatch(/^<svg /);
    press();
    expect(icon()).not.toBe(first);
    press();
    expect(icon()).toBe(first);
    expect(button().attributes['aria-label']).toBe('Switch view');
    setLang('zh-TW');
    expect(button().attributes['aria-label']).toBe('切換視角');
    expect(button().textContent).toBe('');
  });

  const code = () => sheet().replace(/\/\*[\s\S]*?\*\//g, '');
  const MEDIA = /@media \(max-height: 419px\) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g;
  /** The declarations of a selector; `short`: as a screen lower than 420px has them. */
  function rule(selector: string, short = false): string {
    const base = code().replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
    const all = short ? base + [...code().matchAll(MEDIA)].map(([, inner]) => inner).join('') : base;
    return [...all.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
      .filter(([, names]) => names.split(',').some((name) => name.trim() === selector)).map(([, , body]) => `${body};`).join('');
  }
  /** The last number of px that the declaration has. */
  const px = (body: string, name: string) => Number([...body.matchAll(new RegExp(`(?:^|[\\s;])${name}:([^;]*)`, 'g'))].at(-1)![1].match(/(\d+)px\)*\s*$/)![1]);

  it('has its focus ring inside its own box, for it stands on the edge of the screen', () => {
    const [ring, own] = ['.raf-bare:focus-visible', '.raf-view.raf-bare:focus-visible'].map((name) => rule(name));
    expect(ring).toMatch(/outline: 3px solid/); // as wide as it is moved in
    expect(own).toMatch(/outline-offset: -3px;/);
    expect(own).toMatch(/box-shadow: inset 0 0 0 5px #000;/);
  });

  it('leaves the tools row to the gear and Switch side, which fit clear of the upright turn line', async () => {
    await load();
    (page.window as unknown as { __raf: { ui: { offerSwitch(on: () => void): void } } }).__raf.ui.offerSwitch(() => {});
    // The most that the row ever holds: a match of two in one page.
    expect(one('raf-tools').children.filter((n) => !n.hidden && n.tag === 'button').map((n) => n.attributes['aria-label'] ?? n.textContent))
      .toEqual(['Settings', 'Switch side']);
    const gear = Math.max(px(rule('.raf-btn'), 'min-width'), px(rule('.raf-art-gear'), 'width'));
    const row = gear + px(rule('.raf-tools'), 'gap') + px(rule('.raf-tool'), 'max-width');
    // The turn line and the round end this far from the middle of the screen, less the 4px they begin from its edge.
    const clear = Number(/50% - (\d+)px/.exec(rule('.raf-upright .raf-banner'))![1]);
    expect(row / 2).toBeLessThanOrEqual(clear - 4);
  });

  type Box = [left: number, top: number, right: number, bottom: number];
  /** Whether two boxes come nearer to each other than 4px. */
  const near = (a: Box, b: Box) => a[0] < b[2] + 4 && b[0] < a[2] + 4 && a[1] < b[3] + 4 && b[1] < a[3] + 4;
  const SHOWN = '.raf-hud:has(> .raf-view:not([hidden])) ~';

  /** The buttons are border-box, as every browser makes them; a div has its border outside of its width. */
  const border = (body: string) => Number(/(?:^|[\s;])border: (\d+)px/.exec(body)![1]);
  const size = () => {
    const own = rule('.raf-view');
    expect(px(own, 'width')).toBe(px(own, 'height'));
    expect(px(own, 'height')).toBeGreaterThanOrEqual(48);
    // The finger has the button's own square, and nothing around it.
    expect(rule('.raf-view::after')).toMatch(/inset: 0;/);
    return px(own, 'height');
  };
  /** What stands low on the screen, as boxes with their borders. */
  function low(width: number, height: number) {
    const short = height < 420;
    const stick = rule('.raf-stick');
    const actions = rule('.raf-actions');
    const shell = rule('.raf-shell', short);
    const round = rule('.raf-round');
    const pad = rule('.raf-pad', short);
    const key = width < height
      ? Math.min(50, (width - Number(/- (\d+)px\) \/ 3/.exec(rule('.raf-upright .raf-pad'))![1])) / 3)
      : Number([...pad.matchAll(/repeat\(3, (\d+)px\)/g)].at(-1)![1]);
    const across = 3 * key + 2 * px(rule('.raf-pad'), 'gap');
    const from = (node: string, x: number, w: number, h: number): Box => [x, height - px(node, 'bottom') - h, x + w, height - px(node, 'bottom')];
    const right = width - px(actions, 'right');
    const fire = from(actions, right - px(round, 'width'), px(round, 'width'), px(round, 'height'));
    const shellEnd = fire[1] - px(actions, 'gap');
    return {
      stick: from(stick, px(stick, 'left'), px(stick, 'width') + 2 * border(stick), px(stick, 'height') + 2 * border(stick)),
      fire,
      shell: [right - px(shell, 'width'), shellEnd - px(shell, 'height'), right, shellEnd] as Box,
      pad: from(pad, width - px(pad, 'right') - across, across, across),
    };
  }
  /** The elevation bar from its top to its bottom edge; between the two the height includes the border. */
  function bar(width: number, height: number): Box {
    const gauge = rule('.raf-elevation');
    const left = px(gauge, 'left');
    // Upright it is no higher than a thumb reaches.
    const reach = /top: max\(var\(--safe-t\) \+ (\d+)px, 100% - var\(--safe-b\) - (\d+)px\)/.exec(rule('.raf-upright .raf-elevation'))!;
    const top = width < height ? Math.max(Number(reach[1]), height - Number(reach[2])) : px(gauge, 'top');
    return [left, top, left + px(gauge, 'width') + 2 * border(gauge), height - px(gauge, 'bottom')];
  }
  /** All that stands low on the screen, as a phone of that size and way up has it. */
  function controls(width: number, height: number): Record<'stick' | 'pad' | 'elevation' | 'shell' | 'fire', Box> {
    const upright = width < height;
    const others = { ...low(width, height), elevation: bar(width, height) };
    if (!upright) return others;
    // The pad has one height in both layouts: the button is not there as it is.
    expect(rule('.raf-upright .raf-pad')).not.toMatch(/bottom/);
    // On a narrow screen the stick makes room for the button.
    const [, from, middle] = /left: max\(var\(--safe-l\), min\(var\(--safe-l\) \+ (\d+)px, 50% - (\d+)px\)\)/
      .exec(rule('.raf-upright .raf-stick'))!.map(Number);
    const x = Math.max(0, Math.min(from, width / 2 - middle));
    expect(from).toBe(px(rule('.raf-stick'), 'left'));
    others.stick = [x, others.stick[1], x + (others.stick[2] - others.stick[0]), others.stick[3]];
    return others;
  }

  it.each([
    [390, 844, [171, 796, 219, 844], { stick: [18, 686, 162, 830], pad: [112, 676, 268, 832], elevation: [8, 470, 62, 830], shell: [272, 642, 380, 714], fire: [272, 724, 380, 832] }],
    [360, 740, [156, 692, 204, 740], { stick: [8, 582, 152, 726], pad: [82, 572, 238, 728], elevation: [8, 366, 62, 726], shell: [242, 538, 350, 610], fire: [242, 620, 350, 728] }],
    [844, 390, [398, 342, 446, 390], { stick: [18, 232, 162, 376], pad: [584, 240, 722, 378], elevation: [8, 128, 62, 376], shell: [726, 200, 834, 260], fire: [726, 270, 834, 378] }],
    [667, 375, [309.5, 327, 357.5, 375], { stick: [18, 217, 162, 361], pad: [407, 225, 545, 363], elevation: [8, 128, 62, 361], shell: [549, 185, 657, 245], fire: [549, 255, 657, 363] }],
  ] as [number, number, Box, Record<string, Box>][])(
    'stands flush in the middle of the bottom at %i x %i, clear of what the move phase shows there, and is not there to aim', async (width, height, box, boxes) => {
      const upright = width < height;
      const own = rule('.raf-view', height < 420);
      const side = size();
      expect(own).toMatch(/left: calc\(50% - 24px\);/);
      expect(own).toMatch(/bottom: var\(--safe-b\);/);
      expect(rule('.raf-upright .raf-view')).toBe(''); // one place for both layouts
      const view: Box = [width / 2 - 24, height - side, width / 2 - 24 + side, height];
      expect(view).toEqual(box);

      const others = controls(width, height);
      expect(others).toEqual(boxes);
      const { stick, pad, elevation, shell, fire } = others;
      for (const [name, other] of Object.entries({ stick, shell, fire })) expect(near(view, other), name).toBe(false);
      // To aim there is no button, and what is said low on the screen goes by rules that ask for it to be shown.
      await load();
      sim.endMove();
      frames(2);
      expect([sim.state.phase, button().hidden]).toEqual(['aim', true]);
      expect(px(rule('.raf-pad'), 'bottom')).toBe(12);
      const moved = [...code().matchAll(/([^{};]+)\{[^{}]*\}/g)].map(([, names]) => names)
        .filter((names) => names.includes('.raf-view') && names.includes('~'));
      expect(moved).toHaveLength(3);
      for (const names of moved) expect(names).toContain(':has(> .raf-view:not([hidden]))');
      for (const other of [elevation, shell, fire]) expect(near(pad, other)).toBe(false);

      // What is said low on the screen ends above it, in either language and however wide: above is enough.
      expect(rule(`.raf-upright > ${SHOWN} .raf-toasts`)).toBe('');
      const end = height - px(rule(`.raf > ${SHOWN} .raf-toasts`), 'bottom');
      expect(end).toBeLessThanOrEqual(view[1] - 4);
      if (upright) {
        expect(end - px(rule('.raf-upright .raf-toasts'), 'top')).toBeGreaterThanOrEqual(100);
        expect(rule('.raf-upright .raf-award-slot')).toMatch(/bottom: auto/); // it is at the top there
      } else {
        expect(height - px(rule(`.raf:not(.raf-upright) > ${SHOWN} .raf-award-slot`), 'bottom')).toBeLessThanOrEqual(view[1] - 4);
        const media = [...code().matchAll(/@media \(max-height: 519px\) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(([, inner]) => inner).join('');
        const [, top] = new RegExp(`:not\\(\\.raf-upright\\) > \\.raf-hud:not\\(\\[hidden\\]\\):has\\(> \\.raf-view:not\\(\\[hidden\\]\\)\\) ~ \\.raf-toasts \\{\\s*top: calc\\(100% - var\\(--safe-b\\) - (\\d+)px\\)`).exec(media)!;
        // Two messages of one line each have room.
        expect(end - (height - Number(top))).toBeGreaterThanOrEqual(2 * 44 + 6);
      }
    });
});
