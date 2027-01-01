// Scenes staged or not (`Staging` of src/render): the same matches, played through the game's own loop, as they were recorded
// with every scene, and without any.
//
// The fixture is what the source had drawn and told before there was any staging: fixtures/staging.json was recorded on the
// src/ of commit 86b0d82, whose loadMatch() has no such argument, with this very file. To do so again, or on another commit, in
// a copy of the project outside of it:
//   1. copy src, tests, scripts, public, third-party-licences, index.html, package.json, tsconfig.json and vite.config.ts there,
//      and link node_modules;
//   2. for each file that `git diff --name-only 86b0d82 -- src` names: git show 86b0d82:<file> > <copy>/<file>;
//   3. there, with tests/fixtures/staging.json emptied to {}: RAF_UPDATE_DIGESTS=1 npx vitest run tests/staging.test.ts -t "a match with its scenes";
//   4. `cmp` the two fixtures: they are the same, byte for byte, as long as no scene was changed on purpose.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, MatchConfig, MatchState, Side, Sim, Terrain } from '../src/contract';
import { startGame } from '../src/game/game';
import type { SceneRenderer } from '../src/render';
import { BoxTerrain } from '../src/render/boxes';
import { CameraRig } from '../src/render/camera';
import { Cutscenes } from '../src/render/cutscenes';
import { Firing } from '../src/render/firing';
import { MapScene } from '../src/render/mapscene';
import { Split } from '../src/render/split';
import type { TerrainView } from '../src/render/terrain';
import { VehicleView } from '../src/render/vehicle';
import { VoxelTerrain } from '../src/render/voxels';
import { recordedIn } from './digests';
import { pictureOf } from './drawn';
import { aimAt } from './helpers';
import { portably } from './script';

const recorded = recordedIn('staging');

