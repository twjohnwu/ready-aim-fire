// What goes off shakes the picture, the HUD with it, and the phone.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type DamageCause, type HudView, type MatchState, type ShellId, type Sim, type SimEvent, type VehicleId } from '../src/contract';
import { setLang } from '../src/i18n';
import { createRenderer, type SceneRenderer } from '../src/render';
import { type Blow, Effects } from '../src/render/effects';
import type { GroundMarks } from '../src/render/ground';
import { Res } from '../src/render/res';
import { createDuel } from '../src/sim';
import type { OverlayUi } from '../src/ui';
import { createHud, type Hud, type HudHandlers } from '../src/ui/hud';
import { install, type FakeElement } from './fakedom';
// @ts-expect-error: this project has no types for Node
import { readFileSync } from 'node:fs';
import { sheet } from './sheet';
import { rig, throwOnto } from './helpers';
import { RANGE, range, SHIP, ship, UNDER } from './range';

/** Where the camera was in each frame that has been drawn, on the map, and a copy of it. */
const drawn = vi.hoisted(() => [] as { x: number; z: number; camera: THREE.Camera }[]);

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(_scene: unknown, camera: THREE.Camera): void {
      camera.updateMatrixWorld();
      drawn.push({ x: camera.position.x, z: camera.position.z, camera: camera.clone() });
    }
  },
}));
vi.mock('../src/render/portraits', () => ({ createPortraits: () => () => new Promise(() => {}) }));
vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {}, volume: () => 50, setVolume: () => {}, sample: () => {} }),
}));

/** The real one, which plays the clicks: the game here is given none. */
const { createSound } = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');

const ORDINARY = 0.06;
const PER_AXIS = 0.5 / Math.SQRT2;

describe('the shake of the camera', () => {
  const camera = new THREE.PerspectiveCamera();
  const made = (still = false) => new Effects(new Res(), { floor: () => -1 } as unknown as GroundMarks, () => still);
  const at = (x: number) => ({ x, y: 0, z: 0 });
  /** The end of a frame, and the next one after so many real seconds. */
  function next(fx: Effects, real: number): void {
    fx.update(0.01, camera);
    fx.passTime(real);
  }

  it.each([['shell', 2], ['heavy', 3], ['huge', 4]] as const)('of a %s blow is %i times the ordinary one', (blow, times) => {
    const fx = made();
    fx.jolt(0.01, blow);
    expect(fx.shake).toBeCloseTo(times * ORDINARY);
  });

  it('of a small one is as it is told', () => {
    const fx = made();
    fx.jolt(0.06);
    expect(fx.shake).toBeCloseTo(0.06);
    fx.jolt(1);
    expect(fx.shake).toBeCloseTo(0.105);
  });

  it.each([[0, 1], [6, 1], [15.5, 2 / 3], [25, 1 / 3], [40, 1 / 3]])('at %f blocks from what the camera looks at is this share: %f', (far, share) => {
    const fx = made();
    fx.lookAt(at(10));
    fx.jolt(0, 'huge', at(10 + far));
    expect(fx.shake).toBeCloseTo(4 * ORDINARY * share);
  });

  it('is there in full without a place', () => {
    const fx = made();
    fx.lookAt(at(1000));
    fx.jolt(0, 'huge');
    expect(fx.shake).toBeCloseTo(4 * ORDINARY);
  });

  it('is at its strongest for 0.15 s and gone after 0.5 s, by real time', () => {
    const fx = made();
    fx.jolt(0, 'huge');
    next(fx, 0.15);
    expect(fx.shake).toBeCloseTo(4 * ORDINARY);
    next(fx, 0.175);
    expect(fx.shake).toBeCloseTo(2 * ORDINARY);
    next(fx, 0.175);
    expect(fx.shake).toBeCloseTo(0);
    next(fx, 0.01);
    expect(fx.shake).toBe(0);
  });

  it('counts the strongest of one frame, adds those of later ones, and stays within half a block', () => {
    const fx = made();
    fx.jolt(0, 'shell');
    fx.jolt(0, 'heavy');
    fx.jolt(0, 'shell');
    expect(fx.shake).toBeCloseTo(3 * ORDINARY);
    next(fx, 0.05);
    expect(fx.blow).toBe('heavy');
    fx.jolt(0, 'shell');
    expect(fx.shake).toBeCloseTo(5 * ORDINARY);
    for (let i = 0; i < 9; i++) {
      next(fx, 0.02);
      fx.jolt(0, 'huge');
      expect(fx.shake).toBeLessThanOrEqual(PER_AXIS + 1e-9);
    }
    expect(fx.shake).toBeCloseTo(PER_AXIS);
    expect(Math.hypot(fx.shake, fx.shake)).toBeCloseTo(0.5);
  });

  it('does not grow with many small ones', () => {
    const fx = made();
    for (let i = 0; i < 20; i++) {
      fx.jolt(0.08);
      next(fx, 0.02);
    }
    expect(fx.shake).toBeLessThanOrEqual(0.08);
  });

  it('has the amounts and the limit of before with motion reduced, near or far', () => {
    const fx = made(true);
    fx.lookAt(at(0));
    fx.jolt(0.06, 'huge', at(40));
    expect(fx.shake).toBeCloseTo(0.06);
    next(fx, 0.125);
    expect(fx.shake).toBeCloseTo(0.03);
    for (let i = 0; i < 5; i++) {
      fx.jolt(0.15, 'huge');
      next(fx, 0.01);
    }
    fx.jolt(0.15, 'huge');
    expect(fx.shake).toBeCloseTo(0.105);
    expect(Math.hypot(fx.shake, fx.shake)).toBeLessThanOrEqual(0.15);
    next(fx, 0.25);
    expect(fx.shake).toBeCloseTo(0);
  });

  it('is not stronger for small ones that came before, whenever they came', () => {
    const fx = made();
    for (let i = 0; i < 10; i++) {
      fx.jolt(0.1);
      next(fx, 0.02);
    }
    fx.jolt(0, 'shell');
    expect(fx.shake).toBeCloseTo(2 * ORDINARY);
    next(fx, 0.325);
    expect(fx.shake).toBeCloseTo(ORDINARY);
    fx.jolt(0.1); // stronger than what is left of the shell, which goes on under it
    expect(fx.shake).toBeCloseTo(0.1);
    next(fx, 0.0875);
    fx.jolt(0, 'shell');
    expect(fx.shake).toBeCloseTo(2.5 * ORDINARY);
  });

  it('is slight from the moment that motion is reduced, whatever came before', () => {
    let still = false;
    const fx = new Effects(new Res(), { floor: () => -1 } as unknown as GroundMarks, () => still);
    fx.jolt(0, 'huge');
    still = true;
    expect(Math.hypot(fx.shake, fx.shake)).toBeLessThanOrEqual(0.15);
    still = false;
    next(fx, 0.02);
    expect(fx.shake).toBeCloseTo(4 * ORDINARY);
    still = true;
    for (let i = 0; i < 12; i++) {
      expect(Math.hypot(fx.shake, fx.shake)).toBeLessThanOrEqual(0.15);
      next(fx, 0.02);
    }
    expect(fx.shake).toBe(0);
  });

  it('is there in full at a place that is none, and is never anything but a number', () => {
    const fx = made();
    fx.lookAt(at(0));
    fx.jolt(0, 'huge', at(NaN));
    expect(fx.shake).toBeCloseTo(4 * ORDINARY);
    next(fx, 0.01);
    fx.jolt(NaN);
    fx.jolt(0.06, 'small', at(Infinity));
    expect(fx.shake).toBeCloseTo(4 * ORDINARY);
    next(fx, NaN);
    expect(fx.shake).toBe(0);
    fx.jolt(0, 'shell');
    expect(fx.shake).toBeCloseTo(2 * ORDINARY);
  });

  it.each([-Infinity, Infinity, NaN, -1])('ends when the time that has passed is %f', (real) => {
    const fx = made();
    fx.jolt(0, 'huge');
    fx.jolt(0.06);
    next(fx, 0.01);
    expect(fx.shake).toBeGreaterThan(0);
    next(fx, real);
    expect(fx.shake).toBe(0);
  });

  it.each([-Infinity, Infinity, NaN, -1])('does not begin after all with a blow that came before a time of %f', (real) => {
    const fx = made();
    fx.jolt(0, 'huge');
    next(fx, 0.01);
    fx.jolt(0, 'huge');
    fx.jolt(0.06);
    fx.passTime(real);
    expect(fx.shake).toBe(0);
    next(fx, 0.01);
    expect([fx.shake, fx.blow]).toEqual([0, null]);
  });

  it('ends at once when told, with what has come since the last frame', () => {
    const fx = made();
    fx.jolt(0, 'huge');
    next(fx, 0.01);
    fx.jolt(0, 'huge');
    fx.stopShake();
    expect([fx.shake, fx.blow]).toEqual([0, null]);
    next(fx, 0.01);
    expect([fx.shake, fx.blow]).toEqual([0, null]);
  });
});

