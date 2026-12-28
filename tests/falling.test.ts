import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Block, MAP_W, type Sim, type SimEvent, type UiHandlers } from '../src/contract';
import { startGame } from '../src/game/game';
import { HOLD_LIMIT } from '../src/game/hold';
import { createRenderer, type SceneRenderer } from '../src/render';
import { BoxTerrain } from '../src/render/boxes';
import { type FallFx, Falling, LARGE_COLLAPSE, PIECE_CAP } from '../src/render/collapse';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import type { TerrainView } from '../src/render/terrain';
import { VoxelTerrain } from '../src/render/voxels';
import { createDuel } from '../src/sim';
import { rubbleRng } from '../src/sim/collapse';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';
import { oldFarm } from './oldfield';
import { blastBuildings } from './town';

const seen = vi.hoisted(() => ({ handlers: null as unknown, sounds: [] as string[][] }));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({
    play: (events: { type: string }[]) => void seen.sounds.push(events.map((e) => e.type)),
    effect: () => {}, muted: () => false, setMuted: () => {},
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
  createUi: (_root: unknown, handlers: unknown) => {
    seen.handlers = handlers;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, updateHud: nothing, toast: nothing, hitBanner: nothing, showResult: nothing,
      showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing, stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

const FRAME = 1 / 60;

/** A downtown tower brought down by one blast. */
function tower() {
  const world = generateMap('downtown', mulberry32(2));
  const { cells } = world.buildings.reduce((a, b) => (b.cells.length > a.cells.length ? b : a));
  const x = cells.reduce((sum, c) => sum + (c % MAP_W) + 0.5, 0) / cells.length;
  const z = cells.reduce((sum, c) => sum + Math.floor(c / MAP_W) + 0.5, 0) / cells.length;
  return { world, blast: () => blastBuildings(world, world.buildings, { x, y: 3, z }, [], rubbleRng(2, 1)) };
}

describe('a building that comes down, with later bombs of the same tick on its rubble', () => {
  it('farm, seed 36: holds the match and shakes', () => {
    onTestFinished(oldFarm()); // its shots were aimed at these buildings
    const duel = createDuel({
      seed: 36, map: 'farm', playerVehicle: 'mangonel', playerShell: 'bomb1910', computerVehicle: 'howitzer', pvp: { computerShell: 'shell' },
    });
    const still = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
    const { state } = duel;
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    const show = (events: SimEvent[]) => {
      renderer.handle(events, state);
      renderer.frame(state, FRAME);
    };
    const shoot = (yaw: number, pitch: number) => {
      const { turn } = state;
      duel.endMove(turn);
      duel.setAim(turn, yaw, pitch);
      duel.fire(turn);
    };
    let fall: SimEvent[] = [];
    const told = structuredClone(state.terrain);
    for (const [yaw, pitch] of [[2.141273145552259, 0.25293176386505367], [Math.PI / 2, 1], [2.141273145552259, 0.25293176386505367]]) {
      shoot(yaw, pitch);
      const { turnNumber } = state;
      for (let i = 0; i < 2000 && state.turnNumber === turnNumber && fall.length === 0; i++) {
        const events = duel.step(FRAME, still);
        for (const e of events) {
          if (e.type === 'terrainChanged') e.cells.forEach((c, k) => [told.height[c], told.kind[c], told.crater[c]] = [e.height[k], e.kind[k], e.crater[k]]);
        }
        if (events.some((e) => e.type === 'collapse')) fall = events;
        else show(events);
      }
    }
    const cells = fall.flatMap((e) => (e.type === 'collapse' ? e.cells : []));
    expect(cells.filter((c) => state.terrain.crater[c])).toHaveLength(5);
    expect(told).toEqual(state.terrain); // the events tell all that comes to pass, one after the other
    const at = fall.findIndex((e) => e.type === 'collapse') - 1;
    const before = fall[at];
    expect(before.type === 'terrainChanged' && cells.every((c) => before.crater[before.cells.indexOf(c)] === 0)).toBe(true);
    renderer.handle(fall, state);
    expect(renderer.collapsing()).toBe(true);
    renderer.dispose();
  });
});

describe.each(['high', 'low'] as Quality[])('Falling, %s quality', (quality) => {
  function stage() {
    const { world, blast } = tower();
    const fx = { haze: vi.fn(), jolt: vi.fn() };
    const falling = new Falling(new Res(), fx as unknown as FallFx, quality);
    falling.load(world.terrain);
    const { crater, fallen } = blast();
    expect(fallen).toHaveLength(1);
    return {
      fx, falling, world, crater, fallen,
      dig: () => falling.dug(world.terrain, [...crater, ...fallen[0]]),
      drop: () => falling.collapse(world.terrain, fallen[0]),
    };
  }
  /** Plays to the end; seconds taken and most pieces seen. `each` looks at every frame. */
  function play(falling: Falling, each: () => void = () => {}): { seconds: number; most: number } {
    let seconds = 0;
    let most = 0;
    do {
      falling.update(FRAME);
      seconds += FRAME;
      each();
      most = Math.max(most, falling.live);
    } while (falling.live > 0 && seconds < 5);
    return { seconds, most };
  }

  it('a large collapse holds the match, stays within the cap, shakes, raises dust and is gone after it', () => {
    const { fx, falling, dig, drop } = stage();
    dig();
    expect(falling.collapsing).toBe(false);
    drop();
    expect(falling.collapsing).toBe(true); // before the first frame of it
    const { seconds, most } = play(falling);
    expect(most).toBe(PIECE_CAP[quality]);
    expect(seconds).toBeGreaterThan(1.2);
    expect(seconds).toBeLessThan(2);
    expect([falling.live, falling.collapsing]).toEqual([0, false]);
    expect(fx.jolt.mock.calls.length).toBeGreaterThan(3);
    expect(fx.haze.mock.calls.length).toBeGreaterThan(10);
    falling.update(1);
    expect(falling.live).toBe(0);
  });

  it('pieces only go down, and end on the new surface', () => {
    const { falling, world, dig, drop } = stage();
    dig();
    drop();
    const mesh = falling.root.children[0] as THREE.InstancedMesh;
    const m = new THREE.Matrix4();
    const heights = () => Array.from({ length: mesh.count }, (_, i) => (mesh.getMatrixAt(i, m), m.elements[13]));
    falling.update(0);
    let last = heights();
    for (let t = 0; t < 1.55; t += FRAME) {
      falling.update(FRAME);
      const now = heights();
      now.forEach((y, i) => expect(y).toBeLessThanOrEqual(last[i] + 0.35));
      last = now;
    }
    falling.update(FRAME * 4);
    for (const y of heights()) expect(y).toBeLessThan(Math.max(...world.ground) + 3.5); // a lump on the highest rubble
  });

  it('the columns of a crater alone fall without a hold', () => {
    const { fx, falling, world, fallen } = stage();
    for (const c of fallen[0]) {
      world.terrain.height[c] = 1;
      world.terrain.crater[c] = 1;
    }
    falling.dug(world.terrain, fallen[0]);
    expect(play(falling).most).toBeGreaterThan(0);
    expect(falling.collapsing).toBe(false);
    expect(fx.jolt).not.toHaveBeenCalled();
  });

  it('a part that a building loses falls without a hold, however large', () => {
    const { falling, world, fallen } = stage();
    const free = () => expect(falling.collapsing).toBe(false);
    falling.bite(world.terrain, fallen[0]);
    free(); // before the first frame of it
    expect(play(falling, free).most).toBe(PIECE_CAP[quality]);
    falling.bite(world.terrain, fallen[0]); // it is gone already
    expect([play(falling).most, falling.collapsing]).toEqual([0, false]);
  });

  it('a small collapse does not hold', () => {
    const { falling, world } = stage();
    falling.load(world.terrain);
    const cells = [100, 101, 102, 103];
    for (const c of cells) world.terrain.height[c] = 5;
    falling.load(world.terrain);
    for (const c of cells) world.terrain.height[c] = 3;
    falling.collapse(world.terrain, cells);
    expect(2 * cells.length).toBeLessThan(LARGE_COLLAPSE);
    expect(falling.collapsing).toBe(false);
    expect(play(falling).most).toBe(8);
  });

  it('is empty at once when it is cancelled or a match is loaded, before and during the fall', () => {
    for (const stop of ['cancel', 'load'] as const) {
      for (const frames of [0, 1, 30]) {
        const { falling, world, dig, drop } = stage();
        dig();
        drop();
        for (let i = 0; i < frames; i++) falling.update(FRAME);
        if (stop === 'cancel') falling.cancel();
        else falling.load(world.terrain);
        expect([falling.live, falling.collapsing]).toEqual([0, false]);
        falling.update(FRAME);
        expect(falling.live).toBe(0);
      }
    }
  });

  it('no facade, roof prop or cover shape is left on the rubble', () => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    const { world, blast } = tower();
    const view: TerrainView = quality === 'high' ? new VoxelTerrain(new Res()) : new BoxTerrain(new Res());
    view.load(world.terrain);
    const { crater, fallen } = blast();
    const cells = [...crater, ...fallen[0]];
    view.update(world.terrain, cells);
    for (let i = 0; i < 20; i++) view.animate(world.terrain, 0.1);
    for (const c of fallen[0]) {
      expect(world.terrain.kind[c]).toBe(Block.Rubble);
      expect(view.buildings.intact(world.terrain, c)).toBe(false);
      const top = view.surface(world.terrain, (c % MAP_W) + 0.5, Math.floor(c / MAP_W) + 0.5);
      expect(Math.abs(top - world.terrain.height[c])).toBeLessThanOrEqual(0.75);
    }
    vi.unstubAllGlobals();
  });
});

describe.each(['high', 'low'])('the game during a collapse, %s quality', (quality) => {
  let nextFrame: (time: number) => void;
  let now: number;
  const frames = (n: number, ms = 1000 / 60) => { for (let i = 0; i < n; i++) nextFrame((now += ms)); };

  beforeEach(() => {
    now = 0;
    seen.sounds = [];
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A real shot that brings a tower down, up to the frame of the collapse. */
  function bringDown() {
    const search = `?vehicle=abrams&enemy=abrams&shell=bomb1910&map=downtown&seed=19&q=${quality}`;
    const page = Object.assign(new EventTarget(), { location: { search } });
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', page.location);
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
    const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
    frames(5);
    sim.endMove();
    sim.setAim(Math.PI / 2, 0.3);
    sim.fire();
    for (let i = 0; i < 900 && !renderer.collapsing(); i++) frames(1);
    expect(renderer.collapsing()).toBe(true);
    return { sim, renderer, handlers: seen.handlers as UiHandlers, step: vi.spyOn(sim, 'step') };
  }

  it('holds the rules until the pieces are down, then goes on; the rumble is heard once', () => {
    const { sim, renderer, step } = bringDown();
    const before = JSON.stringify(sim.state);
    let n = 0;
    while (renderer.collapsing() && n < 600) {
      frames(1);
      n++;
    }
    expect(n / 60).toBeGreaterThan(0.6);
    expect(n / 60).toBeLessThan(2);
    expect(step).not.toHaveBeenCalled();
    expect(JSON.stringify(sim.state)).toBe(before);
    expect(seen.sounds.filter((types) => types.includes('collapse'))).toHaveLength(1);
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('goes on at the limit when the fall takes longer', () => {
    const { step } = bringDown();
    // On a slow device the fall takes longer than the limit allows.
    frames(HOLD_LIMIT * 5 - 1, 200);
    expect(step).not.toHaveBeenCalled();
    frames(3, 200);
    expect(step).toHaveBeenCalled();
  });

  it('ends at once on the way back to the title and for a new match', () => {
    for (const leave of ['quit', 'new'] as const) {
      const { renderer, handlers } = bringDown();
      frames(10);
      if (leave === 'quit') handlers.onQuit();
      else handlers.onStart('abrams', 'shell');
      expect(renderer.collapsing()).toBe(false);
      frames(2);
      expect(renderer.collapsing()).toBe(false);
    }
  });
});
