// What a player sees and hears of a map's scenery, its landmark buildings and its big tree.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Block, MAP_W, type MapId, type MatchState, type SceneryCause, type SceneryKind, type Sim, type SimEvent,
} from '../src/contract';
import { startGame } from '../src/game/game';
import { installTestRange, TEST_RANGE } from '../src/game/testrange';
import type { SceneRenderer } from '../src/render';
import { Swords } from '../src/render/swords';
import { bigTreeOf } from '../src/render/tracks';
import { Waiting } from '../src/render/waiting';
import { landmarkStage } from '../src/sim';
import { MAPS } from '../src/sim/maps';
import { Builder, christmasTree } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, generatorOf, MAP_IDS } from '../src/sim/terrain';
import { aimAt } from './helpers';
import { cellOf, guns, range } from './range';

const seen = vi.hoisted(() => ({ scene: null as unknown, sounds: [] as string[], paused: false }));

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
    render(scene: unknown): void {
      seen.scene = scene;
    }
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
  seen.scene = null;
  seen.sounds = [];
  seen.paused = false;
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  vi.stubGlobal('location', { search: '?q=low' });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function begin(quality: 'low' | 'high' = 'low', picks = 'vehicle=abrams&enemy=abrams&shell=lance') {
  const query = `${picks}&seed=1&map=farm&q=${quality}`;
  const page = Object.assign(new EventTarget(), { location: { search: `?${query}` } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
  frames(3);
  return { sim, renderer };
}

/** The next step of the rules tells these events besides its own. */
function tell(sim: Sim, ...events: SimEvent[]): void {
  const { step } = sim;
  vi.spyOn(sim, 'step').mockImplementationOnce((dt, input) => [...step.call(sim, dt, input), ...events]);
  frames(2);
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

const count = (name: string) => seen.sounds.filter((s) => s === name).length;
const find = (name: string) => (seen.scene as THREE.Scene).getObjectByName(name);

/** The cells of the pieces of a kind that are in the picture. */
function pieces(kind: string): number[] {
  const mesh = find('scenery')?.getObjectByName(kind) as THREE.InstancedMesh | undefined;
  if (!mesh) return [];
  const m = new THREE.Matrix4();
  const at = new THREE.Vector3();
  return Array.from({ length: mesh.count }, (_, i) => {
    mesh.getMatrixAt(i, m);
    at.setFromMatrixPosition(m);
    return cellOf(Math.floor(at.x), Math.floor(at.z));
  }).sort((a, b) => a - b);
}

const UMBRELLAS = [cellOf(20, 4), cellOf(22, 4), cellOf(24, 4)];
const BUSHES = [cellOf(20, 14), cellOf(21, 14)];
const BELL = { x: 40, z: 4, cell: cellOf(40, 4) };
const MILL = { x: 50, z: 4, cell: cellOf(50, 4) };
const BIG = cellOf(16, 8);

const dressed = (b: Builder) => {
  b.scenery.push(...UMBRELLAS.map((cell) => ({ kind: 'umbrella' as const, cell })));
  b.scenery.push(...BUSHES.map((cell) => ({ kind: 'bush' as const, cell })));
  b.fill(BELL.x, BELL.x + 2, BELL.z, BELL.z + 2, 12, Block.Brick);
  b.fill(MILL.x, MILL.x + 2, MILL.z, MILL.z + 2, 9, Block.Concrete);
  Object.assign(b.landmarks, { bell: BELL.cell, windmill: MILL.cell });
  christmasTree(b, 16, 8);
  b.bigTree = BIG;
};
const town = () => range([], undefined, [], [], Block.Wood, dressed);

const broke = (cell: number, cause: SceneryCause, kind: SceneryKind = 'umbrella'): SimEvent => (
  { type: 'sceneryBroken', cell, kind, cause }
);
/** Takes these pieces away as the rules do, and tells of it. */
function breakThem(sim: Sim, cells: number[], cause: SceneryCause = 'blast'): void {
  const events = sim.state.scenery.filter(({ cell }) => cells.includes(cell)).map(({ cell, kind }) => broke(cell, cause, kind));
  sim.state.scenery = sim.state.scenery.filter(({ cell }) => !cells.includes(cell));
  tell(sim, ...events);
}

describe.each(['low', 'high'] as const)('the scenery, in %s quality', (quality) => {
  it('is every piece of the state, after the start, after breaks, after a repair and after a rematch', () => {
    town();
    const { sim, renderer } = begin(quality);
    expect([pieces('umbrella'), pieces('bush')]).toEqual([UMBRELLAS, BUSHES]);
    const whole = structuredClone(sim.state.scenery);
    breakThem(sim, [UMBRELLAS[0]], 'vehicle');
    breakThem(sim, [BUSHES[1]], 'fire');
    frames(30); // half a second: what fell is gone
    expect([pieces('umbrella'), pieces('bush')]).toEqual([UMBRELLAS.slice(1), [BUSHES[0]]]);
    sim.state.scenery = whole.slice(0, 2);
    renderer.loadMatch(sim.state); // a repair
    frames(2);
    expect([...pieces('umbrella'), ...pieces('bush')]).toEqual(whole.slice(0, 2).map(({ cell }) => cell));
    sim.state.scenery = whole;
    renderer.loadMatch(sim.state); // a rematch
    frames(2);
    expect([pieces('umbrella'), pieces('bush')]).toEqual([UMBRELLAS, BUSHES]);
    sim.state.scenery = [];
    renderer.loadMatch(sim.state); // a match with none
    frames(2);
    // Bell tower, windmill, big tree, and the barn that the farm's look stands for the brick house of the range.
    expect([pieces('umbrella'), pieces('bush'), find('landmarks')!.children.length]).toEqual([[], [], 4]);
  });

  it('has bushes of 1.2 blocks, to hide the lower half of a vehicle', () => {
    town();
    begin(quality);
    const mesh = find('scenery')!.getObjectByName('bush') as THREE.InstancedMesh;
    const m = new THREE.Matrix4();
    mesh.getMatrixAt(0, m);
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox!.clone().applyMatrix4(m);
    expect(box.max.y - box.min.y).toBeCloseTo(1.2, 1);
    expect(box.max.x - box.min.x).toBeGreaterThan(1);
  });
});

it('a piece is still there just after it broke, and gone within half a second', () => {
  town();
  const { sim } = begin();
  breakThem(sim, [UMBRELLAS[1]], 'vehicle');
  expect(pieces('umbrella')).toEqual(UMBRELLAS);
  frames(28);
  expect(pieces('umbrella')).toEqual([UMBRELLAS[0], UMBRELLAS[2]]);
});

it('a piece that a salvo breaks goes only as the shells strike', () => {
  const HIT = cellOf(32, 8);
  range([guns([HIT])], undefined, [], [], Block.Wood, (b) => void b.scenery.push({ kind: 'umbrella', cell: HIT }));
  const { sim, renderer } = begin();
  until(sim, () => sim.state.turnNumber === 3 && renderer.inScene());
  frames(20); // the rules have broken it, the shells are still falling
  expect([sim.state.scenery, pieces('umbrella')]).toEqual([[], [HIT]]);
  until(sim, () => !renderer.inScene());
  frames(30);
  expect(pieces('umbrella')).toEqual([]);
});

describe('the animals and the fences', () => {
  const HERD = (['sheep', 'cow', 'rabbit', 'merino', 'deer'] as const).map((kind, i) => ({ kind, cell: cellOf(20 + 2 * i, 14) }));
  /** East along z = 4, a corner, south from it, and one apart. */
  const FENCES = [cellOf(20, 4), cellOf(21, 4), cellOf(22, 4), cellOf(22, 5), cellOf(22, 6), cellOf(40, 14)];
  const pasture = () => range([], undefined, [], [], Block.Wood, (b) => {
    b.scenery.push(...HERD, ...FENCES.map((cell) => ({ kind: 'fence' as const, cell })));
  });
  const shown = () => HERD.map(({ kind }) => pieces(kind));
  const inPlace = HERD.map(({ cell }) => [cell]);

  it.each(['low', 'high'] as const)('are each drawn with their model, break, and are back after a repair, in %s quality', (quality) => {
    pasture();
    const { sim, renderer } = begin(quality);
    expect(shown()).toEqual(inPlace);
    const { state } = sim;
    const whole = structuredClone([state.scenery, state.obstacles] as const);
    expect(state.obstacles.map(({ kind }) => kind)).toEqual(['merino', 'deer']);
    [state.scenery, state.obstacles] = [[], []];
    tell(sim, ...HERD.map(({ cell, kind }) => ({ ...broke(cell, 'vehicle', kind), side: 'player' }) as SimEvent));
    expect(shown()).toEqual(inPlace); // they fall
    frames(30);
    expect(shown()).toEqual([[], [], [], [], []]);
    [state.scenery, state.obstacles] = whole;
    renderer.loadMatch(state);
    frames(2);
    expect(shown()).toEqual(inPlace);
  });

  it('a fence stands in line with those beside it, a corner where two lines meet, and stays so when one of them breaks', () => {
    pasture();
    const { sim, renderer } = begin();
    const whole = [...sim.state.scenery];
    /** Which way the arms of the piece on a cell reach. */
    const arms = (name: 'fence' | 'fenceCorner', cell: number) => {
      const mesh = find('scenery')!.getObjectByName(name) as THREE.InstancedMesh;
      const m = new THREE.Matrix4();
      const at = new THREE.Vector3();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m);
        at.setFromMatrixPosition(m);
        if (cellOf(Math.floor(at.x), Math.floor(at.z)) !== cell) continue;
        const ends = name === 'fence' ? [[0.5, 0], [-0.5, 0]] : [[0.5, 0], [0, 0.5]];
        return ends.map(([x, z]) => {
          const end = new THREE.Vector3(x, 0, z).applyMatrix4(m).sub(at);
          return `${Math.round(end.x * 2)},${Math.round(end.z * 2)}`.replaceAll('-0', '0');
        }).sort();
      }
      return null;
    };
    const lines = () => [...[0, 1, 3, 4, 5].map((i) => arms('fence', FENCES[i])), arms('fenceCorner', FENCES[2])];
    const [alongX, alongZ, corner] = [['1,0', '-1,0'].sort(), ['0,1', '0,-1'].sort(), ['-1,0', '0,1'].sort()];
    const expected = [alongX, alongX, alongZ, alongZ, alongX, corner];
    expect(lines()).toEqual(expected);
    breakThem(sim, [FENCES[1]], 'vehicle');
    frames(30);
    expect(lines()).toEqual([alongX, null, ...expected.slice(2)]);
    // A repair: the match is the same one, so they stay, and one that it brings back stands as it did.
    renderer.loadMatch(sim.state);
    frames(2);
    expect(lines()).toEqual([alongX, null, ...expected.slice(2)]);
    sim.state.scenery = whole;
    renderer.loadMatch(sim.state);
    frames(2);
    expect(lines()).toEqual(expected);
    // Another match, which has never had the one beside the corner.
    const { player } = sim.state;
    const other = { ...sim.state, player: { ...player }, scenery: whole.filter(({ cell }) => cell !== FENCES[1]) };
    renderer.loadMatch(other);
    expect(lines()).toEqual([alongX, null, alongZ, alongZ, alongX, null]);
  });

  it.each(['sheep', 'deer'] as const)('a %s that a salvo breaks goes only as the shells strike', (kind) => {
    const HIT = cellOf(32, 8);
    range([guns([HIT])], undefined, [], [], Block.Wood, (b) => void b.scenery.push({ kind, cell: HIT }));
    const { sim, renderer } = begin();
    until(sim, () => sim.state.turnNumber === 3 && renderer.inScene());
    frames(20); // the rules have broken it, the shells are still falling
    expect([sim.state.scenery, sim.state.obstacles, pieces(kind)]).toEqual([[], [], [HIT]]);
    until(sim, () => !renderer.inScene());
    frames(30);
    expect(pieces(kind)).toEqual([]);
  });

  // Swords.stand() still draws every obstacle as a sword. Once it leaves out all but the swords, `fails` has to go.
  it('no sword stands on an animal with horns', () => {
    pasture();
    const stand = vi.spyOn(Swords.prototype, 'stand');
    begin();
    const { root } = stand.mock.contexts[0] as Swords;
    expect((root.children[0] as THREE.InstancedMesh).count).toBe(0);
  });

  it('is of the ground, not of the side that did it: it waits for nothing of that side', () => {
    const waiting = new Waiting();
    waiting.take({ type: 'wheelHit', side: 'player', wheel: 0 }, 'burst', false);
    const e = { ...broke(1, 'vehicle', 'sheep'), side: 'player' } as SimEvent;
    waiting.take(e, null, false);
    expect(waiting.next()?.event).toBe(e);
    expect(waiting.next()).toBeUndefined();
  });
});

describe('the bell tower', () => {
  it('stands for its building, and goes by its stage', () => {
    town();
    const { sim } = begin('high');
    const { state } = sim;
    const cells = state.landmarks!.bell;
    const top = () => new THREE.Box3().setFromObject(find('bell')!).max.y;
    expect(top()).toBeCloseTo(12, 1);
    state.cracked = [...cells];
    tell(sim, { type: 'buildingHit', cells: [...cells] });
    expect([top() > 11, find('bell')!.userData.stage]).toEqual([true, 'cracked']);
    const gone = cells.slice(0, 3);
    for (const cell of gone) Object.assign(state.terrain.height, { [cell]: 3 }), (state.terrain.kind[cell] = Block.Rubble);
    state.cracked = cells.slice(3);
    tell(
      sim,
      { type: 'terrainChanged', cells: gone, height: gone.map(() => 3), kind: gone.map(() => Block.Rubble), crater: gone.map(() => 0) },
      { type: 'buildingBitten', cells: gone, left: cells.slice(3) },
    );
    expect([find('bell')!.userData.stage, top() < 11]).toEqual(['bitten', true]);
    const rest = cells.slice(3);
    state.cracked = [];
    for (const cell of rest) (state.terrain.height[cell] = 3), (state.terrain.kind[cell] = Block.Rubble);
    tell(
      sim,
      { type: 'terrainChanged', cells: rest, height: rest.map(() => 3), kind: rest.map(() => Block.Rubble), crater: rest.map(() => 0) },
      { type: 'collapse', cells: rest },
    );
    expect(find('bell')).toBeUndefined();
    expect(count('clang')).toBe(1);
    expect(landmarkStage(state, 'bell')).toBe('fallen');
  });

  it('tolls once a turn, high for the first seat and low for the other, and not at all once it is down', () => {
    town();
    const { sim } = begin();
    const tolls = () => seen.sounds.filter((s) => s.startsWith('toll'));
    expect(tolls()).toEqual(['tollHigh']);
    until(sim, () => sim.state.turnNumber === 4);
    frames(2);
    expect(tolls()).toEqual(['tollHigh', 'tollLow', 'tollHigh', 'tollLow']);
    for (const cell of sim.state.landmarks!.bell) (sim.state.terrain.height[cell] = 3), (sim.state.terrain.kind[cell] = Block.Rubble);
    tell(sim, {
      type: 'terrainChanged', cells: [...sim.state.landmarks!.bell], height: Array(9).fill(3),
      kind: Array(9).fill(Block.Rubble), crater: Array(9).fill(0),
    });
    until(sim, () => sim.state.turnNumber === 6);
    frames(2);
    expect(tolls()).toHaveLength(4);
  });

  it('does not toll while the game is paused', () => {
    town();
    seen.paused = true;
    begin();
    frames(60);
    expect(count('tollHigh') + count('tollLow')).toBe(0);
  });
});

describe('the windmill', () => {
  it('turns its sails while whole, stops them when cracked, loses them when bitten, and falls', () => {
    town();
    const { sim } = begin();
    const { state } = sim;
    const cells = state.landmarks!.windmill;
    const turn = () => find('windmill')!.getObjectByName('sails')!.rotation.x;
    const before = turn();
    frames(30);
    expect(turn()).toBeGreaterThan(before + 0.1);
    state.cracked = [...cells];
    tell(sim, { type: 'buildingHit', cells: [...cells] });
    const stopped = turn();
    frames(30);
    expect(turn()).toBe(stopped);
    const gone = cells.slice(0, 3);
    for (const cell of gone) (state.terrain.height[cell] = 3), (state.terrain.kind[cell] = Block.Rubble);
    tell(sim, {
      type: 'terrainChanged', cells: gone, height: gone.map(() => 3), kind: gone.map(() => Block.Rubble), crater: gone.map(() => 0),
    });
    expect([find('windmill')!.getObjectByName('sails'), !!find('sailsFalling')]).toEqual([undefined, true]);
    frames(90);
    expect(find('sailsFalling')).toBeUndefined();
    const rest = cells.slice(3);
    state.cracked = [];
    for (const cell of rest) (state.terrain.height[cell] = 3), (state.terrain.kind[cell] = Block.Rubble);
    tell(sim, {
      type: 'terrainChanged', cells: rest, height: rest.map(() => 3), kind: rest.map(() => Block.Rubble), crater: rest.map(() => 0),
    });
    expect(find('windmill')).toBeUndefined();
  });
});

describe('the big tree', () => {
  it.each(['low', 'high'] as const)('is the kit model on its cell, in %s quality, and is gone once felled', (quality) => {
    town();
    const { sim, renderer } = begin(quality);
    const tree = find('bigTree')!;
    expect([tree.position.x, tree.position.z, tree.position.y]).toEqual([16.5, 8.5, 3]);
    expect(new THREE.Box3().setFromObject(tree).max.y).toBeGreaterThan(10);
    const lit = () => tree.children.slice(1).map((o) => ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).color.r);
    expect(lit().length > 0).toBe(quality === 'high');
    const first = lit();
    frames(20);
    if (quality === 'high') expect(lit()).not.toEqual(first);
    const { state } = sim;
    state.terrain.height[BIG] = 3;
    state.terrain.kind[BIG] = Block.Wood;
    tell(sim, { type: 'terrainChanged', cells: [BIG], height: [3], kind: [Block.Wood], crater: [0] });
    expect(find('bigTree')!.parent!.name).toBe('timber'); // it falls as trees fall
    renderer.clearFalling();
    expect(find('bigTree')).toBeUndefined();
    renderer.loadMatch(state);
    frames(2);
    expect(find('bigTree')).toBeUndefined();
  });

  it('is at the same cell of every map whatever it draws by chance', () => {
    for (const map of MAP_IDS) {
      for (let seed = 1; seed <= 20; seed++) expect(generatorOf(map)(mulberry32(seed)).bigTree, map).toBe(bigTreeOf(map));
    }
  });
});