describe('the blow of each event', () => {
  let state: MatchState;
  let renderer: SceneRenderer;
  function begin(vehicle: VehicleId = 'howitzer'): void {
    state = rig(vehicle, 'tiger2').sim.state;
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
  }
  function told(event: SimEvent): [Blow | null, number] {
    renderer.handle([event], state);
    renderer.frame(state, 0.001);
    return [renderer.blow(), renderer.shake() / ORDINARY];
  }
  const pos = { x: 20, y: 3, z: 15 };
  const impact = (shell: ShellId, more = {}) => ({ type: 'impact', pos, shell, on: 'ground', radius: 2, by: 'player', ...more }) as SimEvent;
  const damage = (cause: DamageCause, crit = false) => (
    { type: 'damage', side: 'computer', amount: 100, cause, part: null, crit, halved: false, hpAfter: 5000, by: 'player' }
  ) as SimEvent;
  const cells = [500, 501, 502];
  const falling = { type: 'dropStage', drop: 0, cells, parts: [], stage: 1, stages: 3, harm: 0, kind: 2 } as unknown as SimEvent;
  const deck = { type: 'slabFell', cells, bottom: 6, top: 7, kind: 2, deckOf: 0 } as SimEvent;

  const cases: [string, Blow, number, () => SimEvent][] = [
    ['a shell', 'shell', 2, () => impact('shell')],
    ['a boulder', 'shell', 2, () => impact('boulder')],
    ['a vehicle that is hit', 'shell', 2, () => damage('direct')],
    ['a critical hit', 'heavy', 3, () => damage('direct', true)],
    ['a 1910 shell', 'heavy', 3, () => impact('bomb1910')],
    ['the hammer', 'heavy', 3, () => ({ type: 'shock', pos, radius: 3 })],
    ['a fuel tank', 'heavy', 3, () => ({ type: 'fuelBroken', cell: 500 })],
    ['a shell of a salvo', 'heavy', 3, () => impact('shell', { barrage: 'navy', by: 'field' })],
    ['a train that hits', 'heavy', 3, () => damage('train')],
    ['a tram that hits', 'heavy', 3, () => damage('tram')],
    ['an instant kill', 'huge', 4, () => damage('kill')],
    ['the pillar of light', 'huge', 4, () => ({ type: 'procEffect', shell: 'lance', pos })],
    ['the meteor', 'huge', 4, () => ({ type: 'procEffect', shell: 'boulder', pos })],
    ['a ship that falls', 'huge', 4, () => falling],
    ['a deck that falls', 'huge', 4, () => deck],
  ];
  it.each(cases)('%s: %s, %i times', (_, blow, times, event) => {
    begin();
    const [is, strength] = told(event());
    expect(is).toBe(blow);
    expect(strength).toBeCloseTo(times);
  });

  it('is small for cracks, for fire on a vehicle and for a pellet', () => {
    begin();
    const cracks = told({ type: 'buildingHit', cells });
    expect(cracks).toEqual(['small', expect.closeTo(1)]);
    begin();
    expect(told(damage('burn'))).toEqual(['small', expect.closeTo(0.07 / ORDINARY)]);
    begin('mangonel');
    const [blow, strength] = told(impact('shell'));
    expect(blow).toBe('small');
    expect(strength).toBeCloseTo(0.09 / ORDINARY);
  });

  it.each([['direct', false], ['direct', true], ['blast', true], ['kill', false]] as const)('is small for what a pellet does to a vehicle: %s, critical %s', (cause, crit) => {
    begin('mangonel');
    const [blow, strength] = told(damage(cause, crit));
    expect(blow).toBe('small');
    expect(strength).toBeLessThanOrEqual(0.105 / ORDINARY + 1e-9);
  });

  it('is a number for an event without cells, and so is the next one', () => {
    begin();
    renderer.frame(state, 0.001); // the camera looks somewhere
    expect(told({ type: 'buildingHit', cells: [] })).toEqual(['small', expect.closeTo(1)]);
    const [blow, strength] = told(damage('direct'));
    expect(blow).toBe('shell');
    expect(strength).toBeGreaterThan(0.6);
  });

  it('has a place for a ship that lands', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    range([], undefined, [], [], Block.Wood, ship());
    const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    Object.assign(duel.state.player, { x: 50.5, z: 8.5 });
    const jolts = vi.spyOn(Effects.prototype, 'jolt');
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(duel.state);
    for (const side of ['player', 'computer'] as const) {
      renderer.handle(throwOnto(duel, side, [{ ...UNDER, y: SHIP.top + 0.6 }]), duel.state);
      for (let i = 0; i < 120; i++) renderer.frame(duel.state, 1 / 60);
    }
    const landings = jolts.mock.calls.filter(([amount, blow]) => amount === 0.3 && blow === 'huge');
    expect(landings.length).toBe(1);
    const place = landings[0][2]!;
    expect(Math.hypot(place.x - UNDER.x, place.z - UNDER.z)).toBeLessThan(8);
    jolts.mockRestore();
    vi.unstubAllGlobals();
  });

  it('shakes nothing while the player aims in the top view', () => {
    begin();
    renderer.setView('top');
    renderer.setAimLine({ points: [{ ...pos }, { ...pos, x: 22 }], impact: null } as never);
    renderer.handle([impact('bomb1910')], state);
    renderer.frame(state, 0.001);
    expect(renderer.shake()).toBe(0);
    renderer.setAimLine(null);
    renderer.frame(state, 0.001);
    expect(renderer.shake()).toBeGreaterThan(0);
  });
});

