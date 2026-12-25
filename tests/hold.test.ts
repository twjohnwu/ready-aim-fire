import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sim, UiHandlers } from '../src/contract';
import { startGame } from '../src/game/game';
import { HOLD_LIMIT, SceneHold } from '../src/game/hold';
import type { SceneRenderer } from '../src/render';

/** What the stand-ins for the GPU and the overlay were last given. */
const seen = vi.hoisted(() => ({
  scene: null as unknown, camera: null as unknown, frames: 0, clears: 0,
  handlers: null as unknown, stick: { x: 0, y: 0 },
}));

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {
      seen.clears++;
    }
    render(scene: unknown, camera: unknown): void {
      seen.scene = scene;
      seen.camera = camera;
      seen.frames++;
    }
  },
}));

vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, handlers: unknown) => {
    seen.handlers = handlers;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, updateHud: nothing, toast: nothing, hitBanner: nothing,
      showResult: nothing, showError: nothing, setMuted: nothing, stick: () => seen.stick, paused: () => false,
    };
  },
}));

const FRAME = 1000 / 60; // ms

/** The two ways to a scene from a fixed match: the query of the page, and the aim of the shot. */
const SHOTS = {
  reflect: ['vehicle=howitzer&shell=beam&enemy=ballista&map=battlefield&seed=1', -0.012],
  rooster: ['vehicle=howitzer&shell=rooster&enemy=abrams&map=battlefield&seed=9', 0.247],
} as const;

let nextFrame: (time: number) => void;
let now: number;

/** Runs `n` frames of the game's own loop. */
function frames(n: number, ms = FRAME): void {
  for (let i = 0; i < n; i++) nextFrame((now += ms));
}

