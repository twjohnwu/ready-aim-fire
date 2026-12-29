// What is heard and told of the fuse of a 1910 shell and of a match that lots decide, in the game itself.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Sim, SimEvent } from '../src/contract';
import { startGame } from '../src/game/game';
import { t } from '../src/i18n';
import { isFuseLit } from '../src/sim/projectile';
import { install } from './fakedom';
import { cellAt } from '../src/sim/terrain';
import type { SceneRenderer } from '../src/render';
import { oldField } from './oldfield';

const seen = vi.hoisted(() => ({ toasts: [] as string[], effects: [] as string[] }));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: (name: string) => void seen.effects.push(name), muted: () => false, setMuted: () => {} }),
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
      showTitle: nothing, showHud: nothing, updateHud: nothing, toast: (text: string) => void seen.toasts.push(text), hitBanner: nothing, showResult: nothing,
      showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing, stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

let page: ReturnType<typeof install>;

function begin(query: string): Sim {
  oldField();
  page = install({ search: `?${query}&map=battlefield&seed=1&q=low`, rect: { width: 10, height: 10 } });
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, page.root as unknown as HTMLElement);
  page.frames(5);
  return raf().sim;
}
const raf = () => (page.window as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;

beforeEach(() => void Object.assign(seen, { toasts: [], effects: [] }));
afterEach(() => {
  page.reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('the fuse is heard from the first touch on, and not in the flight before it', () => {
  const sim = begin('vehicle=howitzer&shell=bomb1910&enemy=tiger2');
  sim.endMove();
  sim.setAim(Math.PI / 2, 1.35);
  sim.fire();
  let [dark, lit] = [0, 0];
  for (let i = 0; i < 2000 && (i < 5 || sim.state.projectiles.length > 0); i++) {
    seen.effects = [];
    page.frames(1);
    const [p] = sim.state.projectiles;
    if (!p) continue;
    expect(seen.effects.includes('fuse'), `frame ${i}`).toBe(isFuseLit(p));
    if (isFuseLit(p)) lit++;
    else dark++;
  }
  expect([dark > 20, lit > 100]).toEqual([true, true]);
});

it('a match in which the start of a turn destroys both says so, and that lots have decided', () => {
  const sim = begin('vehicle=howitzer&shell=shell&enemy=tiger2');
  sim.endMove();
  sim.setAim(-Math.PI / 2, 0.6);
  sim.fire();
  for (const v of [sim.state.player, sim.state.computer]) Object.assign(v, { hp: 1, burnStacks: 1, burnTurnsLeft: 4 });
  for (let i = 0; i < 4000 && sim.state.phase !== 'over'; i++) page.frames(1);
  page.frames(5);
  expect([sim.state.player.hp, sim.state.computer.hp]).toEqual([0, 0]);
  expect(seen.toasts).toContain(t('toast.bothDestroyed'));
});

it('says so only once the shells that did it are seen to land', () => {
  const sim = begin('vehicle=howitzer&shell=shell&enemy=tiger2');
  sim.endMove();
  sim.setAim(-Math.PI / 2, 0.6);
  sim.fire();
  const { state } = sim;
  const { player, computer } = state;
  player.hp = computer.hp = 1;
  const cells = [player, computer].map(({ x, z }) => cellAt(x, z)).sort((a, b) => a - b);
  state.salvos = [{ barrage: 'suddenDeath', cells, lands: state.turnNumber + 1, hidden: false, aimed: true }];
  for (let i = 0; i < 4000 && sim.state.phase !== 'over'; i++) page.frames(1);
  expect([player.hp, computer.hp, raf().renderer.sceneAwaits()]).toEqual([0, 0, 'landed']);
  expect(seen.toasts).not.toContain(t('toast.bothDestroyed'));
  for (let i = 0; i < 600 && raf().renderer.sceneAwaits() !== null; i++) page.frames(1);
  page.frames(5);
  expect(seen.toasts.filter((text) => text === t('toast.bothDestroyed'))).toHaveLength(1);
});

it.each<[string, SimEvent]>([
  ['a fuel tank', { type: 'fuelBroken', cell: 100 }], ['an umbrella', { type: 'sceneryBroken', cell: 100, kind: 'umbrella', cause: 'blast' }],
])('the line of aim is drawn anew when something that lights a 1910 shell is gone: %s', (_, event) => {
  const sim = begin('vehicle=trebuchet&shell=bomb1910&enemy=tiger2');
  sim.endMove();
  page.frames(5);
  const line = vi.spyOn(raf().renderer, 'setAimLine');
  page.frames(5);
  expect(line).not.toHaveBeenCalled();
  vi.spyOn(sim, 'step').mockReturnValueOnce([event]);
  page.frames(1);
  expect(line).toHaveBeenCalledTimes(1);
});
