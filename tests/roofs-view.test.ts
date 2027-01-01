// What is shown and told of the roof of a map, and the test range that has one.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, type SimEvent, type Terrain, type VehicleState } from '../src/contract';
import { createSound } from '../src/game/sound';
import { installTestRange, TEST_RANGE } from '../src/game/testrange';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, type Lang } from '../src/i18n';
import { createRenderer } from '../src/render';
import { type FallFx, Falling } from '../src/render/collapse';
import { Effects } from '../src/render/effects';
import { Overhead } from '../src/render/overhead';
import { Res } from '../src/render/res';
import { COLORS, DEBRIS_OF, GHOST_OPACITY } from '../src/render/terrain';
import { Waiting } from '../src/render/waiting';
import { createDuel, VEHICLES, type Duel } from '../src/sim';
import { MAPS } from '../src/sim/maps';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, pathExists, startsConnected } from '../src/sim/terrain';
import type { HitBanner } from '../src/ui/banner';
import { ofType, throwOnto } from './helpers';
import { cellOf, RANGE, range, ROOF, ROOF_CELLS, roof, UNDER } from './range';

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

afterEach(() => {
  setLang('en-US');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TOP = { ...UNDER, y: ROOF.top + 0.6 };
const OUT = { x: 50, y: 3, z: 8 };

function match(style = {}): Duel {
  range([], undefined, [], [], Block.Wood, roof(style));
  return createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
}
const slabsIn = (root: THREE.Object3D) => root.getObjectsByProperty('name', 'slab');
const meshOf = (slab: THREE.Object3D) => slab.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
const boxesOf = (slab: THREE.Object3D) => meshOf(slab).geometry.getAttribute('position').count / 24;

describe('the picture of a roof', () => {
  it('is one model where the rules have it, of the colour of its kind, and none on a map without', () => {
    const { state } = match();
    const view = new Overhead(new Res());
    view.load(state);
    const [slab, ...others] = slabsIn(view.root);
    expect(others).toEqual([]);
    const { min, max } = new THREE.Box3().setFromObject(slab);
    expect([min.x, min.y, min.z]).toEqual([ROOF.x0, ROOF.bottom, ROOF.z0]);
    expect([max.x, max.z]).toEqual([ROOF.x1 + 1, ROOF.z1 + 1]);
    expect(max.y - ROOF.top).toBeLessThan(0.1);
    const color = meshOf(slab).geometry.getAttribute('color') as THREE.BufferAttribute;
    const whole = new THREE.Color(COLORS[Block.Metal]);
    for (let i = 0; i < color.count; i += 24) expect(color.getX(i) / color.getZ(i)).toBeCloseTo(whole.r / whole.b, 1);
    view.load({ terrain: { ...state.terrain, roof: undefined } });
    expect(slabsIn(view.root)).toEqual([]);
  });

  it('leaves nothing of the one before with the renderer, whether it is struck, falls or is loaded again', () => {
    const { state } = match();
    const res = new Res();
    const owned = () => (res as unknown as { owned: unknown[] }).owned.length;
    res.voxel(); // shared by all models
    const none = owned();
    const view = new Overhead(res);
    view.load(state);
    const one = owned();
    for (const left of [2, 1]) view.handle({ type: 'slabHit', cells: ROOF_CELLS, left });
    view.load(state);
    expect(owned()).toBe(one);
    view.handle({ type: 'slabFell', cells: ROOF_CELLS, bottom: 7, top: 8, kind: Block.Metal });
    expect([owned(), slabsIn(view.root)]).toEqual([none, []]);
  });

  it('has more cracks the fewer points it has left, also when a match is taken over', () => {
    const duel = match();
    const view = new Overhead(new Res());
    view.load(duel.state);
    const boxes = [boxesOf(slabsIn(view.root)[0])];
    for (const side of ['player', 'computer'] as const) {
      for (const e of ofType(throwOnto(duel, side, [TOP]), 'slabHit')) view.handle(e);
      boxes.push(boxesOf(slabsIn(view.root)[0]));
      const other = new Overhead(new Res());
      other.load(duel.state);
      expect(boxesOf(slabsIn(other.root)[0])).toBe(boxes.at(-1));
    }
    expect([boxes[1] - boxes[0], boxes[2] - boxes[0]]).toEqual([ROOF_CELLS.length, 2 * ROOF_CELLS.length]); // two strips a cell
  });

  /** How opaque it is after a second of this. */
  function seen(vehicles: { x: number; y: number; z: number }[], eye: { x: number; y: number; z: number } | null = null, at = OUT): number {
    const view = new Overhead(new Res());
    view.load(match().state);
    vi.restoreAllMocks();
    for (let i = 0; i < 60; i++) view.update(vehicles, eye, at, 1 / 60);
    const { opacity, depthWrite } = meshOf(slabsIn(view.root)[0]).material;
    expect(depthWrite).toBe(opacity === 1);
    return opacity;
  }

  it('fades while either vehicle is under it, and not for one beside it or on it', () => {
    const under = { ...UNDER, y: 3 };
    expect([seen([under, OUT]), seen([OUT, under]), seen([under, under])]).toEqual([GHOST_OPACITY, GHOST_OPACITY, GHOST_OPACITY]);
    expect([seen([OUT, OUT]), seen([{ ...UNDER, y: 3, z: ROOF.z0 - 0.1 }, OUT]), seen([{ ...UNDER, y: 8 }, OUT])]).toEqual([1, 1, 1]);
  });

  it('and while the camera is close to it or looks through it', () => {
    expect(seen([OUT, OUT], { x: 23, y: 12, z: 20 }, { x: 23, y: 3, z: 30 })).toBe(GHOST_OPACITY);
    expect(seen([OUT, OUT], { x: 23, y: 6, z: 22 }, { x: 23, y: 3, z: 10 })).toBe(GHOST_OPACITY);
    expect(seen([OUT, OUT], { x: 40, y: 6, z: 10 }, { x: 45, y: 3, z: 12 })).toBe(1);
    expect(seen([OUT, OUT], { x: 23, y: 25, z: 20 }, { x: 23, y: 20, z: 30 })).toBe(1); // over it
  });

  it('little by little, and comes back as the vehicle leaves', () => {
    const view = new Overhead(new Res());
    view.load(match().state);
    const { material } = meshOf(slabsIn(view.root)[0]);
    view.update([{ ...UNDER, y: 3 }], null, OUT, 0.05);
    expect(material.opacity).toBeGreaterThan(GHOST_OPACITY);
    expect(material.opacity).toBeLessThan(1);
    view.update([OUT], null, OUT, 1);
    expect([material.opacity, material.depthWrite]).toEqual([1, true]);
  });
});

describe('a roof that falls, in the picture', () => {
  it('comes down in pieces from where it hung to what lies there now, and holds the match', () => {
    const clouds: number[] = [];
    const res = new Res();
    const falling = new Falling(res, { haze: (_x: number, y: number) => void clouds.push(y), jolt: () => {} } as unknown as FallFx, 'high');
    const duel = match({ points: 1 });
    const { state } = duel;
    const shown: Terrain = structuredClone({ ...state.terrain, roof: undefined });
    falling.load(shown);
    const events = throwOnto(duel, 'player', [TOP]);
    const [fell] = ofType(events, 'slabFell');
    falling.drop(state.terrain, fell);
    falling.update(1e-6);
    const mesh = falling.root.children[0] as THREE.InstancedMesh;
    const heights = () => Array.from({ length: mesh.count }, (_, i) => mesh.instanceMatrix.array[i * 16 + 13]);
    expect([falling.live, falling.collapsing]).toEqual([ROOF_CELLS.length, true]);
    expect(heights().every((y) => y > 7.3 && y < 7.7)).toBe(true);
    const lows: number[] = [];
    for (let i = 0; falling.live > 0; i++) {
      if (i > 300) throw new Error('it never lies');
      lows.push(Math.min(...heights()));
      if (lows.at(-1)! < 3) throw new Error('through the ground');
      falling.update(1 / 60);
    }
    expect(lows.at(-1)).toBeLessThan(4);
    expect([falling.collapsing, clouds.length > 0]).toEqual([false, true]);
  });

  it('is told to the renderer by its events, wreck and all', () => {
    const duel = match({ points: 2 });
    const { state } = duel;
    const scenes: THREE.Object3D[] = [];
    const { add } = THREE.Scene.prototype;
    vi.spyOn(THREE.Scene.prototype, 'add').mockImplementation(function (this: THREE.Scene, ...objects) {
      scenes.push(...objects);
      return add.apply(this, objects);
    });
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    const overhead = scenes.find(({ name }) => name === 'overhead')!;
    const show = (events: SimEvent[]) => (renderer.handle(events, state), renderer.frame(state, 1 / 60));
    show([]);
    const whole = boxesOf(slabsIn(overhead)[0]);
    show(throwOnto(duel, 'player', [TOP]));
    expect(boxesOf(slabsIn(overhead)[0])).toBeGreaterThan(whole);
    Object.assign(state.player, { x: UNDER.x, z: UNDER.z });
    show([]);
    expect(renderer.collapsing()).toBe(false);
    const last = throwOnto(duel, 'computer', [TOP]);
    expect(ofType(last, 'damage').map(({ cause }) => cause)).toEqual(['crushed']);
    show(last);
    expect([slabsIn(overhead).length, renderer.collapsing()]).toEqual([0, true]);
    renderer.dispose();
  });

  it('is what a blast on it throws about, while the picture has it', () => {
    const view = new Overhead(new Res());
    view.load(match().state);
    expect([view.kindAt({ ...UNDER, y: 8 }), view.kindAt({ ...UNDER, y: 7 }), view.kindAt({ ...UNDER, y: 3.2 }), view.kindAt({ x: 22, y: 8, z: 20 }), view.kindAt({ x: -4, y: 8, z: 2 })])
      .toEqual([Block.Metal, Block.Metal, null, null, null]);
    expect(DEBRIS_OF[Block.Metal]).toContain(COLORS[Block.Metal]);
    view.handle({ type: 'slabFell', cells: ROOF_CELLS, bottom: 7, top: 8, kind: Block.Metal });
    expect([view.kindAt({ ...UNDER, y: 8 }), view.topOf(ROOF_CELLS)]).toEqual([null, undefined]);
  });

  it('and what one against its side does, from where the shell was still beside it, and a beam', () => {
    for (const shell of ['shell', 'beam'] as const) {
      const explode = vi.spyOn(Effects.prototype, 'explode');
      const duel = match({ points: 9 });
      const { state } = duel;
      const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
      renderer.loadMatch(state);
      const pos = { x: ROOF.x0 - 1e-6, y: 7.5, z: 26.5 };
      renderer.handle([shell === 'shell'
        ? { type: 'impact', pos, shell, on: 'ground', radius: 2, slab: Block.Metal, by: 'player' }
        : { type: 'beam', side: 'player', from: { x: 10, y: 7.5, z: 26.5 }, to: pos, result: 'terrain', slab: Block.Metal }], state);
      expect(explode.mock.calls.at(-1)![2], shell).toEqual(DEBRIS_OF[Block.Metal]);
      renderer.dispose();
      vi.restoreAllMocks();
    }
  });

  it('a Kamikaze Tank under it is never seen with nothing left', () => {
    const { state } = match();
    const waiting = new Waiting();
    Object.assign(state.computer, { id: 'runner', hp: 500 } satisfies Partial<VehicleState>);
    waiting.saw(state);
    waiting.take({ type: 'damage', side: 'computer', amount: 500, cause: 'crushed', part: null, crit: false, halved: false, hpAfter: 0, by: 'player' }, null, false);
    waiting.next();
    expect(waiting.pictured(state, state.terrain).computer.hp).toBe(500);
  });
});

describe('what is told of it', () => {
  it.each<[Lang, string, string]>([
    ['en-US', 'Crushed', 'The roof comes down'], ['zh-TW', '遭到壓毀', '屋頂塌下來了'],
  ])('in %s', (lang, banner, falls) => {
    setLang(lang);
    vi.stubGlobal('performance', { now: () => 0 });
    const [banners, toasts]: [HitBanner[], string[]] = [[], []];
    createAnnouncer((text) => void toasts.push(text), undefined, (one) => void banners.push(one)).announce([
      { type: 'slabHit', cells: [1], left: 1 }, { type: 'slabFell', cells: [1], bottom: 7, top: 8, kind: Block.Metal },
      { type: 'damage', side: 'player', amount: 1000, cause: 'crushed', part: null, crit: false, halved: false, hpAfter: 0, by: 'player' },
      { type: 'damage', side: 'computer', amount: 100, cause: 'blast', part: null, crit: false, halved: false, hpAfter: 10, by: 'player' },
    ]);
    expect([banners.map(({ label }) => t(label)), toasts]).toEqual([[banner], [falls]]);
    expect(t('guide.case.roof.body', { points: 3 })).toContain('3');
  });

  it('is heard, as it is struck and as it falls', () => {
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
      heard({ type: 'slabHit', cells: [1], left: 1 }), heard({ type: 'slabFell', cells: ROOF_CELLS, bottom: 7, top: 8, kind: Block.Metal }),
      heard({ type: 'phase', phase: 'move', turn: 'player' } as SimEvent),
    ]).toEqual([true, true, false]);
  });
});

describe('the test range', () => {
  it('has a tunnel with a roof that three shells bring down, through which the tallest vehicle drives', () => {
    const { make } = MAPS[TEST_RANGE];
    try {
      installTestRange('marked');
      let open = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const world = generateMap(TEST_RANGE, mulberry32(seed));
        const { slabs } = world.terrain.roof!;
        expect([slabs.filter(({ model, deck, rides }) => !model && !deck && !rides).length, slabs[0].points, slabs[0].cells.length, startsConnected(world)]).toEqual([1, 3, 50, true]);
        const middle = slabs[0].cells.filter((cell) => Math.floor(cell / 64) === 6);
        const { radius } = VEHICLES.trebuchet;
        expect(pathExists(world.terrain, middle[0], middle.at(-1)!, radius)).toBe(true);
        if (pathExists(world.terrain, middle[4], cellOf(10, 20), radius)) open++;
      }
      expect(open).toBeGreaterThan(15); // of 20: what cover stands before it is left to chance
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });
});