describe('the HUD and the phone', () => {
  let page: ReturnType<typeof install>;
  let store: Map<string, string>;
  let reduces: EventTarget & { matches: boolean };
  let nextFrame: (time: number) => void;
  let now: number;
  let buzz: ReturnType<typeof vi.fn>;

  type Raf = { sim: Sim; renderer: SceneRenderer; ui: OverlayUi };
  const raf = () => (page.window as unknown as { __raf: Raf }).__raf;
  const one = (name: string): FakeElement => page.root.all(name)[0];
  const moved = () => String(one('raf-hud').style.transform ?? 'none');
  function frames(n: number, ms = 1000 / 60): void {
    for (let i = 0; i < n; i++) {
      now += ms;
      vi.advanceTimersByTime(ms);
      nextFrame(now); // also of a hidden page: the game itself has to do nothing then
    }
  }
  const canvas = () => Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 400 });
  let screen: ReturnType<typeof canvas>;

  /** A match in the page. Modules that keep a choice are loaded anew. */
  async function begin(query = 'vehicle=howitzer&shell=shell&enemy=mortar&map=battlefield&seed=1'): Promise<void> {
    vi.resetModules();
    page = install({
      search: `?${query}&q=low`, rect: { width: 10, height: 10 },
      matchMedia: (media: string) => (media.includes('reduced-motion') ? reduces : Object.assign(new EventTarget(), { matches: false })),
      storage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => void store.set(key, value) },
    });
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
    vi.stubGlobal('navigator', { vibrate: buzz });
    (await import('../src/i18n')).setLang('en-US');
    screen = canvas();
    (await import('../src/game/game')).startGame(screen as unknown as HTMLCanvasElement, page.root as unknown as HTMLElement);
    frames(3);
  }
  /** A match between two in one page, which waits for neither Settings nor the guidebook. */
  async function beginTwo(): Promise<void> {
    await begin('pvp=loopback&seed=5&map=battlefield');
    frames(30);
    for (const name of ['Howitzer', 'Shell']) {
      page.click(page.root.all('raf-card').filter((c) => c.textContent.startsWith(name)).at(-1)!);
      frames(1);
    }
    for (let i = 0; i < 300 && !raf(); i++) frames(1);
    frames(5);
    expect(raf().sim.state.pvp).toBe(true);
  }
  /** Something heavy goes off in the picture itself. */
  function blast(pos = { x: MAP_W / 2, y: 3, z: MAP_D / 2 }): void { // where the top view looks
    const { renderer, sim } = raf();
    renderer.handle([{ type: 'shock', pos, radius: 3 }], sim.state);
  }
  function hide(hidden: boolean): void {
    Object.assign(document, { hidden });
    page.send(page.document, 'visibilitychange');
  }
  /** The picture from now on, whatever the match does. */
  function shaken(blocks: number, blow: Blow | null = null): void {
    const sway = () => ({ x: Math.sin((now / 1000) * 61) * blocks, y: Math.cos((now / 1000) * 47) * blocks });
    Object.assign(raf().renderer, { shake: () => blocks, sway, blow: () => blow });
  }
  /** How far from the middle of the map the camera of the top view was in the last frame drawn. */
  const offCentre = () => {
    const { x, z } = drawn.at(-1)!;
    return [x - MAP_W / 2, z - MAP_D / 2];
  };

  beforeEach(() => {
    vi.useFakeTimers();
    now = 0;
    store = new Map();
    reduces = Object.assign(new EventTarget(), { matches: false });
    buzz = vi.fn(() => true);
  });
  afterEach(() => {
    vi.useRealTimers();
    page.reset();
    vi.unstubAllGlobals();
    vi.resetModules();
    setLang('zh-TW');
  });

  const far = () => (/^translate\((.+)px, (.+)px\)$/.exec(moved()) ?? []).slice(1).map(Number);
  /** The farthest it goes each way in a second. */
  function reachOf(blocks: number): number[] {
    shaken(blocks);
    const most = [0, 0];
    for (let i = 0; i < 120; i++) {
      frames(1, 7);
      far().forEach((px, axis) => (most[axis] = Math.max(most[axis], Math.abs(px))));
    }
    return most;
  }

  it('moves the HUD in proportion, 10 px at the limit, and puts it back', async () => {
    await begin();
    expect(moved()).toBe('none');
    const most = reachOf(PER_AXIS);
    for (const px of most) expect(px).toBeCloseTo(10 / Math.SQRT2, 0);
    for (const [axis, px] of reachOf(PER_AXIS / 2).entries()) expect(px).toBeCloseTo(most[axis] / 2, 0);
    shaken(0);
    frames(1);
    expect(moved()).toBe('none');
    expect(one('raf-hud').style.transform).toBe('none');
  });

  it('moves nothing else, and writes nothing at rest', async () => {
    await begin();
    shaken(0.3);
    frames(1);
    expect(page.root.all().filter((n) => /^translate/.test(String(n.style.transform)) && !n.className.includes('raf-knob'))).toEqual([one('raf-hud')]);
    shaken(0);
    frames(1);
    let writes = 0;
    const { style } = one('raf-hud');
    Object.defineProperty(style, 'transform', { get: () => 'none', set: () => void writes++ });
    frames(20);
    expect(writes).toBe(0);
  });

  it('keeps it still with motion reduced, which the vibration does not mind', async () => {
    reduces.matches = true;
    await begin();
    shaken(0.1, 'huge');
    frames(3);
    expect(moved()).toBe('none');
    expect(buzz).toHaveBeenCalledWith(200);
    reduces.matches = false;
    reduces.dispatchEvent(new Event('change'));
    frames(1);
    expect(moved()).not.toBe('none');
  });

  const STATES: Record<string, () => void> = {
    'the match waits': () => page.release(one('raf-settings')),
    'the page is hidden': () => hide(true),
    'the graphics are lost': () => void screen.dispatchEvent(new Event('webglcontextlost')),
    'the result is shown': () => {
      const { state } = raf().sim;
      Object.assign(state, { winner: 'player', phase: 'over' });
      frames(400);
      expect(page.root.all('raf-result').length).toBeGreaterThan(0);
    },
  };
  it.each(Object.keys(STATES))('puts it back and does not vibrate once %s', async (name) => {
    // Alone, Settings opens as the page is hidden, and the match would wait for that.
    await (name === 'the page is hidden' ? beginTwo() : begin());
    shaken(0.3, 'huge');
    frames(1);
    expect(moved()).not.toBe('none');
    STATES[name]();
    if (name === 'the page is hidden') expect(moved()).toBe('none'); // no frame comes to do it
    frames(1);
    expect(moved()).toBe('none');
    buzz.mockClear();
    frames(60);
    expect(moved()).toBe('none');
    expect(buzz).not.toHaveBeenCalled();
  });

  const ENDS: Record<string, [begin: () => Promise<void>, stop: () => void, go: () => void]> = {
    'the page was hidden': [beginTwo, () => hide(true), () => hide(false)],
    'the page was hidden, and Settings closed after it': [begin, () => hide(true), () => {
      hide(false);
      frames(1);
      page.release(one('raf-settings'));
    }],
    'the match waited': [begin, () => page.release(one('raf-settings')), () => page.release(one('raf-settings'))],
    'the graphics were lost': [
      begin, () => void screen.dispatchEvent(new Event('webglcontextlost')), () => void screen.dispatchEvent(new Event('webglcontextrestored')),
    ],
  };
  it.each(Object.keys(ENDS))('the picture too is still in the first frame after %s', async (name) => {
    const [start, stop, go] = ENDS[name];
    await start();
    blast();
    frames(2);
    expect(raf().renderer.shake()).toBeGreaterThan(0.1);
    stop();
    frames(2);
    go();
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      frames(1);
      seen.push(raf().renderer.shake());
    }
    expect(seen).toEqual([0, 0, 0]);
    expect(moved()).toBe('none');
  });

  it.each([[10, 100], [60, 1000 / 60]])('a blow is over after half a second at %i frames in one', async (_, ms) => {
    await begin();
    blast();
    frames(1, ms);
    expect(raf().renderer.shake()).toBeCloseTo(3 * ORDINARY);
    frames(Math.round(400 / ms), ms);
    expect(raf().renderer.shake()).toBeGreaterThan(0);
    frames(Math.round(100 / ms) + 1, ms);
    expect(raf().renderer.shake()).toBe(0);
  });

  it('a blow is over once a frame took longer than that', async () => {
    await begin();
    blast();
    frames(1);
    frames(1, 510);
    expect(raf().renderer.shake()).toBe(0);
  });

  const COVERS: Record<string, [open: () => void, close: () => void]> = {
    Settings: [() => page.release(one('raf-settings')), () => page.release(one('raf-settings'))],
    'the guidebook': [() => {
      page.release(one('raf-settings'));
      page.release(one('raf-settings-book'));
    }, () => {}],
    'the shell picker': [() => page.release(one('raf-shell')), () => page.click(one('raf-picker').all('raf-back')[0])],
  };
  it.each(Object.keys(COVERS))('between two it is still behind %s and the phone too, while the picture shakes', async (name) => {
    const [open, close] = COVERS[name];
    await beginTwo();
    blast();
    frames(1);
    expect(moved()).not.toBe('none');
    open();
    expect(moved()).toBe('none'); // before any frame
    buzz.mockClear();
    frames(12);
    blast();
    frames(1);
    expect(raf().renderer.shake()).toBeGreaterThan(0.1);
    expect(raf().renderer.blow()).toBe('heavy');
    expect(raf().ui.paused()).toBe(false);
    expect(moved()).toBe('none');
    expect(buzz).not.toHaveBeenCalled();
    close();
    if (name === 'the guidebook') return;
    frames(12);
    blast();
    frames(1);
    expect(moved()).not.toBe('none');
    expect(buzz).toHaveBeenCalledTimes(1);
  });

  /** Settings' way to a new match, which asks first: between two it pauses only then. */
  const askToLeave = () => {
    page.release(one('raf-settings'));
    page.release(one('raf-settings-quit'));
  };
  const PAUSES: Record<string, [begin: () => Promise<void>, pause: () => void]> = {
    'a match against the computer': [begin, () => page.release(one('raf-settings'))],
    'a match between two': [beginTwo, askToLeave],
  };
  it.each(Object.keys(PAUSES))('draws the picture settled once %s is paused mid-shake', async (name) => {
    const [start, pause] = PAUSES[name];
    await start();
    blast();
    frames(3);
    expect(Math.hypot(...offCentre())).toBeGreaterThan(0.01);
    const before = drawn.length;
    pause();
    frames(1);
    expect(raf().ui.paused()).toBe(true);
    for (const off of offCentre()) expect(off).toBeCloseTo(0, 9);
    expect(drawn.length - before).toBe(1);
    frames(200);
    expect(drawn.length - before).toBe(1);
  });

  it('draws it settled, once, also as the move was ended just before Settings opened', async () => {
    await begin();
    blast();
    frames(3);
    expect(Math.hypot(...offCentre())).toBeGreaterThan(0.01);
    const before = drawn.length;
    page.release(one('raf-end-move'));
    page.release(one('raf-settings'));
    frames(1);
    expect([raf().ui.paused(), raf().sim.state.phase]).toEqual([true, 'aim']);
    for (const off of offCentre()) expect(off).toBeCloseTo(0, 9);
    frames(200);
    expect(drawn.length - before).toBe(1);
    page.release(one('raf-settings'));
    frames(1);
    expect(drawn.length - before).toBe(2);
  });

  it.each(Object.keys(PAUSES))('leaves no shaken picture behind the title once %s is left mid-shake', async (name) => {
    await PAUSES[name][0]();
    blast();
    frames(3);
    expect(Math.hypot(...offCentre())).toBeGreaterThan(0.01);
    askToLeave();
    page.release(page.root.all('raf-confirm').find((n) => !n.hidden)!.all('raf-yes')[0]); // all before the next frame
    expect(page.root.all('raf-title').length).toBeGreaterThan(0);
    for (const off of offCentre()) expect(off).toBeCloseTo(0, 9);
    const before = drawn.length;
    frames(60);
    expect(drawn.length).toBe(before);
  });

  const SEEN: [from: string, view: 'top' | 'barrel', yaw: number][] = [
    ['from the top', 'top', 0.7], ['from behind at a yaw of 0.7', 'barrel', 0.7], ['from behind at a yaw of 2.5', 'barrel', 2.5],
  ];
  it.each(SEEN.flatMap(([from, view, yaw]) => [1, 4].map((slower) => [from, slower, view, yaw] as const)))(
    'moves the HUD the way the picture goes on the screen, %s, at a speed of 1/%i', async (_, slower, view, yaw) => {
      store.set('raf-view-move', view);
      await begin();
      const { Cutscenes } = await import('../src/render/cutscenes');
      const slow = vi.spyOn(Cutscenes.prototype, 'advance').mockImplementation((dt) => dt / slower);
      const { state } = raf().sim;
      state.player.yaw = yaw;
      // The same match in a second picture, in which nothing goes off: what the camera sees without the shake.
      const calm = (await import('../src/render')).createRenderer(canvas() as unknown as HTMLCanvasElement);
      calm.setView(view);
      calm.loadMatch(state);
      const both = (): [THREE.Camera, THREE.Camera] => {
        frames(1);
        const shown = drawn.at(-1)!.camera;
        calm.frame(state, 1 / 60);
        return [shown, drawn.at(-1)!.camera];
      };
      for (let i = 0; i < 60; i++) both();
      const [shown, resting] = both();
      expect(shown.position.distanceTo(resting.position)).toBeLessThan(1e-9);
      blast(view === 'top' ? undefined : { x: state.player.x, y: state.player.y, z: state.player.z });

      const AWAY = 10; // about as far as the gun is from the camera behind it
      const most = [0, 0];
      for (let i = 0; i < 25; i++) {
        const [shaking, still] = both();
        const point = still.getWorldDirection(new THREE.Vector3()).multiplyScalar(AWAY).add(still.position);
        const [a, b] = [shaking, still].map((camera) => point.clone().project(camera));
        const shift = [(a.x - b.x) * 400, (b.y - a.y) * 200]; // px to the right and down, of 800 x 400
        const block = 200 * still.projectionMatrix.elements[5] / (view === 'top' ? 1 : AWAY); // px of one there
        far().forEach((px, axis) => {
          const wanted = (shift[axis] / block) * 20;
          if (Math.abs(wanted) > 0.1) expect(Math.sign(px), `frame ${i}, axis ${axis}`).toBe(Math.sign(wanted));
          expect(Math.abs(px - wanted), `frame ${i}, axis ${axis}`).toBeLessThanOrEqual(1 / 16 + 0.05 * Math.abs(wanted));
          most[axis] = Math.max(most[axis], Math.abs(wanted));
        });
      }
      for (const px of most) expect(px).toBeGreaterThan(1);
      calm.dispose();
      slow.mockRestore();
    });

  it.each(Object.keys(COVERS))('cuts off a pulse that runs in the moment that %s covers the HUD', async (name) => {
    await beginTwo();
    shaken(0, 'huge');
    frames(1);
    shaken(0);
    expect(buzz.mock.calls).toEqual([[200]]);
    COVERS[name][0]();
    expect(buzz.mock.calls).toEqual([[200], [0]]); // without a frame
  });

  const switchOff = async () => (await import('../src/ui/vibration')).setVibration('off');
  const CUTS: Record<string, [begin: () => Promise<void>, stop: () => unknown]> = {
    'Settings covers the HUD': [beginTwo, () => page.release(one('raf-settings'))],
    'the shell picker is opened': [beginTwo, () => page.release(one('raf-shell'))],
    'the match is paused': [begin, () => page.release(one('raf-settings'))],
    'the page is hidden': [beginTwo, () => hide(true)],
    'the graphics are lost': [begin, () => void screen.dispatchEvent(new Event('webglcontextlost'))],
    'the switch is turned off': [begin, switchOff],
  };
  it.each(Object.keys(CUTS))('cuts off a pulse that runs, once, as %s', async (name) => {
    const [start, stop] = CUTS[name];
    await start();
    shaken(0, 'huge');
    frames(1);
    shaken(0);
    expect(buzz.mock.calls).toEqual([[200]]);
    buzz.mockClear();
    await stop();
    frames(3, 10);
    expect(buzz.mock.calls).toEqual([[0]]);
  });

  it('cuts off a pulse that runs, once, as the result is shown', async () => {
    await begin();
    shaken(0, 'huge');
    frames(1);
    shaken(0);
    buzz.mockClear();
    vi.spyOn(performance, 'now').mockReturnValue(performance.now()); // the pulse is not over for as long as the result takes
    Object.assign(raf().sim.state, { winner: 'player', phase: 'over' });
    frames(400);
    expect(page.root.all('raf-result').length).toBeGreaterThan(0);
    expect(buzz.mock.calls).toEqual([[0]]);
  });

  it('cuts off nothing when no pulse runs, and a phone that refuses that harms nothing', async () => {
    await begin();
    shaken(0, 'huge');
    frames(1);
    shaken(0);
    frames(15); // it is over
    buzz.mockClear();
    page.release(one('raf-settings'));
    frames(5);
    expect(buzz).not.toHaveBeenCalled();
    page.release(one('raf-settings'));
    buzz.mockImplementation((ms: number) => {
      if (ms === 0) throw new Error('refused');
      return true;
    });
    shaken(0, 'huge');
    frames(1);
    shaken(0);
    page.release(one('raf-settings'));
    expect(() => frames(3, 10)).not.toThrow();
    expect(buzz).toHaveBeenLastCalledWith(0);
  });

  it.each([['small', null], ['shell', 60], ['heavy', 120], ['huge', 200]] as const)('a %s blow vibrates for %s ms', async (blow, ms) => {
    await begin();
    shaken(0, blow);
    frames(1);
    expect(buzz.mock.calls).toEqual(ms === null ? [] : [[ms]]);
  });

  it('vibrates at most once in 150 ms', async () => {
    await begin();
    shaken(0, 'shell');
    frames(15, 10);
    expect(buzz).toHaveBeenCalledTimes(1);
    frames(1, 10);
    expect(buzz).toHaveBeenCalledTimes(2);
  });

  it('a phone that refuses, or that cannot, harms nothing', async () => {
    buzz = vi.fn(() => { throw new Error('refused'); });
    await begin();
    shaken(0, 'huge');
    expect(() => frames(2)).not.toThrow();
    expect(buzz).toHaveBeenCalled();
    vi.stubGlobal('navigator', {});
    expect(() => frames(30)).not.toThrow();
  });

  const switches = () => page.root.all('raf-vibration');
  const chosen = () => switches().filter((n) => n.attributes['aria-pressed'] === 'true').map((n) => n.textContent);
  it('has a switch, on at first, that is stored and there again', async () => {
    await begin();
    expect(chosen()).toEqual(['On']);
    page.release(one('raf-settings'));
    page.release(switches().find((n) => n.textContent === 'Off')!);
    page.release(one('raf-settings'));
    expect(store.get('raf-vibration')).toBe('off');
    shaken(0.3, 'huge');
    frames(30);
    expect(buzz).not.toHaveBeenCalled();
    expect(moved()).not.toBe('none');
    await begin();
    expect(chosen()).toEqual(['Off']);
    page.release(one('raf-settings'));
    page.release(switches().find((n) => n.textContent === 'On')!);
    page.release(one('raf-settings'));
    expect(store.get('raf-vibration')).toBe('on');
    shaken(0, 'huge');
    frames(1);
    expect(buzz).toHaveBeenCalledWith(200);
  });

  it('has no switch where the browser cannot vibrate', async () => {
    buzz = undefined as never;
    await begin();
    expect(switches()).toEqual([]);
  });
});

