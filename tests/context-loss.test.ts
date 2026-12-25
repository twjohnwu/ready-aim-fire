import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sim } from '../src/contract';
import { startGame } from '../src/game/game';
import { Session } from '../src/net/session';
import type { SceneRenderer } from '../src/render';

/** The game on stand-ins for the GPU and the overlay, with a canvas that can lose its context. */
const seen = vi.hoisted(() => ({ notice: null as string | null, onPick: null as ((pick: unknown) => void) | null }));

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

vi.mock('../src/ui', () => ({
  createUi: () => {
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, showError: nothing, setMuted: nothing, showMap: nothing,
      updateHud: nothing, toast: nothing, hitBanner: nothing, awardNotice: nothing, showResult: nothing,
      offerSwitch: nothing, peerNotice: (key: string | null) => void (seen.notice = key),
      stick: () => ({ x: 0, y: 0 }), paused: () => false,
      versus: {
        setPeer: nothing, showConnecting: nothing, showWait: nothing, showVersusResult: nothing,
        showPicks: ({ onPick }: { onPick: (pick: string, shell: string) => void }) => {
          seen.onPick = () => onPick('howitzer', 'shell');
        },
      },
    };
  },
}));

let nextFrame: (time: number) => void;
let now = 0;

function frames(n: number): void {
  for (let i = 0; i < n; i++) nextFrame((now += 1000 / 60));
}

function begin(query: string) {
  now = 0;
  seen.notice = null;
  seen.onPick = null;
  const page = Object.assign(new EventTarget(), { setTimeout, clearTimeout, location: { search: `?${query}&map=battlefield&seed=1&q=low` } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  const canvas = Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 400 });
  startGame(canvas as unknown as HTMLCanvasElement, new EventTarget() as HTMLElement);
  const lose = () => {
    const event = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(event);
    return event;
  };
  const restore = () => void canvas.dispatchEvent(new Event('webglcontextrestored'));
  const raf = () => (page as unknown as { __raf?: { sim: Sim; renderer: SceneRenderer } }).__raf;
  return { lose, restore, raf };
}

beforeEach(() => {
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('navigator', { language: 'en-US' });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a lost graphics context', () => {
  it('holds up a match against the computer, with a message, until it is restored', () => {
    const { lose, restore, raf } = begin('vehicle=tiger2&enemy=tiger2&shell=shell');
    const { sim, renderer } = raf()!;
    frames(3);
    const step = vi.spyOn(sim, 'step');
    const draw = vi.spyOn(renderer, 'frame');

    expect(lose().defaultPrevented).toBe(true);
    frames(600);
    expect([renderer.contextLost(), step.mock.calls.length, draw.mock.calls.length]).toEqual([true, 0, 0]);
    expect(seen.notice).toBe('error.graphicsLost');

    restore();
    frames(3);
    expect(renderer.contextLost()).toBe(false);
    expect(step).toHaveBeenCalled();
    expect(draw).toHaveBeenCalled();
    expect(seen.notice).toBeNull();
  });

  it('does not hold up a match between two, and tells the other side that this one is away', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // the frames are run by hand
    try {
      const away = vi.spyOn(Session.prototype, 'away');
      const { lose, restore, raf } = begin('pvp=loopback');
      for (let i = 0; i < 200 && !raf(); i++) {
        seen.onPick?.(null);
        seen.onPick = null;
        await vi.advanceTimersByTimeAsync(20);
        frames(1);
      }
      const { sim } = raf()!;
      const step = vi.spyOn(sim, 'step');

      lose();
      frames(3);
      expect(away.mock.calls).toEqual([[true], [true]]); // both sides of the page
      expect(step.mock.calls.length).toBeGreaterThan(0);
      expect(seen.notice).toBe('error.graphicsLost');

      restore();
      frames(3);
      expect(away.mock.calls.slice(2)).toEqual([[false], [false]]);
      expect(seen.notice).not.toBe('error.graphicsLost');
    } finally {
      vi.useRealTimers();
    }
  });
});
