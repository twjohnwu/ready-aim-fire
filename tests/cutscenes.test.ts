import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, ShellId, SimEvent, VehicleId } from '../src/contract';
import { createRenderer, type SceneRenderer } from '../src/render';
import { Cutscenes, FEATHER_COUNT, SLOW_SECONDS } from '../src/render/cutscenes';
import { CLOD_COUNT, FLOCK_COUNT, MOTE_COUNT } from '../src/render/killscenes';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { heldUntil, type SceneFx } from '../src/render/scene';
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
    clear(): void {}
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
    const fx = {
      spray: vi.fn(), haze: vi.fn(), feather: vi.fn(), crash: vi.fn(),
      glow: { bloom: vi.fn(), sprite: vi.fn(), ember: vi.fn() },
    };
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
    shotDown: (cuts) => {
      const { shots, state } = shootFor(rig('howitzer', 'abrams', 'shell'), 'blocked', 0);
      return { played: cuts.intercept(shots[0], state.computer, state.player, floor), state };
    },
    dodge: (cuts) => {
      const { shots, state } = shootFor(rig('howitzer', 'mortar', 'shell'), 'dodged', 0);
      const shadow = () => new THREE.Group().add(new THREE.Mesh());
      return { played: cuts.dodge(shots[0], state.computer, state.player, floor, shadow), state };
    },
    lance: (cuts) => kill(cuts, 'ballista', 'lance'),
    boulder: (cuts) => kill(cuts, 'trebuchet', 'boulder'),
    rooster: (cuts) => kill(cuts, 'howitzer', 'rooster'),
  };
  /** A roll of 0 at the launch gives the shot its instant kill. */
  function kill(cuts: Cutscenes, shooter: VehicleId, shell: ShellId) {
    const { shots, state } = shootFor(rig(shooter, 'tiger2', shell), 'procEffect', 0);
    return { played: cuts.kill(shots[0], state.computer, state.player, floor), state };
  }

  describe.each(QUALITIES)('on %s quality', (quality) => {
    it.each(Object.keys(start))('%s leaves nothing behind when it ends, within 3 s', (name) => {
      const { cuts, world } = stage(quality);
      const before = objects(world);
      const { played } = start[name](cuts);
      expect(played).toBe(true);
      expect(objects(world)).toBeGreaterThan(before + 5);
      let real = 0;
      let slowest = 1;
      while (cuts.playing) {
        cuts.update(cuts.advance(FRAME));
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
      start[name](cuts);
      for (let i = 0; i < 60; i++) cuts.update(cuts.advance(FRAME));
      expect(cuts.scale).toBe(SLOW_SCALE);
      cuts.cancel();
      expect([objects(world), cuts.scale, cuts.playing]).toEqual([before, 1, false]);
    });

    it('fires the gun, then bursts the rooster once', () => {
      const { cuts, fx } = stage(quality);
      start.intercept(cuts);
      for (let i = 0; i < 40; i++) cuts.update(cuts.advance(FRAME));
      expect(fx.glow.sprite).toHaveBeenCalled();
      expect(fx.glow.bloom).not.toHaveBeenCalled();
      while (cuts.playing) cuts.update(cuts.advance(FRAME));
      expect(fx.glow.bloom).toHaveBeenCalledTimes(1);
    });
  });

  it('shows fewer things on low quality in the scenes of an instant kill', () => {
    expect(FLOCK_COUNT.high).toBeGreaterThanOrEqual(12);
    expect(FLOCK_COUNT.low).toBe(6);
    for (const count of [MOTE_COUNT, CLOD_COUNT]) expect(count.low).toBeLessThan(count.high);
  });

  it.each(['lance', 'boulder', 'rooster'])('%s tells of the kill once, and strikes no earlier than half a second in', (name) => {
    const { cuts, fx } = stage('low');
    start[name](cuts);
    const told: [string, number][] = [];
    let real = 0;
    cuts.onCue = (cue) => told.push([cue, real]);
    expect([cuts.killing, cuts.awaits]).toEqual([true, 'killed']);
    const struck = name === 'boulder' ? fx.crash : fx.spray;
    while (cuts.playing) {
      real += FRAME;
      cuts.update(cuts.advance(FRAME));
      expect(struck.mock.calls.length).toBe(told.length);
      if (told.length > 0) expect(cuts.awaits).toBeNull();
    }
    expect(told).toEqual([['killed', expect.any(Number)]]);
    expect(told[0][1]).toBeGreaterThan(0.5);
    expect(told[0][1]).toBeLessThan(2.2);
    expect(cuts.killing).toBe(false);
  });

  it('refuses an instant kill at point-blank range, and one of another shell', () => {
    const { cuts } = stage('low');
    const { shots: [shot], state } = shootFor(rig('ballista', 'tiger2', 'lance'), 'procEffect', 0);
    const near = { ...state.player, x: shot.pos.x - 3, z: shot.pos.z };
    expect(cuts.kill(shot, state.computer, near, floor)).toBe(false);
    expect(cuts.kill({ ...shot, shell: 'shell' }, state.computer, state.player, floor)).toBe(false);
    expect([cuts.playing, cuts.scale]).toEqual([false, 1]);
  });

  it('holds everything from the killing impact on, and nothing without a kill', () => {
    const pos = { x: 1, y: 1, z: 1 };
    const impact = { type: 'impact', pos, shell: 'rooster', on: 'vehicle', radius: 0, by: 'player' } as const;
    const effect = { type: 'procEffect', shell: 'rooster', pos } as const;
    const before: SimEvent[] = [{ ...impact }, { type: 'wheelHit', side: 'computer', wheel: 0 }];
    const after: SimEvent[] = [{ ...impact }, { type: 'shield', side: 'computer' }, effect, { type: 'over', winner: 'player' }];
    expect(heldUntil('killed', [...before, ...after])).toEqual(after);
    expect(heldUntil('killed', before)).toEqual([]);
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
  let renderer: SceneRenderer;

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
    if (renderer.inScene()) {
      renderer.frame(sim.state, FRAME);
      return [];
    }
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
    ['beam', 'howitzer', 'ballista', 'beam', []], ['blocked', 'howitzer', 'abrams', 'rooster', [0.5, 0]],
    ['blocked', 'howitzer', 'abrams', 'shell', [0]], ['dodged', 'howitzer', 'mortar', 'shell', [0]],
    ['dodged', 'abrams', 'howitzer', 'molotov', [0]],
  ] as const)('%s adds a scene, the turn waits for it, and it is gone after 3 s: %s at %s, %s', (type, shooter, target, shell, rolls) => {
    const { match, before } = play(shooter, target, shell, type, ...rolls);
    const added = [...inScene()].filter((o) => !before.has(o));
    expect(added.length).toBeGreaterThan(5);
    const { state } = match.sim;
    let frames = 0;
    while (renderer.inScene()) {
      tick(match);
      expect(++frames * FRAME).toBeLessThan(3.05);
    }
    expect([state.turn, state.phase]).toEqual(['player', 'flight']);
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

  it('films one rooster of a volley, and leaves the others out of the picture', () => {
    const { state } = rig('abrams', 'howitzer').sim;
    renderer.loadMatch(state);
    const rooster = (id: number) => ({
      id, owner: 'computer' as const, shell: 'rooster' as const, pos: { x: state.player.x + 1, y: 5, z: state.player.z },
      vel: { x: -18, y: -5, z: 0 }, proc: false, fuse: 0, rolling: false, fragment: false,
    });
    const flight = (...ids: number[]) => ({
      ...state, turn: 'computer' as const, phase: 'flight' as const, projectiles: ids.map((id) => shots[id]),
    });
    const shots = [0, 1, 2].map(rooster);
    const shown = (id: number) => [...inScene()].some((o) => {
      if (o.position.y !== shots[id].pos.y || o.position.x !== shots[id].pos.x) return false;
      for (let up: THREE.Object3D | null = o; up; up = up.parent) if (!up.visible) return false;
      return true;
    });
    const stop = (left: MatchState) => {
      renderer.handle([{ type: 'blocked', side: 'player' }], left);
      return renderer.inScene();
    };
    renderer.setView('barrel');
    renderer.frame(flight(0, 1), FRAME);
    expect(shown(1)).toBe(true);
    expect(stop(flight(1))).toBe(true);
    renderer.frame(flight(1), FRAME);
    expect(shown(1)).toBe(false);
    while (renderer.inScene()) renderer.frame(flight(1), FRAME);
    renderer.frame(flight(1), FRAME);
    expect(shown(1)).toBe(true);
    expect(stop(flight())).toBe(false);

    renderer.handle([{ type: 'fired', side: 'computer', shell: 'rooster', proc: false }], flight(2));
    renderer.frame(flight(2), FRAME);
    expect(stop(flight())).toBe(true);
  });
});