describe('the controls while the HUD shakes', () => {
  let page: ReturnType<typeof install>;
  let hud: Hud;
  let view: HudView;
  /** What the player has done, in order. */
  let inputs: unknown[];

  const SCREEN = { left: 0, top: 0, width: 800, height: 400 };
  const BOXES: Record<string, typeof SCREEN> = {
    'raf-aim-surface': SCREEN,
    'raf-scale': { left: 12, top: 100, width: 40, height: 200 },
    'raf-elevation': { left: 0, top: 90, width: 60, height: 220 },
    'raf-stick': { left: 18, top: 250.25, width: 136, height: 136 },
    'raf-shell': { left: 600, top: 320, width: 64, height: 64 },
    'raf-fire': { left: 700, top: 300, width: 84, height: 84 },
    'raf-end-move': { left: 700, top: 300, width: 84, height: 84 },
    'raf-right': { left: 560, top: 250, width: 44, height: 44 },
  };
  const middleOf = (name: string): [number, number] => {
    const { left, top, width, height } = BOXES[name];
    return [left + width / 2, top + height / 2];
  };
  const one = (name: string): FakeElement => page.root.all(name)[0];

  /** A finger, which the browser lets go down on what it finds there as it is drawn, and which that then keeps. */
  function finger(x: number, y: number, pointerId = 1) {
    const shown = (node: FakeElement | null): boolean => !node || (!node.hidden && shown(node.parent));
    const isUnder = (node: FakeElement) => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return node.box !== null && shown(node) && x >= left && x <= right && y >= top && y <= bottom;
    };
    const target = page.root.all().filter(isUnder).at(-1)!;
    const send = (type: string, clientX: number, clientY: number) => void page.send(target, type, { clientX, clientY, pointerId });
    send('pointerdown', x, y);
    return { move: (toX: number, toY: number) => send('pointermove', toX, toY), up: (atX = x, atY = y) => send('pointerup', atX, atY) };
  }

  beforeEach(() => {
    page = install({ rect: SCREEN });
    inputs = [];
    const told = (name: string) => (...values: unknown[]) => void inputs.push([name, ...values]);
    hud = createHud(page.root as unknown as HTMLElement, {
      onAimDelta: told('aim'), onFire: told('fire'), onEndMove: told('endMove'), onPass: told('pass'), onChangeShell: told('shell'),
    } as unknown as HudHandlers);
    hud.show();
    const { player, computer } = rig('howitzer', 'tiger2').sim.state;
    view = {
      player, computer, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, quietTurns: 0, round: 1, canAim: false, canDrive: true,
      canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0, playerShell: 'shell', shellChangesLeft: 5,
    } as unknown as HudView;
    for (const [name, box] of Object.entries(BOXES)) one(name).box = box;
  });
  afterEach(() => {
    page.reset();
    vi.unstubAllGlobals();
  });

  /** When it is farthest towards each corner of the screen. */
  const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, y]) => {
    let best = 0;
    const far = (ms: number) => Math.sin((ms / 1000) * 61) * x + Math.cos((ms / 1000) * 47) * y;
    for (let ms = 0; ms < 5000; ms++) if (far(ms) > far(best)) best = ms;
    return best;
  });

  /** Puts the HUD where it is at `ms` of a shake at the limit; null puts it back. */
  function shakeAt(ms: number | null): void {
    const s = (ms ?? 0) / 1000;
    if (ms === null) hud.shake(0, 0);
    else hud.shake(Math.sin(s * 61) * PER_AXIS, Math.cos(s * 47) * PER_AXIS);
  }

  /** What the finger does; `shake` is called once it is down, for where the HUD is from then on. */
  const SEQUENCES: Record<string, { aiming?: boolean; act(shake: () => void): void; expected: unknown }> = {
    'a press and release of a button': {
      aiming: true,
      act(shake) {
        const { up } = finger(...middleOf('raf-fire'));
        shake();
        up();
      },
      expected: [['fire']],
    },
    'a release just inside each edge of a button': {
      aiming: true,
      act(shake) {
        for (const [x, y] of [[700, 342], [784, 342], [742, 300], [742, 384]]) {
          const { up } = finger(...middleOf('raf-fire'));
          shake();
          up(x, y);
        }
      },
      expected: [['fire'], ['fire'], ['fire'], ['fire']],
    },
    'a release just outside each edge of a button': {
      act(shake) {
        for (const [x, y] of [[699, 342], [785, 342], [742, 299], [742, 385]]) {
          const { up } = finger(...middleOf('raf-end-move'));
          shake();
          up(x, y);
        }
      },
      expected: [],
    },
    'a finger that rests near the middle of the stick': {
      act(shake) {
        const [x, y] = middleOf('raf-stick');
        const { move } = finger(x + 3, y - 4);
        inputs.push(hud.stick());
        shake();
        move(x + 3, y - 4);
        inputs.push(hud.stick());
      },
      expected: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    },
    'a push of the stick': {
      act(shake) {
        const [x, y] = middleOf('raf-stick');
        const { move, up } = finger(x, y);
        shake();
        move(x + 22, y - 11);
        inputs.push(hud.stick());
        move(x - 80, y + 60);
        inputs.push(hud.stick());
        up();
        inputs.push(hud.stick());
      },
      expected: [{ x: 0.5, y: 0.25 }, { x: -0.8, y: -0.6 }, { x: 0, y: 0 }],
    },
    'a drag to aim': {
      aiming: true,
      act(shake) {
        const { move, up } = finger(400, 150);
        shake();
        move(410, 145);
        up(410, 145);
      },
      expected: [['aim', expect.closeTo(-10 * 0.2 * (Math.PI / 180)), expect.closeTo(5 * 0.2 * (Math.PI / 180))]],
    },
    'a drag on the scale of the elevation': {
      aiming: true,
      act(shake) {
        const { move, up } = finger(...middleOf('raf-scale'));
        shake();
        move(32, 150);
        up(32, 150);
      },
      expected: [['aim', 0, expect.any(Number)], ['aim', 0, expect.any(Number)]],
    },
    'a press of a button that turns a little': {
      aiming: true,
      act(shake) {
        const { up } = finger(...middleOf('raf-right'));
        shake();
        up();
      },
      expected: [['aim', expect.closeTo(-0.5 * (Math.PI / 180)), 0]],
    },
    'opening the shell picker': {
      act(shake) {
        const { up } = finger(612, 372);
        shake();
        up();
        inputs.push(one('raf-picker').hidden);
      },
      expected: [false],
    },
  };

  /** What comes of it with the HUD so far away as the finger goes down, and after that; null for not at all. */
  function inputsOf(name: string, first: number | null, then: number | null): unknown[] {
    const { aiming = false, act } = SEQUENCES[name];
    hud.update({ ...view, phase: aiming ? 'aim' : 'move', canAim: aiming, canDrive: !aiming } as HudView);
    inputs = [];
    const shake = (at: number | null) => {
      shakeAt(at);
      const { left, top } = one('raf-fire').getBoundingClientRect();
      const away = at === null ? 0 : 6.9; // of 7.07 at most
      expect(Math.min(Math.abs(left - 700), Math.abs(top - 300))).toBeGreaterThanOrEqual(away);
    };
    shake(first);
    act(() => shake(then));
    hud.freeze(); // closes the picker
    hud.show();
    return inputs;
  }

  it.each(Object.keys(SEQUENCES))('the same comes of %s, wherever the HUD is', (name) => {
    const still = inputsOf(name, null, null);
    expect(still).toEqual(SEQUENCES[name].expected);
    for (const corner of CORNERS) {
      // To the last digit: the other phone is told of it.
      for (const [first, then] of [[corner, corner], [null, corner], [corner, null]]) expect(inputsOf(name, first, then)).toStrictEqual(still);
    }
  });

  /** Enough of WebAudio for a press to be heard; `tones` counts what is played. */
  function audio(): { tones: number } {
    const heard = { tones: 0 };
    const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} });
    const node = () => ({ gain: param(), frequency: param(), connect() {}, disconnect() {}, start() {}, stop() {} });
    vi.stubGlobal('AudioContext', class {
      state = 'running';
      sampleRate = 8;
      currentTime = 0;
      destination = node();
      createGain = node;
      createDynamicsCompressor = node;
      createBiquadFilter = node;
      createBufferSource = node;
      createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
      createOscillator = () => (heard.tones++, node());
      resume = () => Promise.resolve();
    });
    return heard;
  }

  it('clicks for a release just where the press acts, wherever the HUD is', () => {
    const heard = audio();
    const sound = createSound(page.root as unknown as HTMLElement);
    hud.update({ ...view, phase: 'move', canAim: false, canDrive: true } as HudView);
    // Just inside and just outside each edge of the button.
    const releases = [[700, 342], [699, 342], [784, 342], [785, 342], [742, 300], [742, 299], [742, 384], [742, 385]];
    const acted: number[] = [];
    const clicked: number[] = [];
    for (const corner of CORNERS) {
      for (const [x, y] of releases) {
        const before = [inputs.length, heard.tones];
        shakeAt(null);
        const { up } = finger(...middleOf('raf-end-move'));
        shakeAt(corner);
        up(x, y);
        acted.push(inputs.length - before[0]);
        clicked.push(heard.tones - before[1]);
      }
    }
    expect(acted).toEqual(CORNERS.flatMap(() => [1, 0, 1, 0, 1, 0, 1, 0]));
    expect(clicked).toEqual(acted);
    sound.dispose();
  });

  it('makes no click for a press that was dropped as something covered the HUD, nor for a finger that has none', () => {
    const heard = audio();
    const sound = createSound(page.root as unknown as HTMLElement);
    hud.update({ ...view, phase: 'move', canAim: false, canDrive: true } as HudView);
    /** What a release does and how often it clicks. */
    const outcome = (up: () => void) => {
      const before = [inputs.length, heard.tones];
      up();
      return [inputs.length - before[0], heard.tones - before[1]];
    };
    const press = () => finger(...middleOf('raf-end-move'));
    expect(outcome(press().up)).toEqual([1, 1]);

    const held = press();
    hud.block(true); // as another finger opens Settings
    expect(outcome(held.up)).toEqual([0, 0]);
    hud.block(false);

    const first = press();
    expect(outcome(finger(...middleOf('raf-shell'), 2).up)).toEqual([0, 1]);
    expect(one('raf-picker').hidden).toBe(false);
    expect(outcome(first.up)).toEqual([0, 0]);
    page.key('Escape');

    const owner = press();
    expect(outcome(finger(...middleOf('raf-end-move'), 2).up)).toEqual([0, 0]);
    expect(outcome(owner.up)).toEqual([1, 1]);
    sound.dispose();
  });
});

