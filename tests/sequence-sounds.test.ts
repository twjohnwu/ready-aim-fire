import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ShellId, Side, Sim, SimEvent, UiHandlers, VehicleId } from '../src/contract';
import { startGame } from '../src/game/game';
import { createSound, type Place, type SceneSound, type Sound } from '../src/game/sound';
import type { SceneRenderer } from '../src/render';
import { windUpOf } from '../src/render/firing';
import { aimAt } from './helpers';
import { oldField } from './oldfield';

// ---------- a fake audio context that keeps what was scheduled ----------

interface Step { ramp: boolean; value: number; at: number }
class Param {
  value = 0;
  steps: Step[] = [];
  cancelScheduledValues() {}
  setTargetAtTime(value: number, at: number) {
    this.steps.push({ ramp: false, value, at });
  }
  setValueAtTime(value: number, at: number) {
    this.steps.push({ ramp: false, value, at });
  }
  exponentialRampToValueAtTime(value: number, at: number) {
    this.steps.push({ ramp: true, value, at });
  }
  linearRampToValueAtTime(value: number, at: number) {
    this.steps.push({ ramp: true, value, at });
  }
  /** The value at time `t`. */
  read(t: number): number {
    let last: Step | undefined;
    for (const step of this.steps) {
      if (step.at > t) {
        if (!step.ramp || !last) break;
        return last.value * (step.value / last.value) ** ((t - last.at) / (step.at - last.at));
      }
      last = step;
    }
    return last?.value ?? 0;
  }
}
class Node {
  gain = new Param();
  frequency = new Param();
  buffer: unknown = null;
  type = '';
  to: Node | null = null;
  off = false;
  loop = false;
  onended: (() => void) | null = null;
  from = -1;
  until = Infinity;
  connect(to: Node) {
    this.to = to;
  }
  disconnect() {
    this.off = true;
  }
  start(at = 0) {
    this.from = at;
  }
  stop(at: number) {
    this.until = at;
  }
}

class FakeContext {
  static made: FakeContext[] = [];
  static refuses = false;
  state = 'suspended';
  sampleRate = 8;
  currentTime = 0;
  destination = new Node();
  nodes: Node[] = [];
  constructor() {
    FakeContext.made.push(this);
  }
  resume() {
    if (!FakeContext.refuses) this.state = 'running';
    return Promise.resolve();
  }
  private make = () => {
    const node = new Node();
    this.nodes.push(node);
    return node;
  };
  createOscillator = () => Object.assign(this.make(), { type: 'sine', kind: 'osc' });
  createBufferSource = () => Object.assign(this.make(), { kind: 'noise' });
  createGain = this.make;
  createBiquadFilter = this.make;
  createDynamicsCompressor = this.make;
  createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
  /** Everything that makes a noise: not the sample that unlocks iOS. */
  get sources(): Node[] {
    return this.nodes.filter((n) => 'kind' in n && n.to !== this.destination);
  }
}

/** The gain node that shapes a source. */
const envelopeOf = (source: Node) => (source.to!.gain.steps.length > 0 ? source.to! : source.to!.to!);
const pitchOf = (source: Node) => source.frequency.steps[0]?.value;
const levelOf = (source: Node) => Math.max(...envelopeOf(source).gain.steps.map((s) => s.value));
const has = (nodes: Node[], type: string, pitch: number, level: number) => (
  nodes.some((n) => n.type === type && pitchOf(n) === pitch && levelOf(n) === level)
);
/** The ordinary voices: a blast, a hit and the plain launch. */
const blast = (nodes: Node[]) => has(nodes, 'sine', 95, 0.45);
const hit = (nodes: Node[]) => has(nodes, 'triangle', 420, 0.7);
const plainFire = (nodes: Node[]) => has(nodes, 'square', 180, 0.5);

/** The most the gains of these sources add up to at any moment. */
function peak(sources: Node[]): number {
  if (sources.length === 0) return 0;
  const first = Math.min(...sources.map((s) => s.from));
  const last = Math.max(...sources.map((s) => s.until));
  let most = 0;
  for (let t = first; t < last && t < first + 10; t += 0.002) {
    let sum = 0;
    for (const s of sources) if (s.from <= t && t < s.until) sum += envelopeOf(s).gain.read(t);
    most = Math.max(most, sum);
  }
  return most;
}
const length = (sources: Node[], from: number) => Math.max(...sources.map((s) => s.until)) - from;

function stubAudio(page: EventTarget, muted = false): void {
  FakeContext.made = [];
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('navigator', { audioSession: { type: 'auto' }, language: 'en-US' });
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'raf-muted' && muted ? '1' : null), setItem() {} });
}

// ---------- the game, with every call on its sound kept ----------

interface Call { name: string; at: number; events: string[]; shooter?: VehicleId; awards?: number; nodes: Node[] }
const seen = vi.hoisted(() => ({
  calls: [] as unknown[], handlers: null as unknown, notices: [] as unknown[], listed: [] as number[],
}));
const calls = () => seen.calls as Call[];

vi.mock('../src/game/sound', async (original) => {
  const actual = await original<typeof import('../src/game/sound')>();
  return {
    createSound: (): Sound => {
      const real = actual.createSound();
      const keep = (call: Omit<Call, 'nodes' | 'at'>, run: () => void) => {
        const audio = FakeContext.made[0];
        const before = audio?.sources.length ?? 0;
        run();
        seen.calls.push({ ...call, at: audio?.currentTime ?? 0, nodes: audio?.sources.slice(before) ?? [] });
      };
      return {
        ...real,
        play: (events, scene, shooter, place) => keep(
          { name: scene ?? 'play', events: events.map((e) => e.type), shooter },
          () => real.play(events, scene, shooter, place),
        ),
        effect: (name) => keep({ name, events: [] }, () => real.effect(name)),
        medal: (level) => keep({ name: `medal${level}`, events: [] }, () => real.medal(level)),
        outcome: (result, awards) => keep(
          { name: `outcome ${result}`, events: [], awards }, () => real.outcome(result, awards),
        ),
      };
    },
  };
});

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
      showTitle: nothing, showHud: nothing, showError: nothing, setMuted: nothing, showMap: nothing,
      updateHud: nothing, toast: nothing, hitBanner: nothing,
      awardNotice: (item: unknown) => void (item && seen.notices.push(item)),
      showResult: (_winner: unknown, earned: unknown[] = []) => void seen.listed.push(earned.length),
      stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

const FRAME = 1000 / 60; // ms
let nextFrame: (time: number) => void;
let now = 0;

function frames(n: number, ms = FRAME): void {
  for (let i = 0; i < n; i++) {
    now += ms;
    if (FakeContext.made[0]) FakeContext.made[0].currentTime = now / 1000;
    nextFrame(now);
  }
}
function until(done: () => boolean, most = 1500): void {
  for (let n = 0; n < most && !done(); n++) frames(1);
  expect(done()).toBe(true);
}

/** `counts`: those behind the awards that are stored from before. */
function begin(query: string, muted = false, counts?: Record<string, number>) {
  oldField();
  now = 0;
  seen.calls = [];
  seen.notices = [];
  seen.listed = [];
  const page = Object.assign(new EventTarget(), { location: { search: `?${query}&map=battlefield&q=low` } });
  stubAudio(page, muted);
  if (counts) vi.stubGlobal('localStorage', { getItem: (key: string) => ({ 'raf-awards': JSON.stringify({ v: 1, counts }), 'raf-award-floors': '{"v":1,"floors":{}}' })[key] ?? null, setItem() {} });
  vi.stubGlobal('location', page.location);
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, new EventTarget() as HTMLElement);
  page.dispatchEvent(new Event('click'));
  const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
  frames(3);
  seen.calls = [];
  return { sim, renderer, handlers: seen.handlers as UiHandlers, audio: FakeContext.made[0] };
}

