// A match against the computer is kept as each turn begins, and goes on from there in a later visit, once.
import type { Mesh } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, SUDDEN_DEATH_TURNS, type Difficulty, type DriveInput, type MapId, type MatchConfig, type Sim } from '../src/contract';
import { addCounts, resetAwards } from '../src/awards/store';
import * as gameModule from '../src/game/game';
import type { GamePage } from '../src/game/game';
import { createKeeper, loadSaved, type Resumable } from '../src/game/saved';
import * as i18nModule from '../src/i18n';
import { Surround } from '../src/render/surround';
import { setLang, t } from '../src/i18n';
import { createUpdatePolicy } from '../src/pwa/update';
import { createSim, type SoloSim, type TurnStart } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { fingerprint } from '../src/sim/snapshot';
import { install, type FakeElement } from './fakedom';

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
vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {}, volume: () => 100 }),
}));
vi.mock('../src/render/portraits', () => ({ createPortraits: () => () => new Promise(() => {}) }));

const KEY = 'raf-match';
const FRAME = 1000 / 64; // ms

let store: Map<string, string>;
/** Every text that was written as the record of a match. */
let written: string[];
/** Makes a write fail, by its key. */
let refuses: (key: string) => boolean;
/** Called after each change of what is stored, as a page can be gone at any of them. */
let changed: () => void;
/** Every time that a page has read, written or taken away the record. */
let touches: string[];

const storage = () => ({
  getItem(key: string) {
    if (key === KEY) touches.push('read');
    return store.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    if (key === KEY) touches.push('write');
    if (refuses(key)) throw new Error('QuotaExceededError');
    store.set(key, value);
    if (key === KEY) written.push(value);
    changed();
  },
  removeItem(key: string) {
    if (key === KEY) touches.push('remove');
    store.delete(key);
    changed();
  },
});

type Run = (lock: { name: string } | null) => unknown;
interface Life { page: string; isGone: boolean }

/**
 * The locks of the browser, as far as the game asks for them: the answer comes later, those that wait get theirs in turn, and one is held until
 * what it was given for is done, or its page is gone.
 */
class FakeLocks {
  private held = new Map<string, Life>();
  private queue: { name: string; life: Life; grant: () => void; fail: (error: Error) => void }[] = [];
  private lives: Life[] = [];
  asked: string[] = [];
  /** `page`: a name for it. */
  of = (page: string) => {
    const life: Life = { page, isGone: false };
    this.lives.push(life);
    return {
      request: async (name: string, ...rest: [Run] | [{ signal?: AbortSignal }, Run]) => {
        const [{ signal }, run]: [{ signal?: AbortSignal }, Run] = rest.length === 1 ? [{}, rest[0]] : rest;
        this.asked.push(`${page}: ${name}`);
        await Promise.resolve();
        if (life.isGone) return new Promise(() => {});
        if (signal?.aborted) throw aborted();
        if (this.held.has(name)) {
          await new Promise<void>((grant, fail) => {
            const item = { name, life, grant, fail };
            this.queue.push(item);
            signal?.addEventListener('abort', () => {
              if (this.queue.includes(item)) this.cutOff([item]);
            });
          });
        } else this.held.set(name, life);
        if (life.isGone || this.held.get(name) !== life) return new Promise(() => {});
        await run({ name });
        this.free(name, life);
      },
    };
  };
  private cutOff(items: typeof this.queue): void {
    this.queue = this.queue.filter((item) => !items.includes(item));
    for (const { fail } of items) fail(aborted());
  }
  private free(name: string, life: Life): void {
    if (this.held.get(name) !== life) return;
    this.held.delete(name);
    const next = this.queue.find((item) => item.name === name);
    if (!next) return;
    this.queue.splice(this.queue.indexOf(next), 1);
    this.held.set(name, next.life);
    next.grant();
  }
  /** That page is gone, and what it held or waited for with it. */
  gone(page: string): void {
    for (const life of this.lives.filter((one) => one.page === page)) {
      life.isGone = true;
      this.queue = this.queue.filter((item) => item.life !== life);
      for (const [name, by] of [...this.held]) if (by === life) this.free(name, life);
    }
  }
  /** What WebKit does to a page that it keeps to go back to: what it waits for is cut off, and what it holds is let go of without a word. */
  suspend(page: string): void {
    this.cutOff(this.queue.filter(({ life }) => life.page === page));
    for (const [name, by] of [...this.held]) if (by.page === page) this.free(name, by);
  }
}
const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

