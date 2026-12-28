// A turn that begins with the boat or the deck of a drawbridge on its way: nobody moves, aims or fires until the picture has
// them where the rules have them. The computer does not either.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, type MatchState, type Sim, type UiHandlers } from '../src/contract';
import { startGame } from '../src/game/game';
import { HOLD_LIMIT } from '../src/game/hold';
import { t } from '../src/i18n';
import type { Lockstep } from '../src/net/lockstep';
import type { SceneRenderer } from '../src/render';
import { RAISE_SECONDS, SAIL_SECONDS } from '../src/render/drawbridge';
import type { PickHandlers } from '../src/ui/menus';
import { drawbridge, RANGE, range } from './range';

const seen = vi.hoisted(() => ({
  scene: null as unknown, handlers: null as unknown, stick: { x: 0, y: 0 }, picks: null as unknown, switchSeat: () => {},
  toasts: [] as string[], waiting: undefined as boolean | undefined,
}));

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
    render(scene: unknown): void {
      seen.scene = scene;
    }
  },
}));
vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, handlers: unknown) => {
    seen.handlers = handlers;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, updateHud: (_view: unknown, waiting?: boolean) => void (seen.waiting = waiting), hitBanner: nothing, showResult: nothing, showError: nothing,
      setMuted: nothing, awardNotice: nothing, showMap: nothing, clearMessages: nothing, peerNotice: nothing,
      toast: (text: string) => void seen.toasts.push(text),
      stick: () => seen.stick, paused: () => false,
      offerSwitch: (run: (() => void) | null) => void (seen.switchSeat = run ?? nothing),
      versus: { showConnecting: nothing, showPicks: (on: unknown) => (seen.picks = on), showWait: nothing, setPeer: nothing, showVersusResult: nothing },
    };
  },
}));

const FRAME = 1000 / 60; // ms
const AWAY = Math.PI; // off the map, at nothing
const OPENS = 9; // see drawbridge.test.ts: a turn of the player, as is the one of the closing
const CLOSES = OPENS + 4;
let nextFrame: (time: number) => void;
let now = 0;
const frames = (n: number, ms = FRAME) => {
  for (let i = 0; i < n; i++) {
    nextFrame((now += ms));
    if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
  }
};

