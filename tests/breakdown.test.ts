import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, Side } from '../src/contract';
import { createRenderer, type SceneRenderer } from '../src/render';
import { ARC_CAP, Breakdown, type BreakdownFx, BURST_SECONDS, CLEARED_AFTER } from '../src/render/breakdown';
import { Effects } from '../src/render/effects';
import { Glow } from '../src/render/glow';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { Shock, SHOCK_CAP, SHOCK_SECONDS, type ShockFx } from '../src/render/shock';
import { rig } from './helpers';

const FRAME = 1 / 60;
const SIDES: Side[] = ['player', 'computer'];
const drawn = vi.hoisted(() => ({ scene: null as unknown, camera: null as unknown }));

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: unknown, camera: unknown): void {
      Object.assign(drawn, { scene, camera });
    }
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['high', 'low'] as Quality[])('a breakdown, %s quality', (quality) => {
  beforeEach(() => void vi.stubGlobal('location', { search: `?q=${quality}` }));

  function stage() {
    const fx = { haze: vi.fn(), glow: { ember: vi.fn(), sprite: vi.fn() } };
    const broken = new Breakdown(new Res(), fx as unknown as BreakdownFx, quality);
    const { state } = rig('tiger2', 'tiger2').sim;
    const run = (seconds: number, each: () => void = () => {}, ended = false) => {
      for (let t = 0; t < seconds - 1e-9; t += FRAME) {
        broken.update(state.player, state.computer, ended, FRAME, 1);
        each();
      }
    };
    return { fx, broken, state, run };
  }

  it.each(SIDES)('shows arcs and no smoke on the %s while it is paralysed', (side) => {
    const { fx, broken, state, run } = stage();
    state[side].paralysis = 'paralysed';
    run(3, () => expect(broken.live).toBeGreaterThan(0));
    expect([fx.haze.mock.calls.length, broken.shows(side)]).toEqual([0, false]);
    state[side].paralysis = 'immune';
    run(1, () => expect(broken.live).toBe(0));
  });

  it('draws a shock out to its radius and no farther, for a moment', () => {
    const fx = { glow: { ember: vi.fn(), sprite: vi.fn() } };
    const shock = new Shock(new Res(), fx as unknown as ShockFx, quality);
    for (let i = 0; i < 9; i++) shock.strike({ x: 10, y: 3, z: 10 }, 5, () => 3); // a split shot, and more
    let farthest = 0;
    const halo = shock.root.children[0] as THREE.InstancedMesh;
    const m = new THREE.Matrix4();
    for (let t = 0; t < SHOCK_SECONDS - FRAME; t += FRAME) {
      shock.update(FRAME, 1);
      expect(shock.live).toBeGreaterThan(0);
      expect(shock.live).toBeLessThanOrEqual(SHOCK_CAP[quality]);
      for (let i = 0; i < shock.live; i++) {
        halo.getMatrixAt(i, m);
        farthest = Math.max(farthest, Math.hypot(m.elements[12] - 10, m.elements[14] - 10));
      }
    }
    expect(farthest).toBeGreaterThan(4.5);
    expect(farthest).toBeLessThan(5.5);
    shock.update(2 * FRAME, 1);
    expect(shock.live).toBe(0);
  });

  /** Where the shocks now in the picture are, by their flashes. */
  function shocks() {
    const fx = { glow: { ember: vi.fn(), sprite: vi.fn() } };
    const shock = new Shock(new Res(), fx as unknown as ShockFx, quality);
    const strike = (...at: number[]) => at.forEach((x) => shock.strike({ x, y: 3, z: 10 }, 3, () => 3));
    const drawnAt = (dt = FRAME) => {
      fx.glow.sprite.mockClear();
      shock.update(dt, 1);
      return fx.glow.sprite.mock.calls.map(([x]) => x as number).sort((a, b) => a - b);
    };
    return { shock, strike, drawnAt };
  }

  it('keeps a ring for every shock of a throw, as many as the quality has room for', () => {
    const { shock, strike, drawnAt } = shocks();
    strike(1, 2, 3, 4, 5, 6);
    expect(drawnAt()).toEqual(quality === 'high' ? [1, 2, 3, 4, 5, 6] : [1, 2, 3]); // none just begun gives way
    if (quality === 'high') expect(shock.live).toBe(SHOCK_CAP.high);
  });

  it('gives up the ring that is furthest on for a new one', () => {
    const { strike, drawnAt } = shocks();
    strike(1);
    drawnAt(0.1);
    strike(2, 3, 4, 5, 6);
    drawnAt(0.2); // the first is out to its radius by now, the others are not
    strike(7);
    expect(drawnAt(0.1)).toEqual(quality === 'high' ? [2, 3, 4, 5, 6, 7] : [2, 3, 7]);
  });

  it.each(SIDES)('shows arcs and smoke on the %s in every frame until it is over', (side) => {
    const { fx, broken, state, run } = stage();
    const v = state[side];
    run(1);
    expect([broken.live, fx.haze.mock.calls.length, fx.glow.sprite.mock.calls.length]).toEqual([0, 0, 0]);

    v.brokenDown = true;
    run(12, () => {
      expect(broken.live).toBeGreaterThan(0);
      expect(broken.live).toBeLessThanOrEqual(ARC_CAP[quality] / 2);
    });
    const puffs = fx.haze.mock.calls;
    expect(puffs.length).toBeGreaterThan(80);
    // Black, and off the rear of the hull.
    for (const [x, , z, , color] of puffs) {
      expect(color).toBeLessThan(0x202020);
      expect((x - v.x) * Math.sin(v.heading) + (z - v.z) * Math.cos(v.heading)).toBeLessThan(-1);
    }

    v.brokenDown = false;
    fx.haze.mockClear();
    run(CLEARED_AFTER, () => expect(broken.live).toBe(0));
    const count = fx.haze.mock.calls.length;
    expect(count).toBeGreaterThan(0);
    const last = fx.haze.mock.calls.at(-1)!;
    expect(last[6]).toBeLessThan(0.5); // thin by then
    fx.haze.mockClear();
    run(2);
    expect([fx.haze.mock.calls.length, broken.shows(side)]).toEqual([0, false]);
  });

  it('begins with a burst: sparks, a black cloud, and a lurch that settles', () => {
    const { fx, broken, state, run } = stage();
    state.player.brokenDown = true;
    broken.strike(state.player);
    expect(fx.glow.ember.mock.calls.length).toBeGreaterThan(5);
    expect(fx.haze.mock.calls.length).toBeGreaterThan(2);
    let far = 0;
    const off = new THREE.Vector3();
    run(BURST_SECONDS, () => {
      broken.lurch('player', off.set(0, 0, 0));
      far = Math.max(far, off.length());
    });
    expect(far).toBeGreaterThan(0.08);
    run(FRAME);
    broken.lurch('player', off.set(0, 0, 0));
    broken.lurch('computer', off);
    expect(off.length()).toBe(0);
  });

  it('stays under its cap with both sides in the burst', () => {
    const { broken, state, run } = stage();
    for (const side of SIDES) {
      state[side].brokenDown = true;
      broken.strike(state[side]);
    }
    let most = 0;
    run(BURST_SECONDS, () => (most = Math.max(most, broken.live)));
    expect(most).toBeGreaterThan(ARC_CAP[quality] / 3);
    expect(most).toBeLessThanOrEqual(ARC_CAP[quality]);
    expect(ARC_CAP.high).toBe(144);
    expect(ARC_CAP.low).toBe(40);
  });

  it('keeps the arcs close around the hull', () => {
    const { broken, state, run } = stage();
    const v = state.computer;
    v.brokenDown = true;
    const [core] = broken.root.children as THREE.InstancedMesh[];
    const m = new THREE.Matrix4();
    const at = new THREE.Vector3();
    run(3, () => {
      for (let i = 0; i < broken.live; i++) {
        core.getMatrixAt(i, m);
        at.setFromMatrixPosition(m);
        expect(Math.hypot(at.x - v.x, at.z - v.z)).toBeLessThan(2.9);
        expect(at.y - v.y).toBeGreaterThan(0.1);
        expect(at.y - v.y).toBeLessThan(3.1);
      }
    });
  });

  describe('in the renderer', () => {
    let renderer: SceneRenderer;
    let state: MatchState;
    let broken: () => Breakdown;
    const live = () => broken().live;
    const frames = (n: number, each: () => void = () => {}) => {
      for (let i = 0; i < n; i++) {
        renderer.frame(state, FRAME);
        each();
      }
    };

    beforeEach(() => {
      const update = vi.spyOn(Breakdown.prototype, 'update');
      broken = () => update.mock.instances[0] as unknown as Breakdown;
      renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
      state = rig('tiger2', 'tiger2').sim.state;
      renderer.loadMatch(state);
      frames(2);
    });
    afterEach(() => renderer.dispose());

    it.each(SIDES)('is drawn for the %s without holding the match or moving the camera', (side) => {
      const strike = vi.spyOn(Breakdown.prototype, 'strike');
      const eye = () => (drawn.camera as THREE.Camera).position.clone();
      const before = eye();
      state[side].brokenDown = true;
      renderer.handle([{ type: 'breakdown', side }], state);
      expect(strike).toHaveBeenCalledTimes(1);
      frames(120, () => {
        expect(live()).toBeGreaterThan(0);
        expect([renderer.inScene(), renderer.windingUp(), renderer.sceneAwaits()]).toEqual([false, false, null]);
        expect(eye().distanceTo(before)).toBeLessThan(1e-6);
      });
      state[side].brokenDown = false;
      frames(1);
      expect(live()).toBe(0);
    });

    it('goes at the end of the match, and with a new one', () => {
      state.computer.brokenDown = true;
      frames(5);
      expect(live()).toBeGreaterThan(0);
      state.phase = 'over';
      renderer.handle([{ type: 'over', winner: 'player' }], state);
      expect(live()).toBe(0);
      frames(5, () => expect(live()).toBe(0));

      state = rig('tiger2', 'tiger2').sim.state;
      state.player.brokenDown = true;
      renderer.loadMatch(state);
      frames(1);
      expect(live()).toBeGreaterThan(0);
      state = rig('tiger2', 'tiger2').sim.state;
      renderer.loadMatch(state);
      expect(live()).toBe(0);
      frames(5, () => expect(live()).toBe(0));
    });

    it('leaves the pools of smoke and light room beside damage and fire', () => {
      const haze = vi.spyOn(Effects.prototype, 'haze');
      const sprite = vi.spyOn(Glow.prototype, 'sprite');
      for (const side of SIDES) Object.assign(state[side], { brokenDown: true, hp: 1000, burnStacks: 3 });
      frames(60);
      // A second of smoke from both, in a pool of 384 puffs, and the soft lights of one frame, of 48.
      expect(haze.mock.calls.length).toBeLessThan(90);
      sprite.mockClear();
      frames(1);
      expect(sprite.mock.calls.length).toBeLessThanOrEqual(20);
    });
  });
});
