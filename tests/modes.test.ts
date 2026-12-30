import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Side, Sim, UiHandlers } from '../src/contract';

/** The game with its own menus and HUD, on stand-ins for the GPU and the page. */
vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {} }),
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

/** Registered again for every page load, so that nothing of the last page stays in its modules. */
const overlay = async () => {
  const { createHud } = await import('../src/ui/hud');
  const { createMenus } = await import('../src/ui/menus');
  return {
    createUi: (root: HTMLElement, handlers: UiHandlers) => {
      const hud = createHud(root, handlers);
      const menus = createMenus(root, handlers.onStart as Parameters<typeof createMenus>[1], handlers.onRestart, { mode: () => 'none', install: () => {} } as never);
      const nothing = () => {};
      return {
        showTitle: menus.showTitle, showResult: (winner: Side) => menus.showResult(winner),
        showHud: hud.show, updateHud: hud.update, stick: hud.stick,
        toast: nothing, hitBanner: nothing, showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing, paused: () => false,
        askResume: (answer: (resume: boolean) => void) => answer(false),
      };
    },
  };
};

/** As much of an element as the HUD and the menus touch. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  scrollTop = 0;
  private text = '';
  hidden = false;
  disabled = false;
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
  attributes: Record<string, string> = {};
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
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
let page: EventTarget & { __raf?: { sim: Sim } };
let store: Map<string, string>;

function frames(n: number): void {
  for (let i = 0; i < n; i++) nextFrame((now += 1000 / 60));
}

const click = (node: Node) => void node.dispatchEvent(new Event('click'));
const buttons = () => root.all('raf-mode');
const chosen = () => root.all('raf-chosen').map((n) => n.textContent);
const records = () => root.all('raf-record')[0].children.map((n) => n.textContent);
const label = () => root.all('raf-mode-tag')[0];

/** A fresh page load. */
async function load(query = '') {
  vi.resetModules();
  vi.doMock('../src/ui', overlay);
  page = Object.assign(new EventTarget(), { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }), location: { search: `?${query}&map=battlefield&seed=1&q=low` } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', (page as unknown as Window).location);
  root = new Node();
  const { startGame } = await import('../src/game/game');
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, root as unknown as HTMLElement);
  frames(2);
}

/** From the title through both menus into a match. */
function play(): Sim {
  click(root.all('raf-primary')[0]);
  click(root.all('raf-card').at(-1)!); // the HUD's own cards come first
  click(root.all('raf-card').at(-1)!);
  frames(2);
  return page.__raf!.sim;
}

function finish(sim: Sim, winner: Side): void {
  Object.assign(sim.state, { phase: 'over', winner });
  frames(200);
}

beforeEach(() => {
  now = 0;
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  vi.stubGlobal('navigator', { language: 'en-US' });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, createElement: () => new Node() }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the mode', () => {
  it('is easy at first', async () => {
    await load();
    expect(buttons().map((n) => n.textContent)).toEqual(['Easy', 'Hard', 'Hell']);
    expect(chosen()).toEqual(['Easy']);
    const { state } = play();
    expect(state.difficulty).toBe('easy');
    expect(label().textContent).toBe('Easy');
    expect(store.has('raf-difficulty')).toBe(false);
  });

  it.each([['hard', 1, 'Hard'], ['hell', 2, 'Hell']] as const)('%s is picked on the title, played, shown and remembered', async (id, at, name) => {
    await load();
    click(buttons()[at]);
    expect(chosen()).toEqual([name]);
    expect(buttons().map((n) => n.attributes['aria-pressed'])).toEqual([0, 1, 2].map((i) => String(i === at)));
    expect(store.get('raf-difficulty')).toBe(id);
    expect(play().state.difficulty).toBe(id);
    expect([label().textContent, label().className]).toEqual([name, `raf-mode-tag raf-${id}`]);

    await load();
    expect(chosen()).toEqual([name]);
    expect(play().state.difficulty).toBe(id);
  });

  it('comes from the URL before the stored choice, which stays', async () => {
    store.set('raf-difficulty', 'hell');
    await load('difficulty=hard');
    expect(chosen()).toEqual(['Hard']);
    expect(play().state.difficulty).toBe('hard');
    expect(store.get('raf-difficulty')).toBe('hell');
    await load('difficulty=easy&vehicle=abrams');
    expect(page.__raf!.sim.state.difficulty).toBe('easy');
  });

  it('is easy or the stored one when the value is unknown', async () => {
    store.set('raf-difficulty', 'medium');
    await load('difficulty=toString');
    expect(chosen()).toEqual(['Easy']);
    store.set('raf-difficulty', 'hell');
    await load('difficulty=HARD');
    expect(chosen()).toEqual(['Hell']);
  });
});

describe('the record', () => {
  it('is kept for each mode and shown for the chosen one; the counts from before the modes are the easy ones', async () => {
    store.set('raf-record', JSON.stringify({ wins: 4, losses: 2 }));
    await load();
    const line = (mode: string, wins: number, losses: number) => `${mode}\u2003Wins ${wins}\u2003Losses ${losses}`;
    expect(records()).toEqual([line('Easy', 4, 2)]); // only the chosen mode is shown
    click(buttons()[1]);
    expect(records()).toEqual([line('Hard', 0, 0)]);

    click(buttons()[2]);
    finish(play(), 'computer');
    expect(root.all('raf-record')[0].textContent).toBe(line('Hell', 0, 1));
    click(root.all('raf-leave')[0]);
    click(buttons()[1]);
    finish(play(), 'player');
    click(root.all('raf-leave')[0]);
    click(buttons()[0]);
    finish(play(), 'player');
    click(root.all('raf-leave')[0]);
    expect(records()).toEqual([line('Easy', 5, 2)]);
    click(buttons()[1]);
    expect(records()).toEqual([line('Hard', 1, 0)]);
    click(buttons()[2]);
    expect(records()).toEqual([line('Hell', 0, 1)]);
  });
});
