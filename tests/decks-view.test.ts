// What is shown and told of the decks of a map, and the test range that has one.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, type SimEvent, type VehicleId, type VehicleState } from '../src/contract';
import { createSound } from '../src/game/sound';
import { installTestRange, TEST_RANGE } from '../src/game/testrange';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, type Lang } from '../src/i18n';
import { Perspective } from '../src/net/perspective';
import { createRenderer } from '../src/render';
import { Effects } from '../src/render/effects';
import { heldIn } from '../src/render/foot';
import { Hazards } from '../src/render/hazards';
import { Overhead } from '../src/render/overhead';
import { standingTop } from '../src/render/projectiles';
import { Res } from '../src/render/res';
import { GHOST_OPACITY } from '../src/render/terrain';
import { Waiting } from '../src/render/waiting';
import { createDuel, VEHICLES, type Duel } from '../src/sim';
import { FALL_DAMAGE } from '../src/sim/deck';
import { footingOf, WIDTHS } from '../src/sim/footing';
import { MAPS } from '../src/sim/maps';
import type { Builder } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, startsConnected } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import type { HitBanner } from '../src/ui/banner';
import { ofType, throwOnto } from './helpers';
import { CAR, cellOf, cellsOfDeck, DECK, DECKS, decks, ON_DECK, RANGE, range, traffic, TRUCK } from './range';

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

const HELD = cellOf(21, 25);
const LOW = cellOf(23, 27);
const TOP = { ...ON_DECK[0], y: DECK.top + 0.6 };
const OUT = { x: 50, y: 3, z: 8 };
function match(style = {}): Duel {
  range([], undefined, [HELD, LOW], [], Block.Wood, decks(style, (b: Builder, one, two) => (traffic(b, one, two), b.hold(one, [HELD]))));
  return createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
}
const up = (duel: Duel, side: 'player' | 'computer') => {
  Object.assign(duel.state[side], ON_DECK[0], { deck: 1, y: DECK.top });
  refreshVehicle(duel.state[side], duel.state.terrain);
};
const named = (root: THREE.Object3D, name: string) => root.getObjectsByProperty('name', name);
const materialOf = (slab: THREE.Object3D) => (slab.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>).material;
/** The boxes of a model, four corners to each of six faces. */
function boxesOf(slab: THREE.Object3D): THREE.Box3[] {
  const at = (slab.children[0] as THREE.Mesh).geometry.getAttribute('position');
  return Array.from({ length: at.count / 24 }, (_, i) => {
    const box = new THREE.Box3();
    for (let n = i * 24; n < i * 24 + 24; n++) box.expandByPoint(new THREE.Vector3(at.getX(n), at.getY(n), at.getZ(n)));
    return box;
  });
}
const railsOf = (slab: THREE.Object3D) => boxesOf(slab).filter(({ min, max }) => min.y === DECK.top && max.y - min.y > 0.5);

