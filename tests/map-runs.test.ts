// What a map sends over and onto the field in a match that waits for nothing: seen and heard to come, while the match goes on.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_W, type MatchState, type RunKind, type Sim, type SimEvent } from '../src/contract';
import { startGame } from '../src/game/game';
import { createRenderer, type SceneRenderer, type Staging } from '../src/render';
import { CameraRig } from '../src/render/camera';
import { Cutscenes } from '../src/render/cutscenes';
import { FALL_SECONDS, LEAD, MapScene, type MapStage, PASS_SECONDS, TRAIN_LENGTH } from '../src/render/mapscene';
import { Res } from '../src/render/res';
import { RUN_LENGTH } from '../src/render/runs';
import { VehicleView } from '../src/render/vehicle';
import { createDuel, type Duel } from '../src/sim';
import { SPAWN_Z } from '../src/sim/terrain';
import { beforeRun, cellOf, guns, line, nextTurn, playUntil, range } from './range';

const seen = vi.hoisted(() => ({
  /** The scene as last drawn. */
  scene: null as unknown,
  /** The sounds that the game has asked for by name. */
  sounds: [] as string[],
}));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: (name: string) => void seen.sounds.push(name), muted: () => false, setMuted: () => {} }),
}));
vi.mock('../src/ui', () => ({
  createUi: () => {
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, showResult: nothing, showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing,
      updateHud: nothing, toast: nothing, hitBanner: nothing, stick: () => ({ x: 0, y: 0 }), paused: () => false, asking: () => false,
    };
  },
}));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: unknown): void {
      seen.scene = scene;
    }
  },
}));

const FRAME = 1 / 60;
const STILL = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
const CELLS = [cellOf(32, 8), cellOf(36, 8)];
const LENGTHS: Record<RunKind, number> = { train: TRAIN_LENGTH, ...RUN_LENGTH };