const seen = vi.hoisted(() => ({
  /** What the next match is loaded with, in place of what the game says. */
  staging: 'full' as 'full' | 'none',
  sim: null as unknown, camera: null as unknown,
  /** What the rules have told since the last frame, and how often they have stepped since the last turn began. */
  ruled: [] as unknown[], steps: 0,
  /** The HUD as last given, and whether it was told that the match is held. */
  hud: null as unknown, held: false,
  /** What the sound was given of it, and all that was heard or put on the overlay, since the last frame. */
  played: [] as unknown[], told: [] as string[],
}));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({
    play: (events: { type: string }[], scene?: string, shooter?: string) => {
      seen.played.push(...events);
      seen.told.push(...events.map((e) => e.type));
      if (scene || shooter) seen.told.push(`cue ${scene ?? '-'} of ${shooter ?? '-'}`);
    },
    effect: (name: string) => void seen.told.push(`sound ${name}`),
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
    render(_: unknown, camera: unknown): void {
      seen.camera = camera;
    }
  },
}));
vi.mock('../src/sim', async (original) => {
  const real = await original<typeof import('../src/sim')>();
  return {
    ...real,
    createSim: (config: MatchConfig) => {
      const sim = real.createSim(config);
      const { step } = sim;
      sim.step = (...args) => {
        const events = step(...args);
        seen.ruled.push(...events);
        seen.steps = events.some((e) => e.type === 'phase' && e.phase === 'move') ? 0 : seen.steps + 1;
        return events;
      };
      return (seen.sim = sim);
    },
  };
});
vi.mock('../src/render', async (original) => {
  const real = await original<typeof import('../src/render')>();
  return {
    ...real,
    createRenderer: (canvas: HTMLCanvasElement) => {
      const renderer = real.createRenderer(canvas);
      const load = renderer.loadMatch as (...args: unknown[]) => void;
      renderer.loadMatch = (state: MatchState, laid?: Terrain) => load(state, laid, seen.staging);
      return renderer;
    },
  };
});
vi.mock('../src/ui', () => ({
  createUi: () => {
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, showResult: nothing, showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing,
      updateHud(view: unknown, held: boolean) {
        seen.hud = view;
        seen.held = held;
      },
      toast: (text: string) => void seen.told.push(`toast ${text}`),
      hitBanner: (banner: { label: string }) => void seen.told.push(banner.label),
      stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

const FRAME = 16; // ms: a whole number, so that a step is as long after a scene as without one
/** Frames after the last turn of the script, in which all that moves comes to rest. */
const REST = 400;

interface Script { query: string; turns: number; kills?: boolean }

/** What each is to have among its scenes, or what holds it, is in the name. */
const SCRIPTS: Record<string, Script> = {
  'battlefield: a dodge, a salvo': { query: 'vehicle=howitzer&shell=shell&enemy=mortar&map=battlefield&seed=3&q=low', turns: 9 },
  'battlefield: a rooster shot down, a salvo': { query: 'vehicle=howitzer&shell=rooster&enemy=abrams&map=battlefield&seed=2&q=high', turns: 9 },
  'railway: an instant kill, a runner comes apart': { query: 'vehicle=trebuchet&shell=boulder&enemy=runner&map=railway&seed=4&q=low', turns: 9, kills: true },
  'railway: a beam thrown back, a train': { query: 'vehicle=trebuchet&shell=boulder&enemy=ballista&map=railway&seed=3&q=high', turns: 7 },
  'london: a large building falls, the drawbridge moves': { query: 'vehicle=quarryback&shell=bomb1910&enemy=tiger2&map=london&seed=1&q=low', turns: 7 },
};
const NAMES = Object.keys(SCRIPTS);

interface Frame { scene: string; scale: number; camera: number[]; models: string; hold: string; told: string[]; hud: string }

let nextFrame: (time: number) => void;
let terrain: TerrainView | null = null;
/** What the terrain was last asked to keep out of the way of the camera. */
let cleared: Parameters<TerrainView['clearView']> | null = null;
let cuts: Cutscenes | null = null;
let split: Split | null = null;
let mapped: MapScene | null = null;
let firing: Firing | null = null;
const views = new Map<Side, VehicleView>();

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  const note = <T extends object, K extends keyof T>(of: T, name: K, take: (view: T, ...args: unknown[]) => void) => {
    const method = of[name] as (...args: unknown[]) => unknown;
    vi.spyOn(of as Record<string, (...args: unknown[]) => unknown>, name as string).mockImplementation(function (this: T, ...args) {
      take(this, ...args);
      return method.apply(this, args);
    });
  };
  for (const Kind of [BoxTerrain, VoxelTerrain]) {
    note(Kind.prototype as TerrainView, 'load', (view) => void (terrain = view));
    note(Kind.prototype as TerrainView, 'clearView', (_, ...args) => void (cleared = args as typeof cleared));
  }
  note(Cutscenes.prototype, 'advance', (one) => void (cuts = one));
  note(Split.prototype, 'update', (one) => void (split = one));
  note(MapScene.prototype, 'update', (one) => void (mapped = one));
  note(Firing.prototype, 'update', (one) => void (firing = one));
  note(VehicleView.prototype, 'update', (view, v) => void views.set((v as { side: Side }).side, view));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const rounded = (n: number, places = 4) => Math.round(n * 10 ** places) / 10 ** places + 0;

/** What plays: the scene of the director by its class, a runner that comes apart, or the map's own. */
function scenePlaying(): string {
  const { scene } = cuts as unknown as { scene: object | null };
  return [scene?.constructor.name, split?.playing && 'split', mapped?.playing && 'map'].filter(Boolean).join('+');
}

/** FNV-1a. */
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/**
 * Where every piece of the two vehicles is, but for the flames and the ring, and the crews with what they carry: recoil and loading.
 * Also the shells of the map that fall, and what runs on its tracks.
 */
function posesNow(): string {
  const numbers: number[] = [];
  const add = (o: THREE.Object3D) => {
    numbers.push(Number(o.visible));
    for (const n of o.matrixWorld.elements) numbers.push(rounded(n));
  };
  for (const side of ['player', 'computer'] as const) {
    const { root } = views.get(side)!;
    root.updateMatrixWorld(true);
    root.children[0].traverse(add);
  }
  firing!.root.updateMatrixWorld(true);
  firing!.root.traverse(add);
  const { shells, train } = mapped!;
  const one = new THREE.Matrix4();
  numbers.push(shells.count);
  for (let i = 0; i < shells.count; i++) {
    shells.getMatrixAt(i, one);
    for (const n of one.elements) numbers.push(rounded(n));
  }
  numbers.push(Number(train.visible));
  if (train.visible) {
    train.updateMatrixWorld(true);
    train.traverse(add);
  }
  return digest(numbers.join());
}

/** What the terrain and the two vehicles look like: each of their meshes, but for the flames and the ring, which go by the time. */
function pictureNow() {
  // After an instant kill that ends the match the camera stays where the scene had it, and what is in its way is drawn low: not part of this.
  const [shown, , ...rest] = cleared!;
  terrain!.clearView(shown, null, ...rest);
  for (let n = 0; n < 60; n++) terrain!.animate(shown, FRAME / 1000);
  const vehicles = [...views].sort().map(([side, { id, root }]) => {
    root.updateMatrixWorld(true);
    const parts: string[] = [];
    root.children[0].traverse((o) => {
      const colors = o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) ? o.geometry.getAttribute('color') : undefined;
      parts.push(`${o.visible} ${o.matrixWorld.elements.map((n) => rounded(n, 3)).join()} ${colors ? digest(colors.array.join()) : ''}`);
    });
    return { side, id, parts };
  });
  return { vehicles, terrain: digest(pictureOf(terrain!).join('\n\n')) };
}

/** Each value with the frame from which on it holds. */
const runsOf = (frames: Frame[], of: (frame: Frame) => string): string[] => frames.flatMap((frame, i) => {
  const now = of(frame);
  return i > 0 && of(frames[i - 1]) === now ? [] : [`${i} ${now}`];
});

/** Plays a match, the player standing still and aiming straight at the other one, and tells of each frame. */
function play({ query, turns, kills = false }: Script, staging: 'full' | 'none') {
  Object.assign(seen, { staging, ruled: [], played: [], told: [], steps: 0, held: false });
  terrain = cuts = split = mapped = firing = null;
  const page = Object.assign(new EventTarget(), { location: { search: `?${query}` } });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  const { renderer } = (page as unknown as { __raf: { renderer: SceneRenderer } }).__raf;
  const sim = seen.sim as Sim;
  const { state } = sim;
  const frames: Frame[] = [];
  const beats: { ruled: unknown[]; played: unknown[] }[] = [];
  /** Frames in which the HUD was behind the rules. */
  let late = 0;
  for (let left = REST; left > 0;) {
    const own = state.turn === 'player' && state.phase === 'move';
    const isDone = state.winner !== null || (own && state.turnNumber > turns);
    if (isDone) left--;
    else if (own && seen.steps >= 3) {
      sim.endMove();
      aimAt(sim);
      sim.fire();
      for (const p of state.projectiles) p.proc = kills;
    }
    nextFrame((now += FRAME));
    if (frames.length > 12_000) throw new Error('the match does not come to its end');
    const { position, quaternion, fov } = seen.camera as THREE.PerspectiveCamera;
    const { player, computer, turn, phase } = seen.hud as HudView;
    const holds = { scene: renderer.inScene(), loading: renderer.windingUp(), falling: renderer.collapsing(), moving: renderer.moving(), held: seen.held };
    if (turn !== state.turn || phase !== state.phase || player.hp !== state.player.hp || computer.hp !== state.computer.hp) late++;
    frames.push({
      scene: scenePlaying(), scale: rounded(cuts!.scale), camera: [...position.toArray(), ...quaternion.toArray(), fov].map((n) => rounded(n)), models: posesNow(),
      hold: Object.entries(holds).filter(([, on]) => on).map(([name]) => name).join('+'),
      told: seen.told.splice(0), hud: `${turn} ${phase} ${rounded(player.hp)} ${rounded(computer.hp)}`,
    });
    beats.push({ ruled: seen.ruled.splice(0), played: seen.played.splice(0) });
  }
  return { state: structuredClone(state), frames, late, beats, picture: pictureNow() };
}

/** Frames that one digest is of. */
const CHUNK = 50;

// As the picture and the overlay were before a match could do without its scenes. After a change on purpose of a scene, a framing, the
// rules or one of these maps, record these again as digests.ts tells.
describe('a match with its scenes', () => {
  it.each(NAMES)('goes as recorded on %s', (name) => {
    const { frames } = portably(() => play(SCRIPTS[name], 'full'));
    recorded(`${name}, scenes`, runsOf(frames, ({ scene }) => scene));
    recorded(`${name}, holds`, runsOf(frames, ({ hold }) => hold));
    recorded(`${name}, told`, frames.flatMap(({ told }, i) => (told.length > 0 ? [`${i} ${told.join()}`] : [])));
    // All of it in every frame: the slow motion, the camera, the machines with their crews and the HUD too.
    const chunks = Array.from({ length: Math.ceil(frames.length / CHUNK) }, (_, i) => frames.slice(i * CHUNK, (i + 1) * CHUNK));
    recorded(`${name}, frames`, chunks.map((chunk) => digest(JSON.stringify(chunk))));
  });
});

describe('the same match without any', () => {
  it.each(NAMES)('waits for nothing, tells all and comes to the same picture on %s', (name) => {
    portably(() => {
      const full = play(SCRIPTS[name], 'full');
      const close = (['stage', 'stageGun', 'hit', 'dwell'] as const).map((way) => vi.spyOn(CameraRig.prototype, way));
      const none = play(SCRIPTS[name], 'none');

      expect(full.frames.some(({ hold }) => hold !== '')).toBe(true);
      expect(runsOf(none.frames, ({ scene, scale, hold }) => `${scene}|${scale}|${hold}`)).toEqual(['0 |1|']);
      for (const cut of close) expect(cut).not.toHaveBeenCalled();
      // Nothing is told late either: neither the points and the turn on the HUD nor an event to the ear.
      expect(none.late).toBe(0);
      if (SCRIPTS[name].kills) expect(full.late).toBeGreaterThan(0); // that this can tell
      const isLate = ({ ruled, played }: (typeof none.beats)[number]) => played.length !== ruled.length || played.some((e, i) => e !== ruled[i]);
      expect(none.beats.filter(isLate)).toEqual([]);
      expect(full.beats.some(isLate)).toBe(full.frames.some(({ hold }) => /scene|loading/.test(hold))); // that this can tell
      // What the map sends is heard to come all the same.
      const runs = ({ frames }: typeof none) => frames.flatMap(({ told }) => told.filter((name) => /^sound (shellsFall|\w+Run)$/.test(name)));
      expect(runs(none)).toEqual(runs(full));

      // The rules have gone the same way, and the picture has come to the same end.
      expect(none.beats.flatMap(({ ruled }) => ruled)).toEqual(full.beats.flatMap(({ ruled }) => ruled));
      expect(none.state).toEqual(full.state);
      expect(none.picture).toEqual(full.picture);
      expect(none.frames.at(-1)!.hud).toBe(full.frames.at(-1)!.hud);
    });
  });
});