describe('the picture of a deck', () => {
  it('is a road where the rules have it, with a car and a truck in the room of what stands on it', () => {
    const { state } = match();
    const view = new Overhead(new Res());
    view.load(state);
    expect([named(view.root, 'deck').length, named(view.root, 'rider').length, named(view.root, 'slab').length]).toEqual([2, 2, 0]);
    named(view.root, 'deck').forEach((deck, i) => {
      const plates = boxesOf(deck).filter(({ min, max }) => min.y === DECK.bottom && max.y === DECK.top);
      expect(plates.map(({ min }) => cellOf(min.x, min.z)).sort((a, b) => a - b)).toEqual([...cellsOfDeck(i as 0 | 1)].sort((a, b) => a - b));
    });
    named(view.root, 'rider').forEach((rider, i) => {
      const { min, max } = new THREE.Box3().setFromObject(rider);
      const { cells, top } = [CAR, TRUCK][i];
      expect([min.x, max.x, min.y].map(Math.round)).toEqual([cells[0] % 64, (cells[1] % 64) + 1, DECK.top]);
      expect([min.z > Math.floor(cells[0] / 64) - 0.2, max.z < Math.floor(cells[0] / 64) + 1.2, max.y]).toEqual([true, true, expect.closeTo(top, 0)]);
    });
  });

  it('has a rail along every edge but those over which the rules let a vehicle, and a new one where the next piece is gone', () => {
    const { state } = match();
    const view = new Overhead(new Res());
    view.load(state);
    const ends = () => named(view.root, 'deck').map((deck) => {
      const rails = railsOf(deck);
      const along = (x: number) => rails.filter(({ min, max }) => max.x - min.x < 0.5 && Math.abs(min.x - x) < 1.01).length;
      return [rails.length, along(DECKS[0][0]), along(DECKS[0][1]), along(DECKS[1][1])];
    });
    expect(ends()).toEqual([[10, 0, 0, 0], [10, 0, 0, 0]]); // along both sides, and over none of the ends
    view.handle({ type: 'slabFell', cells: cellsOfDeck(0), bottom: DECK.bottom, top: DECK.top, kind: Block.Road, deckOf: 1 });
    expect(ends()).toEqual([[15, 0, 5, 0]]);
    vi.restoreAllMocks();
  });

  it('stands on the ground by its pillars', () => {
    const view = new Overhead(new Res());
    view.load(match().state);
    const pillars = boxesOf(named(view.root, 'deck')[0]).filter(({ max }) => max.y === DECK.bottom);
    expect(pillars.map(({ min }) => min.y)).toEqual([3, 3, 3, 3]);
  });

  it('is told from what stands on it, as either is struck or falls', () => {
    const { state } = match();
    const res = new Res();
    const view = new Overhead(res);
    view.load(state);
    const count = () => [...named(view.root, 'deck'), ...named(view.root, 'rider')].map((one) => boxesOf(one).length);
    const whole = count();
    view.handle({ type: 'slabHit', cells: TRUCK.cells, left: 1 });
    expect(count().map((n, i) => n - whole[i])).toEqual([0, 0, 0, 4]);
    view.handle({ type: 'slabHit', cells: cellsOfDeck(1), left: 1 });
    expect(count().map((n, i) => n - whole[i])).toEqual([0, 50, 0, 4]);
    expect([view.topOf(cellsOfDeck(1)), view.topOf(TRUCK.cells)]).toEqual([DECK.top, TRUCK.top]);
    view.handle({ type: 'slabFell', cells: CAR.cells, bottom: DECK.top, top: CAR.top, kind: Block.Metal, rides: true });
    expect([named(view.root, 'deck').length, named(view.root, 'rider').length]).toEqual([2, 1]);
  });

  /** How opaque the first deck is after a second of this. */
  function seen(vehicles: { x: number; y: number; z: number }[], eye: { x: number; y: number; z: number } | null = null, at = OUT): number {
    const view = new Overhead(new Res());
    view.load(match().state);
    vi.restoreAllMocks();
    for (let i = 0; i < 60; i++) view.update(vehicles, eye, at, 1 / 60);
    return materialOf(named(view.root, 'deck')[0]).opacity;
  }

  it('fades for who is under it, and not for who is on it, nor for the camera behind that', () => {
    const [on, under] = [{ ...ON_DECK[0], y: DECK.top }, { ...ON_DECK[0], y: 3 }];
    expect([seen([under, OUT]), seen([on, OUT]), seen([OUT, OUT])]).toEqual([GHOST_OPACITY, 1, 1]);
    const behind = { x: on.x - 7, y: DECK.top + 3.4, z: on.z };
    expect([seen([on, OUT], behind, { ...on, x: on.x + 1 }), seen([OUT, OUT], { x: 22.5, y: 14, z: 20 }, { x: 22.5, y: 3, z: 29 })]).toEqual([1, GHOST_OPACITY]);
  });

  it('holds its tanks up, and the others lie on the ground under it', () => {
    const { state } = match();
    expect([...heldIn(state.terrain)]).toEqual([[HELD, DECK.top]]);
    const hazards = new Hazards(new Res(), { haze: () => {}, glow: { sprite: () => {} } } as never, 'high');
    hazards.load(state, [], heldIn(state.terrain));
    const cans = hazards.root.children.filter((one): one is THREE.InstancedMesh => one instanceof THREE.InstancedMesh && one.count === 2)[0];
    expect([0, 1].map((i) => Math.floor(cans.instanceMatrix.array[i * 16 + 13]))).toEqual([DECK.top, 3]);
  });

  it('has the ring of a salvo that is to come on top of it, and on the ground once it is gone', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const duel = match();
    const { state } = duel;
    const roots: THREE.Object3D[] = [];
    const { add } = THREE.Scene.prototype;
    vi.spyOn(THREE.Scene.prototype, 'add').mockImplementation(function (this: THREE.Scene, ...objects) {
      roots.push(...objects);
      return add.apply(this, objects);
    });
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    state.salvos = [{ id: 'guns', cells: [cellOf(22, 26), CAR.cells[0], cellOf(10, 10)], lands: 9 } as never];
    renderer.loadMatch(state);
    renderer.frame(state, 1 / 60);
    const rings = () => {
      const found: number[] = [];
      for (const root of roots) root.traverse((node) => { if (node instanceof THREE.Mesh && node.geometry instanceof THREE.RingGeometry && node.parent!.visible && node.parent!.position.y > 0) found.push(Math.round(node.parent!.position.y * 100) / 100); });
      return found.slice(0, 3);
    };
    expect(rings()).toEqual([DECK.top + 0.12, CAR.top + 0.12, 3.12]);
    renderer.handle([{ type: 'slabFell', cells: cellsOfDeck(0), bottom: DECK.bottom, top: DECK.top, kind: Block.Road, deckOf: 1 }], state);
    renderer.frame(state, 1 / 60);
    expect(rings()).toEqual([3.12, CAR.top + 0.12, 3.12]);
    renderer.dispose();
  });

  it('is left behind on the other device as well by who has driven off it, and a hit is told of the same one of two', () => {
    const duel = match();
    const { state } = duel;
    up(duel, 'player');
    up(duel, 'computer');
    for (const local of ['player', 'computer'] as const) {
      const view = new Perspective(state, local);
      expect([view.state.player.deck, view.state.computer.deck]).toEqual([1, 1]);
      const kept = state.player.deck;
      delete state.player.deck;
      view.refresh();
      expect(['deck' in view.state.player, 'deck' in view.state.computer]).toEqual(local === 'player' ? [false, true] : [true, false]);
      state.player.deck = kept;
      const hit: SimEvent = { type: 'impact', pos: TOP, shell: 'shell', on: 'vehicle', radius: 3, struck: 'computer', by: 'player' };
      expect(view.event(hit)).toMatchObject({ struck: local === 'player' ? 'computer' : 'player' });
    }
  });

  it('is what a shadow, a flag and a scene over it stand on, and the ground is for what is under it', () => {
    const { terrain } = match().state;
    expect([8, 12, 7, 6.9, 3].map((y) => standingTop(terrain, { ...ON_DECK[0], y }))).toEqual([DECK.top, DECK.top, DECK.top, 3, 3]);
    expect(standingTop(terrain, { ...OUT, y: 9 })).toBe(3);
  });
});

