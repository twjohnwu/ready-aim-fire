import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { levelOf, AWARDS } from '../src/awards/table';
import { createTally } from '../src/awards/tally';
import { setLang, t } from '../src/i18n';
import { CHOOSABLE, DAMAGING_SHELLS, drawPick } from '../src/net/draw';
import { BASE_DAMAGE } from '../src/sim/damage';
import { SHELLS, VEHICLES } from '../src/sim/data';
import { mulberry32 } from '../src/sim/rng';
import { createMenus, type Menus } from '../src/ui/menus';
import { install, type FakeElement } from './fakedom';

vi.mock('../src/ui/pairing', () => ({ createPairing: () => ({ render: () => {}, stop: () => {} }) }));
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

let page: ReturnType<typeof install>;
let root: FakeElement;
let menus: Menus;
let started: unknown[][];

beforeEach(() => {
  page = install();
  root = page.root;
  setLang('en-US');
  started = [];
  menus = createMenus(root as unknown as HTMLElement, (...args) => void started.push(args), () => {}, { mode: () => 'none', install: () => {} } as never);
});
afterEach(() => {
  setLang('zh-TW');
  page.reset();
  vi.unstubAllGlobals();
});

const screen = () => root.all('raf-screen')[0];
const cards = () => screen().all('raf-card');
const toVehicles = () => {
  menus.showTitle();
  page.press(root.all('raf-start')[0]);
};

describe('the random card and button', () => {
  it('puts a "?" card first in the vehicle row, with a question mark in the place of the model', () => {
    toVehicles();
    const [first] = cards();
    expect(first.classes()).toContain('raf-card-random');
    expect(first.all('raf-unknown')[0].textContent).toBe('?');
    expect(first.textContent).toContain('Random');
    expect(cards()).toHaveLength(CHOOSABLE.length + 1);
  });

  it('shows "random" in place of the shells for a random vehicle, and starts with both random', () => {
    toVehicles();
    page.press(cards()[0]);
    expect(cards()).toHaveLength(1);
    expect(cards()[0].textContent).toContain('Random');
    expect(screen().all('raf-shell-name')).toHaveLength(0);
    page.press(cards()[0]);
    expect(started).toEqual([['random', 'random']]);
  });

  it('has a random button among the shells of a chosen vehicle', () => {
    toVehicles();
    page.press(cards()[1]);
    const [random] = screen().all('raf-random');
    expect(random.textContent).toContain('Random');
    page.press(random);
    expect(started).toEqual([[CHOOSABLE[0], 'random']]);
  });

  it('draws again on "Next battle" for what was random', () => {
    menus.showResult('computer', [], { vehicle: 'random', shell: 'random' });
    page.press(screen().all('raf-primary')[0]);
    expect(started).toEqual([['random', 'random']]);
    expect(t('random.name')).toBe('Random');
  });
});

describe('the draw', () => {
  const random = { vehicle: 'random', shell: 'random' } as const;

  it('gives a vehicle that can be chosen, and others for other seeds', () => {
    expect(CHOOSABLE).toEqual(Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id));
    const seen = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      const { vehicle } = drawPick(random, mulberry32(seed));
      expect(CHOOSABLE).toContain(vehicle);
      seen.add(vehicle);
    }
    expect(seen.size).toBe(CHOOSABLE.length);
  });

  it.each(CHOOSABLE)('gives a %s a shell that deals damage, 1000 times', (vehicle) => {
    const rng = mulberry32(7);
    for (let i = 0; i < 1000; i++) {
      const pick = drawPick({ vehicle, shell: 'random' }, rng);
      expect(pick.vehicle).toBe(vehicle);
      expect(Object.keys(SHELLS)).toContain(pick.shell);
      expect(BASE_DAMAGE[pick.shell]).toBeGreaterThan(0);
    }
  });

  it('leaves out only the shells that do no damage, and keeps what was chosen', () => {
    expect(DAMAGING_SHELLS).toEqual(Object.keys(SHELLS).filter((id) => BASE_DAMAGE[id as keyof typeof SHELLS] > 0));
    expect(drawPick({ vehicle: 'tiger2', shell: 'beam' }, mulberry32(1))).toEqual({ vehicle: 'tiger2', shell: 'beam' });
  });
});

