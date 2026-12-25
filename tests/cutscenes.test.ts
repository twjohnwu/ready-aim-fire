import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, Renderer, ShellId, SimEvent, VehicleId } from '../src/contract';
import { createRenderer } from '../src/render';
import { Cutscenes, FEATHER_COUNT, SLOW_SECONDS, type SceneFx } from '../src/render/cutscenes';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { EASE_IN, EASE_OUT, SLOW_SCALE, SlowMotion } from '../src/render/slowmo';
import { aimAt, IDLE, ofType, rig, runUntil, type Rig } from './helpers';

/** What the stand-in for the GPU was last asked to draw. */
const drawn = vi.hoisted(() => ({ scene: null as unknown, frames: 0 }));

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    render(scene: unknown): void {
      drawn.scene = scene;
      drawn.frames++;
    }
  },
}));

const FRAME = 1 / 60;
const QUALITIES: Quality[] = ['high', 'low'];

describe('SlowMotion', () => {
  it('eases in, holds, eases out and returns to exactly 1', () => {
    const slow = new SlowMotion();
    slow.start(2);
    const scales: number[] = [];
    let real = 0;
    while (slow.active) {
      slow.advance(FRAME);
      real += FRAME;
      scales.push(slow.scale);
    }
    const lowest = scales.indexOf(SLOW_SCALE);
    const back = scales.lastIndexOf(SLOW_SCALE);
    expect(lowest * FRAME).toBeCloseTo(EASE_IN, 1);
    expect((scales.length - back) * FRAME).toBeCloseTo(EASE_OUT, 1);
    for (let i = 1; i <= lowest; i++) expect(scales[i]).toBeLessThan(scales[i - 1]);
    for (let i = back + 1; i < scales.length; i++) expect(scales[i]).toBeGreaterThan(scales[i - 1]);
    expect(slow.scale).toBe(1);
    expect(real).toBeCloseTo(2, 1);
    expect(slow.advance(FRAME)).toBe(FRAME);
  });

  it('is at 1 at once when cancelled', () => {
    const slow = new SlowMotion();
    slow.start(2);
    slow.advance(0.5);
    expect(slow.scale).toBe(SLOW_SCALE);
    slow.cancel();
    expect([slow.scale, slow.active, slow.advance(0.1)]).toEqual([1, false, 0.1]);
  });

  it('comes back early when released, and only once', () => {
    const slow = new SlowMotion();
    slow.start(2);
    slow.advance(0.5);
    slow.release();
    slow.advance(EASE_OUT / 2);
    slow.release();
    expect(slow.scale).toBeGreaterThan(SLOW_SCALE);
    slow.advance(EASE_OUT / 2);
    expect([slow.scale, slow.active]).toEqual([1, false]);
  });

  it('survives one very long frame', () => {
    const slow = new SlowMotion();
    slow.start(2);
    slow.advance(10);
    expect([slow.scale, slow.active]).toEqual([1, false]);
  });
});

/** Fires until the wanted event and returns it with the shots that were in play just before. */
function shootFor<T extends SimEvent['type']>(match: Rig, type: T, ...rolls: number[]) {
  const { sim, force } = match;
  sim.endMove();
  aimAt(sim);
  force(...rolls);
  sim.fire();
  let shots = [...sim.state.projectiles];
  for (let i = 0; i < 1200; i++) {
    const [event] = ofType(sim.step(FRAME, IDLE), type);
    if (event) return { event, shots, state: sim.state };
    shots = [...sim.state.projectiles];
  }
  throw new Error(`no ${type} event`);
}

