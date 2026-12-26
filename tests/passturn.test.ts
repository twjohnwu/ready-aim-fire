import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sim, UiHandlers } from '../src/contract';
import { startGame } from '../src/game/game';
import { t } from '../src/i18n';
import type { SceneRenderer } from '../src/render';
import { fireArt } from '../src/ui/arms';

/** The game with its own HUD, on stand-ins for the GPU and the page. */
const seen = vi.hoisted(() => ({ toasts: [] as string[], handlers: null as unknown }));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {} }),
}));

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

vi.mock('../src/ui', async () => {
  const { createHud } = await import('../src/ui/hud');
  return {
    createUi: (root: HTMLElement, handlers: UiHandlers) => {
      const hud = createHud(root, handlers);
      seen.handlers = handlers;
      const nothing = () => {};
      return {
        showTitle: nothing, showHud: hud.show, updateHud: hud.update, stick: hud.stick,
        toast: (text: string) => void seen.toasts.push(text), hitBanner: nothing,
        showResult: nothing, showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing, paused: () => false,
      };
    },
  };
});

/** As much of an element as the HUD touches. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  textContent = '';
  innerHTML = '';
  hidden = false;
  disabled = false;
  style = { setProperty: () => {} };
  classList = {
    toggle: (name: string, on: boolean) => {
      const names = this.className.split(' ').filter((n) => n !== name);
      this.className = [...names, ...(on ? [name] : [])].join(' ');
    },
  };
  appendChild(child: Node): void {
    this.children.push(child);
  }
  setAttribute(): void {}
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  }
  all(name: string): Node[] {
    const own = this.className.split(' ').includes(name) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
}

const FRAME = 1000 / 60; // ms
let nextFrame: (time: number) => void;
let now: number;
let root: Node;
let page: EventTarget;

function frames(n: number): void {
  for (let i = 0; i < n; i++) nextFrame((now += FRAME));
}

function until(done: () => boolean): void {
  for (let i = 0; i < 4000 && !done(); i++) frames(1);
  expect(done()).toBe(true);
}

const node = (name: string) => root.all(name)[0];
const shown = (name: string) => !node(name).hidden;

function touch(name: string): void {
  for (const type of ['pointerdown', 'pointerup']) {
    node(name).dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId: 1, clientX: 5, clientY: 5 }));
  }
}

const key = (code: string) =>
  void page.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { code, repeat: false }));

function begin(query: string) {
  page = Object.assign(new EventTarget(), { setTimeout, clearTimeout, location: { search: `?${query}&map=battlefield&seed=1&q=low` } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', (page as unknown as Window).location);
  root = new Node();
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, root as unknown as HTMLElement);
  const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
  frames(5);
  return { sim, renderer };
}

/** To the aim phase of the player's turn after its first beam. */
function cooled(query = 'vehicle=howitzer&shell=beam&enemy=tiger2', pitch = 1) {
  const game = begin(query);
  const { sim } = game;
  sim.endMove();
  sim.setAim(1.571, pitch);
  frames(1);
  expect([shown('raf-fire'), shown('raf-pass')]).toEqual([true, false]);
  touch('raf-fire');
  until(() => sim.state.turn === 'computer');
  expect(shown('raf-pass')).toBe(false);
  until(() => sim.state.turn === 'player');
  sim.endMove();
  frames(1);
  return game;
}