describe('a deck that falls, in the picture', () => {
  it('goes in pieces with what stood on it, and who was on it is seen to come down', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const duel = match({ points: 1 });
    const { state } = duel;
    const scenes: THREE.Object3D[] = [];
    const { add } = THREE.Scene.prototype;
    vi.spyOn(THREE.Scene.prototype, 'add').mockImplementation(function (this: THREE.Scene, ...objects) {
      scenes.push(...objects);
      return add.apply(this, objects);
    });
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    up(duel, 'computer');
    renderer.loadMatch(state);
    const overhead = scenes.find(({ name }) => name === 'overhead')!;
    const show = (events: SimEvent[], dt = 1 / 60) => (renderer.handle(events, state), renderer.frame(state, dt));
    show([]);
    const events = throwOnto(duel, 'player', [{ ...TOP, x: 24.5, z: 24.4 }]);
    expect(ofType(events, 'droppedOff').length).toBe(1);
    const heights: number[] = [];
    show(events);
    const lifted = () => Math.max(...scenes.filter((one) => one instanceof THREE.Group && one.position.y > 0.5).map((one) => one.position.y), 0);
    expect(renderer.collapsing()).toBe(true);
    for (let i = 0; i < 50; i++) {
      heights.push(lifted());
      show([]);
    }
    expect(heights[0]).toBeGreaterThan(4);
    expect(heights.every((y, i) => i === 0 || y <= heights[i - 1])).toBe(true);
    expect([heights.at(-1), named(overhead, 'deck').length]).toEqual([0, 2 - ofType(events, 'slabFell').filter(({ deckOf }) => deckOf !== undefined).length]);
    renderer.dispose();
  });

  it('throws up the pieces of what the shell struck, when that has gone on as its bike by the time it is shown', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    range([]);
    const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'runner', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    const { computer } = duel.state;
    computer.hp = 100;
    const burst = vi.spyOn(Effects.prototype, 'explode').mockImplementation(() => {});
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(duel.state);
    const events = throwOnto(duel, 'player', [{ x: computer.x, y: computer.y + 0.8, z: computer.z, vel: { x: 0, y: -5, z: 0 } }]);
    const [hit] = ofType(events, 'impact');
    expect([hit.struck, hit.vehicle, duel.state.computer.id]).toEqual(['computer', 'runner', 'runnerBike']);
    renderer.handle(events, duel.state);
    const colours = (id: VehicleId) => VEHICLES[id].parts.filter(({ role }) => role === 'body' || role === 'turret').map(({ color }) => color);
    expect(colours('runner')).not.toEqual(colours('runnerBike'));
    expect(burst.mock.calls[0][2]).toEqual(colours('runner'));
    renderer.dispose();
  });

  it('is waited for: until it is shown who was on it is seen there, also while the ground under it changes', () => {
    const duel = match();
    const { state } = duel;
    up(duel, 'computer');
    const waiting = new Waiting();
    waiting.saw(state);
    const [cells] = [[cellOf(22, 26)]];
    waiting.take({ type: 'terrainChanged', cells, height: [2], kind: [Block.Scorched], crater: [1] } as never, 'downed', false);
    waiting.show({ type: 'terrainChanged', cells } as never, { ...state.terrain, height: new Uint8Array(state.terrain.height.length).fill(2) });
    const from = { ...ON_DECK[0], y: DECK.top };
    const to = { ...ON_DECK[0], y: 3 };
    const event: SimEvent = { type: 'droppedOff', side: 'computer', from, to };
    waiting.take(event, 'downed', false);
    const { computer } = state;
    delete computer.deck;
    computer.y = 3;
    const pictured = () => {
      const { y, deck } = waiting.pictured(state, state.terrain).computer as VehicleState;
      return [y, deck];
    };
    expect(pictured()).toEqual([DECK.top, 1]);
    waiting.show(event, state.terrain);
    expect(pictured()).toEqual([3, undefined]);
  });
});

