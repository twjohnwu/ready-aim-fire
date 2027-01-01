// The list of parts that the scene goes through: one that is added to it needs nothing else in the renderer.
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import * as THREE from 'three';
import { MAP_D, MAP_W } from '../src/contract';
import { createRenderer } from '../src/render';
import { Fires } from '../src/render/fires';
import { Hazards } from '../src/render/hazards';
import { GroundMarkers } from '../src/render/markers';
import type { Frame, Part } from '../src/render/part';
import { Res } from '../src/render/res';
import { createDuel } from '../src/sim';
import type { Track } from '../src/sim/train';

let drawn: THREE.Object3D[] = [];
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: THREE.Scene): void {
      drawn = [...scene.children];
    }
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function newMatch() {
  vi.stubGlobal('location', { search: '?q=low' });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  return createDuel({
    seed: 1, map: 'farm', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' },
  }).state;
}

const canvas = () => ({ clientWidth: 800, clientHeight: 400 }) as HTMLCanvasElement;

/** Notes each call of `method` of a built-in part, which still runs. */
function watch<M extends string>(part: Record<M, (...args: never[]) => void>, method: M, note: () => void): void {
  const real = part[method];
  part[method] = function (this: unknown, ...args: never[]) {
    note();
    real.apply(this, args);
  };
  onTestFinished(() => void (part[method] = real));
}

it('loads, updates and clears a part that is added to the list, and has it in the scene', () => {
  const state = newMatch();
  const calls: string[] = [];
  const frames: Frame[] = [];
  const part: Part = {
    root: new THREE.Group(),
    load: ({ map }) => void calls.push(`load ${map}`),
    update(frame) {
      calls.push('update');
      frames.push(frame);
    },
    clear: () => void calls.push('clear'),
  };
  const renderer = createRenderer(canvas(), [part]);
  renderer.loadMatch(state);
  renderer.frame(state, 1 / 60);
  expect(calls).toEqual(['clear', 'load farm', 'update']);
  expect(drawn).toContain(part.root);
  expect(frames[0]).toMatchObject({ dt: 1 / 60, secret: false, settled: { map: 'farm' } });
  renderer.loadMatch(state); // the next match
  expect(calls).toEqual(['clear', 'load farm', 'update', 'clear', 'load farm']);
  renderer.dispose();
});

it('takes its own parts through the same list: the marks, the fires and the hazards, before those that are added', () => {
  const state = newMatch();
  const calls: string[] = [];
  for (const [name, type] of [['marks', GroundMarkers], ['fires', Fires]] as const) {
    watch(type.prototype, 'clear', () => calls.push(`clear ${name}`));
    watch(type.prototype, 'update', () => calls.push(`update ${name}`));
  }
  for (const method of ['load', 'update', 'clear'] as const) watch(Hazards.prototype, method, () => calls.push(`${method} hazards`));
  const renderer = createRenderer(canvas(), [{
    load: () => void calls.push('load added'),
    update: () => void calls.push('update added'),
    clear: () => void calls.push('clear added'),
  }]);
  const cleared = ['clear marks', 'clear fires', 'clear hazards', 'clear added'];
  const loaded = ['load hazards', 'clear hazards', 'load added']; // the hazards clear themselves as they load
  renderer.loadMatch(state);
  expect(calls.splice(0)).toEqual([...cleared, ...loaded]);
  renderer.frame(state, 1 / 60);
  expect(calls.splice(0)).toEqual(['update marks', 'update fires', 'update hazards', 'update added']);
  renderer.loadMatch(state);
  expect(calls).toEqual([...cleared, ...loaded]);
  renderer.dispose();
});

it('has no fire left on a vehicle after the first load, when one was started before it', () => {
  const state = newMatch();
  let fires: Fires | undefined;
  const real = Fires.prototype.startOn;
  vi.spyOn(Fires.prototype, 'startOn').mockImplementation(function (this: Fires, ...args) {
    fires = this;
    real.apply(this, args);
  });
  const renderer = createRenderer(canvas());
  renderer.handle([{ type: 'damage', side: 'player', amount: 10, cause: 'direct', part: 'body', crit: false, halved: false, hpAfter: 90, by: 'computer' }], state);
  expect(fires?.live).toBe(1);
  renderer.loadMatch(state);
  expect(fires?.live).toBe(0);
  renderer.dispose();
});

it('has no rail left and holds nothing of the match once the hazards are cleared, and lays them for the next', () => {
  const state = newMatch();
  const hazards = new Hazards(new Res(), { haze: vi.fn(), glow: { sprite: vi.fn() } }, 'low');
  const [rails, sleepers] = hazards.root.children as THREE.InstancedMesh[];
  const track = { id: 'a', along: 'x', lanes: [5, 6] } as unknown as Track;
  const held = new Map([[0, 4]]);
  hazards.load(state, [track], held);
  expect([rails.count, sleepers.count]).toEqual([MAP_W * 2, MAP_W * 2]);
  hazards.clear();
  expect([rails.count, sleepers.count]).toEqual([0, 0]);
  expect(hazards).toMatchObject({ tracks: [], terrain: null, held: new Map() });
  expect(held.size).toBe(1); // it is the caller's
  hazards.load(state, [{ ...track, along: 'z' }]);
  expect([rails.count, sleepers.count]).toEqual([MAP_D * 2, MAP_D * 2]); // the other way
});
