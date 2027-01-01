import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, Side, Sim, SimEvent, UiHandlers, VehicleId } from '../src/contract';
import { startGame } from '../src/game/game';
import { HOLD_LIMIT } from '../src/game/hold';
import type { SceneRenderer } from '../src/render';
import { Cutscenes } from '../src/render/cutscenes';
import { Split } from '../src/render/split';
import { VehicleView } from '../src/render/vehicle';
import { Waiting } from '../src/render/waiting';
import { aimAt } from './helpers';
import { oldField } from './oldfield';

/** What the stand-ins for the GPU and the overlay were last given. */
const seen = vi.hoisted(() => ({
  scene: null as unknown, camera: null as unknown, handlers: null as unknown, hud: null as unknown,
  /** Banners, toasts and cues of the scene, in the order they came. */
  told: [] as string[], results: [] as string[],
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
    render(scene: unknown, camera: unknown): void {
      Object.assign(seen, { scene, camera });
    }
  },
}));

vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, handlers: unknown) => {
    seen.handlers = handlers;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing,
      updateHud: (view: unknown) => (seen.hud = view),
      toast: (text: string) => void seen.told.push(text),
      hitBanner: (banner: { label: string }) => void seen.told.push(banner.label),
      showResult: (winner: string) => void seen.results.push(winner),
      stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

const FRAME = 1000 / 60; // ms
const SPLIT_TOAST = /分離出|split off/;
const hud = () => seen.hud as HudView;
let nextFrame: (time: number) => void;
let now: number;

function frames(n: number, ms = FRAME): void {
  for (let i = 0; i < n; i++) nextFrame((now += ms));
}
function until(done: () => boolean, most = 1500): number {
  let n = 0;
  for (; n < most && !done(); n++) frames(1);
  expect(done()).toBe(true);
  return n;
}
function objects(): Set<THREE.Object3D> {
  const all = new Set<THREE.Object3D>();
  (seen.scene as THREE.Scene).traverse((o) => void all.add(o));
  return all;
}

beforeEach(() => {
  oldField();
  now = 0;
  Object.assign(seen, { hud: null, told: [], results: [] });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Cause = 'hit' | 'burn' | 'blast' | 'reflect' | Kill;
/** The instant kills, by their shell, and who fires each. */
type Kill = 'lance' | 'boulder' | 'rooster';
const KILLERS: Record<Kill, VehicleId> = { lance: 'ballista', boulder: 'trebuchet', rooster: 'howitzer' };
const KILLS = Object.keys(KILLERS) as Kill[];
const isKill = (cause: Cause): cause is Kill => cause in KILLERS;

/** Lets the computer shoot until an instant kill strikes the player's runner. */
function sufferKill(sim: Sim, shell: Kill): void {
  const { state } = sim;
  until(() => {
    if (state.player.id === 'runnerBike') return true;
    Object.assign(state.player, { hp: state.player.maxHp, burnStacks: 0 });
    state.quietTurns = 0;
    if (state.turn === 'player' && state.phase === 'move') sim.endMove();
    if (state.turn === 'player' && state.phase === 'aim') {
      sim.setAim(-1.571, 0.3); // away from the computer
      sim.fire();
    }
    if (state.turn === 'computer' && state.phase === 'aim') state.computerShell = shell;
    if (state.turn === 'computer') for (const p of state.projectiles) p.proc = true;
    return false;
  }, 60000);
}

/** Starts a match and plays until a runner with one hit point left has been struck. */
function strike(cause: Cause, quality = 'low', side: Side = cause === 'reflect' ? 'player' : 'computer', both = false) {
  const shell = isKill(cause) ? cause : { hit: 'lance', burn: 'shell', blast: 'bomb1910', reflect: 'beam' }[cause];
  const seed = cause === 'rooster' ? 3 : 1; // with 1 the runner shoots the rooster down
  const killer = isKill(cause) ? KILLERS[cause] : null;
  const [vehicle, enemy] = side === 'player' ? ['runner', killer ?? 'ballista'] : [killer ?? 'howitzer', 'runner'];
  const page = Object.assign(new EventTarget(), {
    location: { search: `?vehicle=${both ? 'runner' : vehicle}&enemy=${enemy}&shell=${shell}&map=battlefield&seed=${seed}&q=${quality}` },
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  const views: Partial<Record<Side, VehicleView>> = {};
  const update = VehicleView.prototype.update;
  vi.spyOn(VehicleView.prototype, 'update').mockImplementation(function (this: VehicleView, s, dt, time) {
    views[s.side] = this;
    update.call(this, s, dt, time);
  });
  const advance = vi.spyOn(Split.prototype, 'update');
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
  frames(3);
  const { state } = sim;
  Object.assign(state[side], { hp: 1, energy: 0 }); // it cannot drive out of the way
  if (cause === 'burn') Object.assign(state[side], { burnStacks: 1, burnTurnsLeft: 4 });
  if (both) Object.assign(state.player, { hp: 1, burnStacks: 1, burnTurnsLeft: 4 });
  frames(2);
  seen.told.length = 0;
  if (isKill(cause) && side === 'player') sufferKill(sim, cause);
  else {
    sim.endMove();
    if (cause === 'burn') sim.setAim(state.player.yaw + 2, 0.2); // away from it
    else if (cause === 'reflect') sim.setAim(1.571, -0.012);
    else aimAt(sim);
    sim.fire();
    if (isKill(cause)) for (const p of state.projectiles) p.proc = true;
  }
  until(() => state[side].id === 'runnerBike');
  if (renderer.windingUp()) until(() => !renderer.windingUp());
  if (!renderer.inScene()) frames(1);
  expect(renderer.inScene()).toBe(true);
  return {
    sim, renderer, side, v: state[side], view: views[side]!, split: advance.mock.instances[0] as unknown as Split,
    handlers: seen.handlers as UiHandlers, step: vi.spyOn(sim, 'step'),
  };
}

/** Where the model's hull is drawn, and which way it points. */
function hullOf(view: VehicleView): { at: THREE.Vector3; yaw: number } {
  view.root.updateMatrixWorld(true);
  const hull = view.root.children[0].children[0];
  return { at: hull.getWorldPosition(new THREE.Vector3()), yaw: hull.rotation.y };
}
/** The pieces of the runner in the picture. */
const wrecks = (split: Split) => [...objects()].filter((o) => (o as THREE.Mesh).isMesh && o.parent?.parent === split.root);

describe.each(['high', 'low'])('a runner that comes apart, %s quality', (quality) => {
  it.each([
    ['hit', 'computer'], ['burn', 'computer'], ['burn', 'player'], ['blast', 'computer'],
  ] as [Cause, Side][])('by a %s on the %s holds the match until the bike stands in its place', (cause, side) => {
    const { sim, renderer, v, view, step, split } = strike(cause, quality, side);
    const start = JSON.stringify(sim.state);
    const camera = () => seen.camera as THREE.PerspectiveCamera;
    let n = 0;
    while (renderer.sceneAwaits() !== null) {
      expect([renderer.sceneAwaits(), view.id, hud()[side].id, hud()[side].hp]).toEqual(['split', 'runner', 'runner', 1]);
      expect(seen.told.some((text) => SPLIT_TOAST.test(text))).toBe(false);
      frames(1);
      n++;
    }
    expect(n * FRAME).toBeGreaterThan(400);
    expect([view.id, hud()[side].id, hud()[side].hp]).toEqual(['runnerBike', 'runnerBike', v.hp]);
    expect(seen.told.filter((text) => SPLIT_TOAST.test(text))).toHaveLength(1);
    const pieces = wrecks(split);
    expect(pieces.length).toBeGreaterThanOrEqual(8);
    expect(pieces.length).toBeLessThanOrEqual(quality === 'high' ? 11 : 8);

    // Out of the body from above and behind, in the picture.
    const { at } = hullOf(view);
    expect(at.y - v.y).toBeGreaterThan(0.3);
    expect((at.x - v.x) * Math.sin(v.heading) + (at.z - v.z) * Math.cos(v.heading)).toBeLessThan(-0.5);
    for (; renderer.inScene(); n++) {
      expect(camera().isPerspectiveCamera).toBe(true);
      camera().updateMatrixWorld();
      const spot = new THREE.Vector3(v.x, v.y + 0.7, v.z);
      expect(camera().position.distanceTo(spot)).toBeLessThan(13);
      spot.project(camera());
      expect(Math.max(Math.abs(spot.x), Math.abs(spot.y))).toBeLessThan(0.9);
      expect(Math.abs(spot.z)).toBeLessThan(1);
      frames(1);
    }
    expect(n * FRAME).toBeLessThan(2000);
    expect(step).not.toHaveBeenCalled();
    expect(JSON.stringify(sim.state)).toBe(start);
    const end = hullOf(view);
    expect(end.at.distanceTo(new THREE.Vector3(v.x, v.y, v.z))).toBeLessThan(1e-3);
    expect(Math.abs(end.yaw - v.heading)).toBeLessThan(1e-3);

    // The match goes on around the pieces, which then go too.
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
    expect(wrecks(split)).toHaveLength(pieces.length);
    frames(200);
    expect(pieces.filter((o) => objects().has(o))).toHaveLength(0);
  });

  it('leaves its pieces on the ground, on their faces', () => {
    const { renderer, v, split } = strike('hit', quality);
    until(() => !renderer.inScene());
    frames(15); // the highest one is still coming down
    const box = new THREE.Box3();
    for (const piece of wrecks(split)) {
      box.setFromObject(piece, true);
      expect(Math.abs(box.min.y - v.y)).toBeLessThan(1.05); // the ground may be a step up or down
      expect(Math.hypot(piece.position.x, piece.position.z)).toBeGreaterThan(0.8);
    }
  });
});

it('comes after the thrown-back beam, in one hold that stays within the limit', () => {
  const { sim, renderer, v, view, step } = strike('reflect');
  const cues: (string | null)[] = [];
  let n = 0;
  for (; renderer.inScene(); n++) {
    const cue = renderer.sceneAwaits();
    if (cues.at(-1) !== cue) cues.push(cue);
    expect(view.id).toBe(cue === null ? 'runnerBike' : 'runner');
    expect(hud().player.id).toBe(cue === null ? 'runnerBike' : 'runner');
    if (cue === 'returned') expect(seen.told).toEqual([]);
    if (cue === 'split') {
      expect(seen.told).toContain('banner.reflect');
      expect(seen.told.some((text) => SPLIT_TOAST.test(text))).toBe(false);
    }
    expect(step).not.toHaveBeenCalled();
    frames(1);
  }
  expect(cues).toEqual(['returned', 'split', null]);
  expect(n * FRAME).toBeLessThan(HOLD_LIMIT * 1000 - 500);
  expect(seen.told.filter((text) => SPLIT_TOAST.test(text))).toHaveLength(1);
  expect(hullOf(view).at.distanceTo(new THREE.Vector3(v.x, v.y, v.z))).toBeLessThan(1e-3);
  frames(400);
  expect(step.mock.calls.length).toBeGreaterThan(300);
  expect(sim.state.turnNumber).toBeGreaterThan(1);
});

it('is shown for both sides at once, in one hold, when both burn out in the same moment', () => {
  const { sim, renderer, step, split } = strike('burn', 'low', 'computer', true);
  const { player, computer } = sim.state;
  expect([player.id, computer.id]).toEqual(['runnerBike', 'runnerBike']);
  const ids = () => [hud().player.id, hud().computer.id];
  let n = 0;
  for (; renderer.sceneAwaits() !== null; n++) {
    expect(ids()).toEqual(['runner', 'runner']);
    frames(1);
  }
  expect(ids()).toEqual(['runnerBike', 'runnerBike']);
  expect(wrecks(split)).toHaveLength(16);
  for (; renderer.inScene(); n++) frames(1);
  expect(n * FRAME).toBeLessThan(2000);
  expect(step).not.toHaveBeenCalled();
  expect(seen.told.filter((text) => SPLIT_TOAST.test(text))).toHaveLength(2);
});

describe.each(['high', 'low'])('a runner struck by an instant kill, %s quality', (quality) => {
  it.each(KILLS.flatMap((kill) => (['computer', 'player'] as Side[]).map((side) => [kill, side] as const)))(
    'the %s on the %s: its scene, then the split, in one hold within the limit', (kill, side) => {
      const { sim, renderer, v, view, step, split } = strike(kill, quality, side);
      const start = JSON.stringify(sim.state);
      const old = { id: hud()[side].id, hp: hud()[side].hp };
      expect([old.id, sim.state.winner]).toEqual(['runner', null]);
      seen.told.length = 0; // of the turns before
      const cues: (string | null)[] = [];
      let n = 0;
      for (; renderer.inScene(); n++) {
        const cue = renderer.sceneAwaits();
        if (cues.at(-1) !== cue) cues.push(cue);
        const shown = { id: hud()[side].id, hp: hud()[side].hp };
        if (cue === null) {
          expect([view.id, shown]).toEqual(['runnerBike', { id: 'runnerBike', hp: v.hp }]);
          expect(seen.told.filter((text) => SPLIT_TOAST.test(text))).toHaveLength(1);
        } else {
          expect([view.id, shown]).toEqual(['runner', old]);
          expect(seen.told).toEqual(cue === 'killed' ? [] : ['banner.kill']);
          expect(wrecks(split)).toHaveLength(0);
        }
        expect(step).not.toHaveBeenCalled();
        frames(1);
      }
      expect(cues).toEqual(['killed', 'split', null]);
      expect(n * FRAME).toBeLessThan(HOLD_LIMIT * 1000 - 250);
      expect(JSON.stringify(sim.state)).toBe(start);
      const end = hullOf(view);
      expect(end.at.distanceTo(new THREE.Vector3(v.x, v.y, v.z))).toBeLessThan(1e-3);
      expect(Math.abs(end.yaw - v.heading)).toBeLessThan(1e-3);
      frames(1);
      expect(step).toHaveBeenCalledTimes(1);
      frames(250);
      expect(wrecks(split)).toHaveLength(0);
      expect(seen.results).toEqual([]);
    },
  );
});

it('is not shown when the instant kill strikes the bike: the match ends', () => {
  const { sim, renderer } = strike('lance');
  until(() => !renderer.inScene());
  const start = vi.spyOn(Split.prototype, 'start');
  const { computer } = sim.state;
  renderer.handle([
    { type: 'damage', side: 'computer', amount: computer.hp, cause: 'kill', part: null, crit: false, halved: false, hpAfter: 0, by: 'player' },
    { type: 'over', winner: 'player' },
  ], sim.state);
  frames(1);
  expect([start.mock.calls.length, renderer.sceneAwaits()]).toEqual([0, null]);
});

// Before the kill takes effect, while the runner still stands, and after the bike is out.
describe.each([[30, 'killed'], [110, 'split'], [170, null]] as const)('an instant kill on a runner cut off after %i frames', (played, awaited) => {
  it.each(KILLS.flatMap((kill) => ['quit', 'new match', 'limit'].map((how) => [kill, how] as const)))(
    'the %s, by a %s, leaves nothing behind', (kill, how) => {
      const { renderer, handlers, view, split } = strike(kill);
      const start = vi.spyOn(Split.prototype, 'start');
      frames(played);
      expect([renderer.inScene(), renderer.sceneAwaits()]).toEqual([true, awaited]);
      start.mockClear();
      if (how === 'quit') handlers.onQuit();
      else if (how === 'new match') handlers.onStart('howitzer', 'shell');
      else frames(1, HOLD_LIMIT * 1000);
      expect([renderer.inScene(), renderer.sceneAwaits(), wrecks(split).length]).toEqual([false, null, 0]);
      if (how === 'quit') handlers.onStart('howitzer', 'shell');
      const match = (window as unknown as { __raf: { sim: Sim } }).__raf.sim;
      const step = vi.spyOn(match, 'step');
      step.mockClear(); // the harness spies on the same match
      frames(3);
      expect([step.mock.calls.length, start.mock.calls.length, renderer.inScene()]).toEqual([3, 0, false]);
      for (const side of ['player', 'computer'] as const) expect(hud()[side].id).toBe(match.state[side].id);
      if (how !== 'limit') return;
      expect(view.id).toBe('runnerBike');
      expect(seen.told.filter((text) => SPLIT_TOAST.test(text))).toHaveLength(1);
      expect(seen.told.filter((text) => text === 'banner.kill')).toHaveLength(1);
    },
  );
});

describe.each([5, 40, 60])('cut off after %i frames', (played) => {
  it.each(['quit', 'new match', 'match end', 'limit'])('by a %s leaves nothing behind', (how) => {
    const { sim, renderer, handlers, view, split } = strike('hit');
    frames(played);
    expect(renderer.inScene()).toBe(true);
    if (how === 'quit') handlers.onQuit();
    else if (how === 'new match') handlers.onStart('howitzer', 'shell');
    else if (how === 'match end') renderer.handle([{ type: 'over', winner: 'player' }], sim.state);
    else frames(1, HOLD_LIMIT * 1000);
    expect([renderer.inScene(), renderer.sceneAwaits()]).toEqual([false, null]);
    expect(wrecks(split)).toHaveLength(0);
    if (how === 'quit') {
      handlers.onStart('howitzer', 'shell');
      frames(1);
    }
    const match = (window as unknown as { __raf: { sim: Sim } }).__raf.sim;
    const step = vi.spyOn(match, 'step');
    frames(2);
    expect(step).toHaveBeenCalled();
    expect(renderer.inScene()).toBe(false);
    for (const side of ['player', 'computer'] as const) expect(hud()[side].id).toBe(match.state[side].id);
    if (how === 'limit' || how === 'match end') {
      expect(view.id).toBe('runnerBike');
      expect(seen.told.filter((text) => SPLIT_TOAST.test(text))).toHaveLength(1);
    }
  });
});

it('is not begun anew when the limit cuts off the beam before it is back', () => {
  const { renderer, view } = strike('reflect');
  const start = vi.spyOn(Split.prototype, 'start');
  vi.spyOn(Cutscenes.prototype, 'update').mockImplementation(() => {});
  until(() => !renderer.inScene());
  frames(3);
  expect(start).not.toHaveBeenCalled();
  expect([renderer.inScene(), view.id, hud().player.id]).toEqual([false, 'runnerBike', 'runnerBike']);
  expect(seen.told.filter((text) => SPLIT_TOAST.test(text))).toHaveLength(1);
});

it('takes the pieces away on the way back to the title after the hold', () => {
  const { renderer, handlers, split } = strike('hit');
  until(() => !renderer.inScene());
  frames(5);
  expect(wrecks(split).length).toBeGreaterThan(0);
  handlers.onQuit();
  expect(wrecks(split)).toHaveLength(0);
});

describe('what waits for the bike', () => {
  const damage = (side: Side, cause: 'direct' | 'burn' | 'kill'): SimEvent => (
    { type: 'damage', side, amount: 1, cause, part: null, crit: false, halved: false, hpAfter: 0, by: side === 'player' ? 'computer' : 'player' }
  );
  const change = (side: Side): SimEvent => ({ type: 'transform', side, to: 'runnerBike' });

  /** All that is shown at once of these events, and what is once each of these cues has come. */
  function shown(events: SimEvent[], ...cues: (readonly Side[])[]): SimEvent[][] {
    const waiting = new Waiting();
    const seen = (): SimEvent[] => {
      const out: SimEvent[] = [];
      for (let due = waiting.next(); due; due = waiting.next()) if (!due.begins) out.push(due.event);
      return out;
    };
    const ends = events.some((e) => e.type === 'over');
    for (const e of events) waiting.take(e, null, e.type === 'transform' && !ends);
    return [seen(), ...cues.map((sides) => (waiting.open('split', sides), seen()))];
  }

  it('is the change and what then happens to that side, each side until its own bike is out', () => {
    const events = [
      damage('computer', 'burn'), change('computer'), damage('player', 'burn'), change('player'), damage('computer', 'direct'),
    ];
    expect(shown(events, ['computer', 'player'])).toEqual([[events[0], events[2]], [events[1], events[3], events[4]]]);
    expect(shown(events, ['player'], ['computer'])).toEqual([[events[0], events[2]], [events[3]], [events[1], events[4]]]);
  });

  it('is the change after an instant kill too, and nothing at the end of the match', () => {
    const kill = [damage('computer', 'kill'), change('computer')];
    expect(shown(kill, ['computer'])).toEqual([[kill[0]], [kill[1]]]);
    const last: SimEvent[] = [damage('computer', 'direct'), change('computer'), { type: 'over', winner: 'player' }];
    expect(shown(last)).toEqual([last]);
  });
});