const named = (name: string) => calls().filter((c) => c.name === name);
const the = (name: string): Call => {
  expect(named(name), name).toHaveLength(1);
  return named(name)[0];
};
const launches = () => calls().filter((c) => c.events.includes('fired'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeContext.refuses = false;
});

// ---------- each sound on its own ----------

const CREWED: VehicleId[] = ['ballista', 'mangonel', 'trebuchet', 'howitzer', 'mortar'];
const GUNS: VehicleId[] = ['tiger2', 'abrams', 'runner', 'runnerBike', 'quarryback'];
const fired: SimEvent = { type: 'fired', side: 'player', shell: 'shell', proc: false };
const bottle: SimEvent = { type: 'impact', pos: { x: 0, y: 0, z: 0 }, shell: 'molotov', on: 'ground', radius: 1, by: 'player' };
const SCENE_CAP = 1.8;

/** Columns of a building that came down. */
const fall = (cells: number): SimEvent => ({ type: 'collapse', cells: Array.from({ length: cells }, (_, i) => i) });
const landing = (shell: ShellId, x = 0): SimEvent => (
  { type: 'impact', pos: { x, y: 3, z: 0 }, shell, on: 'ground', radius: 2, by: 'player' }
);
const LANDING: ShellId[] = ['shell', 'boulder', 'lance', 'rooster', 'bomb1910'];
const dry: Place = { ear: { x: 0, y: 3, z: 0 }, wet: () => false, pellets: false };

/** Each sound, and the most its gains may add up to. */
const SOUNDS: [string, number, (sound: Sound) => void][] = [
  ...[...CREWED, ...GUNS].map((id): [string, number, (s: Sound) => void] => (
    [`${id} launch`, 1.75, (s) => s.play([fired], undefined, id)]
  )),
  ...CREWED.map((id): [string, number, (s: Sound) => void] => (
    [`${id} wind-up`, 1, (s) => s.play([], 'windUp', id)]
  )),
  ...([
    'lanceRise', 'lanceStrike', 'boulderRise', 'boulderStrike', 'roosterRise', 'roosterStrike',
    'reflectRise', 'reflectStrike', 'interceptRise',
  ] as SceneSound[]).map((name): [string, number, (s: Sound) => void] => [name, SCENE_CAP, (s) => s.play([], name)]),
  ['deflect', SCENE_CAP, (s) => s.effect('deflect')],
  ['shotDown', SCENE_CAP, (s) => s.effect('shotDown')],
  ['breakdown', SCENE_CAP, (s) => s.play([{ type: 'breakdown', side: 'computer' }])],
  ['thunder', SCENE_CAP, (s) => s.play([{ type: 'shock', pos: { x: 0, y: 3, z: 0 }, radius: 5 }])],
  ['paralysed buzz', 0.6, (s) => s.play([{ type: 'paralysed', side: 'computer' }])],
  ['sword split', 0.6, (s) => s.play([{ type: 'split', pos: { x: 0, y: 9, z: 0 } }])],
  ['sword thunk', 0.9, (s) => s.play(Array.from({ length: 5 }, (_, cell) => ({ type: 'swordLanded' as const, cell })))],
  ['sword ring', 0.6, (s) => s.play(Array.from({ length: 100 }, (_, cell) => ({ type: 'swordBroken' as const, cell, cause: 'blast' as const })))],
  ['crackle', 0.5, (s) => s.effect('crackle')],
  ['split rattle', 0.6, (s) => s.effect('splitStart')],
  ['split burst', 1.2, (s) => s.effect('splitBurst')],
  ['molotov', 1.3, (s) => s.play([bottle])],
  ...LANDING.map((shell): [string, number, (s: Sound) => void] => (
    [`a ${shell} landing`, 2, (s) => s.play([landing(shell)])]
  )),
  ['a splash', 1.2, (s) => s.play([landing('shell')], undefined, undefined, { ...dry, wet: () => true })],
  ['pellets', 1.2, (s) => s.play(Array.from({ length: 6 }, () => landing('shell')), undefined, undefined, { ...dry, pellets: true })],
  ['a large collapse', 1.3, (s) => s.play([fall(200)])],
  ['a 1910 with a large collapse', 2, (s) => s.play([landing('bomb1910'), fall(200)])],
  ['fuse', 0.2, (s) => s.effect('fuse')],
  ...[1, 2, 3, 4].map((level): [string, number, (s: Sound) => void] => [`medal ${level}`, 0.6, (s) => s.medal(level)]),
  ['victory with awards', 0.5, (s) => s.outcome('won', 9)],
  ['defeat with awards', 1, (s) => s.outcome('lost', 9)],
  ['no result', 0.25, (s) => s.outcome('none')],
];

describe.each([
  ['swordLanded', { type: 'swordLanded', cell: 1 }],
  ['swordBroken', { type: 'swordBroken', cell: 1, cause: 'blast' }],
] as [string, SimEvent][])('many %s events', (_name, event) => {
  it('are heard once when they come close together, and again later', async () => {
    const actual = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
    const page = new EventTarget();
    stubAudio(page);
    const sound = actual.createSound();
    page.dispatchEvent(new Event('click'));
    const audio = FakeContext.made[0];
    const sources = () => audio.nodes.filter((n) => n.from >= 0).length;
    sound.play([event]);
    const once = sources();
    for (let i = 0; i < 4; i++) sound.play([event]); // one in each step
    expect(sources()).toBe(once);
    audio.currentTime += 0.3;
    sound.play([event]);
    expect(sources()).toBeGreaterThan(once);
  });
});

describe('impacts and collapses', () => {
  async function heard(events: SimEvent[], place?: Place): Promise<FakeContext> {
    const actual = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
    const page = new EventTarget();
    stubAudio(page);
    const sound = actual.createSound();
    page.dispatchEvent(new Event('click'));
    sound.play(events, undefined, undefined, place);
    return FakeContext.made[0];
  }
  const signature = (nodes: Node[]) => JSON.stringify(nodes.map((n) => [n.type, pitchOf(n), levelOf(n), n.from, n.until]));

  it('gives each shell a sound of its own, and one for each step', async () => {
    const all = new Set<string>();
    for (const shell of LANDING) {
      const once = signature((await heard([landing(shell)])).sources);
      expect(signature((await heard([landing(shell), landing(shell)])).sources)).toBe(once);
      all.add(once);
    }
    expect(all.size).toBe(LANDING.length);
  });

  it('makes the 1910 the largest', async () => {
    const size = async (shell: ShellId) => {
      const { sources } = await heard([landing(shell)]);
      return [peak(sources), length(sources, 0)];
    };
    const [loud, long] = await size('bomb1910');
    for (const shell of LANDING.slice(0, -1)) {
      const [level, seconds] = await size(shell);
      expect(level).toBeLessThan(loud);
      expect(seconds).toBeLessThan(long);
    }
  });

  it('pops pellets one after another', async () => {
    const { sources } = await heard(Array.from({ length: 5 }, () => landing('shell')), { ...dry, pellets: true });
    expect(new Set(sources.map((s) => s.from)).size).toBe(5);
    expect(blast(sources)).toBe(false);
  });

  it('splashes in place of the boom, and muffles what is far off', async () => {
    expect(blast((await heard([landing('shell')], { ...dry, wet: () => true })).sources)).toBe(false);
    const near = await heard([landing('shell')], dry);
    const far = await heard([landing('shell', 40)], dry);
    expect(blast(near.sources)).toBe(true);
    // A filter and a gain before them.
    expect(far.nodes.some((n) => n.frequency.value > 0 && n.frequency.value < 3000 && n.gain.value === 0 && !('kind' in n)))
      .toBe(true);
    expect(far.nodes.length).toBe(near.nodes.length + 2);
  });

  it('lengthens and loudens a collapse with its columns, up to 40', async () => {
    const of = async (cells: number) => (await heard([fall(cells)])).sources;
    const [small, large, huge] = [await of(3), await of(40), await of(400)];
    expect(large.length).toBeGreaterThan(small.length);
    expect(length(large, 0)).toBeGreaterThan(length(small, 0) + 1);
    expect(peak(large)).toBeGreaterThan(peak(small));
    expect(length(small, 0)).toBeLessThan(1.6);
    expect(signature(huge)).toBe(signature(large));
  });
});