beforeEach(() => {
  vi.useFakeTimers();
  store = new Map();
  written = [];
  refuses = () => false;
  changed = () => {};
  touches = [];
  vi.stubGlobal('localStorage', storage());
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------- the rules ----------

const digest = ({ state: { terrain, ...rest } }: Sim): number => fingerprint(terrain, rest);
/** All that a turn begins with, also what the computer remembers. */
const wordOf = (begun: TurnStart | null): string | null => begun && JSON.stringify([begun.snapshot, begun.mind]);
const PROGRESS = { notes: { shooter: null, enemyShell: null, enemyHp: 100, myFire: false, driven: ['howitzer' as const] }, earned: [] };
const keeperOf = (config: MatchConfig) => createKeeper({ config, loadout: { vehicle: 'random', shell: 'random' }, luck: true, animals: false });

/** What the player does at one step, by the state alone, so that two matches that are alike get the same. */
function act(sim: Sim, step: number): DriveInput {
  const { turn, phase, turnNumber, player, computer, terrain } = sim.state;
  if (turn === 'player' && phase === 'move' && step % 40 === 39) sim.endMove();
  else if (turn === 'player' && phase === 'aim') {
    const { yaw, pitch } = exactAim(player, computer, 'shell', terrain);
    sim.changeShell((['shell', 'molotov', 'bomb1910', 'sword'] as const)[turnNumber % 4]);
    sim.setAim(yaw + ((turnNumber % 5) - 2) / 40, pitch);
    sim.fire();
  }
  return { x: Math.sin(step / 50), z: Math.cos(step / 70) };
}

/** A match in which each turn that has begun is kept, with what the step of it came to. */
function record(config: MatchConfig, turns: number) {
  const sim = createSim(config);
  const keeper = keeperOf(config);
  const steps: { digest: number; begun: string | null }[] = [];
  const starts: { step: number; text: string }[] = [];
  for (let step = 0; !sim.state.winner && sim.state.turnNumber <= turns; step++) {
    sim.step(1 / 60, act(sim, step));
    const begun = sim.turnBegun();
    if (begun) {
      keeper.save(begun, PROGRESS);
      starts.push({ step, text: store.get(KEY)! });
    }
    steps.push({ digest: digest(sim), begun: wordOf(begun) });
  }
  return { sim, steps, starts };
}

const load = (text: string): Resumable | 'invalid' | null => {
  store.set(KEY, text);
  return loadSaved();
};
function resumed(text: string): SoloSim {
  const got = load(text);
  if (!got || got === 'invalid') throw new Error('not resumed');
  return got.sim;
}

const GROUNDS: [MapId, Difficulty, Partial<MatchConfig>][] = [
  ['airport', 'hell', { playerVehicle: 'abrams', computerVehicle: 'mangonel' }],
  ['warehouse', 'hard', { playerVehicle: 'howitzer', computerVehicle: 'runner' }],
  ['shanghai', 'easy', { playerVehicle: 'tiger2', computerVehicle: 'tiger2' }],
  ['dubai', 'hell', { playerVehicle: 'mortar', computerVehicle: 'howitzer' }],
  ['hongkong', 'hard', { playerVehicle: 'runner', computerVehicle: 'trebuchet' }],
  ['london', 'hell', { playerVehicle: 'quarryback', computerVehicle: 'ballista' }],
];

describe('the match that is resumed', () => {
  it.each(GROUNDS)('on %s (%s) is the one that was left, and goes on alike', (map, difficulty, sides) => {
    const { steps, starts } = record({ playerVehicle: 'howitzer', playerShell: 'shell', seed: 11, map, difficulty, ...sides }, 16);
    expect(starts.length).toBeGreaterThan(5);
    for (const { step, text } of starts.slice(1)) { // the first one begins before there is a step
      const sim = resumed(text);
      expect(digest(sim), `at step ${step}`).toBe(steps[step].digest);
      let turns = 0;
      for (let k = step + 1; k < steps.length && turns < 4; k++) {
        sim.step(1 / 60, act(sim, k));
        const begun = wordOf(sim.turnBegun());
        if (digest(sim) !== steps[k].digest) throw new Error(`apart at step ${k}, resumed at ${step}`);
        expect(begun).toBe(steps[k].begun);
        turns += Number(begun !== null);
      }
    }
  }, 120_000);

  it('has the map and the enemy that the seed drew', () => {
    const { sim, starts } = record({ playerVehicle: 'howitzer', playerShell: 'shell', seed: 5, difficulty: 'easy' }, 3);
    const { state } = resumed(starts.at(-1)!.text);
    expect([state.map, state.computer.id]).toEqual([sim.state.map, sim.state.computer.id]);
  });

  it('takes far less than 1 MB, late in a match on the map with the most on it', () => {
    const sizes = GROUNDS.map(([map, difficulty]) => {
      const { starts } = record({ playerVehicle: 'howitzer', playerShell: 'shell', seed: 3, map, difficulty }, 40);
      return Math.max(...starts.map(({ text }) => text.length));
    });
    expect(Math.max(...sizes)).toBeLessThan(100_000);
  }, 120_000);
});

describe('a record that somebody has changed', () => {
  type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const valid = (() => {
    let text = '';
    return () => (text ||= record({ playerVehicle: 'howitzer', playerShell: 'shell', seed: 4, map: 'airport', difficulty: 'hell' }, 8).starts.at(-1)!.text);
  })();
  const altered = (change: (data: Json, state: Json) => void) => () => {
    const data = JSON.parse(valid()) as Json;
    change(data, data.turn.snapshot.state);
    return JSON.stringify(data);
  };
  const CASES: Record<string, () => string> = {
    'cut off': () => valid().slice(0, -100),
    'of 5 MB': () => 'x'.repeat(5_000_000),
    'of 5 MB, in a match': () => valid().replace('"earned":[]', `"earned":["${'x'.repeat(5_000_000)}"]`),
    'nested without end': () => '['.repeat(900_000),
    'null': () => 'null',
    'a list': () => '[]',
    'of a wrong type': altered((_, state) => (state.turnNumber = '7')),
    'without a field': altered((data) => delete data.turn.snapshot.rng),
    'with a field too many': altered((_, state) => (state.pvp = true)),
    'with a huge list': altered((data) => (data.turn.snapshot.nextSalvos = Array(200_000).fill(9))),
    'with a list that is too short': altered((data) => data.turn.snapshot.lost.pop()),
    'of an unknown map': altered((data, state) => (data.config.map = state.map = 'moon')),
    'of another map': altered((data) => (data.config.map = 'beach')),
    'of an unknown vehicle': altered((_, state) => (state.player.id = 'toString')),
    'of an unknown shell': altered((_, state) => (state.playerShell = 'nuke')),
    'of a vehicle that nobody can pick': altered((data) => (data.config.playerVehicle = 'runnerBike')),
    'with an infinite number': () => valid().replace(/"energy":[^,]+/, '"energy":1e999'),
    'with no number': () => valid().replace(/"yaw":[^,]+/, '"yaw":NaN'),
    'with null for a number': altered((_, state) => (state.player.x = null)),
    'with negative HP': altered((_, state) => (state.player.hp = -5)),
    'with more HP than there is': altered((_, state) => (state.player.hp = 1e9)),
    'beside the map': altered((_, state) => (state.player.x = -40)),
    'with __proto__ in it': () => valid().replace('"config":{', '"config":{"__proto__":{"seed":1},'),
    'with __proto__ in the match': () => valid().replace('"state":{', '"state":{"__proto__":{"map":"airport"},'),
    'with constructor for a map': altered((data) => (data.config.map = 'constructor')),
    'with a salvo of no battery': altered((_, state) => state.salvos.push({ barrage: 'none', cells: [5], lands: state.turnNumber + 1, hidden: false })),
    'with a train of no track': altered((_, state) => state.trains.push({ track: 'none', direction: 1, arrives: state.turnNumber + 1, hidden: false })),
    'with the memory of the computer gone': altered((data) => (data.turn.mind = null)),
    'with a broken memory': altered((data) => (data.turn.mind.error.yaw = 1e300)),
    'with an unknown award': altered((data) => data.earned.push({ id: 'none', level: 1 })),
    'that would give awards': altered((data) => (data.since = { damage: [1e9, 0] })),
    'that would take awards away': altered((data) => (data.since = { 'pvp.wins': [0, 50] })),
    'with HP of its own for the next hit': altered((data) => (data.notes.enemyHp = 1e9)),
    'with vehicles that were never driven': altered((data) => (data.notes.driven = ['howitzer', 'tiger2', 'abrams'])),
    'without the name of its match': altered((data) => delete data.id),
    'of a turn that may or may not count': altered((data) => (data.isCounted = 0)),
    'of a match that is decided': altered((_, state) => Object.assign(state, { phase: 'over', winner: 'player' })),
    'with a turret that has turned for ever': altered((_, state) => (state.player.yaw = 1e9)),
  };

  it('is one that can be read as it was', () => {
    expect(resumed(valid()).state.map).toBe('airport');
  });

  it.each(Object.entries(CASES))('%s is refused at once, without a throw', (_, make) => {
    const text = make();
    expect(text).not.toBe(valid());
    load(valid()); // warm
    const begun = performance.now();
    expect(load(text)).toBe('invalid');
    expect(performance.now() - begun).toBeLessThan(100);
    expect(({} as Json).seed).toBeUndefined();
  });
});

// ---------- the page ----------

const SOLO = 'vehicle=howitzer&shell=shell&enemy=mortar&map=beach&seed=1&difficulty=easy';

let page: ReturnType<typeof install>;
let game: GamePage;
let nextFrame: (time: number) => void;
let now = 0;
let screens: string[];
let onScreen: Parameters<typeof gameModule.startGame>[2];
/** The scripts of the page that is opened next. */
let scripts = { startGame: gameModule.startGame, setLang: i18nModule.setLang };

const match = (): Sim => (page.window as unknown as { __raf: { sim: Sim } }).__raf.sim;
const isMatch = () => (page.window as unknown as { __raf?: unknown }).__raf !== undefined;
const saved = () => JSON.parse(store.get(KEY)!) as { build: string; turn: { snapshot: { state: { turnNumber: number } } } };
const turnOf = (text: string): number => (JSON.parse(text) as ReturnType<typeof saved>).turn.snapshot.state.turnNumber;
const counts = () => (JSON.parse(store.get('raf-awards')!) as { counts: Record<string, number> }).counts;
const toasts = () => page.root.all('raf-toast').map((node) => node.textContent);

/** The popup, when it is up. */
const popup = (): FakeElement | undefined => (
  page.root.all('raf-confirm').find((node) => !node.hidden && node.textContent.includes(t('resume.question')))
);
const answer = (name: 'raf-yes' | 'raf-no') => page.release(popup()!.all(name)[0]);

/** The page is loaded: what the one before had in memory is gone, what it had stored is not. */
function visit(query = '', options: Parameters<typeof install>[0] = {}, locks?: unknown): void {
  page = install({ search: `?${query}&q=low`, rect: { width: 10, height: 10 }, ...options });
  if (locks) vi.stubGlobal('navigator', { ...navigator, locks });
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  now = 0;
  screens = [];
  scripts.setLang('en-US');
  game = scripts.startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, page.root as unknown as HTMLElement, (screen, mode) => {
    screens.push(screen);
    onScreen?.(screen, mode);
  });
}

/** Runs the loop of the game until `done`; the player fires as soon as it can, at angles that only the state tells. */
function play(done: () => boolean): void {
  for (let i = 0; !done(); i++) {
    if (i > 60_000) throw new Error('nothing comes of it');
    const sim = match();
    const { turn, phase, turnNumber, player, computer, terrain } = sim.state;
    if (turn === 'player' && phase === 'move') sim.endMove();
    if (turn === 'player' && sim.state.phase === 'aim') {
      const { yaw, pitch } = exactAim(player, computer, 'shell', terrain);
      sim.setAim(yaw + (turnNumber % 7 === 0 ? 0.3 : 0), pitch);
      sim.fire();
    }
    now += FRAME;
    vi.advanceTimersByTime(FRAME);
    nextFrame(now);
  }
}
/** So many frames more. */
const playFor = (frames: number) => play(() => frames-- <= 0);
const toTurn = (n: number) => play(() => match().state.turnNumber >= n);
const isResult = () => screens.at(-1) === 'result';
/** Leaves by New match, in Settings. */
function leave(): void {
  page.release(page.root.all('raf-settings')[0]);
  page.release(page.root.all('raf-settings-quit')[0]);
  page.release(page.root.all('raf-confirm').find((node) => !node.hidden && node.textContent.includes(t('confirm.quit')))!.all('raf-yes')[0]);
}

describe('the country around the map of a match that is resumed', () => {
  it('is that of its start, whatever has been dug since', () => {
    onScreen = undefined;
    const around = vi.spyOn(Surround.prototype, 'load');
    const shapes = () => (around.mock.contexts.at(-1) as Surround).group.children.map(
      (mesh) => (mesh as Mesh).geometry.getAttribute('position').array.join(),
    );
    visit(SOLO);
    const first = shapes();
    const start = match().state.terrain.height.slice();
    toTurn(5);
    expect(match().state.terrain.height).not.toEqual(start);

    visit();
    answer('raf-yes');
    expect(match().state.terrain.height).not.toEqual(start);
    expect(shapes()).toEqual(first);
    around.mockRestore();
  });
});

describe('what is stored', () => {
  beforeEach(() => (onScreen = undefined));

  it('is the first turn as soon as the match is there, before any frame of it', () => {
    visit(SOLO);
    expect(written.map(turnOf)).toEqual([1]);
    const first = store.get(KEY);
    playFor(3);
    expect(store.get(KEY)).toBe(first);
    visit();
    answer('raf-yes');
    expect(match().state).toMatchObject({ turnNumber: 1, phase: 'move', map: 'beach' });
  });

  it('is gone with the press that decides the match, which is still shown and counted to its end', () => {
    visit(SOLO);
    toTurn(3);
    const sim = match();
    for (let i = 0; i < 2000 && !(sim.state.turn === 'player' && sim.state.phase === 'move'); i++) nextFrame((now += FRAME));
    sim.endMove();
    sim.state.terrain.height.fill(1);
    sim.state.terrain.kind.fill(Block.Grass);
    sim.state.player.y = sim.state.computer.y = 1;
    sim.changeShell('beam');
    const { yaw, pitch } = exactAim(sim.state.player, sim.state.computer, 'beam', sim.state.terrain);
    sim.setAim(yaw, pitch);
    sim.state.computer.hp = 1;
    nextFrame((now += FRAME));
    const wins = counts()['wins.easy'];
    expect([sim.state.winner, store.has(KEY)]).toEqual([null, true]);
    page.key('Space');
    expect([sim.state.winner, store.has(KEY)]).toEqual(['player', false]); // no frame has passed
    play(isResult);
    expect([counts()['wins.easy'] - wins, counts().beamHit, store.has(KEY)]).toEqual([1, 1, false]);
  });

  /** At the player's aim, with the verdict by HP one lost turn of the computer away. */
  function nearVerdict() {
    visit(SOLO);
    toTurn(3);
    const { state } = match();
    for (let i = 0; i < 2000 && !(state.turn === 'player' && state.phase === 'move'); i++) nextFrame((now += FRAME));
    match().endMove();
    nextFrame((now += FRAME));
    expect([state.turn, state.phase, state.winner]).toEqual(['player', 'aim', null]);
    state.quietTurns = SUDDEN_DEATH_TURNS - 2;
    state.computer.paralysis = 'paralysed';
    return match();
  }

  it('is nothing more once a pass has decided the match by the lost turn after it', () => {
    const sim = nearVerdict();
    sim.changeShell('beam');
    sim.state.beamCooldown.player = 1;
    nextFrame((now += FRAME));
    written = [];
    page.key('KeyP');
    expect([sim.state.winner !== null, store.has(KEY)]).toEqual([true, false]);
    play(isResult);
    expect([written, store.has(KEY)]).toEqual([[], false]);
  });

  it('is nothing of a turn that decides the match in the very step in which it begins', () => {
    const sim = nearVerdict();
    sim.changeShell('shell');
    sim.setAim(-Math.PI / 2, 0.8); // to where nothing is
    written = [];
    sim.fire();
    play(isResult);
    expect([sim.state.quietTurns, written, store.has(KEY)]).toEqual([SUDDEN_DEATH_TURNS, [], false]);
  });

  it('is each turn as it begins, of either side', () => {
    visit(SOLO);
    toTurn(7);
    expect([...new Set(written.map(turnOf))]).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(saved().turn.snapshot.state.turnNumber).toBe(7);
  });

  it('is nothing of a match between two humans, which leaves an older record alone', async () => {
    visit(SOLO);
    toTurn(3);
    const text = store.get(KEY);
    written = [];
    visit('pvp=loopback&map=beach&seed=5');
    const turn = async (n: number) => {
      for (let i = 0; i < n; i++) {
        now += 16;
        await vi.advanceTimersByTimeAsync(16);
        nextFrame(now);
      }
    };
    await turn(5);
    for (const name of ['Howitzer', 'Shell']) {
      page.click(page.root.all('raf-card').filter((node) => node.textContent.startsWith(name)).at(-1)!);
      await turn(1);
    }
    await turn(20);
    expect(match().state.pvp).toBe(true);
    match().endMove();
    match().setAim(1.57, 1);
    match().fire();
    for (let i = 0; i < 100 && match().state.turnNumber < 2; i++) await turn(20);
    expect(match().state.turnNumber).toBe(2);
    expect([written, store.get(KEY)]).toEqual([[], text]);
  });

  it('is gone once the match is decided, and after New match', () => {
    visit(SOLO);
    play(() => match().state.winner !== null);
    expect(store.has(KEY)).toBe(false); // before the result is shown
    play(isResult);
    expect(store.has(KEY)).toBe(false);

    visit(SOLO);
    toTurn(4);
    expect(store.has(KEY)).toBe(true);
    leave();
    expect([screens.at(-1), store.has(KEY), popup()]).toEqual(['title', false, undefined]);
  });

  it.each([
    ['full from the start', () => (refuses = (key) => key === KEY)],
    ['blocked', () => (refuses = () => true)],
    ['not there', () => vi.stubGlobal('localStorage', undefined)],
  ])('is nothing when storage is %s, and the match goes on without a word', (_, block) => {
    visit(SOLO);
    written = []; // that of the opening, when there was room yet
    block();
    toTurn(5);
    expect(match().state.turnNumber).toBe(5);
    expect(toasts().filter((text) => /sav|stor/i.test(text))).toEqual([]);
    expect(written).toEqual([]);
  });

  it('is not an old turn, when storage is full later', () => {
    visit(SOLO);
    toTurn(3);
    refuses = (key) => key === KEY;
    toTurn(4);
    expect(store.has(KEY)).toBe(false);
  });
});

describe('the menu', () => {
  beforeEach(() => {
    onScreen = undefined;
    visit(SOLO);
    toTurn(5);
    visit();
  });

  it('asks, and Resume goes on from the start of that turn, which is stored again at once and with the next ones', () => {
    expect(popup()!.all('raf-yes')[0].textContent).toBe('Resume');
    expect(popup()!.all('raf-no')[0].textContent).toBe('Drop');
    expect(isMatch()).toBe(false);
    written = [];
    const before = JSON.parse(store.get(KEY)!) as Record<string, unknown>;
    answer('raf-yes');
    expect([store.has(KEY), popup(), screens.at(-1)]).toEqual([true, undefined, 'match']);
    const { mark, before: last, ...content } = JSON.parse(store.get(KEY)!) as Record<string, unknown>;
    expect({ ...before, mark, before: last }).toEqual({ ...content, mark, before: last }); // the same turn of the same match, in a record of its own
    expect(mark).not.toBe(before.mark);
    expect(match().state).toMatchObject({ turnNumber: 5, map: 'beach', difficulty: 'easy', player: { id: 'howitzer' }, computer: { id: 'mortar' } });
    toTurn(7);
    expect([...new Set(written.map(turnOf))]).toEqual([5, 6, 7]);
  });

  it('asks again after a resumed match was left in that very turn, and not once that was dropped', () => {
    answer('raf-yes');
    playFor(50);
    visit();
    expect(popup()).toBeDefined();
    answer('raf-no');
    visit();
    expect([popup(), store.has(KEY)]).toEqual([undefined, false]);
  });

  it.each([
    ['Drop', () => answer('raf-no')],
    ['Escape', () => void page.key('Escape')],
  ])('drops it for %s, and does not ask again', (_, close) => {
    close();
    expect([store.has(KEY), popup(), isMatch(), toasts()]).toEqual([false, undefined, false, []]);
    visit();
    expect([popup(), toasts()]).toEqual([undefined, []]);
  });

  it('asks nothing without a record', () => {
    answer('raf-no');
    visit(SOLO);
    toTurn(2);
    leave();
    expect(popup()).toBeUndefined();
  });

  it.each([
    ['Resume', 'raf-yes', 'another match'], ['Drop', 'raf-no', 'another match'], ['Resume', 'raf-yes', 'nothing'],
  ] as const)('does nothing but say so for %s (%s) when there is %s by then', (_, name, what) => {
    const first = store.get(KEY)!;
    visit(SOLO.replace('seed=1', 'seed=2'));
    const other = store.get(KEY)!;
    store.set(KEY, first);
    visit();
    if (what === 'nothing') store.delete(KEY);
    else store.set(KEY, other);
    answer(name);
    expect(store.get(KEY)).toBe(what === 'nothing' ? undefined : other);
    expect([popup(), isMatch(), toasts()]).toEqual([undefined, false, ['The saved match could not be resumed.']]);
  });

  it('pauses the resumed match behind Settings like any other', () => {
    answer('raf-yes');
    page.release(page.root.all('raf-settings')[0]);
    const before = digest(match());
    for (let i = 0; i < 100; i++) nextFrame((now += FRAME));
    expect(digest(match())).toBe(before);
    expect(page.root.all('raf-paused-label')[0].hidden).toBe(false);
  });

  it.each([
    ['of another version', (text: string) => JSON.stringify({ ...JSON.parse(text), build: 'v0.0.1' })],
    ['that is damaged', (text: string) => text.slice(0, 500)],
  ])('drops a record %s with one notice', (_, change) => {
    const text = store.get(KEY)!;
    store.set(KEY, change(text));
    visit();
    expect([popup(), store.has(KEY)]).toEqual([undefined, false]);
    expect(toasts()).toEqual(['The saved match could not be resumed.']);
    visit();
    expect(toasts()).toEqual([]);
    setLang('zh-TW');
    expect(t('toast.savedInvalid')).toBe('無法繼續上次的對戰。');
  });
});

describe('the keys, while the menu asks', () => {
  const upright = { matches: false };
  let turned: () => void;
  const focused = () => page.document.activeElement;
  const buttons = () => ['raf-yes', 'raf-no'].map((name) => popup()!.all(name)[0]);

  beforeEach(() => {
    onScreen = undefined;
    upright.matches = false;
    visit(SOLO);
    toTurn(3);
  });
  const ask = () => visit('', {
    matchMedia: (query) => (query.includes('portrait')
      ? { get matches() { return upright.matches; }, addEventListener: (_: string, run: () => void) => (turned = run), removeEventListener() {} }
      : { matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }),
  });
  const turn = (to: boolean) => {
    upright.matches = to;
    turned();
  };

  it('are those of the dialog, from which Tab does not lead away', () => {
    ask();
    const [yes, no] = buttons();
    expect(focused()).toBe(yes);
    expect([page.key('Tab').defaultPrevented, focused() === no]).toEqual([true, true]);
    expect([page.key('Tab').defaultPrevented, focused() === yes]).toEqual([true, true]);
    expect([page.key('Tab', { shiftKey: true }).defaultPrevented, focused() === no]).toEqual([true, true]);
    page.root.all('raf-settings')[0].focus(); // as by a press beside it
    page.key('Tab');
    expect(focused()).toBe(yes);
    page.key('Escape');
    expect(popup()).toBeUndefined();
    expect(page.key('Tab').defaultPrevented).toBe(false);
  });

  it('do nothing to it under the prompt to turn the phone, and are its own again after that', () => {
    upright.matches = true;
    ask();
    expect(page.root.all('raf-rotate')[0].hidden).toBe(false);
    expect(buttons()).not.toContain(focused());
    page.key('Escape');
    expect([popup() !== undefined, store.has(KEY)]).toEqual([true, true]);
    expect(page.key('Tab').defaultPrevented).toBe(false); // the prompt has a button of its own
    turn(false);
    expect(focused()).toBe(buttons()[0]);
    turn(true);
    page.key('Escape');
    expect([popup() !== undefined, store.has(KEY)]).toEqual([true, true]);
    turn(false);
    page.key('Escape');
    expect([popup(), store.has(KEY)]).toEqual([undefined, false]);
  });
});

describe('the buttons, while the menu asks', () => {
  it('do nothing under the prompt to turn the phone, also the one with the focus', () => {
    onScreen = undefined;
    visit(SOLO);
    toTurn(3);
    const text = store.get(KEY);
    let isUpright = false;
    let turned = () => {};
    visit('', {
      matchMedia: (query) => (query.includes('portrait')
        ? { get matches() { return isUpright; }, addEventListener: (_: string, run: () => void) => (turned = run), removeEventListener() {} }
        : { matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }),
    });
    const dialog = popup() as FakeElement & { inert?: boolean };
    const [yes, no] = ['raf-yes', 'raf-no'].map((name) => dialog.all(name)[0]);
    page.key('Tab');
    expect([page.document.activeElement === no, dialog.inert]).toEqual([true, false]);
    isUpright = true;
    page.click(no); // the page has yet to hear of the turn
    expect([popup() !== undefined, store.get(KEY)]).toEqual([true, text]);
    turned();
    expect(dialog.inert).toBe(true);
    for (const node of [no, yes]) {
      page.click(node); // as Enter does
      page.release(node);
    }
    expect([popup() !== undefined, store.get(KEY), isMatch()]).toEqual([true, text, false]);
    isUpright = false;
    turned();
    expect([dialog.inert, page.document.activeElement === yes]).toEqual([false, true]);
    page.click(no);
    expect([popup(), store.has(KEY)]).toEqual([undefined, false]);
  });
});

describe('an update that waits', () => {
  /** As main.ts wires it. */
  function wire() {
    const reload = vi.fn();
    const updates = createUpdatePolicy({
      reload, notify: () => {}, leave: () => game.leave(), lock: (on) => game.lock(on), busy: (on) => game.updating(on),
      offer: (offer) => game.offerUpdate(offer), stayed: () => {},
    });
    onScreen = updates.at;
    return { updates, reload };
  }

  it('takes the popup away, and the record with it', () => {
    onScreen = undefined;
    visit(SOLO);
    toTurn(3);
    const { updates, reload } = wire();
    visit();
    expect(popup()).toBeDefined();
    updates.ready();
    expect(reload).toHaveBeenCalledTimes(1);
    expect([popup(), store.has(KEY), isMatch(), toasts()]).toEqual([undefined, false, false, []]);
  });

  it('comes before the popup at the end of a match', () => {
    onScreen = undefined;
    visit(SOLO);
    toTurn(3);
    const text = store.get(KEY)!;
    const { updates, reload } = wire();
    visit(SOLO);
    updates.ready(); // in the match: it waits
    expect(reload).not.toHaveBeenCalled();
    const drop = localStorage.removeItem;
    // Another tab has written one just as this match is left.
    localStorage.removeItem = (key: string) => {
      drop(key);
      localStorage.removeItem = drop;
      store.set(KEY, text);
    };
    leave();
    expect(reload).toHaveBeenCalledTimes(1);
    expect([popup(), store.has(KEY), toasts()]).toEqual([undefined, false, []]);
  });
});

describe('the awards', () => {
  beforeEach(() => (onScreen = undefined));
  /** What a match leaves behind that nobody has interrupted. */
  function whole() {
    visit(SOLO);
    play(isResult);
    const all = [counts(), store.get('raf-record')];
    store.clear();
    return all;
  }

  it('are those of the match without the interruption, whenever that is', () => {
    const expected = whole();
    expect((expected[0] as Record<string, number>).damage).toBeGreaterThan(0);
    for (const later of [0, 100, 250, 400]) { // frames after the fifth turn has begun, in which its shot hits
      store.clear();
      visit(SOLO);
      toTurn(5);
      const before = counts();
      let left = later;
      play(() => left-- <= 0);
      if (later === 400) expect(counts()).not.toEqual(before); // the turn has added something by then
      visit();
      answer('raf-yes');
      expect(counts()).toEqual(before);
      play(isResult);
      expect([counts(), store.get('raf-record')], `${later} frames on`).toEqual(expected);
    }
  }, 120_000);

  it('keep what they had been given in the match, as ever, when it is dropped', () => {
    visit(SOLO);
    toTurn(5);
    let left = 400;
    play(() => left-- <= 0);
    const before = store.get('raf-awards');
    visit();
    answer('raf-no');
    expect(store.get('raf-awards')).toBe(before);
    expect([counts()['matches.easy'], store.get('raf-record')]).toEqual([0, undefined]); // the match itself counts for nothing
  });

  it('are the same after the same turn was left and resumed five times', () => {
    const expected = whole();
    visit(SOLO);
    toTurn(5);
    const before = counts();
    for (const later of [400, 30, 400, 250, 400]) {
      playFor(later);
      if (later === 400) expect(counts()).not.toEqual(before);
      visit();
      answer('raf-yes');
      expect([counts(), match().state.turnNumber]).toEqual([before, 5]);
    }
    play(isResult);
    expect([counts(), store.get('raf-record')]).toEqual(expected);
  }, 120_000);

  it('of matches between two humans are never taken back, whatever is stored', () => {
    visit(SOLO);
    toTurn(5);
    playFor(400);
    const awards = JSON.parse(store.get('raf-awards')!) as { counts: Record<string, number> };
    awards.counts['pvp.wins'] = 60;
    store.set('raf-awards', JSON.stringify(awards));
    const { turn } = JSON.parse(store.get('raf-awards')!) as { turn: { since: Record<string, [number, number]> } };
    turn.since['pvp.wins'] = [0, 50];
    store.set('raf-awards', JSON.stringify({ ...awards, turn }));
    visit();
    expect(popup()).toBeDefined();
    answer('raf-yes');
    expect([popup(), screens.at(-1), match().state.turnNumber]).toEqual([undefined, 'match', 5]);
    expect(counts()['pvp.wins']).toBe(60);
  });

  /** The fifth turn, with what it had added when it was left. */
  function interrupted() {
    visit(SOLO);
    toTurn(5);
    const before = counts();
    playFor(400);
    expect([match().state.turnNumber, isSame(counts(), before)]).toEqual([5, false]);
    return before;
  }
  const isSame = (a: object, b: object) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

  it('are the same wherever between two writes the page is gone, in the turn and in the resuming of it', () => {
    visit(SOLO);
    toTurn(5);
    const before = counts();
    const moments: [string, string][][] = [[...store]];
    changed = () => void moments.push([...store]);
    playFor(400);
    const inTurn = moments.length;
    visit();
    answer('raf-yes');
    changed = () => {};
    expect([inTurn > 1, moments.length > inTurn]).toEqual([true, true]);
    for (const [i, moment] of moments.entries()) {
      store = new Map(moment);
      visit();
      expect(popup(), `after write ${i}`).toBeDefined();
      answer('raf-yes');
      expect(counts(), `after write ${i}`).toEqual(before);
      expect(JSON.parse(store.get(KEY)!)).toMatchObject({ isCounted: false });
    }
  }, 120_000);

  /** Takes the journal out of its place, in this build and in the ones before the release. */
  const spoil = (change: (data: Record<string, unknown>) => void) => {
    const data = JSON.parse(store.get('raf-awards')!) as Record<string, unknown>;
    change(data);
    store.set('raf-awards', JSON.stringify(data));
    store.delete('raf-award-turn');
  };

  it.each([
    ['gone', (data: Record<string, unknown>) => delete data.turn],
    ['no journal', (data: Record<string, unknown>) => (data.turn = 7)],
    ['of another turn', (data: Record<string, unknown>) => (data.turn = { mark: 'other', since: {} })],
    ['damaged in one place', (data: Record<string, unknown>) => (data.turn = { ...(data.turn as object), since: { damage: [0, '5'] } })],
    ['without its list', (data: Record<string, unknown>) => (data.turn = { ...(data.turn as object), since: null })],
  ])('are neither taken back nor given twice when the journal is %s, and count again from the next turn on', (_, change) => {
    interrupted();
    spoil(change);
    const given = counts();
    for (let again = 0; again < 3; again++) { // also when the same turn is left once more
      visit();
      answer('raf-yes');
      expect([match().state.turnNumber, counts()]).toEqual([5, given]);
      playFor(400);
      expect([match().state.turnNumber, counts()]).toEqual([5, given]);
    }
    play(isResult);
    expect(counts().damage).toBeGreaterThan(given.damage);
    expect(counts()['matches.easy']).toBe(1);
  }, 120_000);

  /** The page is gone right after its win was counted, with the record still there. `best`: the fewest turns before, if any. */
  function goneAtTheWin(best?: number): number {
    const own: Record<string, number> = best === undefined ? {} : { 'fastest.easy': best };
    store.set('raf-awards', JSON.stringify({ v: 1, counts: own }));
    store.set('raf-award-floors', '{"v":1,"floors":{}}');
    visit(SOLO);
    let moment: [string, string][] | null = null;
    changed = () => {
      if (!moment && store.has(KEY) && counts()['fastest.easy'] !== best) moment = [...store];
    };
    play(isResult);
    changed = () => {};
    store = new Map(moment!);
    return counts()['fastest.easy'];
  }
  /** Another page has won in so many turns since. */
  const wonIn = (turns: number) => {
    const data = JSON.parse(store.get('raf-awards')!) as { counts: Record<string, number> };
    data.counts['fastest.easy'] = turns;
    store.set('raf-awards', JSON.stringify(data));
  };

  it.each([
    ['none before, and is gone again', undefined, null, undefined],
    ['one before, which is back', 90, null, 90],
    ['none before, and stays when another match has made it since', undefined, 1, 1],
    ['one before, and stays when another match has made it since', 90, 1, 1],
  ])('have a best time of the interrupted turn that is no sum: %s', (_, best, since, expected) => {
    const mine = goneAtTheWin(best);
    expect(mine).toBeGreaterThan(1);
    if (since !== null) wonIn(since);
    visit();
    answer('raf-yes');
    expect(counts()['fastest.easy']).toBe(expected);
    play(isResult);
    expect([counts()['fastest.easy'], counts()['wins.easy']]).toEqual([since ?? mine, 1]);
  });

  it('do not keep the journal of the builds before the release', () => {
    store.set('raf-award-turn', '{"v":1,"mark":"x","since":{"damage":[0,5]}}');
    visit();
    expect([store.has('raf-award-turn'), counts().damage ?? 0]).toEqual([false, 0]);
  });
});

describe('pages that are open at the same time', () => {
  let locks: FakeLocks;
  const shared = scripts;
  beforeEach(() => {
    onScreen = undefined;
    locks = new FakeLocks();
  });
  afterEach(() => void (scripts = shared));
  /** The answers about the locks have come, and what waited for them is written. */
  const settle = () => vi.advanceTimersByTimeAsync(0);
  /** Loads a page with scripts of its own, as two pages share nothing but the storage. */
  async function begin(query: string, api: unknown): Promise<void> {
    vi.resetModules();
    const { startGame } = await import('../src/game/game');
    scripts = { startGame, setLang: (await import('../src/i18n')).setLang };
    visit(query, {}, api);
  }
  /** Opens a page beside those that are open, in place of the one of this name. */
  async function open(name: string, query = ''): Promise<void> {
    locks.gone(name);
    await begin(query, locks.of(name));
    await settle();
  }
  const settled = (run: () => void) => {
    run();
    return settle();
  };
  /** The player goes to another page, and this one is kept to go back to. */
  async function goAway(name: string): Promise<void> {
    page.send(page.window, 'pagehide', { persisted: true });
    locks.suspend(name);
    await settle();
  }
  /** Back again: a match waits behind Settings, which is closed. */
  async function comeBack(): Promise<void> {
    page.send(page.window, 'pageshow', { persisted: true });
    await settle();
    if (screens.at(-1) === 'match') page.release(page.root.all('raf-settings')[0]);
  }
  /** Takes note of the page of now; the function returned brings it to the front again. */
  function tab(): () => void {
    const [itsPage, itsGame, itsScreens] = [page, game, screens];
    const state = { frame: nextFrame, now };
    const { navigator: itsNavigator } = globalThis;
    return () => {
      vi.stubGlobal('navigator', itsNavigator);
      page = itsPage;
      game = itsGame;
      screens = itsScreens;
      nextFrame = state.frame;
      now = state.now;
      vi.stubGlobal('window', page.window);
      vi.stubGlobal('document', page.document);
      vi.stubGlobal('location', page.window.location);
      vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = state.frame = run));
    };
  }
  function alone() {
    visit(SOLO);
    play(isResult);
    const all = [counts(), store.get('raf-record')] as const;
    store.clear();
    return all;
  }
  const addedSince = (before: Record<string, number>) => Object.keys(counts()).filter((key) => counts()[key] !== (before[key] ?? 0));
  const journal = () => (JSON.parse(store.get('raf-awards')!) as { turn?: unknown }).turn;

  it('ask once for the lock of the matches, and wait for it', async () => {
    await open('a', SOLO);
    page.send(page.window, 'pageshow', { persisted: false }); // as the page is new
    await open('b');
    await settled(() => page.send(page.window, 'pageshow', { persisted: false }));
    expect(locks.asked.filter((name) => name.endsWith('raf-match'))).toEqual(['a: raf-match', 'b: raf-match']);
  });

  it('keep matches in the one that has the lock: the first turn of one that began before the answer too, and asking at the menu', async () => {
    await begin(SOLO, locks.of('a'));
    expect(written).toEqual([]); // not before the answer
    await settle();
    expect(written.map(turnOf)).toEqual([1]);
    expect(JSON.parse(written[0])).toMatchObject({ isCounted: false });
    await settled(() => toTurn(3));
    expect(written.map(turnOf)).toEqual([1, 2, 3]);
    locks.gone('a');
    await begin('', locks.of('b'));
    expect(popup()).toBeUndefined();
    await settle();
    answer('raf-yes');
    expect(match().state.turnNumber).toBe(3);
    await settled(leave);
    expect([store.has(KEY), popup()]).toEqual([false, undefined]);
  });

  /** A page `a` is left with a match in its third turn, and `b` is there before the lock of `a` is free. Returns the record. */
  async function overtaken(query = ''): Promise<string> {
    await open('a', SOLO);
    await settled(() => toTurn(3));
    const text = store.get(KEY)!;
    expect(turnOf(text)).toBe(3);
    touches = [];
    await open('b', query);
    expect([popup(), store.get(KEY), touches]).toEqual([undefined, text, []]);
    return text;
  }
  /** Page `a` is gone at last. */
  const release = () => {
    locks.gone('a');
    return settle();
  };
  /** On the menu that is open. */
  const press = (name: string) => page.click(page.root.all('raf-screen')[0].all(name)[0]);

  it('ask at the menu as soon as the page before a reload has let go of the lock, once', async () => {
    await overtaken();
    await release();
    expect(popup()).toBeDefined();
    expect(touches).toEqual(['read']);
    await settle();
    expect(touches).toEqual(['read']);
    answer('raf-yes');
    expect([match().state.turnNumber, popup()]).toEqual([3, undefined]);
    await settled(() => toTurn(4));
    expect(turnOf(store.get(KEY)!)).toBe(4);
  });

  const OTHER = SOLO.replace('seed=1', 'seed=2');

  it('ask nothing when the lock comes during a match, whose turn takes the place of the older one at once', async () => {
    await overtaken(OTHER);
    await settled(() => toTurn(2));
    expect(touches).toEqual([]);
    await release();
    expect(popup()).toBeUndefined();
    expect(JSON.parse(store.get(KEY)!)).toMatchObject({ config: { seed: 2 }, turn: { snapshot: { state: { turnNumber: 2, phase: 'move' } } } });
    await settled(() => toTurn(3));
    expect(turnOf(store.get(KEY)!)).toBe(3);
    await settled(leave);
    expect([store.has(KEY), popup()]).toEqual([false, undefined]);
  });

  it('keep the older match when the one under way is left before the lock comes, and ask about it then', async () => {
    const text = await overtaken(OTHER);
    await settled(leave);
    expect([popup(), store.get(KEY), touches]).toEqual([undefined, text, []]);
    await release();
    expect([popup() !== undefined, store.get(KEY)]).toEqual([true, text]);
  });

  it('give nothing twice for a turn that had added something before the lock came', async () => {
    await overtaken(SOLO);
    await settled(() => toTurn(5));
    const before = counts();
    await settled(() => playFor(400));
    const given = counts();
    expect([match().state.turnNumber, addedSince(before).length > 0]).toEqual([5, true]);
    await release();
    expect(JSON.parse(store.get(KEY)!)).toMatchObject({ isCounted: true, turn: { snapshot: { state: { turnNumber: 5 } } } });
    await open('b');
    answer('raf-yes');
    await settled(() => playFor(400));
    expect([match().state.turnNumber, counts()]).toEqual([5, given]);
    await settled(() => play(isResult));
    expect(counts()['matches.easy']).toBe(1);
  });

  it('ask nothing over the screens of two players, but at the menu after them', async () => {
    const text = await overtaken();
    press('raf-to-versus');
    await release();
    expect([popup(), store.get(KEY), touches]).toEqual([undefined, text, []]);
    press('raf-back');
    expect([screens.at(-1), popup() !== undefined, store.get(KEY)]).toEqual(['title', true, text]);
    answer('raf-yes');
    expect(match().state.turnNumber).toBe(3);
  });

  it.each([
    ['Settings', () => page.release(page.root.all('raf-settings')[0])],
    ['the table of the difficulties', () => press('raf-info')],
    ['an update that is about to load the page', () => game.lock(true)],
  ])('ask nothing, and leave the record alone, when the lock comes under %s', async (_, cover) => {
    const text = await overtaken();
    cover();
    await release();
    expect([popup(), store.get(KEY), touches]).toEqual([undefined, text, []]);
  });

  it('leave the record as it is for as long as the lock does not come', async () => {
    const text = await overtaken();
    press('raf-to-versus');
    press('raf-back');
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect([popup(), store.get(KEY), touches]).toEqual([undefined, text, []]);
  });

  it.each([
    ['is missing', undefined],
    ['refuses to answer', { request: () => Promise.reject(new Error('SecurityError')) }],
  ])('keep matches when the API %s', async (_, api) => {
    await begin(SOLO, api);
    await settle();
    await settled(() => toTurn(3));
    expect(saved().turn.snapshot.state.turnNumber).toBe(3);
    await begin('', api);
    await settle();
    answer('raf-yes');
    expect(match().state.turnNumber).toBe(3);
  });

  it('leave the record alone in any other one, through New match and a whole match, which counts as ever', async () => {
    const expected = alone();
    await open('a', SOLO);
    const [text, noted] = [store.get(KEY), journal()];
    const toA = tab();
    touches = [];

    await open('b');
    expect([popup(), toasts()]).toEqual([undefined, []]);
    await open('b', SOLO);
    toTurn(2);
    await settled(leave);
    expect([screens.at(-1), popup(), store.get(KEY)]).toEqual(['title', undefined, text]);
    await open('b', SOLO);
    const before = counts();
    await settled(() => play(isResult));
    expect(addedSince(before)).toEqual(expect.arrayContaining(['damage', 'matches.easy']));
    expect([counts()['matches.easy'], store.get('raf-record')]).toEqual([expected[0]['matches.easy'], expected[1]]);
    expect([store.get(KEY), touches, journal()]).toEqual([text, [], noted]);
    page.click(page.root.all('raf-leave')[0]);
    expect([popup(), store.get(KEY), touches]).toEqual([undefined, text, []]);

    toA(); // an honest match of its own, which counts too
    await settled(() => play(isResult));
    expect([counts()['matches.easy'], store.has(KEY)]).toEqual([2, false]);
    expect((Object.values(JSON.parse(store.get('raf-record')!) as object) as number[]).reduce((a, b) => a + b)).toBe(2);
  }, 120_000);

  it('take back only what the interrupted turn has added, not what another page has meanwhile', async () => {
    const [whole] = alone();
    await open('a', SOLO);
    await settled(() => toTurn(5));
    const before = counts();
    await settled(() => playFor(400));
    expect(addedSince(before).length).toBeGreaterThan(0);
    await open('b', SOLO);
    await settled(() => play(isResult));
    locks.gone('b');
    locks.gone('a');
    await open('c');
    await settled(() => answer('raf-yes'));
    for (const key of Object.keys(whole).filter((name) => !name.startsWith('fastest'))) {
      expect(counts()[key] ?? 0, key).toBeCloseTo((before[key] ?? 0) + whole[key], 6);
    }
  }, 120_000);

  it('forget what the turn has added once another page has reset the awards, and count it anew', async () => {
    await open('a', SOLO);
    await settled(() => toTurn(5));
    const before = counts();
    await settled(() => playFor(400));
    const [key] = addedSince(before);
    const added = counts()[key] - (before[key] ?? 0);
    resetAwards();
    addCounts({ add: { [key]: 7 }, min: {} }); // by that other page
    await settle();
    locks.gone('a');
    await open('b');
    await settled(() => answer('raf-yes'));
    expect(counts()).toEqual({ [key]: 7 });
    await settled(() => playFor(400));
    expect(counts()[key]).toBeCloseTo(7 + added, 6);
  });

  it('keep the counts and the record in step wherever the page is gone, though both wait for their lock', async () => {
    visit(SOLO);
    const begun = new Map([[1, counts()]]); // as each turn began
    let last = 1;
    changed = () => {
      const turn = store.has(KEY) ? turnOf(store.get(KEY)!) : 0;
      if (turn !== last) begun.set((last = turn), counts());
    };
    toTurn(5);
    playFor(400);
    changed = () => {};
    store.clear();
    await open('a', SOLO);
    const moments: [string, string][][] = [];
    changed = () => void moments.push([...store]);
    toTurn(5);
    playFor(400);
    expect(moments).toEqual([]);
    await settle();
    changed = () => {};
    scripts = shared;
    expect(new Set(moments.map((moment) => turnOf(new Map(moment).get(KEY)!)))).toEqual(new Set([1, 2, 3, 4, 5]));
    for (const [i, moment] of moments.entries()) {
      store = new Map(moment);
      visit();
      answer('raf-yes');
      expect(JSON.parse(store.get(KEY)!), `after write ${i}`).toMatchObject({ isCounted: false });
      expect(counts(), `after write ${i}`).toEqual(begun.get(match().state.turnNumber));
    }
  }, 120_000);

  // ---------- pages that the browser keeps to go back to ----------

  const recordOf = () => JSON.parse(store.get(KEY)!) as { id: string; mark: string; config: { seed: number } };

  it('go on to keep their match when they are come back to and nothing has happened', async () => {
    await open('a', SOLO);
    await settled(() => toTurn(3));
    const { id } = recordOf();
    await goAway('a');
    await comeBack();
    await settled(() => toTurn(4));
    expect([recordOf().id, turnOf(store.get(KEY)!)]).toEqual([id, 4]);
    await settled(leave);
    expect(store.has(KEY)).toBe(false);
  });

  it('write and take away nothing, once left, while another page keeps matches', async () => {
    await open('a', SOLO);
    await settled(() => toTurn(3));
    await goAway('a');
    const toA = tab();
    await open('b');
    await settled(() => answer('raf-yes'));
    await settled(() => toTurn(5));
    const text = store.get(KEY);
    toA();
    await comeBack();
    touches = [];
    await settled(() => toTurn(4));
    expect([store.get(KEY), touches]).toEqual([text, []]);
    await settled(leave);
    expect([popup(), store.get(KEY), touches]).toEqual([undefined, text, []]);
  });

  it.each([
    ['the same match', async () => {
      await settled(() => answer('raf-yes'));
      await settled(() => toTurn(5));
    }],
    ['another match', async () => {
      await settled(() => answer('raf-no'));
      await open('b', OTHER);
    }],
  ])('leave the record alone for the rest of their match when another page has gone on with %s and is gone', async (_, goOn) => {
    await open('a', SOLO);
    await settled(() => toTurn(3));
    await goAway('a');
    const toA = tab();
    await open('b');
    await goOn();
    const text = store.get(KEY);
    locks.gone('b');
    toA();
    await comeBack();
    expect(popup()).toBeUndefined();
    for (const turn of [4, 5, 6]) {
      await settled(() => toTurn(turn));
      expect(store.get(KEY), `turn ${turn}`).toBe(text);
    }
    await settled(leave);
    expect([popup() !== undefined, store.get(KEY)]).toEqual([true, text]); // a menu of the page that keeps matches
  });

  it('do not become the one by a request that the browser cuts off, and ask again', async () => {
    const text = await overtaken(OTHER);
    locks.suspend('b');
    await settle();
    await settled(() => toTurn(3));
    expect([store.get(KEY), touches]).toEqual([text, []]);
    await vi.advanceTimersByTimeAsync(1000);
    expect([store.get(KEY), touches]).toEqual([text, []]);
    await release();
    expect(recordOf().config.seed).toBe(2);
  });

  it('do not become the one by going away while they wait, but by the lock after coming back', async () => {
    const text = await overtaken();
    await goAway('b');
    await vi.advanceTimersByTimeAsync(5000);
    await comeBack();
    expect([popup(), store.get(KEY), touches]).toEqual([undefined, text, []]);
    await release();
    expect(popup()).toBeDefined();
  });

  it.each([['Resume', 'raf-yes'], ['Drop', 'raf-no']] as const)('do nothing for %s while another page keeps matches by then', async (_, name) => {
    await overtaken();
    await release();
    expect(popup()).toBeDefined();
    await goAway('b');
    const toB = tab();
    await open('c');
    toB();
    await comeBack();
    const text = store.get(KEY);
    await settled(() => answer(name));
    expect([popup(), isMatch(), store.get(KEY)]).toEqual([undefined, false, text]);
    expect(toasts()).toEqual(name === 'raf-yes' ? ['The saved match could not be resumed.'] : []);
  });

  it('take away their own record of a match that was left without the lock, once they have it', async () => {
    await open('a', SOLO);
    await settled(() => toTurn(3));
    await goAway('a');
    const toA = tab();
    await open('b'); // where the question is not answered
    toA();
    await comeBack();
    await settled(leave);
    expect(store.has(KEY)).toBe(true);
    locks.gone('b');
    await settle();
    expect([store.has(KEY), popup()]).toEqual([false, undefined]);
  });

  // ---------- the vehicle screen after a result ----------

  const change = () => page.click(page.root.all('raf-change')[0]);
  const isChoosing = () => page.root.all('raf-select').some((node) => !node.hidden);

  it.each([
    ['as the lock comes there', async () => {
      change();
      expect(popup()).toBeUndefined();
      await release();
    }],
    ['on entry', async () => {
      await release();
      expect(popup()).toBeUndefined(); // not over the result
      change();
    }],
  ])('ask on the vehicle screen after a result, %s', async (_, arrive) => {
    const text = await overtaken(OTHER);
    await settled(() => play(isResult));
    await arrive();
    expect([popup() !== undefined, isChoosing(), store.get(KEY)]).toEqual([true, true, text]);
    await settled(() => answer('raf-yes'));
    expect([match().state.turnNumber, recordOf().config.seed, screens.at(-1), isChoosing()]).toEqual([3, 1, 'match', false]);
    await settled(() => toTurn(4));
    expect(turnOf(store.get(KEY)!)).toBe(4);
  });

  it('go on with the choice of a vehicle after Drop there, and do not ask over the result or its guidebook', async () => {
    await overtaken(OTHER);
    await settled(() => play(isResult));
    page.release(page.root.all('raf-settings')[0]);
    page.release(page.root.all('raf-settings-guide')[0]);
    expect(page.root.all('raf-guide')).toHaveLength(1);
    await release();
    expect(popup()).toBeUndefined();
    page.key('Escape');
    expect(popup()).toBeUndefined();
    change();
    await settled(() => answer('raf-no'));
    expect([store.has(KEY), isChoosing(), popup()]).toEqual([false, true, undefined]);
    for (const name of ['Howitzer', 'Shell']) page.click(page.root.all('raf-screen')[0].all('raf-card').find((node) => node.textContent.startsWith(name))!);
    await settle();
    expect([turnOf(store.get(KEY)!), popup()]).toEqual([1, undefined]);
  });
});
