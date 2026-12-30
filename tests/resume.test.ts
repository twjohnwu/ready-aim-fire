// A match against the computer is kept as each turn begins, and goes on from there in a later visit, once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, type Difficulty, type DriveInput, type MapId, type MatchConfig, type Sim } from '../src/contract';
import { startGame, type GamePage } from '../src/game/game';
import { createKeeper, loadSaved, type Resumable } from '../src/game/saved';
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

const storage = () => ({
  getItem: (key: string) => store.get(key) ?? null,
  setItem(key: string, value: string) {
    if (refuses(key)) throw new Error('QuotaExceededError');
    store.set(key, value);
    if (key === KEY) written.push(value);
  },
  removeItem: (key: string) => void store.delete(key),
});

beforeEach(() => {
  vi.useFakeTimers();
  store = new Map();
  written = [];
  refuses = () => false;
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
  const changed = (change: (data: Json, state: Json) => void) => () => {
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
    'of a wrong type': changed((_, state) => (state.turnNumber = '7')),
    'without a field': changed((data) => delete data.turn.snapshot.rng),
    'with a field too many': changed((_, state) => (state.pvp = true)),
    'with a huge list': changed((data) => (data.turn.snapshot.nextSalvos = Array(200_000).fill(9))),
    'with a list that is too short': changed((data) => data.turn.snapshot.lost.pop()),
    'of an unknown map': changed((data, state) => (data.config.map = state.map = 'moon')),
    'of another map': changed((data) => (data.config.map = 'beach')),
    'of an unknown vehicle': changed((_, state) => (state.player.id = 'toString')),
    'of an unknown shell': changed((_, state) => (state.playerShell = 'nuke')),
    'of a vehicle that nobody can pick': changed((data) => (data.config.playerVehicle = 'runnerBike')),
    'with an infinite number': () => valid().replace(/"energy":[^,]+/, '"energy":1e999'),
    'with no number': () => valid().replace(/"yaw":[^,]+/, '"yaw":NaN'),
    'with null for a number': changed((_, state) => (state.player.x = null)),
    'with negative HP': changed((_, state) => (state.player.hp = -5)),
    'with more HP than there is': changed((_, state) => (state.player.hp = 1e9)),
    'beside the map': changed((_, state) => (state.player.x = -40)),
    'with __proto__ in it': () => valid().replace('"config":{', '"config":{"__proto__":{"seed":1},'),
    'with __proto__ in the match': () => valid().replace('"state":{', '"state":{"__proto__":{"map":"airport"},'),
    'with constructor for a map': changed((data) => (data.config.map = 'constructor')),
    'with a salvo of no battery': changed((_, state) => state.salvos.push({ barrage: 'none', cells: [5], lands: state.turnNumber + 1, hidden: false })),
    'with a train of no track': changed((_, state) => state.trains.push({ track: 'none', direction: 1, arrives: state.turnNumber + 1, hidden: false })),
    'with the memory of the computer gone': changed((data) => (data.turn.mind = null)),
    'with a broken memory': changed((data) => (data.turn.mind.error.yaw = 1e300)),
    'with an unknown award': changed((data) => data.earned.push({ id: 'none', level: 1 })),
    'that would give awards': changed((data) => (data.since = { damage: [1e9, 0] })),
    'that would take awards away': changed((data) => (data.since = { 'pvp.wins': [0, 50] })),
    'with HP of its own for the next hit': changed((data) => (data.notes.enemyHp = 1e9)),
    'with vehicles that were never driven': changed((data) => (data.notes.driven = ['howitzer', 'tiger2', 'abrams'])),
    'with a turret that has turned for ever': changed((_, state) => (state.player.yaw = 1e9)),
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
let onScreen: Parameters<typeof startGame>[2];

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
function visit(query = '', options: Parameters<typeof install>[0] = {}): void {
  page = install({ search: `?${query}&q=low`, rect: { width: 10, height: 10 }, ...options });
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  now = 0;
  screens = [];
  setLang('en-US');
  game = startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, page.root as unknown as HTMLElement, (screen, mode) => {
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
    const { owner, mark, ...content } = JSON.parse(store.get(KEY)!) as Record<string, unknown>;
    expect({ ...before, owner, mark }).toEqual({ ...content, owner, mark }); // the same turn, of another page
    expect(owner).not.toBe(before.owner);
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
    for (const [key, text] of [...store]) {
      if (!text.includes('"since"')) continue;
      const data = JSON.parse(text) as { since: Record<string, [number, number]> };
      data.since['pvp.wins'] = [0, 50];
      store.set(key, JSON.stringify(data));
    }
    visit();
    if (popup()) answer('raf-yes');
    expect(counts()['pvp.wins']).toBe(60);
  });
});

describe('a match that is open in two tabs', () => {
  beforeEach(() => (onScreen = undefined));
  /** Takes note of the page of now; the function returned brings it to the front again. */
  function tab(): () => void {
    const [itsPage, itsGame, itsFrame, itsNow, itsScreens] = [page, game, nextFrame, now, screens];
    const state = { frame: itsFrame, now: itsNow };
    return () => {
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
    const all = [counts(), store.get('raf-record')];
    store.clear();
    return all;
  }

  it.each([
    ['is told of it', true, 'first'], ['finds it out', false, 'first'], ['is told of it', true, 'last'],
  ])('counts once, in the one that resumed it, when the other one %s (%s) and ends %s', (_, isTold, order) => {
    const expected = alone();
    visit(SOLO);
    toTurn(5);
    playFor(400);
    const toA = tab();
    visit();
    answer('raf-yes');
    const claimed = store.get(KEY)!;
    const toB = tab();
    toA();
    if (isTold) page.send(page.window, 'storage', { key: KEY, newValue: claimed });
    const inA = () => {
      toA();
      const before = [counts(), store.get('raf-record'), store.get(KEY)];
      play(isResult);
      expect([counts(), store.get('raf-record'), store.get(KEY)]).toEqual(before);
      expect(toasts()).toEqual([]);
    };
    if (order === 'first') inA();
    toB();
    play(isResult);
    expect([counts(), store.get('raf-record')]).toEqual(expected);
    expect(store.has(KEY)).toBe(false);
    if (order === 'last') inA();
    expect([counts(), store.get('raf-record')]).toEqual(expected);
  }, 120_000);

  it('goes on where it is by now when a popup that is older is answered, or not at all', () => {
    visit(SOLO);
    toTurn(5);
    visit();
    const toA = tab(); // it asks
    visit();
    answer('raf-yes');
    toTurn(7);
    toA();
    answer('raf-yes');
    expect(match().state.turnNumber).toBe(7);

    visit();
    store.delete(KEY); // it was played to its end elsewhere
    answer('raf-yes');
    expect([screens.at(-1), toasts()]).toEqual([undefined, ['The saved match could not be resumed.']]);
  });

  it('leaves the record to the match that was begun last', () => {
    visit(SOLO);
    toTurn(3);
    const toA = tab();
    visit(SOLO.replace('seed=1', 'seed=2'));
    const text = store.get(KEY);
    toA();
    toTurn(5);
    leave();
    expect(store.get(KEY)).toBe(text);
  });
});