describe.each(SOUNDS)('the sound of %s', (_name, cap, make) => {
  function setup(muted = false) {
    const page = new EventTarget();
    stubAudio(page, muted);
    const sound = createSound();
    page.dispatchEvent(new Event('click'));
    return { sound, audio: FakeContext.made[0] };
  }

  it('stays under its cap', async () => {
    const actual = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
    const page = new EventTarget();
    stubAudio(page);
    const sound = actual.createSound();
    page.dispatchEvent(new Event('click'));
    make(sound);
    const { sources } = FakeContext.made[0];
    expect(sources.length).toBeGreaterThan(0);
    expect(peak(sources)).toBeLessThanOrEqual(cap);
    // Noise is one second long.
    for (const s of sources) if ('buffer' in s && s.buffer) expect(s.until - s.from).toBeLessThanOrEqual(1.0001);
  });

  it('makes nothing when sound is off or the context is not running', () => {
    for (const muted of [true, false]) {
      FakeContext.refuses = !muted;
      const { sound, audio } = setup(muted);
      const made = audio.nodes.length;
      expect(() => make(sound)).not.toThrow();
      sound.effect('hush');
      expect(audio.nodes).toHaveLength(made);
    }
  });
});

// ---------- the long sounds of a map, which the music makes room for ----------

describe('a long hazard sound', () => {
  async function unlocked(muted = false) {
    const actual = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
    const page = new EventTarget();
    stubAudio(page, muted);
    const sound = actual.createSound();
    page.dispatchEvent(new Event('click'));
    return { sound, audio: FakeContext.made[0] };
  }
  /** When the last of them falls silent: noise that does not loop ends with the second of it there is. */
  const heardUntil = (sources: Node[]) => Math.max(...sources.map((s) => (
    'kind' in s && s.kind === 'noise' && !s.loop ? Math.min(s.until, s.from + 1) : s.until
  )));
  const HAZARDS = ['shellsFall', 'trainRun', 'tramRun', 'scootersRun', 'fireworksRun', 'truckTune', 'jet'] as const;

  it.each(HAZARDS)('%s is sounding until the last of it has ended, or a hush', async (name) => {
    const { sound, audio } = await unlocked();
    expect(sound.hazardSounding()).toBe(false);
    audio.currentTime = 5;
    sound.effect(name);
    const end = heardUntil(audio.sources);
    expect(sound.hazardSounding()).toBe(true);
    audio.currentTime = end - 0.01;
    expect(sound.hazardSounding()).toBe(true);
    audio.currentTime = end + 0.01;
    expect(sound.hazardSounding()).toBe(false);
    sound.effect(name);
    expect(sound.hazardSounding()).toBe(true);
    sound.effect('hush');
    expect(sound.hazardSounding()).toBe(false);
  });

  /** The map's other sounds of 0.8 s and longer, by what lets each be heard. */
  const MAP_SOUNDS: [string, (sound: Sound) => void][] = [
    ...([
      ['sandstorm gust', { type: 'spell', kind: 'storm', stage: 'warn' }],
      ['fountain jets', { type: 'spell', kind: 'fountain', stage: 'warn' }],
      ['train horn', { type: 'trainAnnounced' }],
      ['tram bell', { type: 'trainAnnounced', kind: 'tram' }],
      ['ferry horn', { type: 'ferryMoved', leaves: true }],
      ['barge horn', { type: 'bargesAnnounced' }],
      ['bridge alarm', { type: 'bridgeAnnounced' }],
      ['bridge winch', { type: 'bridgeOpened' }],
      ['hydrant hiss', { type: 'hydrantBurst' }],
      ['plunge', { type: 'boatSunk' }],
    ] as const).map(([name, event]): [string, (s: Sound) => void] => [name, (s) => s.play([event as unknown as SimEvent])]),
  ];

  // The asked times, from the call at 5 s: when each noise starts and stops, and whether it loops.
  it.each([
    ['sandstorm gust', { type: 'spell', kind: 'storm', stage: 'warn' }, 2.4,
      [[0, 2.4, true], [0.5, 2.3, true], [0, 2.2, true]]],
    ['fountain jets', { type: 'spell', kind: 'fountain', stage: 'warn' }, 2, [[0, 2, true], [0.1, 1.9, true]]],
    ['hydrant hiss', { type: 'hydrantBurst' }, 1.12, [[0.02, 1.12, true], [0.02, 0.82, false]]],
  ] as const)('the noise of the %s lasts as long as is asked', async (_name, event, seconds, wanted) => {
    const { sound, audio } = await unlocked();
    audio.currentTime = 5;
    sound.play([event as unknown as SimEvent]);
    const noises = audio.sources.filter((s) => 'kind' in s && s.kind === 'noise');
    expect(noises.map((s) => s.loop)).toEqual(wanted.map(([, , loop]) => loop));
    noises.forEach((s, i) => {
      expect(s.from - 5).toBeCloseTo(wanted[i][0], 6);
      expect(s.until - 5).toBeCloseTo(wanted[i][1], 6);
    });
    audio.currentTime = 5 + seconds - 0.01;
    expect(sound.hazardSounding()).toBe(true);
    audio.currentTime = 5 + seconds + 0.01;
    expect(sound.hazardSounding()).toBe(false);
  });

  it('does not loop noise of a second or less', async () => {
    const { sound, audio } = await unlocked();
    sound.effect('trainRun');
    const noises = audio.sources.filter((s) => 'kind' in s && s.kind === 'noise');
    expect(noises.some((s) => Math.abs(s.until - s.from - 1) < 1e-9)).toBe(true);
    expect(noises.filter((s) => s.loop)).toEqual([]);
  });

  it.each(MAP_SOUNDS)('the %s is sounding until the last of it has ended, or a hush', async (_name, make) => {
    const { sound, audio } = await unlocked();
    audio.currentTime = 5;
    make(sound);
    const end = heardUntil(audio.sources);
    expect(end - 5).toBeGreaterThanOrEqual(0.8);
    expect(sound.hazardSounding()).toBe(true);
    audio.currentTime = end - 0.01;
    expect(sound.hazardSounding()).toBe(true);
    audio.currentTime = end + 0.01;
    expect(sound.hazardSounding()).toBe(false);
    make(sound);
    sound.effect('hush');
    expect(sound.hazardSounding()).toBe(false);
  });

  it.each(MAP_SOUNDS)('the %s is sounding to its end by a clock that moves while it is scheduled', async (_name, make) => {
    const { sound, audio } = await unlocked();
    let time = 5;
    Object.defineProperty(audio, 'currentTime', { get: () => (time += 0.002), configurable: true });
    make(sound);
    const end = heardUntil(audio.sources);
    Object.defineProperty(audio, 'currentTime', { value: end - 0.001, configurable: true });
    expect(sound.hazardSounding()).toBe(true);
    Object.defineProperty(audio, 'currentTime', { value: end + 0.001, configurable: true });
    expect(sound.hazardSounding()).toBe(false);
  });

  // Every turn begins with one of these: the music would dip each time.
  it.each(['tollHigh', 'tollLow', 'strikeHigh', 'strikeLow'] as const)('%s is none', async (name) => {
    const { sound, audio } = await unlocked();
    sound.effect(name);
    expect(audio.sources.length).toBeGreaterThan(0);
    expect(sound.hazardSounding()).toBe(false);
  });

  it.each([['elise', 0.1], ['prayer', 0.9]])('the truck plays %s loud enough to be heard over the music', async (_tune, chance) => {
    const { sound, audio } = await unlocked();
    vi.spyOn(Math, 'random').mockReturnValue(chance);
    sound.effect('truckTune');
    expect(peak(audio.sources)).toBeCloseTo(0.475, 6);
    vi.mocked(Math.random).mockRestore();
  });

  it('lasts as long as the longest of those that sound together', async () => {
    const { sound, audio } = await unlocked();
    sound.effect('trainRun');
    sound.effect('shellsFall'); // the shorter one, through the same bus
    audio.currentTime = 1.5;
    expect(sound.hazardSounding()).toBe(true);
  });

  it('is not heard while the context has yet to go on again', async () => {
    const { sound, audio } = await unlocked();
    sound.effect('scootersRun');
    Object.assign(audio, {
      suspend: () => Promise.resolve(void (audio.state = 'suspended')),
      resume: () => new Promise<void>(() => {}),
    });
    sound.hold(true);
    sound.hold(false);
    expect(sound.hazardSounding()).toBe(false);
    audio.state = 'running';
    expect(sound.hazardSounding()).toBe(true);
  });

  it.each(HAZARDS)('%s is sounding to its end by a clock that moves while it is scheduled', async (name) => {
    const { sound, audio } = await unlocked();
    let time = 5;
    Object.defineProperty(audio, 'currentTime', { get: () => (time += 0.002), configurable: true });
    sound.effect(name);
    const end = heardUntil(audio.sources);
    Object.defineProperty(audio, 'currentTime', { value: end - 0.001, configurable: true });
    expect(sound.hazardSounding()).toBe(true);
    Object.defineProperty(audio, 'currentTime', { value: end + 0.001, configurable: true });
    expect(sound.hazardSounding()).toBe(false);
  });

  it('is not one that a splitting shot has faded away', async () => {
    const { sound } = await unlocked();
    sound.effect('scootersRun');
    sound.effect('splitStart');
    expect(sound.hazardSounding()).toBe(false);
  });

  it.each([
    ['deflect', (s: Sound) => s.effect('deflect')],
    ['shotDown', (s: Sound) => s.effect('shotDown')],
    ['fuse', (s: Sound) => s.effect('fuse')],
    ['crackle', (s: Sound) => s.effect('crackle')],
    ['splitStart', (s: Sound) => s.effect('splitStart')],
    ['splitBurst', (s: Sound) => s.effect('splitBurst')],
    ['an impact', (s: Sound) => s.play([landing('shell')])],
    ['a shot', (s: Sound) => s.play([fired], undefined, 'howitzer')],
    ['the rotor of a helicopter', (s: Sound) => s.rotor(true)],
    ['engines starting off', (s: Sound) => s.play([{ type: 'trainAnnounced', kind: 'scooters' } as unknown as SimEvent])],
    ['a helicopter coming down', (s: Sound) => s.play([{ type: 'helicopterDown' } as unknown as SimEvent])],
  ])('is not %s', async (_name, make) => {
    const { sound } = await unlocked();
    make(sound);
    expect(sound.hazardSounding()).toBe(false);
  });

  it.each([
    ['muted', (s: Sound) => s.setMuted(true)],
    ['at volume 0', (s: Sound) => s.setVolume(0)],
    ['while the match waits', (s: Sound) => s.hold(true)],
    ['cut off by a new scene', (s: Sound) => s.play([], 'lanceRise')],
  ])('is not heard %s', async (_name, stop) => {
    const { sound, audio } = await unlocked();
    Object.assign(audio, { suspend: () => Promise.resolve() });
    sound.effect('scootersRun');
    stop(sound);
    expect(sound.hazardSounding()).toBe(false);
  });

  it.each(['truckTune', 'jet'] as const)('%s is cut off by the result', async (name) => {
    const { sound } = await unlocked();
    sound.effect(name);
    sound.outcome('won');
    expect(sound.hazardSounding()).toBe(false);
  });

  it('is none while the sound is off, or before a gesture', async () => {
    const { sound } = await unlocked(true);
    sound.effect('scootersRun');
    expect(sound.hazardSounding()).toBe(false);
    const actual = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
    expect(actual.createSound().hazardSounding()).toBe(false);
  });
});

