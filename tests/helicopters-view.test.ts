// What is shown, heard and told of the helicopters: the model with its rotor, how one comes, moves and falls, the wreck on flat ground, where
// their bombs fall from, the beat of the rotor, the notices and the lines in the guidebook.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, type Sim, type SimEvent, type Terrain } from '../src/contract';
import { createSound } from '../src/game/sound';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, type Lang } from '../src/i18n';
import { createRenderer } from '../src/render';
import { FALL_SECONDS, FLY_SECONDS, HelicopterView } from '../src/render/helicopters';
import { FALL_SECONDS as SHELL_FALLS, LEAD, MapScene } from '../src/render/mapscene';
import { Res } from '../src/render/res';
import { VoxelTerrain } from '../src/render/voxels';
import { createDuel, type Duel } from '../src/sim';
import { HOVER, HOVER_TOP, wreckCells, WRECK_TOP } from '../src/sim/helicopters';
import { middleOf, OPEN_GROUND } from '../src/sim/terrain';
import { throwOnto } from './helpers';
import { cellOf } from './range';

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

const OVER = cellOf(14, 20);
const OTHER = cellOf(38, 24);
const { x, z } = middleOf(OVER);

function match(map: 'airport' | 'downtown' = 'airport'): Duel {
  return createDuel({ seed: 1, map, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
}

/** A match with one helicopter in the picture beside it, told of each event as it happens. */
function watch(still = false) {
  const duel = match();
  const { state } = duel;
  state.helicopters = { up: [{ cell: OVER, bomb: OVER + 2 }], wrecks: [], next: null };
  state.salvos = [{ barrage: 'bombs', cells: [OVER + 2], lands: 3, hidden: false }];
  const res = new Res();
  const fx = { explode: vi.fn(), haze: vi.fn(), jolt: vi.fn() };
  const view = new HelicopterView(res, fx, () => still);
  const shown: Terrain = structuredClone(view.load(state, state.terrain));
  const tell = (events: readonly SimEvent[]) => {
    for (const e of events) {
      if (e.type === 'terrainChanged') {
        const seen = view.seen(e);
        seen.cells.forEach((cell, i) => ([shown.height[cell], shown.kind[cell]] = [seen.height[i], seen.kind[i]]));
      } else view.handle(e, state);
    }
    return events;
  };
  const shootDown = () => tell(throwOnto(duel, 'player', [{ x, y: HOVER_TOP + 0.05, z, vel: { x: 0, y: -3, z: 0 } }]));
  return { duel, state, res, fx, view, shown, tell, shootDown };
}
const boxOf = (node: THREE.Object3D) => {
  node.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(node);
};

describe('the picture of a helicopter', () => {
  it('hovers where a shot can hit it, nose to +z, with a rotor of its own that turns', () => {
    const { view } = watch();
    const [model] = view.root.children;
    const { min, max } = boxOf(model);
    expect([min.y, max.y].map((y) => Math.abs(y - HOVER) < 0.2 || Math.abs(y - HOVER_TOP) < 0.2)).toEqual([true, true]);
    expect([min.x, max.x].map((at) => Math.abs(at - x) <= 2.6)).toEqual([true, true]);
    expect(max.z - z).toBeCloseTo(2.75, 1);
    expect(z - min.z).toBeCloseTo(3, 1);
    const rotor = model.children.at(-1)!;
    const before = rotor.rotation.y;
    view.update(0.05);
    expect(rotor.rotation.y).not.toBe(before);
    expect(boxOf(rotor).min.y).toBeGreaterThan(HOVER + 1.5);
  });

  it('flies in from outside of the field, and on hell from place to place', () => {
    const { view, tell } = watch();
    tell([{ type: 'helicopterArrived', cell: OTHER }]);
    const model = view.root.children[1];
    expect(model.position.z).toBeGreaterThan(40);
    view.update(FLY_SECONDS / 2);
    const { z: half } = model.position;
    view.update(FLY_SECONDS);
    expect([half > model.position.z, model.position.x, model.position.z]).toEqual([true, 38.5, 24.5]);
    tell([{ type: 'helicopterMoved', from: OVER, to: cellOf(24, 22) }]);
    const [mover] = view.root.children;
    expect(mover.position.x).toBeCloseTo(14.5);
    view.update(FLY_SECONDS);
    expect([mover.position.x, mover.position.z]).toEqual([24.5, 22.5]);
  });

  it('falls when it is hit, and then lies on flat rubble as a wreck, which is what the rules have as columns', () => {
    const { state, view, shown, fx, shootDown } = watch();
    shootDown();
    const cells = wreckCells(OVER);
    expect(cells.map((cell) => state.terrain.height[cell])).toEqual(cells.map(() => WRECK_TOP));
    expect(cells.map((cell) => [shown.height[cell], shown.kind[cell]])).toEqual(cells.map(() => [OPEN_GROUND, Block.Rubble]));
    const [falling, wreck] = [view.root.children[0], view.root.children.find((node) => !node.visible)!];
    expect(falling.position.y).toBeGreaterThan(HOVER - 1);
    view.update(FALL_SECONDS / 2);
    expect([falling.position.y < HOVER, wreck.visible, fx.explode.mock.calls.length]).toEqual([true, false, 0]);
    view.update(FALL_SECONDS);
    expect([view.root.children, wreck.visible, fx.explode.mock.calls.length]).toEqual([[wreck], true, 1]);
    const box = boxOf(wreck);
    expect(box.min.y).toBeLessThan(OPEN_GROUND + 0.1);
    expect(box.max.y).toBeLessThan(OPEN_GROUND + 3);
  });

  it('changes its wreck with each hit and takes it away with the last one, and leaves what others show to them', () => {
    const { state, view, shown, shootDown } = watch();
    shootDown();
    view.update(FALL_SECONDS);
    const cells = wreckCells(OVER);
    const [wreck] = view.root.children;
    const [before] = wreck.children;
    expect(view.handle({ type: 'buildingHit', cells: [cellOf(2, 1)] }, state)).toBe(false);
    expect(view.handle({ type: 'collapse', cells: [cellOf(2, 1)] }, state)).toBe(false);
    state.helicopters = { ...state.helicopters!, wrecks: state.helicopters!.wrecks.map((one) => ({ ...one, lost: 2 })) };
    expect(view.handle({ type: 'buildingHit', cells }, state)).toBe(true);
    expect(wreck.children[0]).not.toBe(before);
    const flat: SimEvent = { type: 'terrainChanged', cells, height: cells.map(() => OPEN_GROUND), kind: cells.map(() => Block.Rubble), crater: cells.map(() => 0) };
    expect(view.seen(flat)).toBe(flat);
    expect(view.handle({ type: 'collapse', cells }, state)).toBe(true);
    expect(view.root.children).toEqual([]);
    // What is dug there from now on is seen.
    const dug = { ...flat, height: cells.map(() => OPEN_GROUND - 1) };
    expect(view.seen(dug)).toBe(dug);
    expect(shown.height[cells[0]]).toBe(OPEN_GROUND);
  });

  it('is one model when the match that is loaded has it already and tells of its arrival after that', () => {
    const duel = match();
    const { state } = duel;
    const [{ cell }] = state.helicopters!.up;
    const view = new HelicopterView(new Res(), { explode: vi.fn(), haze: vi.fn(), jolt: vi.fn() });
    view.load(state, state.terrain);
    const opening = duel.step(0, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
    expect(opening.filter(({ type }) => type === 'helicopterArrived')).toEqual([{ type: 'helicopterArrived', cell }]);
    for (const e of opening) view.handle(e, state);
    expect(view.root.children).toHaveLength(1);
    const [model] = view.root.children;
    expect(Math.abs(model.position.z - 20)).toBeGreaterThan(20); // it still flies in
    view.update(FLY_SECONDS);
    expect([model.position.x, model.position.z]).toEqual([middleOf(cell).x, middleOf(cell).z]);
    view.handle({ type: 'helicopterDown', from: cell, at: null, cells: [] }, state);
    view.update(FALL_SECONDS);
    expect(view.root.children).toEqual([]);
  });

  it('is at its place at once when motion is reduced, and no rotor turns', () => {
    const { view, tell, shootDown } = watch(true);
    const [model] = view.root.children;
    tell([{ type: 'helicopterArrived', cell: OTHER }]);
    view.update(0.1);
    expect([view.root.children[1].position.x, view.root.children[1].position.y]).toEqual([38.5, HOVER]);
    expect(model.children.at(-1)!.rotation.y).toBe(0);
    shootDown();
    expect([view.root.children.includes(model), view.root.children.every(({ visible }) => visible)]).toEqual([false, true]);
  });

  it('takes over a match with a wreck in it, and leaves nothing of the one before', () => {
    const { view, state, res, shootDown } = watch();
    const { owned } = res as unknown as { owned: unknown[] };
    const kept = owned.length;
    shootDown();
    const shown = view.load(state, state.terrain);
    expect(view.root.children).toHaveLength(1);
    expect(shown).not.toBe(state.terrain);
    for (const cell of wreckCells(OVER)) expect([shown.height[cell], state.terrain.height[cell]]).toEqual([OPEN_GROUND, WRECK_TOP]);
    for (let i = 0; i < 3; i++) view.load(state, state.terrain);
    expect(owned).toHaveLength(kept);
    const { state: other } = match('downtown');
    expect(view.load(other, other.terrain)).toBe(other.terrain);
    expect(view.root.children).toEqual([]);
    expect(owned.length).toBeLessThan(kept);
  });

  it('has its bomb fall from under it to the mark, and any other shell from the sky', () => {
    const { view, state, res } = watch();
    const mark = { ...middleOf(OVER + 2), y: OPEN_GROUND };
    expect(view.dropsFrom(mark, 'bombs')).toEqual({ x, y: HOVER, z });
    expect(view.dropsFrom({ ...mark, x: mark.x + 1 }, 'bombs')).toBeNull();
    const fx = { glow: { sprite() {}, bloom() {}, ember() {} }, haze() {}, spray() {}, feather() {}, crash() {} };
    const scene = new MapScene(res, fx as never);
    scene.dropsFrom = (place, barrage) => view.dropsFrom(place, barrage);
    const strikes = (pos: typeof mark, barrage = 'bombs'): SimEvent => ({ type: 'impact', pos, shell: 'shell', on: 'ground', radius: 2, barrage, by: 'field' });
    const sudden: SimEvent = { type: 'salvoLanded', barrage: 'suddenDeath', cells: [] };
    scene.begin([{ type: 'salvoLanded', barrage: 'bombs', cells: [] }, strikes(mark), strikes({ ...mark, x: 40.5 }), sudden, strikes(mark, 'suddenDeath')], state, []);
    const placeOf = (i: number) => {
      const at = new THREE.Matrix4();
      scene.shells.getMatrixAt(i, at);
      return new THREE.Vector3().setFromMatrixPosition(at);
    };
    scene.update(LEAD + SHELL_FALLS * 0.1);
    expect(scene.shells.count).toBe(3);
    expect([placeOf(2).x, placeOf(2).y > HOVER_TOP]).toEqual([mark.x, true]); // a shell of sudden death for the same cell
    expect([placeOf(0).x < mark.x, placeOf(0).x >= x, placeOf(0).y <= HOVER]).toEqual([true, true, true]);
    expect([placeOf(1).x, placeOf(1).y > HOVER_TOP]).toEqual([40.5, true]);
    scene.update(SHELL_FALLS * 0.89);
    expect(placeOf(0).x).toBeCloseTo(mark.x, 0);
  });

  it('is in the picture that the renderer draws, from its arrival to its wreck', () => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
    const { duel, state } = watch();
    const update = vi.spyOn(VoxelTerrain.prototype, 'update');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    renderer.frame(state, 1 / 60);
    const root = (pictured.scene as THREE.Scene).getObjectByName('helicopters')!;
    expect(root.children).toHaveLength(1);
    renderer.handle(throwOnto(duel, 'player', [{ x, y: HOVER_TOP + 0.05, z, vel: { x: 0, y: -3, z: 0 } }]), state);
    for (let i = 0; i < 90; i++) renderer.frame(state, 1 / 60);
    expect(root.children).toHaveLength(1);
    expect(root.children[0].position.y).toBe(OPEN_GROUND);
    const drawn = update.mock.calls.filter(([, cells]) => cells.includes(OVER)).map(([terrain]) => terrain.height[OVER]);
    expect([drawn.length > 0, new Set(drawn)]).toEqual([true, new Set([OPEN_GROUND])]);
    renderer.clearMap();
    expect(root.children).toEqual([]);
  });
});

describe('what is told of the helicopters', () => {
  it.each<[Lang, RegExp[]]>([
    ['zh-TW', [/打中一次就會墜落/, /換了位置/, /被擊落了/]],
    ['en-US', [/one hit brings it down/, /change their places/, /shot down/]],
  ])('says in %s that one has come, that they move and that one is down, each once', (lang, says) => {
    setLang(lang);
    vi.stubGlobal('performance', { now: () => 0 });
    const toasts: string[] = [];
    createAnnouncer((text) => void toasts.push(text)).announce([
      { type: 'helicopterArrived', cell: OVER }, { type: 'helicopterMoved', from: OVER, to: OTHER }, { type: 'helicopterMoved', from: OTHER, to: OVER },
      { type: 'helicopterDown', from: OVER, at: OVER, cells: wreckCells(OVER) },
    ]);
    expect(toasts).toHaveLength(3);
    says.forEach((said, i) => expect(toasts[i]).toMatch(said));
  });

  it.each<[Lang, RegExp[]]>([
    ['zh-TW', [/最多 3 架/, /自己附近/, /每 2 輪補一架/, /可能更早到/, /1000 傷害/, /如果留下殘骸/, /3 點耐久/, /每 3 輪/]],
    ['en-US', [/3 at most/, /near itself/, /every 2 rounds/, /sooner than 2 rounds/, /1000 damage/, /may leave a wreck/, /3 points/, /every 3 rounds/]],
  ])('explains them in the guidebook in %s', (lang, says) => {
    setLang(lang);
    const told = t('guide.case.salvo.helicopters', { most: 3, rounds: 2, points: 3, damage: 1000, move: 3 });
    for (const said of says) expect(told).toMatch(said);
    expect(told).not.toMatch(/[{}]/);
  });

  /** The sources that run on, by what they are, while the sound of the game is stubbed. */
  function listenIn() {
    const loops = new Set<object>();
    let starts = 0;
    const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} });
    const node = () => {
      const one = { gain: param(), frequency: param(), Q: param(), buffer: null, type: '', loop: false, connect() {}, disconnect() {}, start: () => { loops.add(one); starts++; }, stop: () => void loops.delete(one) };
      return one;
    };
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
    loops.clear();
    starts = 0;
    return { sound, loops, started: () => starts };
  }

  it('beats one rotor for as long as any hovers, and none while the effects are off', () => {
    const { sound, loops } = listenIn();
    for (let i = 0; i < 100; i++) sound.rotor(true);
    expect(loops.size).toBe(2); // the wash and what chops it
    sound.rotor(false);
    expect(loops.size).toBe(0);
    sound.rotor(true);
    sound.setMuted(true);
    expect(loops.size).toBe(0);
    sound.rotor(true);
    expect(loops.size).toBe(0);
    sound.setMuted(false);
    sound.rotor(true);
    expect(loops.size).toBe(2);
    sound.setVolume(0);
    expect(loops.size).toBe(0);
  });

  it('is told by the game whether any hovers, and waits with the match', async () => {
    const heard: boolean[] = [];
    const ui = { paused: false };
    let held = false;
    vi.resetModules();
    vi.doMock('../src/game/sound', () => ({
      createSound: () => ({ play() {}, effect() {}, drive() {}, rotor: (on: boolean) => void heard.push(on), hold: (on: boolean) => (held = on), muted: () => false, setMuted() {} }),
    }));
    vi.doMock('../src/ui', () => ({
      createUi: () => new Proxy({ stick: () => ({ x: 0, y: 0 }), paused: () => ui.paused }, { get: (of, name) => of[name as keyof typeof of] ?? (() => {}) }),
    }));
    try {
      let frame: (time: number) => void = () => {};
      const page = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }), location: { search: '?vehicle=howitzer&map=airport&shell=shell&enemy=howitzer&seed=1&q=low' } });
      vi.stubGlobal('window', page);
      vi.stubGlobal('location', page.location);
      vi.stubGlobal('document', new EventTarget());
      vi.stubGlobal('requestAnimationFrame', (then: typeof frame) => void (frame = then));
      const { startGame } = await import('../src/game/game');
      startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
      const { sim } = (page as unknown as { __raf: { sim: Sim } }).__raf;
      let now = 0;
      const last = () => {
        for (let i = 0; i < 3; i++) frame((now += 1000 / 60));
        return heard.at(-1);
      };
      expect(sim.state.helicopters!.up).toHaveLength(1);
      expect(last()).toBe(true);
      ui.paused = true;
      const before = heard.length;
      expect([last(), heard.length, held]).toEqual([true, before, true]); // the loop itself is stopped, and goes on
      ui.paused = false;
      expect([last(), held]).toEqual([true, false]);
      sim.state.helicopters = { up: [], wrecks: [], next: null };
      expect(last()).toBe(false);
    } finally {
      vi.doUnmock('../src/game/sound');
      vi.doUnmock('../src/ui');
      vi.resetModules();
    }
  });

  it('crashes with a sound, and comes without one of its own', () => {
    const { sound, started } = listenIn();
    sound.play([{ type: 'helicopterDown', from: OVER, at: OVER, cells: [] }]);
    expect(started()).toBeGreaterThan(0);
    const before = started();
    sound.play([{ type: 'helicopterArrived', cell: OVER }]);
    expect(started()).toBe(before); // the rotor tells
  });
});