it('nothing of a match is left once another is loaded', () => {
  town();
  const { sim, renderer } = begin('high');
  const size = () => {
    let n = 0;
    for (const name of ['scenery', 'landmarks']) find(name)!.traverse(() => void n++);
    return n;
  };
  const full = size();
  for (let i = 0; i < 3; i++) renderer.loadMatch(sim.state);
  frames(2);
  expect(size()).toBe(full);
  const bare: MatchState = { ...sim.state, map: 'forest' as MapId,scenery: [], landmarks: undefined };
  renderer.loadMatch(bare); // no frame: that would take over the state of the game again
  expect([pieces('umbrella'), pieces('bush'), find('landmarks')!.children]).toEqual([[], [], []]);
});

it('the test range has umbrellas, bushes, a bell tower, a windmill and a big tree with a tank under it', () => {
  const real = MAPS[TEST_RANGE].make!;
  try {
    installTestRange('marked');
    const map = generateMap(TEST_RANGE, mulberry32(1));
    const kinds = new Set(map.scenery?.map(({ kind }) => kind));
    expect([...kinds].sort()).toEqual(['bush', 'umbrella']);
    expect(Object.keys(map.landmarks ?? {}).sort()).toEqual(['bell', 'windmill']);
    expect([map.landmarks!.bell.length, map.landmarks!.windmill.length]).toEqual([9, 9]);
    expect(map.bigTree).toBe(bigTreeOf(TEST_RANGE));
    expect(map.fuel.some((cell) => Math.abs(cell - map.bigTree!) === 1 || Math.abs(cell - map.bigTree!) === MAP_W)).toBe(true);
  } finally {
    MAPS[TEST_RANGE].make = real as never;
  }
});