// ---------- firing ----------

describe.each(['player', 'computer'] as Side[])('the firing of the %s', (side) => {
  function fire(id: VehicleId, shell = 'shell') {
    const vehicle = id === 'runnerBike' ? 'runner' : id;
    const [mine, theirs] = side === 'player' ? [vehicle, 'tiger2'] : ['tiger2', vehicle];
    const game = begin(`vehicle=${mine}&enemy=${theirs}&shell=${shell}&seed=2`);
    const { sim } = game;
    if (id === 'runnerBike') Object.assign(sim.state[side], { id });
    sim.endMove();
    if (side === 'player') {
      sim.setAim(1.571, 0.5);
      sim.fire();
    } else Object.assign(sim.state, { turn: 'computer', phase: 'aim', computerShell: shell });
    seen.calls = [];
    until(() => game.renderer.windingUp() || launches().length > 0);
    return game;
  }

  it.each(CREWED)('%s: the crew at its stages, then one launch', (id) => {
    const { renderer } = fire(id);
    const loading = the('windUp');
    expect([loading.shooter, loading.nodes.length > 0, launches().length]).toEqual([id, true, 0]);
    // Nothing of it is still to come when the shot leaves.
    expect(length(loading.nodes, loading.at)).toBeLessThanOrEqual(windUpOf(id) + 0.01);
    expect(Math.min(...loading.nodes.map((n) => n.from)) - loading.at).toBeLessThan(0.7);
    until(() => !renderer.windingUp());
    frames(30);
    const [launch] = launches();
    expect([launches().length, launch.shooter]).toEqual([1, id]);
    expect(launch.at - loading.at).toBeCloseTo(windUpOf(id), 0);
    expect(launch.nodes.length).toBeGreaterThan(0);
    expect(plainFire(launch.nodes)).toBe(false);
  });

  it.each(GUNS)('%s: one launch, at once', (id) => {
    fire(id);
    frames(20);
    expect(named('windUp')).toHaveLength(0);
    const [launch] = launches();
    expect([launches().length, launch.shooter]).toEqual([1, id]);
    expect(launch.nodes.length).toBeGreaterThan(0);
    expect(plainFire(launch.nodes)).toBe(false);
  });

  it.each(['tiger2', 'howitzer'] as VehicleId[])('%s: the beam has its own sound and no other launch', (id) => {
    const { renderer } = fire(id, 'beam');
    until(() => !renderer.windingUp() && calls().some((c) => c.events.includes('beam')));
    const all = calls().filter((c) => c.name === 'play').flatMap((c) => c.nodes);
    expect(all.filter((n) => n.type === 'sawtooth' && pitchOf(n) === 1400)).toHaveLength(1);
    expect(launches().flatMap((c) => c.nodes).filter((n) => n.type === 'square')).toHaveLength(0);
  });

  it.each(['quit', 'new match'])('is cut off by a %s while the crew loads', (how) => {
    const { handlers } = fire('trebuchet');
    const loading = the('windUp');
    frames(20);
    if (how === 'quit') handlers.onQuit();
    else handlers.onStart('tiger2', 'shell');
    expect(envelopeOf(loading.nodes[0]).to!.off).toBe(true);
    seen.calls = [];
    frames(200);
    // But for the bell of the new match, on a map that has a bell tower.
    expect(calls().filter((c) => !c.name.startsWith('toll')).flatMap((c) => c.nodes)).toHaveLength(0);
  });
});