describe('the award "Luck of the draw"', () => {
  const award = (id: string) => AWARDS.find((a) => a.id === id)!;
  const count = (luck: boolean, winner: 'player' | 'computer', mode: 'easy' | 'pvp' = 'easy') => {
    const tally = createTally({ vehicle: 'howitzer', computerVehicle: 'mortar', mode, luck });
    return tally.count([{ type: 'over', winner }], { turnNumber: 3, hp: 1, maxHp: 1, harmed: 0 }).add.luck ?? 0;
  };

  it('has one level and the star, also for two players', () => {
    for (const id of ['effect.luck', 'pvp.effect.luck']) {
      expect([award(id).levels, award(id).icon]).toEqual([[1], 'star']);
    }
    expect(levelOf(award('effect.luck'), { luck: 1 })).toBe(1);
    expect(levelOf(award('pvp.effect.luck'), { luck: 1 })).toBe(0);
    expect(levelOf(award('pvp.effect.luck'), { 'pvp.luck': 1 })).toBe(1);
  });

  it('counts only a match won with everything random, once', () => {
    expect([count(true, 'player'), count(true, 'player', 'pvp')]).toEqual([1, 1]);
    expect([count(true, 'computer'), count(false, 'player'), count(false, 'player', 'pvp')]).toEqual([0, 0, 0]);
  });
});

describe('in the game', () => {
  const store = new Map<string, string>();
  async function load(search = '?q=low') {
    vi.resetModules();
    page = install({
      storage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) },
      search,
    });
    root = page.root;
    Object.assign(page.window, { location: { search, hash: '', pathname: '/', href: 'https://game.example/' }, history: {} });
    (await import('../src/i18n')).setLang('en-US');
    const { startGame } = await import('../src/game/game');
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, root as unknown as HTMLElement);
    page.frames(2);
  }
  beforeEach(() => store.clear());

  const raf = () => (page.window as unknown as { __raf: { sim: import('../src/contract').Sim } }).__raf;
  /** The match ends on the turn limit: the player fires away from the computer, which has next to nothing left. */
  function winNow(): void {
    const { sim } = raf();
    const { player, computer } = sim.state;
    computer.hp = 1;
    sim.state.quietTurns = 10_000;
    sim.endMove();
    sim.setAim(Math.atan2(player.x - computer.x, player.z - computer.z), 0.8);
    sim.fire();
    for (let i = 0; i < 3000 && (screen().hidden || !screen().classes().includes('raf-result')); i++) page.frames(1);
    expect([screen().hidden, screen().classes().includes('raf-won')]).toEqual([false, true]);
  }
  const counts = () => JSON.parse(store.get('raf-awards')!).counts as Record<string, number>;

  it('draws anew for the next battle, and counts the award for a match that was all random', async () => {
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 7919));
    await load();
    const seen = new Set<string>();
    toVehiclesInGame();
    page.press(cards().at(0)!);
    page.press(cards().at(0)!);
    for (let i = 0; i < 6; i++) {
      const { player, map } = raf().sim.state;
      expect(CHOOSABLE).toContain(player.id);
      seen.add(`${player.id} ${raf().sim.state.playerShell} ${map}`);
      winNow();
      expect(counts().luck).toBe(i + 1);
      page.press(screen().all('raf-primary')[0]);
      page.frames(2);
    }
    expect(seen.size).toBeGreaterThan(3);
    vi.restoreAllMocks();
  }, 60_000);

  it('does not count it with a chosen vehicle', async () => {
    await load();
    toVehiclesInGame();
    page.press(cards()[1]);
    page.press(screen().all('raf-random')[0]);
    winNow();
    expect(counts().luck).toBeUndefined();
  }, 60_000);

  it('does not count it when the URL gives the seed, by which all the draws are known', async () => {
    await load('?q=low&seed=5');
    toVehiclesInGame();
    page.press(cards()[0]);
    page.press(cards()[0]);
    winNow();
    expect([counts()['matches.easy'], counts().luck]).toEqual([1, undefined]);
  }, 60_000);

  it('shows the map that the URL names as chosen', async () => {
    await load('?q=low&map=london');
    toVehiclesInGame();
    const chosen = screen().all('raf-map').filter((n) => n.classes().includes('raf-chosen'));
    expect(chosen.map((n) => [n.textContent, n.disabled])).toEqual([[t('map.london.name'), true]]);
  });

  function toVehiclesInGame(): void {
    page.press(root.all('raf-start')[0]);
  }
});