// ---------- the sounds themselves ----------

interface Source { at: number; until: number; pitch?: number }

/** The synth of the game on an audio context that only notes what is scheduled. */
async function synth(muted = false) {
  const sources: Source[] = [];
  const param = (hear: (value: number) => void = () => {}) => ({
    value: 0, setValueAtTime: hear, exponentialRampToValueAtTime: () => {}, setTargetAtTime: () => {}, cancelScheduledValues: () => {},
  });
  const node = () => {
    const source: Source = { at: 0, until: 0 };
    return {
      source, type: '', buffer: null, gain: param(), frequency: param((hz) => (source.pitch ??= hz)),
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
  vi.stubGlobal('AudioContext', function () {
    return audio;
  });
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'raf-muted' && muted ? '1' : null), setItem() {} });
  const { createSound } = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
  const sound = createSound();
  page.dispatchEvent(new Event('click')); // the gesture that unlocks audio
  sources.length = 0; // the silent sample of that
  /** What `run` schedules. */
  const heard = (run: () => void): Source[] => {
    const from = sources.length;
    run();
    return sources.slice(from);
  };
  return { sound, audio, heard };
}

it.each(['vehicle', 'blast', 'fire'] as const)('thirty pieces broken by %s are one sound, and a short one', async (cause) => {
  const { sound, audio, heard } = await synth();
  const events = Array.from({ length: 30 }, (_, i) => broke(i, cause));
  const one = heard(() => sound.play(events.slice(0, 1)));
  audio.currentTime = 1;
  const all = heard(() => sound.play(events));
  expect([one.length > 0, all.length]).toEqual([true, one.length]);
  expect(Math.max(...all.map((s) => s.until - s.at))).toBeLessThanOrEqual(0.15);
  expect(heard(() => sound.play(events.slice(0, 1)))).toEqual([]); // at once again, it is the same burst
});

