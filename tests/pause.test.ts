// A match against the computer waits behind Settings, the guidebook and on a hidden page, and goes on as if it had not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUDDEN_DEATH_TURNS, type Sim, type SimEvent } from '../src/contract';
import { startGame } from '../src/game/game';
import { setLang } from '../src/i18n';
import type { SceneRenderer } from '../src/render';
import { isFuseLit } from '../src/sim/projectile';
import { BANNER_MS } from '../src/ui/banner';
import type { OverlayUi } from '../src/ui';
import { install, type FakeElement } from './fakedom';
import { oldField } from './oldfield';
import { sheet } from './sheet';

const drawn = vi.hoisted(() => ({ frames: 0 }));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(): void {
      drawn.frames++;
    }
  },
}));

// The pictures of the guidebook are drawn with the graphics too, and are not of the match.
vi.mock('../src/render/portraits', () => ({ createPortraits: () => () => new Promise(() => {}) }));

const param = () => ({
  value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {},
});
/** An audio context that counts what is begun on it. */
class FakeContext {
  static made: FakeContext[] = [];
  state = 'suspended';
  sampleRate = 8;
  currentTime = 0;
  destination = {};
  started = 0;
  constructor() {
    FakeContext.made.push(this);
  }
  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
  suspend() {
    this.state = 'suspended';
    return Promise.resolve();
  }
  private node = () => ({
    gain: param(), frequency: param(), Q: param(), buffer: null, type: '', connect() {}, disconnect() {}, stop() {}, start: () => void this.started++,
  });
  createOscillator = this.node;
  createGain = this.node;
  createBufferSource = this.node;
  createBiquadFilter = this.node;
  createDynamicsCompressor = this.node;
  createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
}

const FRAME = 1000 / 64; // ms, without a remainder: a later frame is exactly as long as an earlier one
const SHOT = 'vehicle=howitzer&shell=shell&enemy=mortar&map=battlefield&seed=1';
const BOMB = 'vehicle=howitzer&shell=bomb1910&enemy=tiger2&map=battlefield&seed=1';

let page: ReturnType<typeof install>;
let nextFrame: (time: number) => void;
let now: number;

type Raf = { sim: Sim; renderer: SceneRenderer; ui: OverlayUi };
const raf = () => (page.window as unknown as { __raf: Raf }).__raf;
const one = (name: string): FakeElement => page.root.all(name)[0];
const isOpen = () => !one('raf-settings-dialog').hidden;
const gear = () => page.release(one('raf-settings'));
const label = () => one('raf-paused-label');

/** Runs `n` frames of the game's own loop, and its timers; none on a hidden page, as in a browser. */
function frames(n: number, ms = FRAME): void {
  for (let i = 0; i < n; i++) {
    now += ms;
    vi.advanceTimersByTime(ms);
    if (!document.hidden) nextFrame(now);
  }
}

function hide(hidden: boolean): void {
  Object.assign(document, { hidden });
  page.send(page.document, 'visibilitychange');
}

/** Starts the game on this page and keeps the events of its rules, with the number of the step each came in. */
function begin(query: string) {
  page = install({ search: `?${query}&q=low`, rect: { width: 10, height: 10 } });
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  vi.stubGlobal('AudioContext', FakeContext);
  FakeContext.made = [];
  now = 0;
  setLang('en-US');
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, page.root as unknown as HTMLElement);
}

function watch() {
  const { sim } = raf();
  const log: [number, SimEvent][] = [];
  const steps: number[] = [];
  const step = sim.step.bind(sim);
  sim.step = (dt, input) => {
    steps.push(dt);
    const events = step(dt, input);
    for (const e of events) log.push([steps.length, structuredClone(e)]);
    return events;
  };
  return { sim, log, steps };
}

/** A match whose first shot is on its way. */
function shoot(query = SHOT, pitch = 0.24) {
  begin(query);
  const watched = watch();
  frames(5);
  const { sim } = watched;
  sim.endMove();
  sim.setAim(1.571, pitch);
  sim.fire();
  frames(1);
  for (let i = 0; i < 600 && raf().renderer.windingUp(); i++) frames(1);
  frames(10);
  expect(sim.state.projectiles.length).toBeGreaterThan(0);
  return watched;
}