let renderer: SceneRenderer | null = null;
beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => {
  renderer?.dispose();
  renderer = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Shown { stages: MapStage[]; shells: number[]; nose: number | null; kinds: boolean[]; scale: number; waits: unknown[]; drawnAt: number; standsAt: number; rockets: number }

/** Shows what the next turn of this duel brings, and two seconds of the match from then on, which goes on meanwhile. */
function show(duel: Duel, staging: Staging, events = nextTurn) {
  const { state } = duel;
  let mapped: MapScene | null = null;
  let cuts: Cutscenes | null = null;
  let drawnAt = 0;
  const { update } = MapScene.prototype;
  vi.spyOn(MapScene.prototype, 'update').mockImplementation(function (this: MapScene, dt) {
    mapped = this;
    update.call(this, dt);
  });
  const { advance } = Cutscenes.prototype;
  vi.spyOn(Cutscenes.prototype, 'advance').mockImplementation(function (this: Cutscenes, dt) {
    cuts = this;
    return advance.call(this, dt);
  });
  const { update: draw } = VehicleView.prototype;
  vi.spyOn(VehicleView.prototype, 'update').mockImplementation(function (this: VehicleView, v, ...rest) {
    if (v.side === 'player') drawnAt = v.x;
    draw.call(this, v, ...rest);
  });
  renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  const stages: MapStage[] = [];
  const cues: string[] = [];
  renderer.onMapStage((stage) => void stages.push(stage));
  renderer.onSceneCue((cue) => void cues.push(cue));
  renderer.loadMatch(state, undefined, staging);
  renderer.frame(state, FRAME);
  const close = (['stage', 'stageGun', 'hit', 'dwell'] as const).map((way) => vi.spyOn(CameraRig.prototype, way));
  const told = events(duel);
  renderer.handle(told, state);
  const { turnNumber } = state;
  const frames: Shown[] = [];
  const at = new THREE.Matrix4();
  for (let n = 0; n < 120; n++) {
    renderer.frame(state, FRAME);
    const { train, shells } = mapped!;
    const sent = (seen.scene as THREE.Scene).getObjectByName('rockets') as THREE.InstancedMesh | undefined;
    frames.push({
      stages: stages.splice(0),
      shells: Array.from({ length: shells.count }, (_, i) => (shells.getMatrixAt(i, at), at.elements[13])),
      nose: train.visible ? train.position.x : null, kinds: train.children.map(({ visible }) => visible), scale: cuts!.scale,
      waits: [renderer.inScene(), renderer.windingUp(), renderer.collapsing(), renderer.moving(), renderer.sceneAwaits()],
      drawnAt, standsAt: state.player.x,
      // Rockets and sparks that have a size.
      rockets: sent?.visible ? Array.from({ length: sent.count }, (_, i) => (sent.getMatrixAt(i, at), at.elements[0])).filter((size) => size > 0).length : 0,
    });
    if (n === 20 && state.phase === 'move') duel.endMove(state.turn);
    renderer.handle(duel.step(FRAME, STILL), state);
  }
  expect(state.turnNumber).toBe(turnNumber);
  return { told, frames, cues, close };
}

/** Nothing holds the match, slows it or takes the camera. */
function expectBeside({ frames, cues, close }: ReturnType<typeof show>): void {
  for (const { waits, scale } of frames) expect([...waits, scale]).toEqual([false, false, false, false, null, 1]);
  for (const cut of close) expect(cut).not.toHaveBeenCalled();
  expect(cues).toEqual([]);
}

/** A duel on a range with such a track, the player standing on it, just before the first run. */
function onTrack(kind: RunKind): Duel {
  range([], undefined, [], [line({ lanes: [SPAWN_Z - 1, SPAWN_Z + 1], ...(kind !== 'train' && { kind }) })]);
  const duel = beforeRun('farm');
  Object.assign(duel.state.player, { x: 30.5, z: SPAWN_Z + 0.5 });
  Object.assign(duel.state.computer, { x: 20.5, z: 34.5 });
  return duel;
}

describe('without scenes', () => {
  it.each(['train', 'tram', 'scooters'] as const)('a run of the %s crosses the field in its time, and is heard', (kind) => {
    const shown = show(onTrack(kind), 'none');
    const { told, frames } = shown;
    const run = told.find((e) => e.type === 'trainPassed')!;
    expect(told.some((e) => e.type === 'damage' && e.side === 'player' && e.cause === kind)).toBe(true);
    expectBeside(shown);
    expect(frames.map(({ stages }) => stages.join())).toEqual([kind, ...frames.slice(1).map(() => '')]);

    const seen = frames.filter(({ nose }) => nose !== null);
    expect(frames.slice(0, seen.length)).toEqual(seen); // from the first frame on, without a gap
    expect(Math.abs(seen.length * FRAME - PASS_SECONDS)).toBeLessThanOrEqual(2 * FRAME);
    for (const { kinds } of seen) expect(kinds).toEqual(['train', 'tram', 'scooters'].map((one) => one === kind));
    const gone = seen.map(({ nose }) => (run.direction > 0 ? nose! : MAP_W - nose!));
    expect(gone[0]).toBeLessThan(0);
    expect(gone.at(-1)).toBeGreaterThan(MAP_W + LENGTHS[kind] - 2);
    const steps = gone.slice(1).map((at, i) => at - gone[i]);
    for (const step of steps) expect(step).toBeCloseTo((MAP_W + LENGTHS[kind] + 4) * FRAME / PASS_SECONDS, 6);
    // Whom it has pushed is drawn where the rules have it.
    for (const { drawnAt, standsAt } of frames) expect(drawnAt).toBe(standsAt);
  });

  it('the shells of a salvo fall in their time, and are heard from the start', () => {
    range([guns(CELLS)]);
    const duel = createDuel({ seed: 1, map: 'farm', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    const shown = show(duel, 'none', () => {
      let last: SimEvent[] = [];
      const { step } = duel;
      vi.spyOn(duel, 'step').mockImplementation((...args) => (last = step(...args)));
      playUntil(duel, () => last.some((e) => e.type === 'salvoLanded'));
      return last;
    });
    const { frames } = shown;
    expectBeside(shown);
    expect(frames.map(({ stages }) => stages.join())).toEqual(['salvo', ...frames.slice(1).map(() => '')]);
    const falling = frames.flatMap(({ shells }, i) => (shells.length > 0 ? [i] : []));
    expect(Math.abs(falling[0] * FRAME - LEAD)).toBeLessThanOrEqual(2 * FRAME);
    expect(Math.abs(falling.length * FRAME - FALL_SECONDS)).toBeLessThanOrEqual(2 * FRAME);
    expect(falling.at(-1)).toBe(falling[0] + falling.length - 1);
    for (const i of falling) expect(frames[i].shells.length).toBe(CELLS.length);
    for (let k = 0; k < CELLS.length; k++) {
      const heights = falling.map((i) => frames[i].shells[k]);
      expect(heights[0] - heights.at(-1)!).toBeGreaterThan(20);
      heights.slice(1).forEach((y, i) => expect(y).toBeLessThan(heights[i]));
    }
  });

  it('fireworks go up, and are heard to', () => {
    const duel = createDuel({ seed: 1, map: 'paris', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    const shown = show(duel, 'none', () => [{ type: 'salvoLanded', barrage: 'fireworks', cells: CELLS, fires: true }]);
    expectBeside(shown);
    expect(shown.frames.map(({ stages }) => stages.join())).toEqual(['fireworks', ...shown.frames.slice(1).map(() => '')]);
    // The sky has them: a rocket from the first frame on, and then the sparks of the bursts.
    expect(shown.frames[0].rockets).toBeGreaterThan(0);
    expect(Math.max(...shown.frames.map(({ rockets }) => rockets))).toBeGreaterThan(20);
  });

  it('the game sounds the fireworks as they go up', () => {
    let nextFrame!: (time: number) => void;
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    const page = Object.assign(new EventTarget(), { location: { search: '?vehicle=abrams&shell=lance&enemy=abrams&map=paris&seed=1&q=low' } });
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', page.location);
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
    const { renderer: its, sim } = (page as unknown as { __raf: { renderer: SceneRenderer; sim: Sim } }).__raf;
    renderer = its;
    renderer.loadMatch(sim.state, undefined, 'none');
    seen.sounds.length = 0;
    renderer.handle([{ type: 'salvoLanded', barrage: 'fireworks', cells: CELLS, fires: true }], sim.state);
    for (let n = 1; n <= 10; n++) nextFrame(n * 16);
    expect(seen.sounds.filter((name) => /^shellsFall$|Run$/.test(name))).toEqual(['fireworksRun']);
  });

  it('with them the same run is waited for, as ever', () => {
    const { frames, cues } = show(onTrack('train'), 'full');
    expect(frames[0].waits[0]).toBe(true);
    expect(cues).toEqual(['passed']);
  });

  it('a match that is left takes its run with it', () => {
    const duel = onTrack('train');
    vi.spyOn(MapScene.prototype, 'update');
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(duel.state, undefined, 'none');
    renderer.handle(nextTurn(duel), duel.state);
    renderer.frame(duel.state, FRAME);
    const { train } = vi.mocked(MapScene.prototype.update).mock.contexts[0] as MapScene;
    expect(train.visible).toBe(true);
    renderer.endScene(); // as in every frame: it cuts nothing off
    expect(train.visible).toBe(true);
    renderer.clearFalling();
    expect(train.visible).toBe(false);
  });
});

describe('MapScene beside a match', () => {
  const track = line();
  const salvo = (cell: number, barrage = 'guns'): SimEvent[] => [
    { type: 'salvoLanded', barrage, cells: [cell] },
    { type: 'impact', pos: { x: (cell % MAP_W) + 0.5, y: 3, z: Math.floor(cell / MAP_W) + 0.5 }, shell: 'shell', on: 'ground', radius: 2, barrage, by: 'field' },
  ];
  const train: SimEvent = { type: 'trainPassed', track: track.id, direction: 1 };

  function make() {
    const fx = { haze() {}, glow: { sprite() {} } } as unknown as ConstructorParameters<typeof MapScene>[1];
    const scene = new MapScene(new Res(), fx);
    const heard: [MapStage, number][] = [];
    let n = 0;
    scene.onBegin = (stage) => void heard.push([stage, n]);
    const m = new THREE.Matrix4();
    return {
      scene, heard,
      begin: (events: SimEvent[]) => scene.begin(events, {} as MatchState, [track], false),
      /** Goes on by so many frames, and tells at which columns shells are then, and whether the train is there. */
      go(frames: number) {
        for (let i = 0; i < frames; i++, n++) scene.update(FRAME);
        expect([scene.playing, scene.awaits]).toEqual([false, null]);
        return { shells: Array.from({ length: scene.shells.count }, (_, i) => (scene.shells.getMatrixAt(i, m), m.elements[12])), train: scene.train.visible };
      },
    };
  }

  it('drops the bombs of a helicopter from where that is', () => {
    const { scene, begin, go } = make();
    scene.dropsFrom = () => ({ x: 20, y: 12, z: 8 });
    expect(begin(salvo(cellOf(32, 8), 'bombs'))).toEqual([null, null]);
    const { shells } = go(Math.ceil(LEAD / FRAME) + 1);
    expect(shells[0]).toBeGreaterThan(20);
    expect(shells[0]).toBeLessThan(21);
  });

  it('lets go of each shell that has struck, as salvo follows salvo without a pause', () => {
    const { scene, begin, go } = make();
    const { places } = scene as unknown as { places: unknown[] };
    /** Frames between two salvos, and those from the start of one until it strikes. */
    const [apart, lasts] = [10, (LEAD + FALL_SECONDS) / FRAME];
    const columns: number[] = [];
    for (let k = 0; k < 200; k++) {
      const column = 1 + (k % 60);
      begin(salvo(cellOf(column, 8)));
      columns.push(column + 0.5);
      const { shells } = go(apart);
      const aged = columns.map((x, i) => ({ x, age: (columns.length - i) * apart }));
      const coming = aged.filter(({ age }) => age < lasts);
      expect(places.length).toBe(coming.length);
      // Each that is seen is where it belongs.
      expect(shells).toEqual(coming.filter(({ age }) => age > LEAD / FRAME).map(({ x }) => x));
    }
    go(Math.ceil(lasts));
    expect(places.length).toBe(0);
  });

  it('has both at once, and cuts off neither for a second salvo', () => {
    const { begin, go, heard } = make();
    begin([...salvo(cellOf(10, 8)), train]);
    expect(go(40)).toEqual({ shells: [10.5], train: true });
    begin(salvo(cellOf(50, 8)));
    expect(go(25)).toEqual({ shells: [10.5, 50.5], train: true });
    expect(go(15)).toEqual({ shells: [50.5], train: true }); // the first ones have struck
    expect(go(40)).toEqual({ shells: [], train: false });
    expect(heard).toEqual([['salvo', 0], ['train', 0], ['salvo', 40]]);
  });
});