it('the bell is under a second, high or low, the second of two after the first, and silent when muted', async () => {
  const { sound, heard } = await synth();
  const high = heard(() => sound.effect('tollHigh'));
  const low = heard(() => sound.effect('tollLow'));
  expect(high[0].pitch).toBeGreaterThan(low[0].pitch!);
  expect(Math.max(...high.map((s) => s.until - s.at))).toBeLessThan(1);
  expect(low[0].at).toBeGreaterThanOrEqual(high[0].until);
  expect(heard(() => sound.effect('clang')).length).toBeGreaterThan(0);
  sound.setMuted(true);
  expect(heard(() => void (sound.effect('tollHigh'), sound.effect('clang'), sound.play([broke(1, 'blast')])))).toEqual([]);
});

it('a big tree on a column taller than the model is drawn up to the top of it', () => {
  range([], undefined, [], [], Block.Wood, (b) => {
    b.fill(16, 16, 8, 8, 17, Block.Leaf);
    b.bigTree = BIG;
  });
  begin();
  expect(new THREE.Box3().setFromObject(find('bigTree')!).max.y).toBeCloseTo(17, 1);
});

it('what a thrown-back beam breaks stands until the beam comes back, on its way and where it strikes', () => {
  range([], { first: { x: 16, z: 28 }, second: { x: 48, z: 28 } });
  const { sim, renderer } = begin('high', 'vehicle=howitzer&enemy=ballista&shell=beam');
  const ON_WAY = cellOf(32, 28);
  const BY_TANK = cellOf(24, 28); // with a fuel tank, which the beam breaks, and that the sheep
  /** By a vehicle in the same step, which is no doing of the beam. */
  const RUN_OVER: SimEvent = { type: 'sceneryBroken', side: 'computer', cell: cellOf(60, 5), kind: 'sheep', cause: 'vehicle' };
  const FLOCK = [45, 46, 47, 48].map((x) => cellOf(x, 28)); // about the one that it hits, one of which it strikes
  const { state } = sim;
  state.obstacles.push({ kind: 'deer', cell: ON_WAY });
  state.fuel.push(BY_TANK);
  state.scenery.push(...[BY_TANK, ...FLOCK].map((cell) => ({ kind: 'sheep' as const, cell })));
  frames(1);
  expect([pieces('deer'), pieces('sheep')]).toEqual([[ON_WAY], [BY_TANK, ...FLOCK]]);
  let at = '';
  const seenAt: Record<string, number[][]> = {};
  sim.endMove();
  aimAt(sim);
  sim.fire();
  let told: SimEvent[] = [];
  const { step } = sim;
  vi.spyOn(sim, 'step').mockImplementation((dt, input) => {
    const events = step.call(sim, dt, input);
    told = [...told, ...events];
    return events.some((e) => e.type === 'shieldDown') ? [...events, RUN_OVER] : events;
  });
  for (let i = 0; i < 1200 && !(at === 'after' && !renderer.inScene()); i++) {
    frames(1);
    if (renderer.inScene()) at = renderer.sceneAwaits() === 'returned' ? 'before' : 'after';
    if (at) (seenAt[at] ??= [pieces('deer'), pieces('sheep')]);
    if (at === 'before') {
      seenAt.last = [pieces('deer'), pieces('sheep')];
      expect([...told.filter((e) => e.type === 'sceneryBroken'), RUN_OVER].map((e) => renderer.waits(e))).toEqual([true, true, true, false]);
    }
  }
  const broken = told.flatMap((e) => (e.type === 'sceneryBroken' ? [e] : []));
  expect([broken.map((e) => [e.kind, e.cause]), told.some((e) => e.type === 'shieldDown')]).toEqual([[['deer', 'beam'], ['sheep', 'beam'], ['sheep', 'blast']], true]);
  expect(seenAt).toEqual({
    before: [[ON_WAY], [BY_TANK, ...FLOCK]], last: [[ON_WAY], [BY_TANK, ...FLOCK]], after: [[], FLOCK.filter((cell) => cell !== broken[1].cell)],
  });
});
