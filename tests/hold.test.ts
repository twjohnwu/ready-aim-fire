import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MUZZLE_SPEED, type HudView, type Side, type Sim, type UiHandlers, type Vec3, type VehicleId } from '../src/contract';
import { LOST_TURN_HOLD, startGame } from '../src/game/game';
import { HOLD_LIMIT, SceneHold } from '../src/game/hold';
import { t } from '../src/i18n';
import type { SceneRenderer } from '../src/render';
import { Cutscenes } from '../src/render/cutscenes';
import { Effects } from '../src/render/effects';
import { windUpOf } from '../src/render/firing';
import { direction, solvePitch } from '../src/sim/ballistics';
import { bodyCentre } from '../src/sim/hit';
import { aimAt } from './helpers';
import { oldField } from './oldfield';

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
    drive: (side: string, motion: unknown) => void (motion === 'skid' && seen.sounds.push(`skid ${side}`)),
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
      showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing, stick: () => seen.stick, paused: () => false,
    };
  },
}));

const FRAME = 1000 / 60; // ms

/** The ways to a scene from a fixed match: the query of the page, and the aim of the shot. */
const SHOTS = {
  reflect: ['vehicle=howitzer&shell=beam&enemy=ballista&map=battlefield&seed=1', -0.012],
  rooster: ['vehicle=howitzer&shell=rooster&enemy=abrams&map=battlefield&seed=2', 0.247],
  shotDown: ['vehicle=howitzer&shell=shell&enemy=abrams&map=battlefield&seed=1', 0.247],
  dodge: ['vehicle=howitzer&shell=shell&enemy=mortar&map=battlefield&seed=1', 0.24],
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
  oldField();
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

describe.each(['reflect', 'rooster', 'shotDown', 'dodge'] as const)('the game loop during the %s scene', (name) => {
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
    expect(seen.toasts).toHaveLength(2); // the shields are down, and the bike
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

describe('what the game shows of another shell shot down, and of a dodge', () => {
  it.each([['shotDown', 'downed', 'blocked'], ['dodge', 'missed', 'dodged']] as const)('%s waits for its cue', (name, cue, type) => {
    const { renderer } = open(name);
    let n = 0;
    while (renderer.sceneAwaits() !== null) {
      expect([renderer.sceneAwaits(), seen.banners, heard(type)]).toEqual([cue, [], 0]);
      frames(1);
      n++;
    }
    expect(n).toBeGreaterThan(20);
    expect([seen.banners, heard(type), renderer.inScene()]).toEqual([[`banner.${type}`], 1, true]);
    until(() => !renderer.inScene());
    frames(10);
    expect([seen.banners.length, heard(type)]).toEqual([1, 1]);
  });

  it('has nothing of the rooster in the sound of a shell', () => {
    const { renderer } = open('shotDown');
    until(() => !renderer.inScene());
    expect(heard('shotDown')).toBe(0);
  });

  it('is told once, without the rooster, when the limit cuts the scene off', () => {
    const { renderer } = open('shotDown');
    vi.spyOn(Cutscenes.prototype, 'update').mockImplementation(() => {});
    until(() => !renderer.inScene());
    frames(5);
    expect([heard('blocked'), heard('shotDown'), seen.banners.length]).toEqual([1, 0, 1]);
  });

  it('skids as the vehicle slips aside, once', () => {
    const { renderer } = open('dodge');
    expect(heard('skid computer')).toBe(0);
    until(() => heard('skid computer') > 0);
    expect(renderer.sceneAwaits()).toBe('missed');
    until(() => !renderer.inScene());
    expect([heard('skid computer'), heard('skid player')]).toEqual([1, 0]);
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
      renderer.handle([{ type: 'impact', pos: { x: player.x + 9, y: 3, z: player.z }, shell: 'shell', on: 'ground', radius: 1, by: 'player' }], sim.state);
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

/** The shells with an instant kill, and who fires each. */
const KILLS = { lance: 'ballista', boulder: 'trebuchet', rooster: 'howitzer' } as const;
type Killer = keyof typeof KILLS;
const KILLERS = Object.keys(KILLS) as Killer[];

describe.each(KILLERS)('an instant kill by the %s', (shell) => {
  interface Setup { kills?: boolean; quality?: string; enemy?: VehicleId; high?: boolean; prepare?: (sim: Sim) => void }

  /**
   * Hits the computer with the shell and plays until the scene begins or the shot is over. The kill is
   * forced where the rules put it when they roll it at the launch: in the shot's own `proc`.
   */
  function hit({ kills = true, quality = 'low', enemy = 'tiger2', high = false, prepare }: Setup = {}) {
    const { sim, renderer } = begin(`vehicle=${KILLS[shell]}&shell=${shell}&enemy=${enemy}&map=battlefield&seed=3`, quality);
    prepare?.(sim);
    frames(1);
    const old = structuredClone(hud());
    seen.banners.length = seen.toasts.length = seen.sounds.length = 0;
    const filmed = vi.spyOn(Cutscenes.prototype, 'kill');
    sim.endMove();
    aimAt(sim);
    if (high) sim.setAim(sim.state.player.yaw, solvePitch(sim.state.player, bodyCentre(sim.state.computer), true));
    sim.fire();
    for (const p of sim.state.projectiles) p.proc = kills;
    let before = objects();
    for (let i = 0; i < 1500 && !renderer.inScene() && sim.state.turn === 'player' && !sim.state.winner; i++) {
      before = objects();
      frames(1);
    }
    const added = [...objects()].filter((o) => !before.has(o));
    return {
      sim, renderer, old, handlers: seen.handlers as UiHandlers, step: vi.spyOn(sim, 'step'), added,
      left: () => added.filter((o) => objects().has(o)).length,
      shot: () => filmed.mock.calls[0][0],
    };
  }

  /** Nothing on the HUD, to the ear or on the result screen tells of the hit. */
  function expectSecret(old: HudView): void {
    expect(fighter('computer', hud())).toEqual(fighter('computer', old));
    expect(hud().phase).toBe('flight');
    expect([heard('impact'), heard('damage'), seen.banners, seen.toasts, seen.results]).toEqual([0, 0, [], [], []]);
  }
  /** Each part of it has been told exactly once. */
  function expectTold(sim: Sim): void {
    expectTrueHud(sim);
    expect(hud()).toMatchObject({ phase: 'over', computer: { hp: 0 } });
    expect([heard('impact'), heard('damage'), heard('over'), seen.banners]).toEqual([1, 1, 1, ['banner.kill']]);
  }

  it('plays its scene, and the match waits for that', () => {
    const { sim, renderer, step, left, added } = hit();
    expect([renderer.inScene(), sim.state.winner]).toEqual([true, 'player']);
    expect(added.length).toBeGreaterThan(5);
    let n = 0;
    for (; renderer.inScene(); n++) frames(1);
    expect(n * FRAME).toBeGreaterThan(2500);
    expect(n * FRAME).toBeLessThan(3050);
    expect(step).not.toHaveBeenCalled();
    expect(left()).toBe(0);
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('gets no scene when the same hit does not kill', () => {
    const { sim, renderer } = hit({ kills: false });
    expect([renderer.inScene(), sim.state.winner]).toEqual([false, null]);
    expect(sim.state.computer.hp).toBeLessThan(sim.state.computer.maxHp);
    expect(vi.mocked(Cutscenes.prototype.kill)).not.toHaveBeenCalled();
    expectTrueHud(sim);
  });

  it('is told at the cue, and the result comes after the scene', () => {
    const { sim, renderer, old } = hit();
    let n = 0;
    for (; renderer.sceneAwaits() !== null; n++) {
      expect(renderer.sceneAwaits()).toBe('killed');
      expectSecret(old);
      frames(1);
    }
    expect(n * FRAME).toBeGreaterThan(500);
    expect(renderer.inScene()).toBe(true);
    expectTold(sim);
    for (; renderer.inScene(); ) {
      expect(seen.results).toEqual([]);
      frames(1);
    }
    frames(60);
    expect(seen.results).toEqual([]);
    frames(120);
    expect(seen.results).toEqual(['player']);
    expectTold(sim);
  });

  it('shows the final explosion in the scene and once only', () => {
    const { renderer } = hit();
    const explode = vi.spyOn(Effects.prototype, 'explode');
    const plain = [vi.spyOn(Effects.prototype, 'lightPillar'), vi.spyOn(Effects.prototype, 'meteor'), vi.spyOn(Effects.prototype, 'flock')];
    until(() => renderer.sceneAwaits() === null);
    const large = () => explode.mock.calls.filter(([, radius]) => radius === 6).length;
    until(() => !renderer.inScene());
    frames(120);
    expect(large()).toBe(1);
    for (const effect of plain) expect(effect).not.toHaveBeenCalled();
  });

  it('shows the plain effect and the result when there is no scene', () => {
    vi.spyOn(Cutscenes.prototype, 'kill').mockReturnValue(false);
    const plain = vi.spyOn(Effects.prototype, ({ lance: 'lightPillar', boulder: 'meteor', rooster: 'flock' } as const)[shell]);
    const { sim, renderer } = hit();
    expect(renderer.inScene()).toBe(false);
    expect(plain).toHaveBeenCalledTimes(1);
    expectTold(sim);
    frames(200);
    expect(seen.results).toEqual(['player']);
  });

  it.each([0, 100])('loses nothing when the limit cuts the scene off after %i frames', (played) => {
    const { sim, renderer, left } = hit();
    frames(played);
    vi.spyOn(Cutscenes.prototype, 'update').mockImplementation(() => {});
    until(() => !renderer.inScene());
    expect(left()).toBe(0);
    expectTold(sim);
    frames(200);
    expect(seen.results).toEqual(['player']);
    expectTold(sim);
  });

  it.each([10, 130])('quit after %i frames cuts the scene short and keeps the result', (played) => {
    const { sim, renderer, handlers, step, left } = hit();
    frames(played);
    handlers.onQuit();
    expect([renderer.inScene(), left()]).toEqual([false, 0]);
    expectTold(sim);
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
    frames(200);
    expect(seen.results).toEqual(['player']);
    expectTold(sim);
  });

  it('is dropped by a new match, which shows its own state and runs at once', () => {
    const { renderer, handlers, left } = hit();
    frames(10);
    handlers.onStart('howitzer', 'shell');
    expect([renderer.inScene(), left()]).toEqual([false, 0]);
    const { sim } = (window as unknown as { __raf: { sim: Sim } }).__raf;
    const step = vi.spyOn(sim, 'step');
    frames(200);
    expect(step).toHaveBeenCalled();
    expectTrueHud(sim);
    expect([heard('impact'), heard('damage'), seen.banners, seen.results]).toEqual([0, 0, [], []]);
  });

  it('keeps the runner as it was until the cue, then takes it apart, shows the bike and goes on', () => {
    const { sim, renderer, old } = hit({ enemy: 'runner' });
    expect([old.computer.id, sim.state.computer.id, sim.state.winner]).toEqual(['runner', 'runnerBike', null]);
    while (renderer.sceneAwaits() === 'killed') {
      expectSecret(old);
      frames(1);
    }
    expect(renderer.sceneAwaits()).toBe('split');
    while (renderer.sceneAwaits() !== null) {
      expect(fighter('computer', hud())).toEqual(fighter('computer', old));
      expect([seen.banners, seen.toasts]).toEqual([['banner.kill'], []]);
      frames(1);
    }
    expectTrueHud(sim);
    expect([seen.banners, seen.toasts.length]).toEqual([['banner.kill'], 1]);
    until(() => !renderer.inScene());
    frames(200);
    expect(seen.results).toEqual([]);
    expect(sim.state.turn).toBe('computer');
  });

  it.each([['high', false], ['low', false], ['high', true], ['low', true]] as const)(
    'has the target and the shot in the picture, %s quality, high arc %s', (quality, high) => {
      const { sim, renderer, added, shot } = hit({ quality, high });
      const foe = sim.state.computer;
      const { pos, vel } = shot();
      if (high) expect(vel.y).toBeLessThan(-12);
      const flying = added.find((o) => o.rotation.order === 'YXZ')!;
      const onScreen = ({ x, y, z }: Vec3) => {
        const camera = seen.camera as THREE.PerspectiveCamera;
        expect(camera.isPerspectiveCamera).toBe(true);
        camera.updateMatrixWorld();
        const at = new THREE.Vector3(x, y, z).project(camera);
        expect(Math.max(Math.abs(at.x), Math.abs(at.y), Math.abs(at.z))).toBeLessThan(0.97);
      };
      const away = () => flying.position.distanceTo(new THREE.Vector3(pos.x, pos.y, pos.z));
      const first = away();
      expect(first).toBeGreaterThan(3);
      let last = first;
      while (renderer.sceneAwaits() !== null) {
        for (const up of [0, 1, 2]) onScreen({ x: foe.x, y: foe.y + up, z: foe.z });
        onScreen(flying.position);
        // Straight in; the rooster then pecks where it struck until its flock has done its work.
        expect(away()).toBeLessThanOrEqual(last < 0.4 ? 0.4 : last);
        last = away();
        frames(1);
      }
      expect(last).toBeLessThan(0.4);
    },
  );

  it('follows the loading of the machine, each told once and in order', () => {
    const { sim, renderer } = begin(`vehicle=${KILLS[shell]}&shell=${shell}&enemy=tiger2&map=battlefield&seed=1`);
    seen.sounds.length = 0;
    sim.endMove();
    aimAt(sim);
    sim.fire();
    sim.state.projectiles[0].proc = true;
    load(renderer);
    let scenes = 0;
    for (let i = 0, was = false; i < 1200 && seen.results.length === 0; i++) {
      frames(1);
      if (renderer.inScene() && !was) scenes++;
      was = renderer.inScene();
      expect(renderer.windingUp()).toBe(false);
    }
    expect([scenes, seen.results]).toEqual([1, ['player']]);
    expect(seen.sounds.filter((s) => s !== 'phase' && s !== 'shield')).toEqual(['fired', 'impact', 'procEffect', 'damage', 'over']);
  });
});

describe('an instant kill', () => {
  it('films only the first killing pellet of a volley', () => {
    const { sim, renderer } = begin('vehicle=mangonel&shell=lance&enemy=runner&map=battlefield&seed=1');
    const filmed = vi.spyOn(Cutscenes.prototype, 'kill');
    const plain = vi.spyOn(Effects.prototype, 'lightPillar');
    sim.endMove();
    aimAt(sim);
    sim.fire();
    // One pellet for the runner, and one for the bike it leaves, held back so that it comes later.
    const { state } = sim;
    state.projectiles.length = 2;
    const [first, second] = state.projectiles;
    first.proc = second.proc = true;
    const { yaw, pitch } = state.player;
    const { x: vx, y: vy, z: vz } = direction(yaw, pitch); // without the spread
    first.vel = { x: vx * MUZZLE_SPEED, y: vy * MUZZLE_SPEED, z: vz * MUZZLE_SPEED };
    second.pos = { ...second.pos, y: 60 };
    second.vel = { x: 0, y: 0, z: 0 };
    until(() => renderer.inScene());
    expect(state.computer.id).toBe('runnerBike');
    until(() => !renderer.inScene());
    const { x, y, z } = bodyCentre(state.computer);
    second.pos = { x: x - 4, y, z };
    second.vel = { x: 20, y: 0.5, z: 0 };
    let scenes = 0;
    for (let i = 0; i < 300 && seen.results.length === 0; i++) {
      frames(1);
      if (renderer.inScene()) scenes++;
    }
    expect(seen.results).toEqual(['player']);
    expect([scenes, filmed.mock.calls.length, plain.mock.calls.length]).toEqual([0, 1, 1]);
    expectTrueHud(sim);
  });

  it('of the player by the computer is filmed as well', () => {
    const { sim, renderer } = begin('vehicle=tiger2&shell=shell&enemy=ballista&map=battlefield&seed=1');
    const { state } = sim;
    for (let i = 0; i < 30000 && !renderer.inScene() && !state.winner; i++) {
      if (state.turn === 'player' && state.phase === 'move') sim.endMove();
      if (state.turn === 'player' && state.phase === 'aim') {
        sim.setAim(-1.571, 0.3); // away from the computer
        sim.fire();
      }
      // Beams are thrown back by some vehicles only, and other shells have no instant kill.
      if (state.turn === 'computer' && state.phase === 'aim') state.computerShell = 'lance';
      if (state.turn === 'computer') for (const p of state.projectiles) p.proc = true;
      frames(1);
    }
    expect([renderer.inScene(), state.winner]).toEqual([true, 'computer']);
    expect(hud().player.hp).toBeGreaterThan(0);
    until(() => renderer.sceneAwaits() === null);
    expect(hud()).toMatchObject({ phase: 'over', player: { hp: 0 } });
    until(() => !renderer.inScene());
    frames(200);
    expect(seen.results).toEqual(['computer']);
  });
});

describe('a vehicle that a train has pushed', () => {
  it('gives its player no drive control in the move that it loses, but one for a dodge before that', () => {
    const { sim } = begin('vehicle=howitzer&shell=shell&enemy=ballista&map=battlefield&seed=1');
    const canDrive = () => (seen.hud as HudView).canDrive;
    expect(canDrive()).toBe(true);
    sim.state.player.pushed = true;
    frames(1);
    expect([sim.state.phase, canDrive()]).toEqual(['move', false]);
    shoot(sim, 1.2);
    for (let i = 0; i < 1500 && !(sim.state.turn === 'computer' && sim.state.projectiles.length > 0); i++) frames(1);
    sim.state.player.pushed = true;
    frames(1);
    expect([sim.state.turn, sim.state.phase, canDrive()]).toEqual(['computer', 'flight', true]);
  });
});

describe('a paralysed vehicle', () => {
  const QUERY = 'vehicle=howitzer&shell=shell&enemy=ballista&map=battlefield&seed=1';

  it('gives its player no drive control', () => {
    const { sim } = begin(QUERY);
    const canDrive = () => (seen.hud as HudView).canDrive;
    expect(canDrive()).toBe(true);
    sim.state.player.paralysis = 'paralysed';
    frames(1);
    expect(canDrive()).toBe(false);
  });

  it('loses its turn, and the match waits a moment for that to be seen', () => {
    const { sim } = begin(QUERY);
    sim.state.computer.paralysis = 'paralysed';
    shoot(sim, 0.24);
    const step = vi.spyOn(sim, 'step');
    for (let i = 0; i < 1500 && !seen.sounds.includes('turnSkipped'); i++) frames(1);
    expect(seen.toasts).toContain(t('toast.turnSkipped', { who: t('who.computer') }));
    const before = JSON.stringify(sim.state);
    step.mockClear();
    frames(Math.floor((LOST_TURN_HOLD * 1000) / FRAME) - 2);
    expect(step).not.toHaveBeenCalled();
    expect(JSON.stringify(sim.state)).toBe(before);
    frames(4);
    expect(step.mock.calls.length).toBeGreaterThan(0);
  });
});