beforeEach(() => {
  now = 0;
  seen.stick = { x: 0, y: 0 };
  seen.toasts = [];
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Page = { __raf: { sim: Sim; renderer: SceneRenderer } };

function begin(query = 'vehicle=howitzer&enemy=howitzer&shell=shell', reduced = false) {
  range([], undefined, [], [], Block.Wood, drawbridge());
  const page = Object.assign(new EventTarget(), {
    location: { search: `?${query}&seed=1&map=${RANGE}&q=low` }, matchMedia: () => Object.assign(new EventTarget(), { matches: reduced }),
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  return page as unknown as Page;
}

/** Shoots at nothing for whom the turn is, on this device. */
function pass(sim: Sim): void {
  const { state } = sim;
  if (state.turn !== 'player' || state.phase !== 'move') return;
  sim.endMove();
  sim.setAim(AWAY, 0.3);
  sim.fire();
}

/** Plays on against the computer until this turn has begun. */
function until({ __raf: { sim } }: Page, turn: number): void {
  const { state } = sim;
  for (let n = 0; state.turnNumber < turn; n++) {
    if (n > 40_000) throw new Error('no such turn');
    state.player.hp = state.player.maxHp;
    state.computer.hp = state.computer.maxHp;
    pass(sim);
    frames(1);
  }
}

const boat = () => (seen.scene as THREE.Scene).getObjectByName('boat')!;
/** The middle of the boat that the rules have. */
function boatOf({ passage }: MatchState): { x: number; z: number } {
  const { cells } = passage!.boat!;
  const mean = (of: (cell: number) => number) => cells.reduce((sum, cell) => sum + of(cell) + 0.5, 0) / cells.length;
  return { x: mean((cell) => cell % MAP_W), z: mean((cell) => Math.floor(cell / MAP_W)) };
}
const isThere = (state: MatchState) => Math.hypot(boat().position.x - boatOf(state).x, boat().position.z - boatOf(state).z) < 1e-6;
const handlers = () => seen.handlers as UiHandlers;
function act(): void {
  handlers().onEndMove();
  handlers().onAimDelta(0.1, 0.1);
  handlers().onFire();
}

describe('a turn that begins with a drawbridge on its way', () => {
  it.each([['opens', OPENS, SAIL_SECONDS], ['closes', CLOSES, SAIL_SECONDS]])('as it %s: the player waits for it, and is free after that', (_name, turn, seconds) => {
    const page = begin();
    until(page, turn);
    const { sim, renderer } = page.__raf;
    const { state } = sim;
    const step = vi.spyOn(sim, 'step');
    const { x, z } = state.player;
    seen.stick = { x: 1, y: 0 };
    let n = 0;
    for (; renderer.moving(); n++) {
      expect(seen.waiting).toBe(true); // the buttons are off for as long as they do nothing
      act();
      frames(1);
      if (n > 1000) throw new Error('it never ends');
    }
    expect(n / 60).toBeGreaterThan(Math.max(RAISE_SECONDS, seconds) - 0.1);
    expect(n / 60).toBeLessThan(HOLD_LIMIT);
    expect([state.phase, state.player.x, state.player.z, step.mock.calls.length]).toEqual(['move', x, z, 0]);
    if (turn === OPENS) expect(isThere(state)).toBe(true);
    else expect(boat().visible).toBe(false);
    seen.stick = { x: 0, y: 0 };
    expect(seen.waiting).toBe(false);
    act();
    expect(state.phase).toBe('flight');
  });

  it('the computer waits for the boat too', () => {
    const page = begin();
    until(page, OPENS + 1);
    const { sim, renderer } = page.__raf;
    expect([sim.state.turn, renderer.moving(), isThere(sim.state)]).toEqual(['computer', true, false]);
    const step = vi.spyOn(sim, 'step');
    const before = JSON.stringify(sim.state.computer);
    frames(Math.floor((SAIL_SECONDS - 0.1) * 60));
    expect([step.mock.calls.length, JSON.stringify(sim.state.computer)]).toEqual([0, before]);
    frames(12);
    expect([step.mock.calls.length > 0, isThere(sim.state)]).toEqual([true, true]);
  });

  it('with motion reduced everything is there at once, and nobody waits', () => {
    const page = begin(undefined, true);
    for (const turn of [OPENS, OPENS + 1, OPENS + 2, CLOSES]) {
      until(page, turn);
      const { sim: { state }, renderer } = page.__raf;
      expect(renderer.moving(), `${turn}`).toBe(false);
      if (turn < CLOSES) expect(isThere(state), `${turn}`).toBe(true);
      else expect(boat().visible).toBe(false);
      if (state.turn !== 'player') continue;
      handlers().onEndMove();
      expect(state.phase).toBe('aim');
      handlers().onFire();
    }
  });

  it('on a very slow device it is put there at the limit of a scene', () => {
    const page = begin();
    until(page, OPENS);
    const { sim, renderer } = page.__raf;
    const step = vi.spyOn(sim, 'step');
    let waited = 0;
    for (; step.mock.calls.length === 0; waited += 0.2) frames(1, 200);
    expect(waited).toBeGreaterThan(HOLD_LIMIT - 0.3);
    expect(waited).toBeLessThan(HOLD_LIMIT + 0.5);
    expect([renderer.moving(), isThere(sim.state)]).toEqual([false, true]);
  });

  it('a boat that goes down is waited for in a turn, but not in the air', () => {
    const page = begin();
    until(page, OPENS);
    const { sim, renderer } = page.__raf;
    while (renderer.moving()) frames(1);
    const { state } = sim;
    const step = vi.spyOn(sim, 'step').mockReturnValue([]);
    renderer.handle([{ type: 'boatSunk', cells: [...state.passage!.boat!.cells], sunk: 1 }], state);
    state.phase = 'flight';
    frames(10);
    expect([renderer.moving(), step.mock.calls.length]).toEqual([true, 10]);
    state.phase = 'move';
    frames(10);
    act();
    expect([state.phase, step.mock.calls.length]).toEqual(['move', 10]);
    while (renderer.moving()) frames(1);
    expect(boat().visible).toBe(false);
    act();
    expect(state.phase).toBe('flight');
  });
});

describe('a repair while the boat is on its way', () => {
  it('leaves it where the rules have it, and nobody waits', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // the link's; the frames are the test's own
    const page = begin('pvp=loopback');
    vi.advanceTimersByTime(100);
    (seen.picks as PickHandlers).onPick('howitzer', 'shell');
    vi.advanceTimersByTime(100);
    const host = page.__raf.sim as Lockstep;
    seen.switchSeat();
    const guest = page.__raf.sim as Lockstep;
    expect([guest === host, guest.local]).toEqual([false, 'computer']);
    const { renderer } = page.__raf;
    for (let n = 0; guest.state.turnNumber < OPENS + 1; n++) {
      if (n > 40_000) throw new Error('no such turn');
      for (const sim of [host, guest]) pass(sim);
      frames(1);
    }
    frames(30);
    expect([guest.state.turn, renderer.moving(), isThere(guest.state)]).toEqual(['player', true, false]);
    handlers().onEndMove();
    frames(5);
    expect(guest.state.phase).toBe('move');
    // As if the two had been found to differ just now.
    for (const sim of [host, guest]) Object.assign(sim, { repairDue: true });
    for (let n = 0; guest.repairs === 0; n++) {
      if (n > 200) throw new Error('no repair');
      frames(1);
    }
    frames(1);
    expect(seen.toasts).toContain(t('pvp.repaired'));
    expect([renderer.moving(), isThere(guest.state), guest.state.passage!.boat]).toEqual([false, true, host.rules.state.passage!.boat]);
    handlers().onEndMove();
    frames(10);
    expect(guest.state.phase).toBe('aim');
  });
});