/** Starts the game and plays until the scene has begun. */
function open(name: keyof typeof SHOTS, quality = 'low') {
  const [query, pitch] = SHOTS[name];
  const page = Object.assign(new EventTarget(), { location: { search: `?${query}&q=${quality}` } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
  frames(5);
  // All between two frames: the camera is still in the top view when the beam is thrown back.
  sim.endMove();
  sim.setAim(1.571, pitch);
  sim.fire();
  let before = objects(); // in the end with the pooled shot, which stays in the graph
  for (let i = 0; i < 1200 && !renderer.inScene(); i++) {
    before = objects();
    frames(1);
  }
  expect(renderer.inScene()).toBe(true);
  const added = [...objects()].filter((o) => !before.has(o));
  expect(added.length).toBeGreaterThan(5);
  return {
    sim, renderer, handlers: seen.handlers as UiHandlers, step: vi.spyOn(sim, 'step'),
    /** Objects of the scene that are still in the picture. */
    left: () => added.filter((o) => objects().has(o)).length,
  };
}

function objects(): Set<THREE.Object3D> {
  const all = new Set<THREE.Object3D>();
  (seen.scene as THREE.Scene).traverse((o) => void all.add(o));
  return all;
}

beforeEach(() => {
  now = 0;
  seen.stick = { x: 0, y: 0 };
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
});
afterEach(() => vi.unstubAllGlobals());

describe('SceneHold', () => {
  it('holds while a scene plays, for no longer than the limit, and anew for the next scene', () => {
    let playing = false;
    const hold = new SceneHold(() => playing);
    expect(hold.pass(1)).toBe(false);
    playing = true;
    expect(hold.on).toBe(true);
    expect(hold.pass(HOLD_LIMIT - 0.1)).toBe(true);
    expect(hold.pass(0.2)).toBe(false);
    expect([hold.on, hold.pass(1)]).toEqual([false, false]);
    playing = false;
    hold.pass(0.1);
    playing = true;
    expect(hold.pass(0.1)).toBe(true);
  });
});

describe.each(['reflect', 'rooster'] as const)('the game loop during the %s scene', (name) => {
  it('leaves the rules alone, then takes one normal step', () => {
    const { sim, renderer, step, left } = open(name);
    const before = JSON.stringify(sim.state);
    const drawn = seen.frames;
    let n = 0;
    while (renderer.inScene()) {
      frames(1);
      n++;
    }
    expect(n * FRAME).toBeGreaterThan(2000);
    expect(n * FRAME).toBeLessThan(3050);
    expect(seen.frames).toBe(drawn + n);
    expect(step).not.toHaveBeenCalled();
    expect(JSON.stringify(sim.state)).toBe(before);
    expect(left()).toBe(0);
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
    expect(step.mock.calls[0][0]).toBeCloseTo(FRAME / 1000, 6);
  });

  it('releases the match at the limit when the scene never reports its end', () => {
    const { renderer, step } = open(name);
    vi.spyOn(renderer, 'inScene').mockReturnValue(true);
    frames(Math.floor((HOLD_LIMIT * 1000) / FRAME) - 2);
    expect(step).not.toHaveBeenCalled();
    frames(4);
    expect(step.mock.calls.length).toBeGreaterThan(0);
    for (const [dt] of step.mock.calls) expect(dt).toBeCloseTo(FRAME / 1000, 6);
  });

  it('cuts the scene off at the limit on a very slow device', () => {
    const { renderer, step, left } = open(name);
    frames(HOLD_LIMIT * 5 - 1, 200);
    expect([renderer.inScene(), step.mock.calls.length]).toEqual([true, 0]);
    frames(2, 200);
    expect([renderer.inScene(), left()]).toEqual([false, 0]);
    expect(step).toHaveBeenCalled();
  });

  it('ends at once on the way back to the title, and the picture is blanked', () => {
    const { renderer, handlers, left } = open(name);
    frames(30);
    const { clears, frames: drawn } = seen;
    handlers.onQuit();
    expect([renderer.inScene(), left(), seen.clears]).toEqual([false, 0, clears + 1]);
    frames(5);
    expect(seen.frames).toBe(drawn);
  });

  it('ends at once for a new match, which runs from its first frame', () => {
    const { renderer, handlers, left } = open(name);
    frames(30);
    handlers.onStart('howitzer', 'shell');
    expect([renderer.inScene(), left()]).toEqual([false, 0]);
    const { sim } = (window as unknown as { __raf: { sim: Sim } }).__raf;
    const step = vi.spyOn(sim, 'step');
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('ends at once when the match is over', () => {
    const { sim, renderer, step, left } = open(name);
    frames(30);
    renderer.handle([{ type: 'over', winner: 'player' }], sim.state);
    expect([renderer.inScene(), left()]).toEqual([false, 0]);
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('ignores the controls that act on the match', () => {
    const { sim, renderer, handlers, step } = open(name);
    // As if the scene ran in the player's own turn, where the rules would accept all of these.
    sim.state.phase = 'move';
    const before = JSON.stringify(sim.state);
    seen.stick = { x: 1, y: 0 };
    const act = () => {
      handlers.onEndMove();
      handlers.onChangeShell('lance');
      handlers.onAimDelta(0.1, 0.1);
      handlers.onFire();
    };
    act();
    frames(20);
    act();
    sim.state.phase = 'aim';
    act();
    sim.state.phase = 'move';
    expect(JSON.stringify(sim.state)).toBe(before);
    expect(step).not.toHaveBeenCalled();

    while (renderer.inScene()) frames(1);
    act();
    expect(sim.state.phase).toBe('flight');
  });

  it.each(['high', 'low'])('is in the picture from its first frame, %s quality', (quality) => {
    const { sim, renderer } = open(name, quality);
    const foe = sim.state.computer;
    const spot = new THREE.Vector3();
    for (let i = 0; i < 60 && renderer.inScene(); i++) {
      const camera = seen.camera as THREE.PerspectiveCamera;
      expect(camera.isPerspectiveCamera).toBe(true);
      camera.updateMatrixWorld();
      expect(camera.position.distanceTo(spot.set(foe.x, foe.y + 1, foe.z))).toBeLessThan(15);
      spot.project(camera);
      expect(Math.max(Math.abs(spot.x), Math.abs(spot.y), Math.abs(spot.z))).toBeLessThan(1);
      frames(1);
    }
  });
});
