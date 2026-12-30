// What is shown, heard and told of the fire hydrants: whole ones, jets as large as in the rules, the hiss, the notices and the guidebook.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAP_W, type SimEvent } from '../src/contract';
import { createSound } from '../src/game/sound';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, type Lang } from '../src/i18n';
import { createRenderer } from '../src/render';
import { hydrantModel, HydrantView, RISE_SECONDS } from '../src/render/hydrants';
import { bounds } from '../src/render/kit/model';
import { Res } from '../src/render/res';
import { createDuel, type Duel } from '../src/sim';
import { JET_HIGH, JET_TURNS } from '../src/sim/hydrants';
import { IDLE, ofType, stepWhile, throwOnto } from './helpers';

const pictured = vi.hoisted(() => ({ scene: null as unknown }));

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: unknown): void {
      pictured.scene = scene;
    }
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  setLang('en-US');
  vi.unstubAllGlobals();
});

const POST = 26 * MAP_W + 23;
const match = (): Duel => createDuel({
  seed: 1, map: 'downtown', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' },
});
const burst = (duel: Duel): SimEvent[] => throwOnto(duel, 'player', [{ x: 23.5, y: 3.4, z: 26.5 }]);

/** A match on New York and the picture beside it. */
function watch(still = false) {
  const duel = match();
  const res = new Res();
  const fx = { haze: vi.fn(), spray: vi.fn() };
  const view = new HydrantView(res, fx, 'high', () => still);
  view.load(duel.state);
  const seen = (name?: string) => view.root.children.filter((node) => node.visible && (name === undefined || node.name === name));
  const tell = (events: readonly SimEvent[]) => {
    for (const e of events) if (e.type === 'hydrantBurst' || e.type === 'jetEnded' || e.type === 'shotLost') view.handle(e, duel.state.terrain);
  };
  return { duel, view, res, fx, seen, tell };
}

