// What is shown and told of what comes down in stages, and the ship of the test range.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, type SimEvent, type Terrain } from '../src/contract';
import { createSound } from '../src/game/sound';
import { installTestRange, TEST_RANGE } from '../src/game/testrange';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, type Lang } from '../src/i18n';
import { createRenderer } from '../src/render';
import { hitVictim } from '../src/render/camera';
import { KIT } from '../src/render/kit';
import { Overhead } from '../src/render/overhead';
import { Res } from '../src/render/res';
import { GHOST_OPACITY } from '../src/render/terrain';
import { createDuel, type Duel } from '../src/sim';
import { MAPS } from '../src/sim/maps';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, startsConnected } from '../src/sim/terrain';
import type { HitBanner } from '../src/ui/banner';
import { ofType, throwOnto } from './helpers';
import { cellOf, HEAP_TOP, HEAPS, RANGE, range, ROOF_CELLS, SHIP, ship, sign, UNDER, WRECK_TOP } from './range';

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

const TOP = { ...UNDER, y: SHIP.top + 0.6 };
const LOW = { ...UNDER, y: WRECK_TOP + 0.6 };
const OUT = { x: 50, y: 3, z: 8 };

function match(more = ship(), playerShell: 'shell' | 'bomb1910' = 'shell'): Duel {
  range([], undefined, [], [], Block.Wood, more);
  const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell, pvp: { computerShell: 'shell' } });
  Object.assign(duel.state.player, { x: 50.5, z: 8.5 });
  return duel;
}
const hungIn = (root: THREE.Object3D) => root.getObjectsByProperty('name', 'hung');
const slabsIn = (root: THREE.Object3D) => root.getObjectsByProperty('name', 'slab');
const boxOf = (object: THREE.Object3D) => (object.updateMatrixWorld(true), new THREE.Box3().setFromObject(object));
const bodyOf = (object: THREE.Object3D) => object.children[0];
const facesOf = (object: THREE.Object3D) => (bodyOf(object).children[0] as THREE.Mesh).geometry.getAttribute('position').count / 24;

/** Tells it the events of a throw as the renderer does, the terrain of `state` being as they have left it. */
function tell(view: Overhead, events: SimEvent[], terrain: Terrain) {
  const left = { bare: [] as number[], broken: [] as number[], pieces: 0 };
  for (const e of events) {
    if (e.type === 'slabFell' && view.handle(e)) left.pieces++;
    if (e.type !== 'dropStage') continue;
    const { bare, broken } = view.stage(e, terrain);
    left.bare.push(...bare);
    left.broken.push(...broken);
  }
  return left;
}