/** The ways to make a match wait, and out of it again. */
const WAYS: Record<string, { stop(): void; go(): void }> = {
  Settings: { stop: gear, go: gear },
  'the guidebook': {
    stop() {
      gear();
      page.release(one('raf-settings-book'));
      expect(one('raf-screen').className).toContain('raf-guide');
    },
    go: () => void page.click(one('raf-to-guide')),
  },
  'a hidden page': {
    stop: () => hide(true),
    go() {
      hide(false);
      frames(30);
      expect(isOpen()).toBe(true);
      gear();
    },
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  oldField();
  drawn.frames = 0;
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(Object.entries(WAYS))('against the computer, %s', (name, { stop, go }) => {
  it('stops the rules and the shell in the air, for as long as it takes', () => {
    const { sim, steps } = shoot();
    stop();
    frames(1); // which draws the picture once more, settled, as the shot was shaking it
    const before = [JSON.stringify(sim.state), steps.length, drawn.frames];
    frames(20 * 60);
    expect([JSON.stringify(sim.state), steps.length, drawn.frames]).toEqual(before);
    go();
    frames(2);
    expect(steps.length).toBeGreaterThan(before[1] as number);
    expect(JSON.stringify(sim.state)).not.toBe(before[0]);
  });

  it('leaves the match as it would have been, event for event', () => {
    const LENGTH = 4800;
    /** So many frames in which the player fires as soon as it can, each time a little higher. */
    const play = (sim: Sim, n: number) => {
      for (let i = 0; i < n; i++) {
        const { turn, phase, turnNumber } = sim.state;
        if (turn === 'player' && phase === 'move') {
          sim.endMove();
          sim.setAim(1.571, 0.2 + turnNumber / 100);
          sim.fire();
        }
        frames(1);
      }
    };
    const plain = shoot();
    Object.assign(plain.sim.state.player, { hp: 1e6 }); // a long match
    play(plain.sim, LENGTH);
    const end = JSON.stringify(plain.sim.state);
    expect(plain.sim.state.turnNumber).toBeGreaterThan(5); // the computer has had some turns of its own

    const halted = shoot();
    Object.assign(halted.sim.state.player, { hp: 1e6 });
    // In the air, in the scenes and the waits after it, and while the computer thinks, drives and aims.
    for (let i = 0; i < 40; i++) {
      stop();
      frames(90 + i);
      go();
      play(halted.sim, LENGTH / 40);
    }
    expect(halted.log).toEqual(plain.log);
    expect(JSON.stringify(halted.sim.state)).toBe(end);
  }, 120_000);

  it('makes no burst of steps after ten minutes', () => {
    const { steps } = shoot();
    stop();
    const before = steps.length;
    if (name === 'a hidden page') frames(1, 600_000); // no frame at all
    else frames(600, 1000);
    go();
    frames(1);
    expect(steps.length - before).toBeLessThanOrEqual(1);
    frames(9);
    expect(steps.length - before).toBeLessThanOrEqual(10);
    for (const dt of steps.slice(before)) expect(dt).toBeLessThanOrEqual(1 / 60 + 1e-9);
  });

  it('stops the fuse of a 1910 shell', () => {
    const { sim } = shoot(BOMB, 1.35);
    const bomb = () => sim.state.projectiles[0];
    for (let i = 0; i < 1200 && !(bomb() && isFuseLit(bomb())); i++) frames(1);
    frames(30);
    const { fuse } = bomb();
    expect(fuse).toBeGreaterThan(1);
    stop();
    frames(10 * 60);
    expect(bomb().fuse).toBe(fuse);
    go();
    frames(2);
    expect(bomb().fuse).toBeLessThan(fuse);
  });

  it('stops the countdown to sudden death, and the turn that would move it on', () => {
    begin(SHOT);
    const { sim } = watch();
    sim.state.quietTurns = SUDDEN_DEATH_TURNS - 5;
    frames(5);
    sim.endMove();
    sim.setAim(-1.571, 0.6); // away from the computer
    sim.fire();
    frames(30);
    const shown = () => one('raf-countdown').textContent;
    const before = [shown(), sim.state.quietTurns, sim.state.turnNumber];
    expect(before[0]).toContain('5');
    stop();
    frames(60 * 60);
    expect([shown(), sim.state.quietTurns, sim.state.turnNumber]).toEqual(before);
    go();
    frames(20 * 60);
    expect(sim.state.turnNumber).toBeGreaterThan(before[2] as number);
    expect(shown()).not.toBe(before[0]);
  });
});

describe('a page that was hidden during a match', () => {
  it('comes back with Settings open and the match still waiting, by pagehide too', () => {
    for (const leave of [() => hide(true), () => void page.send(page.window, 'pagehide')]) {
      const { steps } = shoot();
      leave();
      const before = steps.length;
      frames(60);
      hide(false);
      frames(120);
      expect([isOpen(), label().hidden, steps.length]).toEqual([true, false, before]);
      gear();
      frames(3);
      expect([isOpen(), label().hidden]).toEqual([false, true]);
      expect(steps.length).toBeGreaterThan(before);
    }
  });

  it('leaves a match alone that waits already, behind the guidebook or a question', () => {
    shoot();
    WAYS['the guidebook'].stop();
    hide(true);
    hide(false);
    expect(isOpen()).toBe(false);
    page.click(one('raf-to-guide'));
    gear();
    page.release(one('raf-settings-quit'));
    hide(true);
    hide(false);
    expect([isOpen(), raf().ui.paused()]).toEqual([false, true]);
  });

  it('opens nothing over the title or a result', () => {
    begin('map=battlefield');
    hide(true);
    hide(false);
    expect(isOpen()).toBe(false);
    shoot();
    raf().ui.showResult('player');
    hide(true);
    hide(false);
    expect([isOpen(), raf().ui.paused()]).toEqual([false, false]);
  });
});

describe('what is seen and heard of a match that waits', () => {
  it.each([['en-US', 'Paused'], ['zh-TW', '已暫停']] as const)('says so for as long, in %s', (lang, text) => {
    shoot();
    setLang(lang);
    expect(label().hidden).toBe(true);
    for (const { stop, go } of Object.values(WAYS)) {
      stop();
      expect([label().hidden, label().textContent]).toEqual([false, text]);
      go();
      expect(label().hidden).toBe(true);
    }
    gear();
    raf().ui.showTitle();
    expect(label().hidden).toBe(true);
  });

  it('keeps its banner and its toasts, but not the messages of the page', () => {
    begin(SHOT);
    const { ui } = raf();
    ui.clearMessages('match', 'event');
    ui.hitBanner({ who: 'banner.who.player', label: 'banner.kill', suffix: '', symbol: 'badge.kill', tone: 'kill' });
    ui.toast('of the match');
    ui.toast('of the page', 'page');
    const left = () => [one('raf-hit') !== undefined, ...page.root.all('raf-toast').map((n) => n.textContent)];
    vi.advanceTimersByTime(BANNER_MS / 2);
    gear();
    expect(one('raf').classList.contains('raf-paused')).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(left()).toEqual([true, 'of the match']);
    gear();
    vi.advanceTimersByTime(BANNER_MS / 2 - 10);
    expect(left()[0]).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(left()).toEqual([false]);
    expect(sheet()).toMatch(/\.raf-paused > \.raf-hud \*,[^{]*\{\s*animation-play-state: paused;/);
  });

  it('stops the sounds of the match, not those of the buttons and the music', () => {
    shoot();
    page.send(page.window, 'keydown', { code: 'KeyQ' }); // a gesture, which lets sound begin
    const [match, front] = FakeContext.made;
    expect([match.state, front.state]).toEqual(['running', 'running']);
    for (const { stop, go } of Object.values(WAYS)) {
      stop();
      frames(1);
      page.send(page.window, 'keydown', { code: 'KeyQ' });
      expect([match.state, front.state]).toEqual(['suspended', 'running']);
      go();
      frames(1);
      expect(match.state).toBe('running');
    }
    gear();
    frames(1);
    const before = [match.started, front.started];
    page.send(one('raf-settings-panel').all('raf-lang')[0], 'click', { detail: 0 });
    expect(match.started).toBe(before[0]);
    expect(front.started).toBeGreaterThan(before[1]);
  });

  it('is drawn again as the window changes its size, and does not move', () => {
    const { sim } = shoot();
    gear();
    frames(5);
    const before = [JSON.stringify(sim.state), drawn.frames] as const;
    page.send(page.window, 'resize');
    frames(5);
    expect([JSON.stringify(sim.state), drawn.frames]).toEqual([before[0], before[1] + 1]);
  });
});

describe('between two devices', () => {
  it('nothing waits for Settings, the guidebook or a page that comes back', () => {
    begin('pvp=loopback&seed=5&map=battlefield');
    frames(30);
    for (const name of ['Howitzer', 'Shell']) {
      page.click(page.root.all('raf-card').filter((c) => c.textContent.startsWith(name)).at(-1)!);
      frames(1);
    }
    for (let i = 0; i < 300 && !raf(); i++) frames(1);
    expect(raf().sim.state.pvp).toBe(true);
    const { steps } = watch();
    const running = () => {
      const before = steps.length;
      frames(60);
      expect(steps.length).toBeGreaterThanOrEqual(before + 60);
      expect([raf().ui.paused(), label().hidden]).toEqual([false, true]);
    };
    running();
    gear();
    running();
    page.release(one('raf-settings-book'));
    running();
    page.click(one('raf-to-guide'));
    hide(true);
    hide(false);
    expect(isOpen()).toBe(false);
    frames(1);
    running();
  });
});