describe('the stylesheets over the HUD', () => {
  /** Whether the subject of a selector can be `.raf-hud` or something that it is in. */
  function isOverHud(selector: string): boolean {
    let bare = selector.trim();
    while (/\([^()]*\)/.test(bare)) bare = bare.replace(/(:[\w-]+)?\([^()]*\)/g, '');
    const steps = bare.replace(/\[[^\]]*\]/g, '').split(/\s*[>+~]\s*|\s+/).filter(Boolean);
    const subject = steps.at(-1) ?? '';
    if (subject.includes('::') || /^\d/.test(subject)) return false; // the latter: a step of keyframes
    const plain = subject.replace(/:[\w-]+/g, '');
    const tag = /^[a-z*]*/i.exec(plain)![0];
    const names: string[] = plain.slice(tag.length).match(/[.#][\w-]+/g) ?? [];
    if (names.includes('#ui')) return true;
    if (!['', '*', 'div', 'html', 'body'].includes(tag)) return false;
    if (!names.every((name) => ['.raf', '.raf-upright', '.raf-paused', '.raf-hud'].includes(name))) return false;
    // A `*` or a `div` under the HUD is something in it.
    return names.length > 0 || !steps.slice(0, -1).some((step) => step.includes('.raf-hud'));
  }
  const MOVES = /(?:^|;)\s*(?:-webkit-)?(transform|translate|scale|rotate|zoom|perspective|animation|animation-name)\s*:(?!\s*none\b)/;
  const movers = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .filter(([, selectors, body]) => MOVES.test(body) && selectors.split(/,(?![^()]*\))/).some(isOverHud))
    .map(([, selectors]) => selectors.trim());

  it('are seen to move what is over the HUD, and nothing else', () => {
    for (const selector of ['.raf-hud', '.raf-upright .raf-hud', '#ui > .raf', '.raf', 'body', '*', '.raf > *', '.raf-paused > .raf-hud:has(> .raf-pad)']) {
      expect(movers(`${selector} { color: red; transform: scale(1.1); }`), selector).toHaveLength(1);
    }
    for (const selector of ['.raf-hud *', '.raf-hud > .raf-centre', '.raf-hud ~ .raf-toasts', '.raf-hud::after', '.raf-tools']) {
      expect(movers(`${selector} { transform: scale(1.1); }`), selector).toEqual([]);
    }
  });

  it('give it and what it is in no transform of their own, which restingBounds() could not take off', () => {
    const page = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8') as string;
    expect(movers(page + sheet())).toEqual([]);
  });
});
