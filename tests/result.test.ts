import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Side, Sim } from '../src/contract';
import type { Stage } from '../src/game/versus';
import { setLang, t } from '../src/i18n';
import type { Lockstep } from '../src/net/lockstep';
import { SHELLS, VEHICLES } from '../src/sim/data';

/** The game with its whole overlay, on stand-ins for the GPU and the page. */
vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {}, volume: () => 100 }),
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

vi.mock('../src/render/portraits', () => ({ createPortraits: () => undefined }));

/** As much of an element as the overlay touches. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  scrollTop = 0;
  private text = '';
  hidden = false;
  disabled = false;
  innerHTML = '';
  style = { setProperty: () => {} };
  classList = {
    toggle: (name: string, on: boolean) => {
      const names = this.className.split(' ').filter((n) => n !== name);
      this.className = [...names, ...(on ? [name] : [])].join(' ');
    },
  };
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = [];
  }
  appendChild(child: Node): void {
    this.children.push(child);
  }
  setAttribute(): void {}
  remove(): void {}
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  }
  /** A class selector only, as the menus ask for their lists. */
  querySelector(selector: string): Node | null {
    return this.all(selector.slice(1))[0] ?? null;
  }
  all(name: string): Node[] {
    const own = this.className.split(' ').includes(name) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
}

let nextFrame: (time: number) => void;
let now: number;
let root: Node;
let store: Map<string, string>;
let page: EventTarget & { __raf?: { sim: Sim } };
let screens: string[];
let modes: (string | undefined)[];

function frames(n: number): void {
  for (let i = 0; i < n; i++) nextFrame((now += 1000 / 60));
}

const click = (node: Node) => void node.dispatchEvent(new Event('click'));
const screen = () => root.all('raf-screen')[0];
const inScreen = (name: string) => screen().all(name)[0];
const row = () => inScreen('raf-result-row').children;
const card = (name: string) => click(screen().all('raf-card').find((c) => c.textContent.startsWith(name))!);

/** A fresh page load, on the title. */
async function load(search = '?q=low') {
  vi.resetModules();
  page = Object.assign(new EventTarget(), {
    setTimeout: () => 0, clearTimeout: () => {}, matchMedia: (query: string) => Object.assign(new EventTarget(), { matches: query.includes('reduced-motion') }),
    location: { search },
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', (page as unknown as Window).location);
  vi.stubGlobal('navigator', { language: 'en-US', userAgent: 'test', maxTouchPoints: 0 });
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    hidden: false, createElement: () => new Node(), documentElement: new Node(),
  }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  root = new Node();
  screens = [];
  modes = [];
  const { startGame } = await import('../src/game/game');
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, root as unknown as HTMLElement, (s, mode) => {
    screens.push(s);
    modes.push(mode);
  });
  (await import('../src/i18n')).setLang('en-US');
  frames(2);
}

/** The next step of the rules decides the match and says so, which is what the awards count from. */
function finish(winner: Side): void {
  const { sim } = page.__raf!;
  const step = vi.spyOn(sim, 'step').mockImplementationOnce(() => {
    Object.assign(sim.state, { phase: 'over', winner });
    return [{ type: 'over', winner }];
  });
  step.mockReturnValue([]);
  frames(200);
}

/** From the title through both menus to the result of a match. */
function playOne(winner: Side = 'player'): Sim {
  click(inScreen('raf-primary'));
  card(VEHICLES.howitzer.nameEn);
  card(SHELLS.lance.nameEn);
  frames(2);
  const { sim } = page.__raf!;
  finish(winner);
  return sim;
}

const counts = () => JSON.parse(store.get('raf-awards') ?? '{}') as { counts: Record<string, number> };
const record = () => JSON.parse(store.get('raf-record')!) as { wins: number; losses: number };
const stored = () => [...store.entries()];