describe('the picture of the ship', () => {
  it('is the model that the map names, as long and as high as its cells, and no plates', () => {
    const { state } = match();
    const view = new Overhead(new Res());
    expect(view.load(state)).toEqual([]);
    expect([hungIn(view.root).length, slabsIn(view.root)]).toEqual([1, []]);
    const { min, max } = boxOf(hungIn(view.root)[0]);
    expect([min.x, min.y, max.x]).toEqual([SHIP.x0, SHIP.bottom, SHIP.x1 + 1].map((v) => expect.closeTo(v, 4)));
    expect([SHIP.z0 - min.z < 0.3, max.z - SHIP.z1 - 1 < 0.3, max.y]).toEqual([true, true, expect.closeTo(SHIP.top + 6, 4)]); // the slings go up out of it
    expect(facesOf(hungIn(view.root)[0])).toBe(KIT.hangingShip.build().parts.length);
    expect([view.topOf(ROOF_CELLS), view.kindAt({ ...UNDER, y: 11 }), view.kindAt({ ...UNDER, y: 4 })]).toEqual([SHIP.top, Block.Metal, null]);
  });

  it('is turned along a slab that is longer the other way, and of plates when there is no such model', () => {
    for (const [model, count] of [['hangingShip', 1], ['noSuchModel', 0]] as const) {
      range([], undefined, [], [], Block.Wood, (b) => {
        const slab = b.slab(20, 23, 22, 33, { kind: Block.Metal, bottom: 8, top: 11, model });
        b.drop([{ harm: 5, falls: [slab] }]);
      });
      const view = new Overhead(new Res());
      view.load(createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } }).state);
      expect([hungIn(view.root).length, slabsIn(view.root).length], model).toEqual([count, 1 - count]);
      if (!count) continue;
      const { min, max } = boxOf(hungIn(view.root)[0]);
      expect([min.z, max.z]).toEqual([expect.closeTo(22, 4), expect.closeTo(34, 4)]);
      vi.restoreAllMocks();
    }
  });

  it('is drawn once, and all else that hangs is of plates: another slab of its table, which has no model, and one with a model but no stages', () => {
    const duel = match((b) => {
      const [one, two] = [[18, 21], [23, 26]].map(([x0, x1], i) => b.slab(x0, x1, 24, 26, { kind: Block.Metal, bottom: 8, top: 11, ...(i === 0 && { model: 'hangingShip' as const }) }));
      b.slab(18, 21, 30, 32, { kind: Block.Metal, bottom: 8, model: 'hangingShip' });
      b.drop([{ harm: 5, falls: [one, two] }]);
    });
    const view = new Overhead(new Res());
    view.load(duel.state);
    expect([hungIn(view.root).length, slabsIn(view.root).length]).toEqual([1, 2]);
    const left = tell(view, throwOnto(duel, 'player', [{ x: 20, y: 11.6, z: 25 }]), duel.state.terrain);
    for (let i = 0; i < 90; i++) view.update([OUT], null, OUT, 1 / 60);
    expect([left.pieces, hungIn(view.root).length, slabsIn(view.root).length]).toEqual([1, 0, 1]);
  });

  it('loses its cargo and a sling and tilts, lies there as the ship, and then breaks up', () => {
    const duel = match();
    const { state } = duel;
    const view = new Overhead(new Res());
    view.load(state);
    const [whole] = [facesOf(hungIn(view.root)[0])];
    const first = tell(view, throwOnto(duel, 'player', [TOP]), state.terrain);
    expect([first, view.moving, hungIn(view.root)[0].children.length]).toEqual([{ bare: [], broken: [], pieces: 0 }, true, 2]); // the cargo falls by itself
    const lows: number[] = [];
    for (let i = 0; i < 60; i++) {
      view.update([OUT], null, OUT, 1 / 60);
      lows.push(boxOf(hungIn(view.root)[0]).min.y);
    }
    expect([view.moving, hungIn(view.root)[0].children.length, facesOf(hungIn(view.root)[0]) < whole]).toEqual([false, 1, true]);
    expect([bodyOf(hungIn(view.root)[0]).rotation.z < 0, Math.min(...lows) < 7]).toEqual([true, true]);

    const second = tell(view, throwOnto(duel, 'computer', [TOP]), state.terrain);
    expect([second.pieces, new Set(second.bare), second.broken, view.moving]).toEqual([0, new Set(ROOF_CELLS), [], true]);
    let [y, isLower] = [SHIP.bottom, true];
    for (let i = 0; i < 90; i++) {
      view.update([OUT], null, OUT, 1 / 60);
      const now = bodyOf(hungIn(view.root)[0]).position.y;
      isLower &&= now <= y;
      y = now;
    }
    const lies = boxOf(hungIn(view.root)[0]);
    expect([isLower, view.moving, lies.min.y, lies.max.y, bodyOf(hungIn(view.root)[0]).rotation.z]).toEqual([true, false, 3, expect.closeTo(WRECK_TOP, 4), 0]);
    expect(view.kindAt({ ...UNDER, y: WRECK_TOP })).toBe(Block.Metal);

    const third = tell(view, throwOnto(duel, 'player', [LOW]), state.terrain);
    expect([new Set(third.broken), third.bare, hungIn(view.root)]).toEqual([new Set(ROOF_CELLS), [], []]);
    expect(state.terrain.height[HEAPS[0][0]]).toBe(HEAP_TOP); // which the columns of the terrain are
  });

  it('is told which of two alike a stage is of, also one that lets nothing fall or stand', () => {
    const duel = match((b) => {
      for (const [x0, x1] of [[18, 21], [25, 28]]) {
        const slab = b.slab(x0, x1, 24, 27, { kind: Block.Metal, bottom: 7, top: 11, model: 'hangingShip' });
        b.drop([{ harm: 0 }, { falls: [slab] }]);
      }
    });
    const view = new Overhead(new Res());
    view.load(duel.state);
    const events = throwOnto(duel, 'player', [{ x: 27, y: 11.6, z: 26 }]);
    expect(ofType(events, 'dropStage').map(({ drop, cells }) => [drop, cells])).toEqual([[2, []]]);
    tell(view, events, duel.state.terrain);
    view.settle();
    const tilts = hungIn(view.root).map((hung) => [Math.round(boxOf(hung).min.x) > 22, bodyOf(hung).rotation.z !== 0]);
    expect(tilts.sort()).toEqual([[false, false], [true, true]]);
  });

  it('is at every stage as it is when a match is taken over then', () => {
    const duel = match();
    const { state } = duel;
    const view = new Overhead(new Res());
    view.load(state);
    for (const [i, bare] of [[0, 0], [1, 0], [2, ROOF_CELLS.length], [3, 0]]) {
      if (i > 0) tell(view, throwOnto(duel, i % 2 ? 'player' : 'computer', [i < 3 ? TOP : LOW]), state.terrain);
      view.settle();
      const other = new Overhead(new Res());
      expect(other.load(state).length, `${i}`).toBe(bare);
      const [one, two] = [view, other].map(({ root }) => hungIn(root).map((hung) => [facesOf(hung), boxOf(hung), bodyOf(hung).rotation.z]));
      expect(two, `${i}`).toEqual(one);
    }
  });

  it('is left to the columns of the terrain, which are flat, where a hull has kept it from standing there', () => {
    const duel = match();
    const { state } = duel;
    const view = new Overhead(new Res());
    view.load(state);
    tell(view, throwOnto(duel, 'player', [TOP]), state.terrain);
    view.settle();
    const events = throwOnto(duel, 'computer', [TOP]);
    const terrain = { ...state.terrain, height: state.terrain.height.slice() };
    for (const cell of ROOF_CELLS) terrain.height[cell] = 3;
    expect(tell(view, events, terrain).bare).toEqual([]);
    expect(view.moving).toBe(true);
    for (let i = 0; i < 90; i++) view.update([OUT], null, OUT, 1 / 60);
    expect([view.moving, hungIn(view.root)]).toEqual([false, []]);
    const other = new Overhead(new Res());
    expect([other.load({ terrain }), hungIn(other.root)]).toEqual([[], []]);
  });

  it('comes to the same by a 1910 that brings all of it down in one step, and leaves nothing with the renderer', () => {
    const duel = match(ship(), 'bomb1910');
    const res = new Res();
    const owned = () => (res as unknown as { owned: unknown[] }).owned.length;
    res.voxel();
    const none = owned();
    const view = new Overhead(res);
    view.load(duel.state);
    const events = throwOnto(duel, 'player', [{ ...UNDER, y: SHIP.top + 3 }]);
    expect(ofType(events, 'dropStage').length).toBe(3);
    tell(view, events, duel.state.terrain);
    view.settle();
    expect([hungIn(view.root), owned()]).toEqual([[], none]);
  });

  it('needs no time where motion is reduced', () => {
    const duel = match();
    const view = new Overhead(new Res(), true, undefined, () => true);
    view.load(duel.state);
    tell(view, throwOnto(duel, 'player', [TOP]), duel.state.terrain);
    expect([view.moving, hungIn(view.root)[0].children.length]).toEqual([false, 1]);
  });

  it('fades over a vehicle, and a sign without a model goes in pieces as a roof does', () => {
    const { state } = match();
    const view = new Overhead(new Res());
    view.load(state);
    const opacity = () => ((bodyOf(hungIn(view.root)[0]).children[0] as THREE.Mesh).material as THREE.MeshLambertMaterial).opacity;
    for (let i = 0; i < 60; i++) view.update([{ ...UNDER, y: 3 }], null, OUT, 1 / 60);
    expect(opacity()).toBe(GHOST_OPACITY);
    for (let i = 0; i < 60; i++) view.update([OUT], null, OUT, 1 / 60);
    expect(opacity()).toBe(1);
    vi.restoreAllMocks();
    const duel = match(sign());
    const other = new Overhead(new Res());
    other.load(duel.state);
    const left = tell(other, throwOnto(duel, 'player', [{ x: 22.5, y: 10.6, z: 26.5 }]), duel.state.terrain);
    expect([left.pieces, slabsIn(other.root), other.moving]).toEqual([1, [], false]);
  });

  it('is told to the renderer by its events, which has the match wait for it', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const duel = match();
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
    const waits: number[] = [];
    for (const [i, spot] of [TOP, TOP, LOW].entries()) {
      renderer.handle(throwOnto(duel, i % 2 ? 'computer' : 'player', [spot]), state);
      let frames = 0;
      for (renderer.frame(state, 1 / 60); renderer.collapsing(); frames++) {
        if (frames > 600) throw new Error('it never lies');
        renderer.frame(state, 1 / 60);
      }
      waits.push(frames);
      expect(hungIn(overhead).length, `${i}`).toBe(i < 2 ? 1 : 0);
    }
    expect(waits.every((frames) => frames > 10 && frames < 200)).toBe(true);
    renderer.endScene();
    renderer.dispose();
  });

  it('that lets something fall on the opponent has the camera look there', () => {
    const { state } = match();
    const fell: SimEvent = { type: 'damage', side: 'computer', amount: 1000, cause: 'fell', part: null, crit: false, halved: false, hpAfter: 10, by: 'player' };
    expect(hitVictim([fell], { ...state, turn: 'player' })).toBe('computer');
  });
});

