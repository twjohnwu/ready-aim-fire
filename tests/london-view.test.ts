// What is seen and heard of London beyond the rules: the clock tower that strikes each turn, the stripes where the
// drawbridge parts, and the buses that stand on it.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, type Sim, type SimEvent, type Terrain } from '../src/contract';
import { startGame } from '../src/game/game';
import { DrawbridgeView, RAISE_SECONDS } from '../src/render/drawbridge';
import { Dressing } from '../src/render/dressing';
import { bounds, KIT, roadVehicle, VEHICLE_PRESETS } from '../src/render/kit';
import { Res } from '../src/render/res';
import { THEMES } from '../src/render/themes';
import { createSim } from '../src/sim';
import { BUS, DECK, DRAWBRIDGE } from '../src/sim/maps/london';
import { OPEN_GROUND } from '../src/sim/terrain';
import { clashes } from './clashes';

const seen = vi.hoisted(() => ({ sounds: [] as string[], paused: false }));

vi.mock('../src/game/sound', async (original) => ({
  ...(await original<typeof import('../src/game/sound')>()),
  createSound: () => ({
    play: () => {},
    effect: (name: string) => void seen.sounds.push(name),
    burning: () => {},
    muted: () => false,
    setMuted: () => {},
  }),
}));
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
vi.mock('../src/ui', () => ({
  createUi: () => {
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, toast: nothing, showResult: nothing, showError: nothing, setMuted: nothing,
      awardNotice: nothing, showMap: nothing, updateHud: nothing, hitBanner: nothing,
      stick: () => ({ x: 0, y: 0 }), paused: () => seen.paused,
    };
  },
}));

const FRAME = 1000 / 60; // ms
let nextFrame: (time: number) => void;
let now = 0;
const frames = (n: number) => {
  for (let i = 0; i < n; i++) nextFrame((now += FRAME));
};

beforeEach(() => {
  now = 0;
  seen.sounds = [];
  seen.paused = false;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const cellOf = (x: number, z: number) => z * MAP_W + x;
const london = (seed = 1) => createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'london', seed });