beforeEach(() => {
  now = 0;
  store = new Map();
  setLang('en-US');
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('the result screen against the computer', () => {
  it('offers the next battle first, then another vehicle, then the title', async () => {
    await load();
    playOne();
    expect(row().map((n) => [n.className, n.textContent])).toEqual([
      ['raf-btn raf-primary', t('result.next')],
      ['raf-btn raf-change', t('pvp.change')],
      ['raf-btn raf-leave', t('pvp.toTitle')],
    ]);
  });

  it('clears the messages of the match, which would cover its buttons', async () => {
    await load();
    click(inScreen('raf-primary'));
    card(VEHICLES.howitzer.nameEn);
    card(SHELLS.lance.nameEn);
    frames(2);
    expect(root.all('raf-toast').length).toBeGreaterThan(0); // the name of the map
    finish('player');
    expect(root.all('raf-toast')).toEqual([]);
  });

  it('starts the next battle with the same vehicle and the shell it began with, on a new draw', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1);
    await load();
    click(inScreen('raf-primary'));
    card(VEHICLES.howitzer.nameEn);
    card(SHELLS.lance.nameEn);
    const first = page.__raf!.sim;
    first.state.playerShell = 'beam'; // changed during the match
    finish('computer');

    const drawn = new Set<string>();
    let last = first;
    for (let seed = 2; seed < 14; seed++) {
      clock.mockReturnValue(seed * 7919);
      click(inScreen('raf-primary'));
      const { sim } = page.__raf!;
      expect(sim).not.toBe(last);
      expect([sim.state.player.id, sim.state.playerShell, sim.state.phase]).toEqual(['howitzer', 'lance', 'move']);
      expect(screen().hidden).toBe(true);
      expect(screens.at(-1)).toBe('match');
      drawn.add(`${sim.state.map} ${sim.state.computer.id}`);
      last = sim;
      frames(2);
      finish('computer');
    }
    expect(new Set([...drawn].map((d) => d.split(' ')[0])).size).toBeGreaterThan(1);
    expect(new Set([...drawn].map((d) => d.split(' ')[1])).size).toBeGreaterThan(1);
  });

  it('counts each continued match once, as one from the title', async () => {
    await load();
    playOne();
    const one = counts().counts;
    expect(record()).toEqual({ wins: 1, losses: 0 });
    click(inScreen('raf-primary'));
    frames(2);
    finish('player');
    expect(record()).toEqual({ wins: 2, losses: 0 });
    expect(counts().counts['matches.easy']).toBe(one['matches.easy'] + 1);
    expect(counts().counts['vehicle.howitzer']).toBe(one['vehicle.howitzer'] + 1);
  });

  it('starts with the new picks after a change of vehicle', async () => {
    await load();
    const first = playOne();
    click(inScreen('raf-change'));
    expect(screen().className).toBe('raf-screen raf-select');
    card(VEHICLES.mortar.nameEn);
    card(SHELLS.beam.nameEn);
    const { sim } = page.__raf!;
    expect(sim).not.toBe(first);
    expect([sim.state.player.id, sim.state.playerShell]).toEqual(['mortar', 'beam']);
    expect(screen().hidden).toBe(true);
    finish('computer');
    click(inScreen('raf-primary')); // the new picks are now the ones carried on
    expect([page.__raf!.sim.state.player.id, page.__raf!.sim.state.playerShell]).toEqual(['mortar', 'beam']);
  });

  it('comes back from the vehicle screen to the same result, counted only once', async () => {
    await load();
    const sim = playOne();
    const before = { text: screen().textContent, stored: stored() };
    expect(screen().all('raf-result-awards')).toHaveLength(1);
    for (let i = 0; i < 2; i++) {
      click(inScreen('raf-change'));
      card(VEHICLES.mortar.nameEn); // on to the shells, and all the way back
      click(inScreen('raf-back'));
      click(inScreen('raf-back'));
      expect(screen().className).toBe('raf-screen raf-result raf-won');
      expect(screen().textContent).toBe(before.text);
      frames(200);
    }
    expect(stored()).toEqual(before.stored);
    expect(record()).toEqual({ wins: 1, losses: 0 });
    expect(page.__raf!.sim).toBe(sim);
  });

  it('goes to the title from its last button', async () => {
    await load();
    playOne();
    click(inScreen('raf-leave'));
    expect(screen().className).toBe('raf-screen raf-title');
    expect(screens.at(-1)).toBe('title');
  });
});

describe('the result screen between two humans', () => {
  it('is reported as theirs, under which a new version does not come by itself', async () => {
    let stage!: Stage;
    const showResult = vi.fn();
    vi.doMock('../src/game/versus', () => ({
      runSession: () => {},
      runLoopback: (_ui: unknown, given: Stage) => {
        stage = given;
        return { recorded: false, begin() {}, frame() {}, away() {}, leave() {}, confirmed: () => true, ended: () => false, showResult };
      },
    }));
    await load('?pvp=loopback&q=low');
    const { createSim } = await import('../src/sim');
    const sim = createSim({ playerVehicle: 'howitzer', playerShell: 'shell', seed: 1 });
    sim.state.pvp = true;
    stage.play(sim as unknown as Lockstep);
    frames(2);
    finish('player');
    expect(showResult).toHaveBeenCalledTimes(1);
    expect([screens.at(-1), modes.at(-1)]).toEqual(['result', 'two']);
    vi.doUnmock('../src/game/versus');
  });
});