describe('what is told of its stages', () => {
  const stage = (n: number, model?: string): SimEvent => ({ type: 'dropStage', drop: 0, cells: [1], parts: [], stage: n, stages: 3, harm: 0, kind: Block.Metal, ...(model && { model }) });

  it.each<[Lang, string, string[], string]>([
    ['en-US', 'Hit from above', ['A hanger breaks: the cargo comes down', 'The ship comes down', 'The ship breaks up into heaps of rubble'], 'It comes down'],
    ['zh-TW', '遭落物砸中', ['吊索斷了一條，貨物掉下來了', '整艘船掉下來了', '船身碎裂成瓦礫堆'], '上面的東西掉下來了'],
  ])('in %s', (lang, banner, stages, other) => {
    setLang(lang);
    let now = 0;
    vi.stubGlobal('performance', { now: () => (now += 60_000) });
    const [banners, toasts]: [HitBanner[], string[]] = [[], []];
    const announcer = createAnnouncer((text) => void toasts.push(text), undefined, (one) => void banners.push(one));
    announcer.announce([stage(1, 'hangingShip'), { type: 'damage', side: 'player', amount: 1000, cause: 'fell', part: null, crit: false, halved: false, hpAfter: 5, by: 'computer' }]);
    announcer.announce([{ type: 'slabFell', cells: [1], bottom: 7, top: 11, kind: Block.Metal, stage: 2 }, stage(2, 'hangingShip')]);
    announcer.announce([stage(3, 'hangingShip')]);
    announcer.announce([stage(1)]);
    expect([banners.map(({ label }) => t(label)), toasts]).toEqual([[banner], [...stages, other]]);
    const guide = [t('guide.case.roof'), t('guide.case.roof.body', { points: 3 })];
    expect(guide[0]).toBe(lang === 'en-US' ? 'Things that hang' : '懸掛物');
    for (const said of lang === 'en-US' ? [/in stages/, /rubble that blocks the way/, /all together or not at all: when a vehicle that survives the stage is where any of it would stand/] : [/分階段/, /瓦礫堆擋住去路/, /要嘛全部落地成形，要嘛全都不會：只要有撐過這個階段的車輛/]) expect(guide[1]).toMatch(said);
  });

  it('is heard at each of them', () => {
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
    for (const n of [1, 2, 3]) {
      voices = 0;
      sound.play([stage(n, 'hangingShip')]);
      expect(voices, `${n}`).toBeGreaterThan(0);
    }
  });
});

