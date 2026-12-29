// The gauges of the HUD in a sandstorm: nothing on them tells where the opponent is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, MatchConfig, Sim, UiHandlers } from '../src/contract';
import { startGame } from '../src/game/game';
import { createHud } from '../src/ui/hud';
import { install } from './fakedom';

const seen = vi.hoisted(() => ({ hud: null as unknown }));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, burning: () => {}, muted: () => false, setMuted: () => {} }),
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
vi.mock('../src/ui', () => ({
  createUi: () => {
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, toast: nothing, showResult: nothing, showError: nothing, setMuted: nothing,
      awardNotice: nothing, showMap: nothing, hitBanner: nothing,
      updateHud: (view: unknown) => (seen.hud = view),
      stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

let nextFrame: (time: number) => void;
let now = 0;
const frames = (n: number) => {
  for (let i = 0; i < n; i++) nextFrame((now += 1000 / 60));
};

beforeEach(() => {
  now = 0;
  seen.hud = null;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A match on Dubai, in the turn of the player to aim. */
function begin(): Sim {
  const page = Object.assign(new EventTarget(), { location: { search: '?vehicle=abrams&enemy=abrams&shell=lance&seed=1&map=dubai&q=low' } });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  const { sim } = (page as unknown as { __raf: { sim: Sim & { config?: MatchConfig } } }).__raf;
  frames(3);
  sim.endMove();
  frames(2);
  return sim;
}

describe('the gauges in a sandstorm', () => {
  it('leave out the range and the bearing, keep the elevation, and have all of them again after it', () => {
    const { state } = begin();
    const view = () => {
      frames(2);
      return seen.hud as HudView;
    };
    const clear = view();
    expect(clear.canAim).toBe(true);
    state.storm = { begins: state.turnNumber + 2, hidden: false }; // only told of
    const told = view();
    state.storm = { begins: state.turnNumber, hidden: false };
    const inIt = view();
    state.storm = null;
    const over = view();
    vi.unstubAllGlobals();

    const page = install({ rect: { width: 48, height: 100, top: 100 } });
    const onAimDelta = vi.fn();
    const hud = createHud(page.root as unknown as HTMLElement, { onAimDelta } as unknown as UiHandlers);
    hud.show();
    const [elevation, bearing, range] = ['raf-elevation', 'raf-bearing', 'raf-range'].map((name) => page.root.all(name)[0]);
    const shown = (next: HudView) => {
      hud.update(next);
      return [elevation, bearing, range].map((node) => !node.hidden);
    };
    expect(shown(clear)).toEqual([true, true, true]);
    expect(shown(told)).toEqual([true, true, true]);
    const before = range.textContent;
    expect(shown({ ...inIt, computer: { ...inIt.computer, x: inIt.computer.x - 9 } })).toEqual([true, false, false]);
    expect(range.textContent).toBe(before); // nor does the page know of it
    page.send(elevation, 'pointerdown', { pointerId: 1, clientY: 120 });
    expect(onAimDelta).toHaveBeenCalled();
    expect(shown({ ...inIt, canAim: false })).toEqual([false, false, false]);
    expect(shown(inIt)).toEqual([true, false, false]);
    expect(shown(over)).toEqual([true, true, true]);
    page.reset();
  });
});