describe('Cutscenes', () => {
  const floor = () => 3;

  function stage(quality: Quality) {
    const res = new Res();
    const fx = { spray: vi.fn(), haze: vi.fn(), glow: { bloom: vi.fn(), sprite: vi.fn() } };
    const world = new THREE.Scene();
    const cuts = new Cutscenes(res, fx as unknown as SceneFx, quality);
    world.add(cuts.root);
    return { res, fx, world, cuts };
  }
  const objects = (world: THREE.Object3D) => {
    let n = 0;
    world.traverse(() => n++);
    return n;
  };
  const start: Record<string, (cuts: Cutscenes) => { played: boolean; state: MatchState }> = {
    reflect: (cuts) => {
      const { event, state } = shootFor(rig('abrams', 'ballista', 'beam'), 'beam');
      return { played: cuts.reflect(event, state.computer, state.player, floor), state };
    },
    intercept: (cuts) => {
      const { shots, state } = shootFor(rig('howitzer', 'abrams', 'rooster'), 'blocked', 0.5, 0);
      return { played: cuts.intercept(shots[0], state.computer, state.player, floor), state };
    },
  };

  describe.each(QUALITIES)('on %s quality', (quality) => {
    it.each(Object.keys(start))('%s leaves nothing behind when it ends, within 3 s', (name) => {
      const { cuts, world } = stage(quality);
      const before = objects(world);
      const { played, state } = start[name](cuts);
      expect(played).toBe(true);
      expect(objects(world)).toBeGreaterThan(before + 5);
      let real = 0;
      let slowest = 1;
      while (cuts.playing || cuts.slowed) {
        cuts.update(cuts.advance(FRAME), state.computer);
        slowest = Math.min(slowest, cuts.scale);
        real += FRAME;
        expect(real).toBeLessThan(3.05);
      }
      expect(real).toBeGreaterThan(SLOW_SECONDS - 0.1);
      expect(slowest).toBe(SLOW_SCALE);
      expect([objects(world), cuts.scale]).toEqual([before, 1]);
    });

    it.each(Object.keys(start))('%s leaves nothing behind when it is cancelled', (name) => {
      const { cuts, world } = stage(quality);
      const before = objects(world);
      const { state } = start[name](cuts);
      for (let i = 0; i < 60; i++) cuts.update(cuts.advance(FRAME), state.computer);
      expect(cuts.scale).toBe(SLOW_SCALE);
      cuts.cancel();
      expect([objects(world), cuts.scale, cuts.playing, cuts.slowed]).toEqual([before, 1, false, false]);
    });

    it('fires the gun, then bursts the rooster once', () => {
      const { cuts, fx } = stage(quality);
      const { state } = start.intercept(cuts);
      for (let i = 0; i < 40; i++) cuts.update(cuts.advance(FRAME), state.computer);
      expect(fx.glow.sprite).toHaveBeenCalled();
      expect(fx.glow.bloom).not.toHaveBeenCalled();
      while (cuts.playing) cuts.update(cuts.advance(FRAME), state.computer);
      expect(fx.glow.bloom).toHaveBeenCalledTimes(1);
    });
  });

  it('has 40 feathers or more on high quality and fewer on low', () => {
    expect(FEATHER_COUNT.high).toBeGreaterThanOrEqual(40);
    expect(FEATHER_COUNT.low).toBeLessThan(FEATHER_COUNT.high);
  });

  it('is refused at point-blank range', () => {
    const { cuts } = stage('low');
    const { shots, state } = shootFor(rig('howitzer', 'abrams', 'rooster'), 'blocked', 0.5, 0);
    const near = { ...state.player, x: shots[0].pos.x, z: shots[0].pos.z };
    expect(cuts.intercept(shots[0], state.computer, near, floor)).toBe(false);
    const from = { x: state.computer.x - 3, y: 4, z: state.computer.z };
    const beam = { type: 'beam', side: 'player', from, to: { ...from, x: from.x + 1 }, result: 'reflected' } as const;
    expect(cuts.reflect(beam, state.computer, state.player, floor)).toBe(false);
    expect([cuts.playing, cuts.scale]).toEqual([false, 1]);
  });
});

