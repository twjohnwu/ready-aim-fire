import type { Mesh } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, type Sim, type Terrain, type UiHandlers } from '../src/contract';
import { RELOAD_AFTER, startGame } from '../src/game/game';
import { Session } from '../src/net/session';
import type { SceneRenderer } from '../src/render';
import { Surround } from '../src/render/surround';

/** The game on stand-ins for the GPU and the overlay, with a canvas that can lose its context. */
const seen = vi.hoisted(() => ({
  notice: null as string | null, onPick: null as ((pick: unknown) => void) | null,
  reload: false, drawn: 0, stick: { x: 0, y: 0 }, handlers: null as unknown, switchSeat: () => {},
}));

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
    render(): void {
      seen.drawn++;
    }
  },
}));

vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, handlers: unknown) => {
    seen.handlers = handlers;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, showError: nothing, setMuted: nothing, showMap: nothing,
      updateHud: nothing, toast: nothing, hitBanner: nothing, awardNotice: nothing, showResult: nothing,
      clearMessages: nothing,
      offerSwitch: (go: () => void) => void (seen.switchSeat = go), peerNotice: (key: string | null) => void (seen.notice = key),
      offerReload: (on: boolean) => void (seen.reload = on), stick: () => seen.stick, paused: () => false,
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
  seen.reload = false;
  seen.stick = { x: 0, y: 0 };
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

/** A match with both sides in this page, on the screen. */
async function beginVersus() {
  const game = begin('pvp=loopback');
  for (let i = 0; i < 200 && !game.raf(); i++) {
    seen.onPick?.(null);
    seen.onPick = null;
    await vi.advanceTimersByTimeAsync(20);
    frames(1);
  }
  return { ...game, ...game.raf()! };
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
      const { lose, restore, sim } = await beginVersus();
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

  it('takes no word from the player between two, and draws nothing, while the match goes on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { lose, restore, sim, renderer } = await beginVersus();
      const ui = seen.handlers as UiHandlers;
      const acts = (['setAim', 'endMove', 'changeShell', 'passTurn', 'fire'] as const).map((name) => vi.spyOn(sim, name));
      const step = vi.spyOn(sim, 'step');
      const load = vi.spyOn(renderer, 'loadMatch');
      const useAll = () => {
        ui.onAimDelta(0.1, 0.1);
        ui.onEndMove();
        ui.onChangeShell('lance');
        ui.onPass();
        ui.onFire();
      };
      seen.stick = { x: 0, y: 1 };

      lose();
      const { drawn } = seen;
      useAll();
      frames(5);
      expect(acts.map((act) => act.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
      expect(step.mock.calls.map(([, drive]) => drive)).toEqual(new Array(5).fill({ x: 0, z: 0 }));
      expect(seen.drawn).toBe(drawn);

      restore();
      step.mockClear();
      frames(1);
      expect(load).toHaveBeenCalledOnce(); // the scene has missed what happened
      expect(seen.drawn).toBe(drawn + 1);
      expect(Math.hypot(step.mock.calls[0][1].x, step.mock.calls[0][1].z)).toBeCloseTo(1);
      useAll();
      expect(acts.map((act) => act.mock.calls.length)).toEqual([1, 1, 1, 1, 1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the country around the map as it was at the start, also for the other seat, whatever has been dug', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const around = vi.spyOn(Surround.prototype, 'load');
      const { lose, restore, sim, raf } = await beginVersus();
      const shapes = () => (around.mock.contexts.at(-1) as Surround).group.children.map(
        (mesh) => (mesh as Mesh).geometry.getAttribute('position').array.join(),
      );
      const dig = ({ state }: Sim) => {
        state.terrain.height.fill(1, 0, state.terrain.height.length / 2);
        state.terrain.kind.fill(Block.Dirt, 0, state.terrain.kind.length / 2);
      };
      const first = shapes();
      const loads = around.mock.calls.length;
      frames(5);

      dig(sim);
      lose();
      frames(1);
      restore();
      frames(1);
      expect(around.mock.calls.length).toBe(loads + 1);
      expect(shapes()).toEqual(first);

      seen.switchSeat();
      const other = raf()!.sim;
      expect(other).not.toBe(sim);
      dig(other);
      seen.switchSeat();
      expect(raf()!.sim).toBe(sim);
      expect(around.mock.calls.length).toBe(loads + 3);
      expect(shapes()).toEqual(first);

      seen.switchSeat(); // the other seat again, dug by now
      expect(raf()!.sim).toBe(other);
      expect(around.mock.calls.length).toBe(loads + 4);
      expect(shapes()).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps for the surroundings a copy of the start that no digging reaches', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { lose, restore, sim, renderer } = await beginVersus();
      const load = vi.spyOn(renderer, 'loadMatch');
      lose();
      frames(1);
      restore();
      frames(1);
      const laid = load.mock.calls[0][1]!;
      const first = structuredClone(laid);
      const live = Object.entries(sim.state.terrain).filter(([, value]) => Array.isArray(value) || ArrayBuffer.isView(value));
      expect(live.map(([name]) => name)).toEqual(['height', 'kind', 'crater']);
      for (const [name, array] of live) {
        expect(laid[name as keyof Terrain]).not.toBe(array);
        (array as Uint8Array).fill(9);
      }
      expect(laid).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['computer', 'human'])('offers to load the page again after 8 s, against a %s', async (other) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { lose, restore } = other === 'human' ? await beginVersus() : begin('vehicle=tiger2&enemy=tiger2&shell=shell');
      frames(3);
      for (let i = 0; i < 2; i++) { // the second loss is timed anew
        lose();
        frames((RELOAD_AFTER - 0.5) * 60);
        expect(seen.reload).toBe(false);
        frames(60);
        expect([seen.reload, seen.notice]).toEqual([true, 'error.graphicsLost']);
        restore();
        frames(1);
        expect(seen.reload).toBe(false);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
