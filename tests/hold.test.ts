import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, Side, Sim, UiHandlers, VehicleId } from '../src/contract';
import { startGame } from '../src/game/game';
import { HOLD_LIMIT, SceneHold } from '../src/game/hold';
import type { SceneRenderer } from '../src/render';
import { Cutscenes } from '../src/render/cutscenes';
import { windUpOf } from '../src/render/firing';

/** What the stand-ins for the GPU and the overlay were last given. */
const seen = vi.hoisted(() => ({
  scene: null as unknown, camera: null as unknown, frames: 0, clears: 0,
  handlers: null as unknown, stick: { x: 0, y: 0 },
  /** The last HUD view, and every banner, toast, result and sound asked for. */
  hud: null as unknown, banners: [] as string[], toasts: [] as string[], results: [] as string[],
  sounds: [] as string[],
}));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({
    play: (events: { type: string }[]) => void seen.sounds.push(...events.map((e) => e.type)),
    effect: (name: string) => void seen.sounds.push(name),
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
    clear(): void {
      seen.clears++;
    }
    render(scene: unknown, camera: unknown): void {
      seen.scene = scene;
      seen.camera = camera;
      seen.frames++;
    }
  },
}));

vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, handlers: unknown) => {
    seen.handlers = handlers;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing,
      updateHud: (view: unknown) => (seen.hud = view),
      toast: (text: string) => void seen.toasts.push(text),
      hitBanner: (banner: { label: string }) => void seen.banners.push(banner.label),
      showResult: (winner: string) => void seen.results.push(winner),
      showError: nothing, setMuted: nothing, stick: () => seen.stick, paused: () => false,
    };
  },
}));

const FRAME = 1000 / 60; // ms

/** The two ways to a scene from a fixed match: the query of the page, and the aim of the shot. */
const SHOTS = {
  reflect: ['vehicle=howitzer&shell=beam&enemy=ballista&map=battlefield&seed=1', -0.012],
  rooster: ['vehicle=howitzer&shell=rooster&enemy=abrams&map=battlefield&seed=9', 0.247],
} as const;

let nextFrame: (time: number) => void;
let now: number;

/** Runs `n` frames of the game's own loop. */
function frames(n: number, ms = FRAME): void {
  for (let i = 0; i < n; i++) nextFrame((now += ms));
}