it('a bottle is heard breaking and burning once, in place of its blasts', () => {
  const { sim } = begin('vehicle=howitzer&enemy=tiger2&shell=molotov&seed=1');
  sim.endMove();
  aimAt(sim);
  sim.fire();
  seen.calls = [];
  until(() => sim.state.turn === 'computer');
  const impacts = calls().filter((c) => c.events.includes('impact'));
  expect(impacts.length).toBeGreaterThan(1); // the bottle, then its fireballs
  const breaking = impacts.filter((c) => c.nodes.some((n) => pitchOf(n.to!) === undefined && n.to!.frequency.value === 4200));
  expect(breaking).toHaveLength(1);
  expect(breaking[0]).toBe(impacts[0]);
  expect(impacts.some((c) => blast(c.nodes))).toBe(false);
  expect(length(breaking[0].nodes, breaking[0].at)).toBeGreaterThan(1.5);
});

it('a 1910 shell ticks as it rolls, and only then', () => {
  const { sim } = begin('vehicle=abrams&enemy=tiger2&shell=bomb1910&seed=3');
  sim.endMove();
  sim.setAim(1.571, 0.1);
  sim.fire();
  seen.calls = [];
  let rolled = 0;
  until(() => {
    if (sim.state.projectiles.some((p) => p.rolling)) rolled++;
    return sim.state.turn === 'computer';
  });
  expect(rolled).toBeGreaterThan(30);
  const ticks = named('fuse').filter((c) => c.nodes.length > 0);
  expect(ticks.length).toBeGreaterThan(1);
  expect(ticks.length).toBeLessThan(rolled / 5);
});

// ---------- the scenes ----------

const KILLS = [['lance', 'ballista', 1.14], ['boulder', 'trebuchet', 1.14], ['rooster', 'howitzer', 1.78]] as const;

describe.each(KILLS)('the instant kill by the %s', (shell, vehicle, after) => {
  function kill() {
    const game = begin(`vehicle=${vehicle}&shell=${shell}&enemy=tiger2&seed=1`);
    const { sim, renderer } = game;
    sim.endMove();
    aimAt(sim);
    sim.fire();
    for (const p of sim.state.projectiles) p.proc = true;
    until(() => renderer.sceneAwaits() === 'killed');
    return game;
  }

  it('builds up as the scene begins and strikes at its cue, in place of the blast and hit', () => {
    const { renderer, audio } = kill();
    const rise = the(`${shell}Rise`);
    expect(rise.nodes.length).toBeGreaterThan(0);
    while (renderer.sceneAwaits() === 'killed') {
      expect(named(`${shell}Strike`)).toHaveLength(0);
      expect(calls().some((c) => c.events.includes('impact'))).toBe(false);
      frames(1);
    }
    const strike = the(`${shell}Strike`);
    expect(strike.events).toContain('impact');
    expect(strike.events).toContain('damage');
    expect(Math.abs(strike.at - rise.at - after)).toBeLessThan(0.1);
    frames(200);
    const from = calls().slice(calls().indexOf(rise)).flatMap((c) => c.nodes);
    expect([blast(from), hit(from)]).toEqual([false, false]);
    expect(peak(audio.sources.filter((s) => s.from >= rise.at))).toBeLessThanOrEqual(SCENE_CAP);
  });

  it.each(['quit', 'new match'])('has nothing further after a %s', (how) => {
    const { handlers } = kill();
    const rise = the(`${shell}Rise`);
    frames(20);
    if (how === 'quit') handlers.onQuit();
    else handlers.onStart('tiger2', 'shell');
    expect(envelopeOf(rise.nodes[0]).to!.off).toBe(true);
    frames(300);
    expect(named(`${shell}Strike`)).toHaveLength(0);
  });
});

/** The beam that is thrown back, and the rooster that is shot down. */
function scene(query: string, pitch: number, side: Side) {
  const game = begin(query);
  const { sim, renderer } = game;
  sim.endMove();
  if (side === 'player') {
    sim.setAim(1.571, pitch);
    sim.fire();
  }
  until(() => renderer.inScene());
  return game;
}
const REFLECT = 'vehicle=howitzer&shell=beam&enemy=ballista&seed=1';
const SHOT_DOWN = 'vehicle=howitzer&shell=rooster&enemy=abrams&seed=2';

describe('the thrown-back beam', () => {
  it('clatters and hums, cracks on the barrier, and strikes at its cue', () => {
    const { renderer } = scene(REFLECT, -0.012, 'player');
    const rise = the('reflectRise');
    expect(named('deflect')).toHaveLength(0);
    until(() => named('deflect').length > 0);
    expect(named('reflectStrike')).toHaveLength(0);
    expect(Math.abs(the('deflect').at - rise.at - 0.82)).toBeLessThan(0.1);
    until(() => renderer.sceneAwaits() === null);
    const strike = the('reflectStrike');
    expect(strike.events).toContain('damage');
    expect(Math.abs(strike.at - rise.at - 1.38)).toBeLessThan(0.1);
    frames(100);
    const all = calls().slice(calls().indexOf(rise)).flatMap((c) => c.nodes);
    // No old blip, and no plain hit beside the strike.
    expect([has(all, 'square', 700, 0.25), hit(all)]).toEqual([false, false]);
    expect(peak(FakeContext.made[0].sources.filter((s) => s.from >= rise.at))).toBeLessThanOrEqual(2);
  });

  it('has nothing further after a quit', () => {
    const { handlers } = scene(REFLECT, -0.012, 'player');
    frames(10);
    handlers.onQuit();
    frames(300);
    expect([named('deflect').length, named('reflectStrike').length]).toEqual([0, 0]);
    expect(envelopeOf(the('reflectRise').nodes[0]).to!.off).toBe(true);
  });
});

describe('the rooster shot down', () => {
  it('comes crowing into the gun fire, and bursts at its cue without the old blip', () => {
    const { renderer } = scene(SHOT_DOWN, 0.247, 'player');
    const rise = the('interceptRise');
    expect(named('shotDown')).toHaveLength(0);
    until(() => renderer.sceneAwaits() === null);
    const burst = the('shotDown');
    expect(Math.abs(burst.at - rise.at - 0.9)).toBeLessThan(0.1);
    expect(burst.nodes.length).toBeGreaterThan(5);
    expect(hit(burst.nodes)).toBe(false);
    expect(peak(FakeContext.made[0].sources.filter((s) => s.from >= rise.at))).toBeLessThanOrEqual(2);
  });

  it('has nothing further after a quit', () => {
    const { handlers } = scene(SHOT_DOWN, 0.247, 'player');
    frames(10);
    handlers.onQuit();
    frames(300);
    expect(named('shotDown')).toHaveLength(0);
    expect(envelopeOf(the('interceptRise').nodes[0]).to!.off).toBe(true);
  });
});