describe.each(QUALITIES)('the renderer with a real match, %s quality', (quality) => {
  let renderer: Renderer;

  beforeEach(() => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  });
  afterEach(() => {
    renderer.dispose();
    vi.unstubAllGlobals();
  });

  const inScene = () => {
    const seen = new Set<THREE.Object3D>();
    (drawn.scene as THREE.Scene).traverse((o) => void seen.add(o));
    return seen;
  };

  /** One frame of the game loop. */
  function tick({ sim }: Rig): SimEvent[] {
    const events = sim.step(FRAME, IDLE);
    const { turn, phase } = sim.state;
    renderer.setView(turn === 'player' && phase === 'move' ? 'top' : 'barrel');
    renderer.handle(events, sim.state);
    renderer.frame(sim.state, FRAME);
    return events;
  }

  function play(shooter: VehicleId, target: VehicleId, shell: ShellId, until: SimEvent['type'], ...rolls: number[]) {
    const match = rig(shooter, target, shell);
    renderer.setView('top');
    renderer.loadMatch(match.sim.state);
    tick(match);
    match.sim.endMove();
    aimAt(match.sim);
    for (let i = 0; i < 40; i++) tick(match);
    match.force(...rolls);
    match.sim.fire();
    for (let i = 0; i < 1200; i++) {
      const before = inScene(); // with the pooled shot, which stays in the graph
      if (tick(match).some((e) => e.type === until)) return { match, before };
    }
    throw new Error(`no ${until} event`);
  }

  it.each([
    ['beam', 'howitzer', 'ballista', []], ['blocked', 'howitzer', 'abrams', [0.5, 0]],
  ] as const)('%s adds a scene, the turn goes on, and the scene is gone after 3 s', (type, shooter, target, rolls) => {
    const { match, before } = play(shooter, target, type === 'beam' ? 'beam' : 'rooster', type, ...rolls);
    const added = [...inScene()].filter((o) => !before.has(o));
    expect(added.length).toBeGreaterThan(5);
    const { state } = match.sim;
    for (let i = 0; i < 70; i++) tick(match);
    expect([state.turn, state.phase]).toEqual(['computer', 'aim']); // the rules did not wait
    for (let i = 0; i < 115; i++) tick(match);
    const now = inScene();
    expect(added.filter((o) => now.has(o)).length).toBe(0);
    runUntil(match.sim, () => state.turn === 'player' && state.phase === 'move');
  });

  it('a new match in the middle of a scene starts without it', () => {
    const { before } = play('howitzer', 'ballista', 'beam', 'beam');
    const added = [...inScene()].filter((o) => !before.has(o));
    const next = rig('howitzer', 'abrams');
    renderer.loadMatch(next.sim.state);
    tick(next);
    const now = inScene();
    expect(added.filter((o) => now.has(o)).length).toBe(0);
  });

  it('a beam thrown back that ends the match shows no scene', () => {
    const match = rig('howitzer', 'ballista', 'beam');
    renderer.loadMatch(match.sim.state);
    match.sim.state.player.hp = 1;
    match.sim.endMove();
    aimAt(match.sim);
    tick(match);
    const before = inScene().size;
    match.sim.fire();
    expect(tick(match).some((e) => e.type === 'over')).toBe(true);
    expect(inScene().size).toBe(before);
  });

  it('gives the camera back as soon as the player drives', () => {
    // The computer's rooster is stopped by the player's gun; the player then drives off.
    const match = rig('abrams', 'howitzer');
    const { state } = match.sim;
    renderer.loadMatch(state);
    tick(match);
    const shot = {
      id: 1, owner: 'computer' as const, shell: 'rooster' as const, pos: { x: state.player.x + 1, y: 5, z: state.player.z },
      vel: { x: -18, y: -5, z: 0 }, proc: false, fuse: 0, rolling: false, fragment: false,
    };
    renderer.frame({ ...state, turn: 'computer', phase: 'flight', projectiles: [shot] }, FRAME);
    const before = inScene();
    renderer.handle([{ type: 'blocked', side: 'player' }], state);
    const frames = (n: number) => { for (let i = 0; i < n; i++) renderer.frame(state, FRAME); };
    frames(10);
    const added = [...inScene()].filter((o) => !before.has(o));
    expect(added.length).toBeGreaterThan(5);
    state.player.x += 0.2;
    frames(100); // 1.7 s; undisturbed the scene would run for almost 3
    const now = inScene();
    expect(added.filter((o) => now.has(o)).length).toBe(0);
    expect(renderer.cameraYaw()).toBeCloseTo(Math.PI, 5);
  });
});