/** Starts the game on the given page, ready for the shot. */
function begin(query: string, quality = 'low') {
  const page = Object.assign(new EventTarget(), { location: { search: `?${query}&q=${quality}` } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
  frames(5);
  return { sim, renderer };
}

/** All between two frames: the camera is still in the top view when the beam is thrown back. */
function shoot(sim: Sim, pitch: number): void {
  sim.endMove();
  sim.setAim(1.571, pitch);
  sim.fire();
}

/** Starts the game and plays until the scene has begun. */
function open(name: keyof typeof SHOTS, quality = 'low', prepare: (sim: Sim) => void = () => {}) {
  const [query, pitch] = SHOTS[name];
  const { sim, renderer } = begin(query, quality);
  prepare(sim);
  // What the HUD showed before the shot.
  const old = structuredClone(seen.hud) as HudView;
  seen.banners.length = seen.toasts.length = seen.sounds.length = 0;
  shoot(sim, pitch);
  let before = objects(); // in the end with the pooled shot, which stays in the graph
  for (let i = 0; i < 1200 && !renderer.inScene(); i++) {
    before = objects();
    frames(1);
  }
  expect(renderer.inScene()).toBe(true);
  const added = [...objects()].filter((o) => !before.has(o));
  expect(added.length).toBeGreaterThan(5);
  return {
    sim, renderer, old, handlers: seen.handlers as UiHandlers, step: vi.spyOn(sim, 'step'),
    /** Objects of the scene that are still in the picture. */
    left: () => added.filter((o) => objects().has(o)).length,
  };
}

function objects(): Set<THREE.Object3D> {
  const all = new Set<THREE.Object3D>();
  (seen.scene as THREE.Scene).traverse((o) => void all.add(o));
  return all;
}

beforeEach(() => {
  now = 0;
  seen.stick = { x: 0, y: 0 };
  seen.hud = null;
  seen.banners = [];
  seen.toasts = [];
  seen.results = [];
  seen.sounds = [];
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SceneHold', () => {
  it('holds while a scene plays, for no longer than the limit, and anew for the next scene', () => {
    let playing = false;
    const hold = new SceneHold(() => playing);
    expect(hold.pass(1)).toBe(false);
    playing = true;
    expect(hold.on).toBe(true);
    expect(hold.pass(HOLD_LIMIT - 0.1)).toBe(true);
    expect(hold.pass(0.2)).toBe(false);
    expect([hold.on, hold.pass(1)]).toEqual([false, false]);
    playing = false;
    hold.pass(0.1);
    playing = true;
    expect(hold.pass(0.1)).toBe(true);
  });
});

describe.each(['reflect', 'rooster'] as const)('the game loop during the %s scene', (name) => {
  it('leaves the rules alone, then takes one normal step', () => {
    const { sim, renderer, step, left } = open(name);
    const before = JSON.stringify(sim.state);
    const drawn = seen.frames;
    let n = 0;
    while (renderer.inScene()) {
      frames(1);
      n++;
    }
    expect(n * FRAME).toBeGreaterThan(2000);
    expect(n * FRAME).toBeLessThan(3050);
    expect(seen.frames).toBe(drawn + n);
    expect(step).not.toHaveBeenCalled();
    expect(JSON.stringify(sim.state)).toBe(before);
    expect(left()).toBe(0);
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
    expect(step.mock.calls[0][0]).toBeCloseTo(FRAME / 1000, 6);
  });

  it('releases the match at the limit when the scene never reports its end', () => {
    const { renderer, step } = open(name);
    vi.spyOn(renderer, 'inScene').mockReturnValue(true);
    frames(Math.floor((HOLD_LIMIT * 1000) / FRAME) - 2);
    expect(step).not.toHaveBeenCalled();
    frames(4);
    expect(step.mock.calls.length).toBeGreaterThan(0);
    for (const [dt] of step.mock.calls) expect(dt).toBeCloseTo(FRAME / 1000, 6);
  });

  it('cuts the scene off at the limit on a very slow device', () => {
    const { renderer, step, left } = open(name);
    frames(HOLD_LIMIT * 5 - 1, 200);
    expect([renderer.inScene(), step.mock.calls.length]).toEqual([true, 0]);
    frames(2, 200);
    expect([renderer.inScene(), left()]).toEqual([false, 0]);
    expect(step).toHaveBeenCalled();
  });

  it('ends at once on the way back to the title, and the picture is blanked', () => {
    const { renderer, handlers, left } = open(name);
    frames(30);
    const { clears, frames: drawn } = seen;
    handlers.onQuit();
    expect([renderer.inScene(), left(), seen.clears]).toEqual([false, 0, clears + 1]);
    frames(5);
    expect(seen.frames).toBe(drawn);
  });

  it('ends at once for a new match, which runs from its first frame', () => {
    const { renderer, handlers, left } = open(name);
    frames(30);
    handlers.onStart('howitzer', 'shell');
    expect([renderer.inScene(), left()]).toEqual([false, 0]);
    const { sim } = (window as unknown as { __raf: { sim: Sim } }).__raf;
    const step = vi.spyOn(sim, 'step');
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('ends at once when the match is over', () => {
    const { sim, renderer, step, left } = open(name);
    frames(30);
    renderer.handle([{ type: 'over', winner: 'player' }], sim.state);
    expect([renderer.inScene(), left()]).toEqual([false, 0]);
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('ignores the controls that act on the match', () => {
    const { sim, renderer, handlers, step } = open(name);
    // As if the scene ran in the player's own turn, where the rules would accept all of these.
    sim.state.phase = 'move';
    const before = JSON.stringify(sim.state);
    seen.stick = { x: 1, y: 0 };
    const act = () => {
      handlers.onEndMove();
      handlers.onChangeShell('lance');
      handlers.onAimDelta(0.1, 0.1);
      handlers.onFire();
    };
    act();
    frames(20);
    act();
    sim.state.phase = 'aim';
    act();
    sim.state.phase = 'move';
    expect(JSON.stringify(sim.state)).toBe(before);
    expect(step).not.toHaveBeenCalled();

    while (renderer.inScene()) frames(1);
    act();
    expect(sim.state.phase).toBe('flight');
  });

  it.each(['high', 'low'])('is in the picture from its first frame, %s quality', (quality) => {
    const { sim, renderer } = open(name, quality);
    const foe = sim.state.computer;
    const spot = new THREE.Vector3();
    for (let i = 0; i < 60 && renderer.inScene(); i++) {
      const camera = seen.camera as THREE.PerspectiveCamera;
      expect(camera.isPerspectiveCamera).toBe(true);
      camera.updateMatrixWorld();
      expect(camera.position.distanceTo(spot.set(foe.x, foe.y + 1, foe.z))).toBeLessThan(15);
      spot.project(camera);
      expect(Math.max(Math.abs(spot.x), Math.abs(spot.y), Math.abs(spot.z))).toBeLessThan(1);
      frames(1);
    }
  });
});

const hud = () => seen.hud as HudView;
const heard = (name: string) => seen.sounds.filter((s) => s === name).length;
const fighter = (side: Side, view: HudView) => {
  const { id, hp, maxHp } = view[side];
  return { id, hp, maxHp };
};
/** The HUD shows what the rules say, for both sides. */
function expectTrueHud(sim: Sim): void {
  for (const side of ['player', 'computer'] as const) {
    expect(fighter(side, hud())).toEqual({ id: sim.state[side].id, hp: sim.state[side].hp, maxHp: sim.state[side].maxHp });
  }
}

/** Frames until `done`, at most a scene's worth. */
function until(done: () => boolean): number {
  let n = 0;
  for (; n < 300 && !done(); n++) frames(1);
  expect(done()).toBe(true);
  return n;
}

/** Frames from the shot until the machine has been loaded and lets go. */
function load(renderer: SceneRenderer): number {
  frames(1);
  expect(renderer.windingUp()).toBe(true);
  return 1 + until(() => !renderer.windingUp());
}

describe('what the game shows of a reflected beam', () => {
  it('waits for the beam to strike the barrier, then to come back', () => {
    const { sim, renderer, old } = open('reflect');
    expect(sim.state.player.hp).toBeLessThan(old.player.hp);
    expect(heard('fired')).toBe(1);
    const waiting = () => {
      expect(fighter('player', hud())).toEqual(fighter('player', old));
      expect(heard('damage')).toBe(0);
      expect(seen.banners).toEqual([]);
    };
    waiting();
    expect(heard('deflect')).toBe(0);
    const toBarrier = until(() => heard('deflect') > 0);
    waiting();
    let n = toBarrier;
    while (renderer.sceneAwaits() !== null) {
      waiting();
      frames(1);
      n++;
    }
    expect(n).toBeGreaterThan(toBarrier + 5);
    expect(renderer.inScene()).toBe(true);
    expectTrueHud(sim);
    expect(seen.banners).toEqual(['banner.reflect']);
    until(() => !renderer.inScene());
    frames(10);
    expect([heard('damage'), heard('deflect'), seen.banners.length]).toEqual([1, 1, 1]);
    expectTrueHud(sim);
  });

  it('keeps the runner as it was until the beam is back, then shows the bike', () => {
    const { sim, renderer, old } = open('reflect', 'low', (sim) => {
      // The HUD has to have shown the runner before the shot.
      Object.assign(sim.state.player, { id: 'runner', hp: 1, wheelsHit: [false, false, false, false] });
      sim.state.phase = 'move';
      frames(2);
    });
    expect([old.player.id, sim.state.player.id]).toEqual(['runner', 'runnerBike']);
    expect(hud().player.id).toBe('runner');
    expect(seen.toasts).toEqual([]);
    until(() => renderer.sceneAwaits() === null);
    expectTrueHud(sim);
    expect(seen.toasts).toHaveLength(1);
  });

  it('is shown at once when there is no scene', () => {
    vi.spyOn(Cutscenes.prototype, 'reflect').mockReturnValue(false);
    const { sim, renderer } = begin(SHOTS.reflect[0]);
    shoot(sim, SHOTS.reflect[1]);
    load(renderer);
    frames(1);
    expect(renderer.inScene()).toBe(false);
    expectTrueHud(sim);
    expect([heard('damage'), heard('deflect'), seen.banners.length]).toEqual([1, 0, 1]);
  });

  it('is shown at once when the limit cuts the scene off', () => {
    const { sim, renderer } = open('reflect');
    // A scene that never gets to its cues.
    vi.spyOn(Cutscenes.prototype, 'update').mockImplementation(() => {});
    until(() => !renderer.inScene());
    expectTrueHud(sim);
    expect([heard('damage'), seen.banners.length]).toEqual([1, 1]);
    frames(10);
    expect([heard('damage'), seen.banners.length]).toEqual([1, 1]);
  });

  it('is dropped by a quit, and the next match shows its own state', () => {
    const { renderer, handlers } = open('reflect');
    frames(5);
    handlers.onQuit();
    frames(200);
    handlers.onStart('howitzer', 'shell');
    frames(2);
    const { sim } = (window as unknown as { __raf: { sim: Sim } }).__raf;
    expect(renderer.inScene()).toBe(false);
    expectTrueHud(sim);
    expect([heard('damage'), heard('deflect'), seen.banners.length]).toEqual([0, 0, 0]);
  });

  it('that ends the match is shown as soon as the beam is fired, and then the result', () => {
    const { sim, renderer } = begin(SHOTS.reflect[0]);
    sim.state.player.hp = 1;
    frames(1);
    shoot(sim, SHOTS.reflect[1]);
    load(renderer);
    expect(hud()).toMatchObject({ phase: 'flight', player: { hp: 1 } });
    frames(1);
    expect([sim.state.winner, renderer.inScene()]).toEqual(['computer', false]);
    expectTrueHud(sim);
    expect(hud().player.hp).toBe(0);
    expect([heard('damage'), seen.banners.length]).toEqual([1, 1]);
    frames(200);
    expect(seen.results).toEqual(['computer']);
  });
});

describe('what the game shows of a rooster shot down', () => {
  it('waits for the burst', () => {
    const { renderer } = open('rooster');
    expect([seen.banners, heard('shotDown')]).toEqual([[], 0]);
    let n = 0;
    while (renderer.sceneAwaits() !== null) {
      expect([seen.banners, heard('shotDown')]).toEqual([[], 0]);
      frames(1);
      n++;
    }
    expect(n).toBeGreaterThan(5);
    expect([seen.banners, heard('shotDown')]).toEqual([['banner.blocked'], 1]);
    until(() => !renderer.inScene());
    frames(10);
    expect([seen.banners.length, heard('shotDown')]).toEqual([1, 1]);
  });
});

const CREWED: VehicleId[] = ['ballista', 'mangonel', 'trebuchet', 'howitzer', 'mortar'];
const CREWLESS: VehicleId[] = ['tiger2', 'abrams', 'runner', 'quarryback'];

/** Every shot in the picture stands where the rules have one; true if any is drawn. */
function shotDrawn(sim: Sim): boolean {
  return sim.state.projectiles.some(({ pos }) => [...objects()].some((o) => {
    if (o.position.x !== pos.x || o.position.y !== pos.y || o.position.z !== pos.z) return false;
    for (let up: THREE.Object3D | null = o; up; up = up.parent) if (!up.visible) return false;
    return true;
  }));
}

describe('the game loop while a machine is loaded', () => {
  describe.each(CREWED)('%s', (id) => {
    /** Follows a shot from its first frame to its release, and checks that it flies only then. */
    function follow(sim: Sim, renderer: SceneRenderer): void {
      expect(renderer.windingUp()).toBe(true);
      const start = JSON.stringify(sim.state);
      expect(sim.state.projectiles.length).toBeGreaterThan(0);
      let n = 1;
      while (renderer.windingUp()) {
        expect([heard('fired'), shotDrawn(sim), JSON.stringify(sim.state) === start]).toEqual([0, false, true]);
        frames(1);
        n++;
      }
      expect([heard('fired'), shotDrawn(sim), JSON.stringify(sim.state) === start]).toEqual([1, true, true]);
      expect(n * FRAME).toBeGreaterThan(1000);
      expect(n * FRAME).toBeLessThan(1600);
      expect(n * FRAME).toBeCloseTo(windUpOf(id) * 1000, -2);
      const at = sim.state.projectiles[0].pos;
      frames(1);
      expect(sim.state.projectiles[0].pos).not.toEqual(at);
      frames(30);
      expect(heard('fired')).toBe(1);
    }

    it.each(['high', 'low'])('of the player holds the match until the release, %s quality', (quality) => {
      const { sim, renderer } = begin(`vehicle=${id}&shell=shell&enemy=tiger2&map=battlefield&seed=1`, quality);
      const muzzle = () => sim.preview().points[0];
      sim.endMove();
      sim.setAim(1.571, 0.5);
      const from = muzzle();
      sim.fire();
      seen.sounds.length = 0;
      frames(1);
      expect(sim.state.projectiles[0].pos).toEqual(from);
      follow(sim, renderer);
    });

    it('of the computer does the same, also on slow frames', () => {
      const { sim, renderer } = begin(`vehicle=tiger2&shell=shell&enemy=${id}&map=battlefield&seed=3`);
      sim.state.turn = 'computer';
      sim.state.phase = 'aim';
      sim.state.computerShell = 'shell';
      seen.sounds.length = 0;
      for (let i = 0; i < 100 && sim.state.phase === 'aim'; i++) frames(1, 45);
      const [{ pos }] = sim.state.projectiles;
      const { computer: v } = sim.state;
      expect(Math.hypot(pos.x - v.x, pos.z - v.z)).toBeLessThan(3);
      follow(sim, renderer);
    });

    it.each(['quit', 'new match', 'match end', 'limit'])('is put away by a %s', (how) => {
      const { sim, renderer } = begin(`vehicle=${id}&shell=shell&enemy=tiger2&map=battlefield&seed=1`);
      frames(1);
      const before = objects();
      shoot(sim, 0.5);
      frames(20);
      expect(renderer.windingUp()).toBe(true);
      const crew = [...objects()].filter((o) => !before.has(o));
      expect(crew.length).toBeGreaterThan(2);
      const handlers = seen.handlers as UiHandlers;
      if (how === 'quit') handlers.onQuit();
      else if (how === 'new match') handlers.onStart(id, 'shell');
      else if (how === 'match end') renderer.handle([{ type: 'over', winner: 'player' }], sim.state);
      else frames(1, HOLD_LIMIT * 1000);
      expect(renderer.windingUp()).toBe(false);
      // The pooled shot stays in the graph; the crew does not.
      const people = crew.filter((o) => (o as THREE.Mesh).isMesh && o.parent?.children.length === 2);
      expect(people.length).toBeGreaterThan(1);
      const figures = new Set(people.map((o) => o.parent!));
      expect([...figures].filter((o) => objects().has(o) && o.scale.x !== 1 && o.visible).length).toBe(0);
      if (how === 'quit') return;
      const step = vi.spyOn((window as unknown as { __raf: { sim: Sim } }).__raf.sim, 'step');
      frames(1);
      expect(step).toHaveBeenCalled();
      if (how !== 'new match') expect(shotDrawn(sim)).toBe(true);
      expect(heard('fired')).toBe(how === 'new match' ? 0 : 1);
    });
  });

  describe.each(['player', 'computer'] as const)('has the camera on the machine of the %s', (side) => {
    /** Runs to the first frame of the wind-up, with the landing flag of an earlier shot up. */
    function fire(id: VehicleId = 'trebuchet') {
      const [vehicle, enemy] = side === 'player' ? [id, 'tiger2'] : ['tiger2', id];
      const { sim, renderer } = begin(`vehicle=${vehicle}&shell=shell&enemy=${enemy}&map=battlefield&seed=1`);
      const { player } = sim.state;
      renderer.handle([{ type: 'impact', pos: { x: player.x + 9, y: 3, z: player.z }, shell: 'shell', on: 'ground', radius: 1 }], sim.state);
      if (side === 'player') shoot(sim, 0.5);
      else {
        sim.endMove();
        Object.assign(sim.state, { turn: 'computer', phase: 'aim' });
      }
      for (let i = 0; i < 200 && !renderer.windingUp(); i++) frames(1);
      expect(renderer.windingUp()).toBe(true);
      return { sim, renderer };
    }
    const away = (sim: Sim) => {
      const v = sim.state[side];
      return (seen.camera as THREE.Camera).position.distanceTo(new THREE.Vector3(v.x, v.y + 2, v.z));
    };
    /** Marks drawn through everything: the flag and the arrow. */
    const marks = () => [...objects()].filter((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (!mat || mat.depthTest || o.renderOrder < 6) return false; // the sky is behind everything
      for (let up: THREE.Object3D | null = o; up; up = up.parent) if (!up.visible) return false;
      return true;
    }).length;

    it('from the first frame until just after the release, without the marks', () => {
      const { sim, renderer } = fire();
      const eye = (seen.camera as THREE.Camera).position.clone();
      const v = sim.state[side];
      // Beside the line of fire, not behind it.
      const across = (eye.x - v.x) * Math.cos(v.yaw) - (eye.z - v.z) * Math.sin(v.yaw);
      expect(Math.abs(across)).toBeGreaterThan(5);
      const still = () => (seen.camera as THREE.Camera).position.distanceTo(eye) < 0.5;
      while (renderer.windingUp()) {
        expect([still(), marks()]).toEqual([true, 0]);
        frames(1);
      }
      frames(12);
      expect([still(), marks(), renderer.windingUp()]).toEqual([true, 0, false]);
      expect(shotDrawn(sim)).toBe(true);
      frames(30);
      expect(still()).toBe(false);
      expect(marks()).toBeGreaterThan(0);
      if (side === 'computer') expect(away(sim)).toBeGreaterThan(20); // back behind the player
    });

    it.each(['match end', 'limit', 'quit', 'new match'])('and gives it back after a %s', (how) => {
      const { sim, renderer } = fire();
      frames(10);
      const handlers = seen.handlers as UiHandlers;
      if (how === 'match end') renderer.handle([{ type: 'over', winner: 'player' }], sim.state);
      else if (how === 'limit') frames(1, HOLD_LIMIT * 1000);
      else if (how === 'quit') handlers.onQuit();
      if (how === 'quit' || how === 'new match') handlers.onStart('trebuchet', 'shell');
      frames(2);
      expect(renderer.windingUp()).toBe(false);
      if (how === 'quit' || how === 'new match') {
        expect((seen.camera as THREE.OrthographicCamera).isOrthographicCamera).toBe(true);
        return;
      }
      const eye = (seen.camera as THREE.Camera).position.clone();
      frames(3);
      expect((seen.camera as THREE.Camera).position.distanceTo(eye)).toBeGreaterThan(0.05);
    });
  });

  it('keeps the close look at a vehicle struck by a beam for after the release', () => {
    const { sim, renderer } = begin('vehicle=howitzer&shell=beam&enemy=tiger2&map=battlefield&seed=1');
    shoot(sim, 0);
    const foe = sim.state.computer;
    expect(foe.hp).toBeLessThan(foe.maxHp);
    load(renderer);
    frames(8);
    const near = () => (seen.camera as THREE.Camera).position.distanceTo(new THREE.Vector3(foe.x, foe.y, foe.z)) < 15;
    expect(near()).toBe(false);
    frames(12);
    expect(near()).toBe(true);
  });

  it.each(CREWLESS)('%s is watched for a moment after its shot', (id) => {
    const { sim } = begin(`vehicle=${id}&shell=shell&enemy=ballista&map=battlefield&seed=1`);
    sim.endMove();
    sim.setAim(1.571, 0.5);
    frames(60);
    const eye = (seen.camera as THREE.Camera).position.clone();
    sim.fire();
    const moved = () => (seen.camera as THREE.Camera).position.distanceTo(eye);
    frames(11);
    expect(moved()).toBeLessThan(0.3); // no more than the shake
    frames(20);
    expect(moved()).toBeGreaterThan(1);
  });

  it.each(CREWLESS)('%s fires at once', (id) => {
    const { sim, renderer } = begin(`vehicle=${id}&shell=shell&enemy=ballista&map=battlefield&seed=1`);
    seen.sounds.length = 0;
    shoot(sim, 0.5);
    frames(1);
    expect([renderer.windingUp(), renderer.inScene(), heard('fired'), shotDrawn(sim)]).toEqual([false, false, 1, true]);
    const { x } = sim.state.projectiles[0].pos;
    frames(1);
    expect(sim.state.projectiles[0].pos.x).toBeGreaterThan(x);
  });

  it.each(['reflect', 'rooster'] as const)('and then the %s scene, each told once and in order', (name) => {
    const [query, pitch] = SHOTS[name];
    const { sim, renderer } = begin(query);
    seen.sounds.length = 0;
    shoot(sim, pitch);
    load(renderer);
    expect([seen.sounds.filter((s) => s !== 'phase'), renderer.inScene()]).toEqual([['fired'], false]);
    let scenes = 0;
    let was = false;
    for (let i = 0; i < 1200 && !(was && !renderer.inScene()); i++) {
      was = renderer.inScene();
      frames(1);
      if (renderer.inScene() && !was) scenes++;
      expect(renderer.windingUp()).toBe(false);
    }
    frames(5);
    expect(scenes).toBe(1);
    const told = seen.sounds.filter((s) => ['fired', 'beam', 'deflect', 'damage', 'blocked', 'shotDown'].includes(s));
    expect(told).toEqual(name === 'reflect' ? ['fired', 'beam', 'deflect', 'damage'] : ['fired', 'blocked', 'shotDown']);
    expectTrueHud(sim);
  });
});