describe('whose shot it is', () => {
  /** What is heard of this event alone, in a step of the turn of this side. */
  function heardIn(turn: Side, query: string, event: SimEvent): Node[] {
    const { sim } = begin(query);
    sim.state.turn = turn;
    vi.spyOn(sim, 'step').mockReturnValueOnce([event]);
    frames(1);
    return calls().filter((c) => c.events.length > 0 || c.name === 'shotDown').flatMap((c) => c.nodes);
  }

  it.each(['player', 'computer'] as Side[])('tells a pellet of a Mangonel from a shell, in the turn of the %s', (turn) => {
    const query = 'vehicle=mangonel&enemy=tiger2&shell=shell&seed=1';
    const blasts = (['player', 'computer', 'field'] as const).map((by) => {
      const nodes = heardIn(turn, query, { ...landing('shell'), by } as SimEvent);
      expect(nodes.length).toBeGreaterThan(0);
      return blast(nodes);
    });
    expect(blasts).toEqual([false, true, true]);
  });

  it.each(['player', 'computer'] as Side[])('tells a rooster that is shot down by who stops it, in the turn of the %s', (turn) => {
    const query = 'vehicle=abrams&enemy=abrams&shell=rooster&seed=2';
    const down = (['player', 'computer'] as const).map((side) => {
      heardIn(turn, query, { type: 'blocked', side });
      return named('shotDown').length;
    });
    expect(down).toEqual([0, 1]);
  });
});

// ---------- the split ----------

describe('a runner that comes apart', () => {
  type Cause = 'hit' | 'burn' | 'reflect' | 'kill';

  function split(cause: Cause) {
    const query = {
      hit: 'vehicle=howitzer&enemy=runner&shell=lance',
      burn: 'vehicle=howitzer&enemy=runner&shell=shell',
      reflect: 'vehicle=runner&enemy=ballista&shell=beam',
      kill: 'vehicle=ballista&enemy=runner&shell=lance',
    }[cause];
    const game = begin(`${query}&seed=1`);
    const { sim, renderer } = game;
    const side: Side = cause === 'reflect' ? 'player' : 'computer';
    Object.assign(sim.state[side], { hp: 1, energy: 0 });
    if (cause === 'burn') Object.assign(sim.state[side], { burnStacks: 1, burnTurnsLeft: 4 });
    sim.endMove();
    if (cause === 'burn') sim.setAim(sim.state.player.yaw + 2, 0.2);
    else if (cause === 'reflect') sim.setAim(1.571, -0.012);
    else aimAt(sim);
    sim.fire();
    if (cause === 'kill') for (const p of sim.state.projectiles) p.proc = true;
    until(() => sim.state[side].id === 'runnerBike');
    if (renderer.windingUp()) until(() => !renderer.windingUp());
    frames(1);
    return game;
  }

  it.each(['hit', 'burn', 'reflect', 'kill'] as Cause[])('by a %s: rattles as it begins and bursts at the cue', (cause) => {
    const { renderer } = split(cause);
    expect([named('splitStart').length, named('splitBurst').length]).toEqual([0, 0]);
    until(() => named('splitStart').length > 0);
    const start = the('splitStart');
    expect([named('splitBurst').length, renderer.sceneAwaits()]).toEqual([0, 'split']);
    until(() => renderer.sceneAwaits() === null);
    const burst = the('splitBurst');
    expect(burst.at - start.at).toBeCloseTo(0.45, 1);
    expect(length([...start.nodes, ...burst.nodes], start.at)).toBeLessThan(2);
  });

  it('turns down what is left of the kill that caused it', () => {
    split('kill');
    const bus = envelopeOf(the('lanceRise').nodes[0]).to!;
    until(() => named('splitStart').length > 0);
    expect(bus.gain.steps.at(-1)!.value).toBeLessThan(0.3);
    expect(envelopeOf(the('splitStart').nodes[0]).to).not.toBe(bus);
  });

  it.each(['quit', 'new match'])('has no later part after a %s', (how) => {
    const { handlers } = split('hit');
    until(() => named('splitStart').length > 0);
    frames(5);
    if (how === 'quit') handlers.onQuit();
    else handlers.onStart('howitzer', 'shell');
    frames(300);
    expect(named('splitBurst')).toHaveLength(0);
    expect(envelopeOf(the('splitStart').nodes[0]).to!.off).toBe(true);
  });
});

// ---------- the breakdown ----------

describe.each(['player', 'computer'] as Side[])('a Tiger II of the %s that breaks down', (side) => {
  it('is heard once, crackles as a later turn begins while it cannot move, and not after', () => {
    const { sim } = begin('vehicle=tiger2&enemy=tiger2&shell=shell&seed=2');
    const state = sim.state;
    const real = sim.step.bind(sim);
    let queued: SimEvent[] = [{ type: 'breakdown', side }];
    vi.spyOn(sim, 'step').mockImplementation((dt, input) => [...real(dt, input), ...queued.splice(0)]);
    state[side].brokenDown = true;
    frames(1);
    const heard = calls().filter((c) => c.events.includes('breakdown'));
    expect([heard.length, heard[0].nodes.length > 0]).toEqual([1, true]);
    frames(60);
    expect(named('crackle')).toHaveLength(0);

    /** The next turn begins, with this side's tank still `broken`. */
    const turn = (broken: boolean) => {
      state.player.brokenDown = state.computer.brokenDown = false;
      state[side].brokenDown = broken;
      seen.calls = [];
      queued = [{ type: 'phase', turn: state.turn, phase: 'move' }];
      frames(1);
    };
    turn(true);
    expect(the('crackle').nodes.length).toBeGreaterThan(0);
    expect(length(the('crackle').nodes, the('crackle').at)).toBeLessThan(0.4);
    turn(false);
    expect(named('crackle')).toHaveLength(0);
  });
});

// ---------- driving ----------

const VEHICLES: VehicleId[] = [...CREWED, ...GUNS];

/** The game's sound on its own, unlocked, with the nodes it makes from here on. */
async function alone(muted = false, root?: EventTarget, ignored?: (node: HTMLElement) => boolean) {
  const actual = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
  const page = new EventTarget();
  stubAudio(page, muted);
  const sound = actual.createSound(root as HTMLElement | undefined, ignored);
  page.dispatchEvent(new Event('click'));
  // The match's own context, and that of the buttons.
  const contexts = [...FakeContext.made];
  const before = contexts.map(({ nodes }) => nodes.length);
  return { sound, audio: contexts[0], actual, made: () => contexts.flatMap(({ nodes }, i) => nodes.slice(before[i])) };
}
/** Lets the sources that were told to stop say so, and returns the nodes still wired up. */
function left(nodes: Node[]): Node[] {
  for (const n of nodes) if (n.until < Infinity) n.onended?.();
  return nodes.filter((n) => !n.off);
}