describe('what is told of it', () => {
  it.each<[Lang, string, string]>([
    ['en-US', 'Fell with the road', 'The raised road comes down'], ['zh-TW', '隨高架墜落', '高架路段塌下來了'],
  ])('in %s', (lang, banner, falls) => {
    setLang(lang);
    vi.stubGlobal('performance', { now: () => 0 });
    const [banners, toasts]: [HitBanner[], string[]] = [[], []];
    const damage = { type: 'damage', side: 'player', amount: 2000, cause: 'fell', part: null, crit: false, halved: false, hpAfter: 10, by: 'computer' } as const;
    const { announce } = createAnnouncer((text) => void toasts.push(text), undefined, (one) => void banners.push(one));
    announce([
      { type: 'slabFell', cells: [1], bottom: 7, top: 8, kind: Block.Road, deckOf: 1 }, { type: 'slabFell', cells: [2], bottom: 8, top: 10, kind: Block.Metal, rides: true },
      { type: 'droppedOff', side: 'player', from: OUT, to: OUT }, damage,
    ]);
    announce([damage]);
    expect([banners.map(({ label }) => t(label)), toasts]).toEqual([[banner, t('banner.fell')], [falls]]);
    const body = t('guide.case.deck.body', { points: 3, damage: FALL_DAMAGE });
    expect([body.includes('3'), body.includes('2000')]).toEqual([true, true]);
  });

  it('is heard as it falls', () => {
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
    voices = 0;
    sound.play([{ type: 'slabFell', cells: cellsOfDeck(0), bottom: DECK.bottom, top: DECK.top, kind: Block.Road, deckOf: 1 }]);
    expect(voices).toBeGreaterThan(0);
  });
});

describe('the test range', () => {
  it('has a raised road with a car and a truck, onto which every vehicle gets from both ends, over a road that every one passes', () => {
    const { make } = MAPS[TEST_RANGE];
    try {
      installTestRange('marked');
      for (let seed = 1; seed <= 20; seed++) {
        const world = generateMap(TEST_RANGE, mulberry32(seed));
        const { slabs, decks: levels } = world.terrain.roof!;
        const deck = slabs.find((slab) => slab.deck)!;
        expect([deck.points, slabs.filter(({ rides }) => rides).map(({ top }) => top), startsConnected(world)]).toEqual([3, [10, 12], true]);
        const [xs, zs] = [deck.cells.map((cell) => cell % 64), deck.cells.map((cell) => Math.floor(cell / 64))];
        expect([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]).toEqual([3, 8, 27, 32]);
        expect(deck.cells.filter((cell) => levels!.holds[cell]).length).toBe(2);
        const footing = footingOf(world.terrain);
        for (let width = 0; width < WIDTHS.length; width++) {
          const reached = footing.from(cellOf(5, 24), width); // from the ramp in the north
          expect([reached[cellOf(5, 34)], reached[cellOf(5, 29) + 64 * 40]], `${seed} ${width}`).toEqual([1, 1]);
          const below = footing.from(cellOf(10, 29), width);
          expect([below[cellOf(5, 29)], below[cellOf(3, 29)]], `${seed} ${width}`).toEqual([1, 1]);
        }
      }
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
    expect(Math.max(...Object.values(VEHICLES).map(({ radius }) => radius))).toBeLessThan(2.5);
  });
});