describe('the picture of the hydrants', () => {
  it('has each whole one in the middle of its cell, on the ground, low and narrow', () => {
    const { duel, seen } = watch();
    const { whole } = duel.state.hydrants!;
    expect(seen().map(({ position: { x, y, z } }) => [x, y, z])).toEqual(whole.map((cell) => [(cell % MAP_W) + 0.5, 3, Math.floor(cell / MAP_W) + 0.5]));
    const { min, max } = bounds(hydrantModel(true));
    expect([min.y, max.y < 1, max.x - min.x < 1, max.z - min.z < 1]).toEqual([0, true, true, true]);
    expect(bounds(hydrantModel(false)).max.y).toBeLessThan(max.y);
  });

  it('has a jet rise as one bursts, all of its cell and as high as in the rules, and only the stump when that has ended', () => {
    const { duel, view, fx, seen, tell } = watch();
    tell(burst(duel));
    expect(fx.spray).toHaveBeenCalledTimes(1);
    const { terrain } = duel.state;
    const box = () => {
      view.root.updateMatrixWorld(true);
      const [jet] = seen('jet');
      const { min, max } = new THREE.Box3().setFromObject(jet.children[0]);
      return [min.x, max.x, min.y, max.y, min.z, max.z].map((v) => Math.round(v * 1000) / 1000);
    };
    view.update(terrain, 0, 0);
    expect(box()[3]).toBeLessThan(4);
    view.update(terrain, RISE_SECONDS, 0.5);
    expect(box()).toEqual([23, 24, 3, 3 + JET_HIGH, 26, 27]);
    // The drops stay within it.
    const drops = seen('jet')[0].children[2] as THREE.InstancedMesh;
    const m = new THREE.Matrix4();
    for (let time = 0; time < 1; time += 0.07) {
      view.update(terrain, 0.07, time);
      for (let i = 0; i < drops.count; i++) {
        drops.getMatrixAt(i, m);
        const [half, x, y, z] = [m.elements[0] / 2, m.elements[12], m.elements[13], m.elements[14]];
        expect([Math.abs(x) + half <= 0.5, Math.abs(z) + half <= 0.5, y - half >= -1e-6, y + half <= JET_HIGH + 1e-6]).toEqual([true, true, true, true]);
      }
    }
    expect(fx.haze).toHaveBeenCalled();
    expect(seen().length).toBe(5 + 2); // five whole ones, a stump and its jet
    tell([{ type: 'jetEnded', cells: [POST] }]);
    expect([seen('jet').length, seen().length]).toEqual([0, 6]);
  });

  it('has a splash where a shot is lost', () => {
    const { fx, tell } = watch();
    const pos = { x: 23, y: 5, z: 26.5 };
    tell([{ type: 'shotLost', pos, shell: 'shell', fragment: false }]);
    expect(fx.spray.mock.calls[0][0]).toEqual(pos);
  });

  it('stands still when motion is reduced, takes a match over with its jets, and is not there on other maps', () => {
    const { duel, view, res, fx, seen } = watch(true);
    burst(duel);
    const { owned } = res as unknown as { owned: unknown[] };
    const kept = owned.length;
    for (let i = 0; i < 3; i++) view.load(duel.state);
    expect(owned).toHaveLength(kept);
    const drops = seen('jet')[0].children[2] as THREE.InstancedMesh;
    const before = [...drops.instanceMatrix.array];
    view.update(duel.state.terrain, 1, 7);
    expect([...drops.instanceMatrix.array]).toEqual(before);
    expect([seen('jet')[0].scale.y, fx.haze.mock.calls.length]).toEqual([1, 0]);
    view.load(createDuel({ seed: 1, map: 'tokyo', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' } }).state);
    expect(view.root.children).toEqual([]);
  });

  it('is in the scene of the renderer, from the first burst to the end of the jet', () => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
    const duel = match();
    const { state } = duel;
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    const show = (events: SimEvent[]) => {
      renderer.handle(events, state);
      for (let i = 0; i < 5; i++) renderer.frame(state, 1 / 60);
      return (pictured.scene as THREE.Scene).getObjectByName('hydrants')!.children.filter(({ name, visible }) => name === 'jet' && visible).length;
    };
    expect(show([])).toBe(0);
    throwOnto(duel, 'player', []);
    stepWhile(() => state.turnNumber < 3 || state.phase !== 'move', () => {
      if (state.phase === 'move') {
        duel.endMove(state.turn);
        duel.setAim(state.turn, Math.PI, 0.3);
        duel.fire(state.turn);
      }
      duel.step(1 / 60, { player: IDLE, computer: IDLE });
    }, 'no such turn', 5000);
    renderer.loadMatch(state);
    const events = burst(duel);
    expect(ofType(events, 'hydrantBurst').length).toBe(1);
    expect(show(events)).toBe(1);
  });
});

describe('what is told of them', () => {
  it.each<Lang>(['en-US', 'zh-TW'])('a burst, and a shot that the water takes but no fireball, in %s', (lang) => {
    setLang(lang);
    const told: string[] = [];
    const pos = { x: 1, y: 4, z: 1 };
    createAnnouncer((text) => void told.push(text)).announce([
      { type: 'hydrantBurst', cell: POST, until: 4 }, { type: 'shotLost', pos, shell: 'molotov', fragment: true },
      { type: 'shotLost', pos, shell: 'shell', fragment: false }, { type: 'jetEnded', cells: [POST] },
    ]);
    expect(told).toEqual([t('toast.hydrantBurst', { turns: JET_TURNS - 1 }), t('toast.shotLost')]);
    expect(t('guide.case.burning.hydrant', { turns: JET_TURNS - 1, high: JET_HIGH })).toMatch(/2.*6|6.*2/s);
  });

  it('hisses as one bursts and as the water takes a shot, and not as a jet ends', () => {
    let voices = 0;
    const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} });
    const node = () => ({ gain: param(), frequency: param(), Q: param(), buffer: null, type: '', connect() {}, start: () => void voices++, stop() {} });
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
    vi.stubGlobal('AudioContext', class {
      state = 'running'; sampleRate = 8; currentTime = 0; destination = {};
      resume = () => Promise.resolve();
      createOscillator = node; createGain = node; createBufferSource = node; createBiquadFilter = node; createDynamicsCompressor = node;
      createBuffer = (_: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
    });
    const sound = createSound();
    window.dispatchEvent(new Event('pointerup'));
    const heard = (e: SimEvent) => {
      voices = 0;
      sound.play([e]);
      return voices > 0;
    };
    expect([
      heard({ type: 'hydrantBurst', cell: POST, until: 4 }), heard({ type: 'shotLost', pos: { x: 1, y: 4, z: 1 }, shell: 'shell', fragment: false }),
      heard({ type: 'jetEnded', cells: [POST] }),
    ]).toEqual([true, true, false]);
  });
});