describe('the ship of the test range', () => {
  it('hangs there with its cargo at every seed, away from the tunnel, over open ground that the starts lead to', () => {
    const { make } = MAPS[TEST_RANGE];
    try {
      installTestRange('marked');
      for (let seed = 1; seed <= 20; seed++) {
        const world = generateMap(TEST_RANGE, mulberry32(seed));
        const { slabs, falls, drops } = world.terrain.roof!;
        const ships = slabs.filter(({ model }) => model !== undefined);
        expect([ships.length, ships[0].model! in KIT, drops!.length, falls.filter(({ harm, staged }) => staged && harm !== Infinity).map(({ harm }) => harm)]).toEqual([1, true, 1, [1000, 0]]);
        const [xs, zs] = [ships[0].cells.map((cell) => cell % MAP_W), ships[0].cells.map((cell) => Math.floor(cell / MAP_W))];
        expect([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]).toEqual([14, 27, 33, 37]);
        const tunnel = slabs.find(({ model }) => !model)!.cells;
        expect(Math.min(...tunnel.map((cell) => Math.min(...zs) - Math.floor(cell / MAP_W)))).toBeGreaterThan(15);
        expect([ships[0].cells.every((cell) => world.terrain.height[cell] === 3), startsConnected(world)]).toEqual([true, true]);
      }
      const duel = createDuel({ seed: 3, map: TEST_RANGE, playerVehicle: 'howitzer', computerVehicle: 'trebuchet', playerShell: 'bomb1910', pvp: { computerShell: 'shell' } });
      const events = throwOnto(duel, 'player', [{ x: 21, y: 11.2, z: 35.5 }]);
      expect(ofType(events, 'dropStage').map(({ stage: n }) => n)).toEqual([1, 2, 3]);
      const { height, kind } = duel.state.terrain;
      const row = Array.from({ length: 14 }, (_, i) => cellOf(14 + i, 35));
      expect(row.map((cell) => height[cell])).toEqual([5, 5, 5, 5, 3, 3, 3, 3, 3, 5, 5, 5, 5, 5]); // two heaps, and a gap between them
      expect(row.every((cell) => kind[cell] === Block.Rubble)).toBe(true);
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });
});