function begin(): Sim {
  const page = Object.assign(new EventTarget(), { location: { search: '?vehicle=abrams&enemy=abrams&shell=lance&seed=1&map=london&q=low' } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  const { sim } = (page as unknown as { __raf: { sim: Sim } }).__raf;
  frames(3);
  return sim;
}

/** Plays on, the player shooting at nothing, until `done`. */
function until(sim: Sim, done: () => boolean): void {
  for (let n = 0; !done(); n++) {
    if (n > 20_000) throw new Error('condition not reached');
    const { state } = sim;
    if (state.turn === 'player' && state.phase === 'move') {
      sim.endMove();
      sim.setAim(Math.PI, 0.3);
      sim.fire();
    }
    frames(1);
  }
}

describe('the clock tower', () => {
  const strikes = () => seen.sounds.filter((s) => s.startsWith('strike') || s.startsWith('toll'));

  it('strikes once as each turn begins, high for the first seat and low for the other, with no bell on the field', () => {
    expect(THEMES.london.tolls).toBe('clock');
    const sim = begin();
    expect(sim.state.landmarks?.bell).toBeUndefined();
    expect(strikes()).toEqual(['strikeHigh']);
    until(sim, () => sim.state.turnNumber === 4);
    frames(2);
    expect(strikes()).toEqual(['strikeHigh', 'strikeLow', 'strikeHigh', 'strikeLow']);
    expect(seen.sounds).not.toContain('clang');
  });

  it('does not strike while the game is paused, as the bell does not toll', () => {
    seen.paused = true;
    begin();
    frames(60);
    expect(strikes()).toEqual([]);
  });

  it('is deeper than the bell, still under a second, and the second of two comes after the first', async () => {
    const sources: { at: number; until: number; pitch?: number }[] = [];
    const param = (hear: (value: number) => void = () => {}) => ({
      value: 0, setValueAtTime: hear, exponentialRampToValueAtTime: () => {}, linearRampToValueAtTime: () => {},
      setTargetAtTime: () => {}, cancelScheduledValues: () => {},
    });
    const node = () => {
      const source: (typeof sources)[number] = { at: 0, until: 0 };
      return {
        type: '', buffer: null, gain: param(), frequency: param((hz) => (source.pitch ??= hz)),
        connect: () => {}, disconnect: () => {},
        start(at = 0) {
          source.at = at;
          sources.push(source);
        },
        stop: (at: number) => void (source.until = at),
      };
    };
    const audio = {
      state: 'running', sampleRate: 8, currentTime: 0, destination: {},
      createOscillator: node, createBufferSource: node, createGain: node, createBiquadFilter: node, createDynamicsCompressor: node,
      createBuffer: () => ({ getChannelData: () => new Float32Array(8) }),
    };
    const page = new EventTarget();
    vi.stubGlobal('window', page);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('AudioContext', function () {
      return audio;
    });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
    const { createSound } = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
    const sound = createSound();
    page.dispatchEvent(new Event('click'));
    const heard = (name: 'tollHigh' | 'tollLow' | 'strikeHigh' | 'strikeLow') => {
      audio.currentTime += 10; // nothing of before still rings
      const from = sources.length;
      sound.effect(name);
      return sources.slice(from);
    };
    const pitch = (list: typeof sources) => Math.max(...list.map((s) => s.pitch!));
    const [bellLow, high, low] = [heard('tollLow'), heard('strikeHigh'), heard('strikeLow')];
    expect(pitch(high)).toBeLessThan(pitch(bellLow));
    expect(pitch(low)).toBeLessThan(pitch(high));
    expect(Math.max(...high.map((s) => s.until - s.at))).toBeLessThan(1);
    const from = sources.length;
    sound.effect('strikeHigh'); // at once after the low one
    expect(sources[from].at).toBeGreaterThanOrEqual(low[0].until);
  });
});

describe('the stripes of the closed drawbridge', () => {
  function bridge() {
    const { state } = london();
    const res = new Res();
    const view = new DrawbridgeView(res, { glow: { sprite: () => {} } } as never);
    const shown = view.load(state);
    view.root.updateMatrixWorld(true);
    const stripes = () => view.root.getObjectsByProperty('name', 'hazard');
    const isSeen = (node: THREE.Object3D): boolean => node.visible && (node.parent === null || isSeen(node.parent));
    const run = (seconds: number) => {
      view.update(seconds);
      view.root.updateMatrixWorld(true);
    };
    return { state, view, res, shown, stripes, isSeen, run };
  }

  it('lie along both hinge lines and on both sides of the middle seam, across the whole deck', () => {
    const { stripes, isSeen, res } = bridge();
    expect(stripes().map(isSeen)).toEqual([true, true]);
    const [west, east] = DRAWBRIDGE;
    const middle = (west + east + 1) / 2;
    const spans = stripes().flatMap((node) => {
      const position = (node.children[0] as THREE.Mesh).geometry.getAttribute('position');
      const at = new THREE.Vector3();
      const all = Array.from({ length: position.count }, (_, i) => at.fromBufferAttribute(position, i).applyMatrix4(node.matrixWorld).clone());
      for (const [from, to] of [[west, west + 1], [middle - 1, middle + 1], [east, east + 1]]) {
        const here = all.filter((p) => p.x >= from - 1e-6 && p.x <= to + 1e-6);
        if (here.length === 0) continue;
        expect([Math.min(...here.map((p) => p.z)), Math.max(...here.map((p) => p.z))]).toEqual([DECK[0], DECK[1] + 1]);
      }
      const box = new THREE.Box3().setFromPoints(all);
      expect(all.every((p) => p.x < west + 1 || p.x > east || Math.abs(p.x - middle) < 1)).toBe(true);
      return [[box.min.x, box.max.x]];
    });
    expect(spans.sort((a, b) => a[0] - b[0])).toEqual([[west, middle], [middle, east + 1]]);
    res.dispose();
  });

  it('are gone while the halves are up, back when they are down, and gone for good from a fallen half', () => {
    const { view, shown, stripes, isSeen, run, state, res } = bridge();
    view.handle({ type: 'bridgeOpened', boat: state.drawbridge!.boat.places[0] } as SimEvent, shown as Terrain);
    run(RAISE_SECONDS / 2);
    expect(stripes().map(isSeen)).toEqual([false, false]);
    view.handle({ type: 'bridgeClosed' } as SimEvent, shown);
    run(RAISE_SECONDS);
    expect(stripes().map(isSeen)).toEqual([true, true]);
    const { span } = state.drawbridge!.halves[0];
    view.handle({ type: 'spanFell', cells: [...state.spans![span].cells] } as SimEvent, shown);
    run(0.1);
    expect(stripes().map(isSeen)).toEqual([false, true]);
    res.dispose();
  });
});

describe('the buses', () => {
  const columns = ({ kind, height }: Terrain) => [...kind.keys()].filter((cell) => kind[cell] === Block.Brick && height[cell] === OPEN_GROUND + 2);

  it.each(['low', 'high'] as const)('each have a model in place of their columns, in %s quality', (quality) => {
    expect(THEMES.london.stands).toEqual({ [Block.Brick]: 'bus' });
    for (let seed = 1; seed <= 20; seed++) {
      const { state } = london(seed);
      const res = new Res();
      const dressing = new Dressing(res, quality);
      const bare = dressing.load(state, undefined);
      const cells = columns(state.terrain);
      expect([...bare].sort((a, b) => a - b), `seed ${seed}`).toEqual(cells);
      const models = dressing.root.children;
      expect(models.map(({ name }) => name), `seed ${seed}`).toEqual(Array(cells.length / (BUS.long * BUS.wide)).fill('bus'));
      for (const model of models) {
        const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
        expect(size.x).toBeLessThanOrEqual(BUS.long);
        expect(size.z).toBeLessThanOrEqual(BUS.wide);
        expect(size.y).toBeCloseTo(2);
        expect(model.position.y).toBe(OPEN_GROUND); // on the deck, also at the side of the bridge
      }
      res.dispose();
    }
  });

  it('are two when they touch', () => {
    const { state } = london();
    const { kind, height } = state.terrain;
    for (const cell of columns(state.terrain)) [kind[cell], height[cell]] = [Block.Stone, OPEN_GROUND];
    // Side by side, one a row further down: one run of columns.
    for (const [x0, z0] of [[13, 15], [17, 16]]) {
      for (let z = z0; z < z0 + BUS.wide; z++) {
        for (let x = x0; x < x0 + BUS.long; x++) [kind[cellOf(x, z)], height[cellOf(x, z)]] = [Block.Brick, OPEN_GROUND + 2];
      }
    }
    const res = new Res();
    const dressing = new Dressing(res, 'high');
    dressing.load(state, undefined);
    expect(dressing.root.children.map(({ position }) => [position.x, position.z])).toEqual([[15, 16], [19, 17]]);
    res.dispose();
  });

  it('are darkened when damaged, clipped when a part is gone, and none is left once its building is', () => {
    const { state } = london();
    const { terrain } = state;
    const res = new Res();
    const dressing = new Dressing(res, 'high');
    dressing.load(state, undefined);
    const count = dressing.root.children.length;
    const xs = columns(terrain);
    const first = [0, 1, 2, 3].flatMap((dx) => [xs[0] + dx, xs[0] + MAP_W + dx]);
    const cracked = new Set(first);
    const update = () => dressing.update(terrain, { isCut: () => false, isCracked: (cell) => cracked.has(cell) }, 0);
    update();
    const stages = () => dressing.root.children.map(({ userData }) => userData.stage as string).filter((s) => s !== 'whole');
    expect(stages()).toEqual(['cracked']);
    terrain.kind[first[0]] = Block.Rubble;
    cracked.delete(first[0]);
    update();
    expect(stages()).toEqual(['bitten']);
    for (const cell of first) terrain.kind[cell] = Block.Rubble;
    cracked.clear();
    update();
    expect(dressing.root.children).toHaveLength(count - 1);
    // A span that falls takes the rest into the river.
    for (const cell of xs) terrain.kind[cell] = Block.Water;
    update();
    expect(dressing.root.children).toHaveLength(0);
    res.dispose();
  });

  it('have a light panel on the roof, seen from above, and no faces that flicker', () => {
    for (const fine of [true, false]) {
      const bus = roadVehicle({ ...VEHICLE_PRESETS.bus, length: BUS.long, width: BUS.wide, height: 2, hatch: 0xf4f4ee }, fine);
      expect(clashes(bus)).toEqual([]);
      const { max } = bounds(bus);
      const top = bus.parts.filter((p) => p.y1 === max.y);
      expect(top).toHaveLength(1);
      expect(top[0].x1 - top[0].x0).toBeGreaterThan(1);
      expect(top[0].roof).not.toEqual(KIT.bus.build(fine).parts.find((p) => p.y1 === 3)!.roof);
    }
  });
});

// The airport has the most such models at once, so the cache of their looks is measured there.
describe('the look of a model', () => {
  it('is worked out again only once damage or a change of the terrain comes to its cells', () => {
    const { state } = createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'airport', seed: 1 });
    const { terrain } = state;
    const res = new Res();
    const dressing = new Dressing(res, 'high');
    const bare = dressing.load(state, undefined);
    const models = () => [...dressing.root.children];
    const draw = vi.spyOn(Dressing.prototype as unknown as { draw: () => void }, 'draw');
    const cracked = new Set<number>();
    let cut = false;
    const frames = (n: number) => {
      draw.mockClear();
      for (let i = 0; i < n; i++) dressing.update(terrain, { isCut: () => cut, isCracked: (cell) => cracked.has(cell) }, 1 / 60);
      return draw.mock.calls.length;
    };
    expect(models()).toHaveLength(24);
    expect(frames(1)).toBe(24);
    expect(frames(60)).toBe(0);
    // Cut down for the camera and back: seen in every frame, with nothing worked out.
    cut = true;
    expect([frames(1), models().some((model) => model.visible)]).toEqual([0, false]);
    cut = false;
    expect([frames(1), models().every((model) => model.visible)]).toEqual([0, true]);

    const before = models();
    cracked.add(bare[0]);
    expect(frames(1)).toBe(1);
    const hit = models().filter((model) => !before.includes(model));
    expect(hit.map(({ userData }) => userData.stage)).toEqual(['bitten']);
    expect(frames(60)).toBe(0);

    cracked.clear();
    terrain.kind[bare[0]] = Block.Rubble;
    expect(frames(1)).toBe(1);
    expect(models()).not.toContain(hit[0]);
    expect(frames(60)).toBe(0);
    res.dispose();
  });
});
