// Which staging the game itself asks for, at each of the three places where it loads a match into the picture.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MatchConfig, MatchState, Sim } from '../src/contract';
import { startGame } from '../src/game/game';
import type { Stage } from '../src/game/versus';
import type { Lockstep } from '../src/net/lockstep';
import type { Link } from '../src/net/link';
import { createSim } from '../src/sim';

const seen = vi.hoisted(() => ({
  /** What loadMatch() was given, each time. */
  loads: [] as unknown[][],
  onLink: null as unknown, stage: null as unknown,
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
    render(): void {}
  },
}));
vi.mock('../src/render', async (original) => {
  const real = await original<typeof import('../src/render')>();
  return {
    ...real,
    createRenderer: (canvas: HTMLCanvasElement) => {
      const renderer = real.createRenderer(canvas);
      const load = renderer.loadMatch;
      renderer.loadMatch = (...args) => {
        seen.loads.push(args);
        load(...args);
      };
      return renderer;
    },
  };
});
vi.mock('../src/game/versus', () => ({
  runSession: (_ui: unknown, stage: unknown) => {
    seen.stage = stage;
    return { recorded: false, begin: () => {}, frame: () => {}, confirmed: () => false, ended: () => false, away: () => {}, leave: () => {} };
  },
}));
vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, { pairing }: { pairing: { onLink: unknown } }) => {
    seen.onLink = pairing.onLink;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, showResult: nothing, showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing,
      updateHud: nothing, toast: nothing, hitBanner: nothing, clearMessages: nothing, offerSwitch: nothing, offerReload: nothing, peerNotice: nothing,
      stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

let nextFrame: (time: number) => void;
beforeEach(() => {
  seen.loads = [];
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
});
afterEach(() => vi.unstubAllGlobals());

it('is every scene: as a match opens, as it is repaired, and as the picture comes back', () => {
  const page = Object.assign(new EventTarget(), { location: { search: '?q=low' } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  const canvas = Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 400 });
  startGame(canvas as unknown as HTMLCanvasElement, {} as HTMLElement);
  (seen.onLink as (link: Link, role: 'host') => void)({} as Link, 'host');
  const stage = seen.stage as Stage;
  const config: MatchConfig = { seed: 1, map: 'farm', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell' };
  const sim: Sim = createSim(config);
  const loaded = (n: number) => {
    expect(seen.loads.length).toBe(n);
    const [state, laid, staging] = seen.loads.at(-1) as [MatchState, unknown, unknown];
    expect([state === sim.state, laid !== undefined, staging]).toEqual([true, true, 'full']);
  };

  stage.play(Object.assign(sim, { ticks: 0 }) as unknown as Lockstep);
  loaded(1);
  stage.repaired();
  loaded(2);
  canvas.dispatchEvent(new Event('webglcontextlost'));
  nextFrame(0);
  nextFrame(16);
  expect(seen.loads.length).toBe(2);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  nextFrame(32);
  loaded(3);
});