describe('a vehicle on the move', () => {
  it('has one voice, whose nodes all go when it stops', async () => {
    const { sound, audio, made } = await alone();
    sound.drive('player', { id: 'tiger2', speed: 3 });
    const count = made().length;
    for (let i = 0; i < 100; i++) sound.drive('player', { id: 'tiger2', speed: 3 });
    expect(made()).toHaveLength(count);
    expect(count).toBeLessThanOrEqual(12);
    expect(made().filter((n) => n.loop)).toHaveLength(1);
    audio.currentTime = 2;
    sound.drive('player', null);
    for (const n of made().filter((s) => 'kind' in s)) expect(n.until).toBeCloseTo(2.08, 3);
    expect(left(made())).toHaveLength(0);
  });

  it('leaks nothing over many starts and stops, and never has more than two', async () => {
    const { sound, made } = await alone();
    for (let i = 0; i < 200; i++) {
      for (const side of ['player', 'computer'] as Side[]) sound.drive(side, { id: VEHICLES[i % 10], speed: 3 });
      expect(made().filter((n) => n.loop && n.until === Infinity).length).toBeLessThanOrEqual(2);
    }
    for (const side of ['player', 'computer'] as Side[]) sound.drive(side, null);
    expect(left(made())).toHaveLength(0);
  });

  it('is louder and higher when faster, and quieter on the other side', async () => {
    const { sound, made } = await alone();
    sound.drive('player', { id: 'abrams', speed: 2 });
    const master = made()[0];
    const engine = made().find((n) => 'kind' in n)!;
    const slow = [master.gain.steps.at(-1)!.value, engine.frequency.value];
    sound.drive('player', { id: 'abrams', speed: 5 });
    expect(master.gain.steps.at(-1)!.value).toBeGreaterThan(slow[0]);
    expect(engine.frequency.steps.at(-1)!.value).toBeGreaterThan(slow[1]);
    sound.drive('computer', { id: 'abrams', speed: 5 });
    const theirs = made().filter((n) => n.gain.steps.length > 0).at(-1)!;
    expect(theirs.gain.steps.at(-1)!.value).toBeLessThan(master.gain.steps.at(-1)!.value);
  });

  it('sounds its own way for each vehicle, well under a shot', async () => {
    const all = new Set<string>();
    for (const id of VEHICLES) {
      const { sound, made, actual } = await alone();
      sound.drive('player', { id, speed: 6 });
      const gait = actual.GAITS[id];
      all.add(JSON.stringify(gait));
      expect(made().some((n) => n.frequency.value === gait.ground[1])).toBe(true);
      const sum = gait.level + (gait.over?.[2] ?? 0) + gait.ground[2];
      // Two of them over the heaviest launch or landing.
      expect(2 * sum * 1.1 + 1.85).toBeLessThanOrEqual(2.5);
    }
    expect(all.size).toBe(VEHICLES.length);
  });

  it('is stopped by hiding the page, by hush and by turning the sound off', async () => {
    for (const how of ['hidden', 'hush', 'muted']) {
      const { sound, made } = await alone();
      sound.drive('player', { id: 'tiger2', speed: 3 });
      if (how === 'hidden') {
        Object.assign(document, { hidden: true });
        document.dispatchEvent(new Event('visibilitychange'));
      } else if (how === 'hush') sound.effect('hush');
      else sound.setMuted(true);
      expect(left(made()), how).toHaveLength(0);
    }
  });

  it('makes nothing when sound is off or the context is not running', async () => {
    for (const muted of [true, false]) {
      FakeContext.refuses = !muted;
      const { sound, made } = await alone(muted);
      sound.drive('player', { id: 'tiger2', speed: 3 });
      sound.drive('player', 'skid');
      sound.drive('player', null);
      expect(made()).toHaveLength(0);
    }
  });

  it('starts as the player drives, and stops with the stick, the turn or a quit', () => {
    const { sim, handlers } = begin('vehicle=tiger2&enemy=tiger2&shell=shell&seed=2');
    const audio = FakeContext.made[0];
    const running = () => audio.nodes.filter((n) => n.loop && n.until === Infinity).length;
    const real = sim.step.bind(sim);
    let stick = 1;
    vi.spyOn(sim, 'step').mockImplementation((dt) => real(dt, { x: stick, z: 0 }));
    frames(20);
    expect(running()).toBe(1);
    stick = 0;
    frames(12);
    expect(running()).toBe(0);
    stick = -1;
    frames(10);
    expect(running()).toBe(1);
    sim.endMove();
    frames(3);
    expect(running()).toBe(0);
    handlers.onQuit();
    handlers.onStart('tiger2', 'shell');
    const next = (window as unknown as { __raf: { sim: Sim } }).__raf.sim;
    const step = next.step.bind(next);
    vi.spyOn(next, 'step').mockImplementation((dt) => step(dt, { x: 1, z: 0 }));
    frames(10);
    expect(running()).toBe(1);
    handlers.onQuit();
    expect(running()).toBe(0);
  });
});

describe('driving in the game', () => {
  const running = () => FakeContext.made[0].nodes.filter((n) => n.loop && n.until === Infinity).length;

  it('stops while a scene holds the match', () => {
    const { sim, renderer } = begin('vehicle=tiger2&enemy=tiger2&shell=shell&seed=2');
    const real = sim.step.bind(sim);
    vi.spyOn(sim, 'step').mockImplementation((dt) => real(dt, { x: 1, z: 0 }));
    frames(10);
    expect(running()).toBe(1);
    vi.spyOn(renderer, 'inScene').mockReturnValue(true);
    frames(1);
    expect(running()).toBe(0);
  });

  it('is a short skid, not the loop, for a dodge while a shot is in the air', () => {
    const { sim } = begin('vehicle=tiger2&enemy=tiger2&shell=shell&seed=2');
    sim.endMove();
    Object.assign(sim.state, { turn: 'computer', phase: 'flight' });
    const real = sim.step.bind(sim);
    vi.spyOn(sim, 'step').mockImplementation((dt) => {
      sim.state.player.x += dt;
      const events = real(0, { x: 0, z: 0 });
      Object.assign(sim.state, { turn: 'computer', phase: 'flight' });
      return events;
    });
    frames(20);
    const skids = FakeContext.made[0].sources.filter((n) => n.to!.frequency.value === 1600);
    expect([skids.length, running()]).toEqual([1, 0]);
  });
});

// ---------- what is let go ----------

describe('the buses of the effects', () => {
  async function watch() {
    const game = await alone();
    const out = game.audio.nodes[0];
    /** The buses: gains into the master that are no envelope of a source. */
    const held = () => game.made().filter((n) => n.to === out && n.gain.steps.length === 0 && !n.off);
    return { ...game, out, held };
  }

  it('are let go once their last source has ended', async () => {
    const { sound, made, held } = await watch();
    for (let i = 0; i < 20; i++) {
      sound.play([], 'windUp', 'trebuchet');
      sound.play([], 'lanceRise');
      sound.medal(4);
      sound.outcome('won', 3);
      sound.effect('splitStart');
      sound.effect('splitBurst');
      sound.play([landing('boulder', 40)], undefined, undefined, dry);
    }
    expect(held().length).toBeGreaterThan(0);
    left(made());
    expect(held()).toHaveLength(0);
  });

  it('are kept while a source of theirs has yet to end', async () => {
    const { sound, made, held } = await watch();
    sound.medal(1);
    const [first, ...rest] = made().filter((n) => 'kind' in n);
    for (const source of rest) source.onended?.();
    expect(held()).toHaveLength(1);
    first.onended?.();
    expect(held()).toHaveLength(0);
  });

  it.each([
    ['scene', (s: Sound) => s.play([], 'lanceRise')],
    ['shot', (s: Sound) => s.play([], 'windUp', 'mortar')],
    ['wreck', (s: Sound) => s.effect('splitStart')],
  ])('of a %s: the old one is cut off when a new one replaces it', async (_name, make) => {
    const { sound, held } = await watch();
    make(sound);
    const [first] = held();
    make(sound);
    expect(first.off).toBe(true);
    expect(held()).toHaveLength(1);
  });

  it('leave what is already scheduled silent while muted', async () => {
    const { sound, out, audio } = await watch();
    const level = out.gain.value;
    expect(level).toBeGreaterThan(0);
    sound.play([], 'lanceStrike');
    audio.currentTime = 0.5;
    sound.setMuted(true);
    expect(out.gain.steps.at(-1)).toEqual({ ramp: false, value: 0, at: 0.5 });
    sound.setVolume(50);
    expect(out.gain.steps.at(-1)!.value).toBe(0);
    sound.setMuted(false);
    expect(out.gain.steps.at(-1)!.value).toBeCloseTo(level / 4);
    sound.setVolume(100);
    expect(out.gain.steps.at(-1)!.value).toBeCloseTo(level);
  });
});