beforeEach(() => {
  now = 0;
  seen.toasts = [];
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, createElement: () => new Node() }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the pass button', () => {
  it('stays away while the shell is ready', () => {
    const { sim } = begin('vehicle=howitzer&shell=beam&enemy=tiger2');
    expect(shown('raf-pass')).toBe(false);
    touch('raf-end-move');
    frames(1);
    expect(sim.state.phase).toBe('aim');
    expect([shown('raf-fire'), shown('raf-pass'), node('raf-shell').all('raf-cooling')[0].hidden]).toEqual([true, false, true]);
    key('KeyP');
    expect(sim.state.phase).toBe('aim');
  });

  it.each([
    ['a touch', () => touch('raf-pass')], ['the P key', () => key('KeyP')],
  ])('replaces fire while the beam cools, and %s ends the turn', (_name, press) => {
    const { sim } = cooled();
    expect([shown('raf-fire'), shown('raf-pass'), shown('raf-shell')]).toEqual([false, true, true]);
    const cooling = node('raf-shell').all('raf-cooling')[0];
    expect([cooling.hidden, cooling.textContent]).toEqual([false, t('hud.cooling', { turns: 1 })]);
    key('Space');
    expect(sim.state).toMatchObject({ turn: 'player', phase: 'aim' });

    press();
    expect(sim.state).toMatchObject({ turn: 'computer', turnNumber: 4 });
    frames(1);
    expect(shown('raf-pass')).toBe(false);
    until(() => sim.state.turn === 'player');
    sim.endMove();
    frames(1);
    expect([shown('raf-fire'), shown('raf-pass'), cooling.hidden]).toEqual([true, false, true]);
  });

  it('gives way to fire after a swap', () => {
    const { sim } = cooled();
    (seen.handlers as UiHandlers).onChangeShell('lance');
    frames(1);
    expect([shown('raf-fire'), shown('raf-pass')]).toEqual([true, false]);
    expect(node('raf-fire').all('raf-art').map((n) => n.innerHTML)).toEqual([fireArt('lance')]);
    touch('raf-fire');
    expect(sim.state.phase).toBe('flight');
  });

  it('is ignored while a scene holds the match', () => {
    const { sim, renderer } = cooled();
    const playing = vi.spyOn(renderer, 'inScene').mockReturnValue(true);
    touch('raf-pass');
    key('KeyP');
    expect(sim.state).toMatchObject({ turn: 'player', phase: 'aim' });
    playing.mockRestore();
    touch('raf-pass');
    expect(sim.state.turn).toBe('computer');
  });
});

describe('the shield line', () => {
  it('is there for a siege machine only', () => {
    begin('vehicle=howitzer&shell=beam&enemy=ballista');
    const [mine, theirs] = ['raf-player', 'raf-computer'].map((side) => node(side).all('raf-shield')[0]);
    expect([mine.hidden, theirs.hidden, theirs.textContent]).toEqual([true, false, t('hud.shieldReady')]);
  });

  it('goes down only when the thrown-back beam is seen to be back', () => {
    const { sim, renderer } = begin('vehicle=howitzer&shell=beam&enemy=ballista');
    const line = node('raf-computer').all('raf-shield')[0];
    const told = () => seen.toasts.filter((text) => text === t('toast.shieldDown', { who: t('who.computer'), turns: 2 })).length;
    sim.endMove();
    sim.setAim(1.571, -0.012);
    sim.fire();
    expect(sim.state.computer.shieldTurns).toBe(2);
    frames(1);
    expect(renderer.windingUp()).toBe(true);
    expect([line.textContent, told()]).toEqual([t('hud.shieldReady'), 0]);
    until(() => renderer.inScene());
    expect([line.textContent, told()]).toEqual([t('hud.shieldReady'), 0]);
    until(() => renderer.sceneAwaits() === null);
    expect([line.textContent, told()]).toEqual([t('hud.shieldDown', { turns: 2 }), 1]);
    expect(line.className).toContain('raf-down');
  });
});

describe('the elevation scale', () => {
  it('is let go as the gauges are hidden mid-drag', () => {
    const { sim } = begin('vehicle=howitzer&shell=lance&enemy=tiger2');
    const scale = (type: string, pointerId: number, clientY: number) =>
      void node('raf-elevation').dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId, clientY }));
    const angle = () => node('raf-elevation').all('raf-pointer')[0].textContent;
    sim.endMove();
    frames(1);
    scale('pointerdown', 1, 5); // and held
    frames(1);
    touch('raf-fire');
    until(() => sim.state.turn === 'computer');
    until(() => sim.state.turn === 'player');
    sim.endMove();
    frames(1);
    const before = angle();
    scale('pointermove', 1, 10); // the finger of the old drag
    frames(1);
    expect(angle()).toBe(before);
    scale('pointerdown', 2, 10); // another one takes hold
    frames(1);
    expect(angle()).not.toBe(before);
  });
});