// ---------- buttons ----------

describe('a press on a button', () => {
  function press(root: EventTarget, className: string, extra: { disabled?: boolean; inPicker?: boolean; type?: string } = {}) {
    const names = className.split(' ');
    const button = {
      disabled: extra.disabled ?? false,
      classList: { contains: (name: string) => names.includes(name) },
      closest: (selector: string) => (selector === 'button' ? button : extra.inPicker ? {} : null),
      getBoundingClientRect: () => ({ left: 0, right: 10, top: 0, bottom: 10 }),
    };
    const event = Object.assign(new Event(extra.type ?? 'pointerup'), { button: 0, clientX: 5, clientY: 5, detail: 0 });
    Object.defineProperty(event, 'target', { value: button });
    root.dispatchEvent(event);
  }
  async function heard(className: string, extra: Parameters<typeof press>[2] = {}, muted = false) {
    const root = new EventTarget();
    const game = await alone(muted, root, (node) => node.classList.contains('raf-main'));
    press(root, className, extra);
    return game.made().filter((n) => 'kind' in n).map(pitchOf).join();
  }

  it('has a tone by what the button is for', async () => {
    expect(await heard('raf-btn raf-tool')).toBe('950');
    expect(await heard('raf-btn raf-card')).toBe('950');
    expect(await heard('raf-btn raf-primary')).toBe('1050,1575');
    expect(await heard('raf-btn raf-back')).toBe('420');
    expect(await heard('raf-btn raf-no')).toBe('420');
    expect(await heard('raf-btn raf-mode')).toBe('1900');
    expect(await heard('raf-btn raf-card', { inPicker: true })).toBe('1900');
    expect(await heard('raf-btn raf-tool', { type: 'click' })).toBe('950');
  });

  it('is silent for the fire button, a disabled or ignored one, and with the sound off', async () => {
    expect(await heard('raf-btn raf-fire')).toBe('');
    expect(await heard('raf-btn raf-tool', { disabled: true })).toBe('');
    expect(await heard('raf-btn raf-main raf-end-move')).toBe('');
    expect(await heard('raf-btn raf-tool', {}, true)).toBe('');
    FakeContext.refuses = true;
    expect(await heard('raf-btn raf-tool')).toBe('');
  });

  it('is no longer heard once the listeners are taken away', async () => {
    const root = new EventTarget();
    const { sound, made } = await alone(false, root);
    sound.dispose();
    press(root, 'raf-btn raf-tool');
    expect(made()).toHaveLength(0);
  });
});

describe('an award notice', () => {
  const chimes = () => calls().filter((c) => c.name.startsWith('medal'));
  const shown = () => seen.notices as { id: string; level: number }[];

  it('chimes once as it is shown, not while it waits and not when it is shown again', () => {
    // One short of a first level, so that the first shot reaches it.
    const { sim, renderer } = begin('vehicle=tiger2&enemy=tiger2&seed=1', false, { 'shell.shell': 9 });
    let busy = false;
    vi.spyOn(renderer, 'windingUp').mockImplementation(() => busy);
    sim.endMove();
    aimAt(sim);
    sim.fire();
    frames(5);
    expect([shown(), chimes()]).toEqual([[], []]); // earned, and waiting for the shot to be over
    until(() => shown().length > 0);
    const [first] = shown();
    expect(chimes()).toHaveLength(1);
    expect(chimes()[0].nodes.length).toBeGreaterThan(0);
    busy = true; // a crew loads: the notice is taken away
    frames(10);
    busy = false;
    until(() => shown().filter((item) => item === first).length === 2);
    expect(chimes()).toHaveLength(new Set(shown()).size);
  });

  it('is grander by its metal, and the legend trails sparkles', async () => {
    const of = async (level: number) => {
      const { sound, made } = await alone();
      sound.medal(level);
      return made().filter((n) => 'kind' in n);
    };
    const all = [await of(1), await of(2), await of(3), await of(4)];
    expect(all.map((nodes) => nodes.length)).toEqual([4, 6, 6, 10]);
    const loudness = all.map((nodes) => Math.max(...nodes.map(levelOf)));
    expect(loudness).toEqual([0.16, 0.18, 0.2, 0.22]);
    expect(length(all[0], 0)).toBeLessThan(0.55);
    expect(length(all[3], 0)).toBeGreaterThan(length(all[2], 0));
  });
});

describe('a result', () => {
  const outcomes = () => calls().filter((c) => c.name.startsWith('outcome'));
  const ticks = (nodes: Node[]) => nodes.filter((n) => levelOf(n) === 0.08 && n.until - n.from < 0.04);

  it.each([['player', 'won'], ['computer', 'lost']] as const)('%s wins: %s is heard once', (winner, result) => {
    const { sim } = begin('vehicle=tiger2&enemy=tiger2&seed=1');
    sim.state.winner = winner;
    until(() => outcomes().length > 0);
    frames(60);
    expect(outcomes().map((c) => [c.name, c.awards])).toEqual([[`outcome ${result}`, (seen.listed as number[])[0]]]);
    expect(outcomes()[0].nodes.length).toBeGreaterThan(0);
  });

  it('ticks once for each award listed, six at most, and fainter than any chime', async () => {
    for (const [awards, most] of [[0, 0], [2, 2], [6, 6], [11, 6]]) {
      const { sound, made } = await alone();
      sound.outcome('won', awards);
      const found = ticks(made().filter((n) => 'kind' in n));
      expect(found).toHaveLength(most);
      expect(found.map((n) => n.from)).toEqual(found.map((_, i) => 0.2 + i * 0.12));
    }
  });

  it('is cut off by a quit', async () => {
    const { sound, made } = await alone();
    sound.outcome('lost', 3);
    const [into] = made(); // the bus it all goes through
    sound.effect('hush');
    expect(into.off).toBe(true);
  });

  it('leaves the phrase of the music alone while the effects are off', async () => {
    const actual = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
    const { createMusic } = await vi.importActual<typeof import('../src/game/music')>('../src/game/music');
    const page = new EventTarget();
    stubAudio(page, true);
    const music = createMusic();
    const sound = actual.createSound(undefined, undefined, music.attach);
    page.dispatchEvent(new Event('click'));
    const [effects, front] = FakeContext.made;
    sound.medal(4);
    sound.outcome('won', 3);
    expect([effects.sources.length, front.sources.length]).toEqual([0, 0]);
    music.result(true, false);
    expect(front.sources.length).toBeGreaterThan(0);
    music.setOn(false); // stops its timer
  });
});

describe('the reset of the awards', () => {
  function yes(root: EventTarget, onAwards: boolean): void {
    const wrap = { querySelector: (s: string) => (onAwards && s === '.raf-awards:not([hidden])' ? {} : null) };
    const button = {
      disabled: false,
      classList: { contains: (name: string) => name === 'raf-yes' },
      closest: (s: string) => (s === 'button' ? button : s === '.raf-confirm' ? { parentElement: wrap } : null),
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0 }), // the dialog has closed itself
    };
    const event = Object.assign(new Event('pointerup'), { button: 0, clientX: 5, clientY: 5 });
    Object.defineProperty(event, 'target', { value: button });
    root.dispatchEvent(event);
  }

  it.each([[true, '320'], [false, '1050,1575']])('on the awards screen %s: %s', async (onAwards, pitches) => {
    const root = new EventTarget();
    const { made } = await alone(false, root);
    yes(root, onAwards);
    expect(made().filter((n) => n.type !== '' && 'kind' in n).map(pitchOf).filter(Boolean).join()).toBe(pitches);
  });
});
