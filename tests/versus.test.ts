// @ts-expect-error: this project has no types for Node
import { setMaxListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_W, type Renderer, type Side, type Ui } from '../src/contract';
import { RELOAD_AFTER, type GamePage } from '../src/game/game';
import type { Link, Role } from '../src/net/link';
import { INPUT_DELAY, KEEP, Lockstep } from '../src/net/lockstep';
import { createLoopback, type Loopback, type LoopbackOptions } from '../src/net/loopback';
import { PROTOCOL, type MatchSetup } from '../src/net/protocol';
import {
  AWAY_LIMIT, EARLY_MAX, EARLY_SIZE, LOBBY_LIMIT, Session, STALL_LIMIT, START_LIMIT, WAIT_LIMIT, type SessionHooks,
} from '../src/net/session';
import { encodeSignal } from '../src/net/signal';
import { createUpdatePolicy, LEAVE_WAIT, RELOAD_WAIT } from '../src/pwa/update';
import type { Snapshot } from '../src/sim';
import type { Builder } from '../src/sim/maps/builder';
import { refreshVehicle } from '../src/sim/vehicle';
import type { SceneRenderer } from '../src/render';
import { Clock, createDuelist } from './duelists';
import { FakeNet } from './fakertc';
import { fakeWakeLock } from './fakewake';

/** Two whole games in one process, each with its own page, storage and modules, joined by the in-memory link. */
const outcomes = vi.hoisted(() => [] as string[]);
vi.mock('../src/game/sound', () => ({
  createSound: () => ({
    play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {}, volume: () => 100,
    outcome: (result: string) => void outcomes.push(result),
  }),
}));

const drawn = vi.hoisted(() => ({ camera: null as unknown }));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(_scene: unknown, camera: unknown): void {
      drawn.camera = camera;
    }
  },
}));

/** As much of an element as the overlay touches. */
class Node extends EventTarget {
  children: Node[] = [];
  private parent: Node | null = null;
  /** The panel of Settings gives the focus on; nothing here asks where it is. */
  focus(): void {}
  className = '';
  scrollTop = 0;
  private text = '';
  hidden = false;
  disabled = false;
  innerHTML = '';
  value = '';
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
    child.parent = this;
    this.children.push(child);
  }
  setAttribute(): void {}
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  }
  /** A class selector only, as the menus ask for their lists. */
  querySelector(selector: string): Node | null {
    return this.all(selector.slice(1))[0] ?? null;
  }
  querySelectorAll(selector: string): Node[] {
    return this.all(selector.slice(1));
  }
  all(name: string): Node[] {
    const own = this.className.split(' ').includes(name) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
}

type Page = EventTarget & { __raf?: { sim: Lockstep; renderer: SceneRenderer & Renderer; ui: Ui } };

/** One device: everything it does runs with its own globals in place. */
class Phone {
  readonly root = new Node();
  readonly store = new Map<string, string>();
  readonly wake = fakeWakeLock();
  readonly page: Page;
  readonly canvas = Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 400 });
  readonly reload = vi.fn();
  readonly document = Object.assign(new EventTarget(), {
    hidden: false, createElement: () => new Node(), documentElement: new Node(),
  });
  private nextFrame: (time: number) => void = () => {};
  next = 0;
  camera: unknown = null;
  onLink!: (link: Link) => void;
  script = createDuelist(1);
  /** Milliseconds between frames. */
  frame = () => 1000 / 60;

  /** What the page was told of its screens, and what it can show on the overlay. */
  readonly screens: string[] = [];
  overlay!: GamePage;
  /** An update policy that hears of the screens, once one is wired. */
  hear: (screen: 'title' | 'match' | 'result', players?: 'single' | 'two') => void = () => {};

  /** What the address bar was changed to. */
  address: string | null = null;

  constructor(query: string, hash = '') {
    const location = { search: `?q=low&map=battlefield${query}`, hash, pathname: '/raf/', href: 'https://game.example/raf/', reload: this.reload };
    const replaceState = (_state: unknown, _title: string, url: string) => {
      this.address = url;
      location.hash = '';
    };
    this.page = Object.assign(new EventTarget(), {
      setTimeout: () => 0, clearTimeout: () => {}, matchMedia: (query: string) => Object.assign(new EventTarget(), { matches: query.includes('reduced-motion') }),
      location, history: { state: null, replaceState },
    });
    setMaxListeners(20, this.page); // one overlay hears keys in more than the 10 places that Node warns at
  }

  on<T>(work: () => T): T {
    const values = {
      // The stand-in of this test, which some of them give a clipboard or a camera, with this device's own lock.
      navigator: Object.assign(navigator, { wakeLock: this.wake.api }),
      window: this.page, location: (this.page as unknown as Window).location, document: this.document,
      requestAnimationFrame: (run: (time: number) => void) => void (this.nextFrame = run),
      localStorage: {
        getItem: (key: string) => this.store.get(key) ?? null, setItem: (key: string, value: string) => void this.store.set(key, value),
      },
    };
    for (const [name, value] of Object.entries(values)) vi.stubGlobal(name, value);
    return work();
  }

  /** real: with the connection screens, not only the place where they hand over the link. */
  async load(real = false): Promise<void> {
    vi.resetModules();
    if (real) vi.doUnmock('../src/ui/pairing');
    else vi.doMock('../src/ui/pairing', () => ({
      createPairing: (_role: Role, onLink: (link: Link) => void) => {
        this.onLink = onLink;
        return { render: () => {}, stop: () => {} };
      },
    }));
    const { startGame } = await this.on(() => import('../src/game/game'));
    this.overlay = this.on(() => startGame(
      this.canvas as unknown as HTMLCanvasElement, this.root as unknown as HTMLElement,
      (screen, players) => {
        this.screens.push(players ? `${screen} ${players}` : screen);
        this.hear(screen, players);
      },
    ));
  }

  /** The update policy on this device's overlay, as main.ts wires them; returns it with its reload. */
  wireUpdates() {
    const reload = vi.fn();
    const updates = createUpdatePolicy({
      reload, notify: () => {},
      leave: () => this.overlay.leave(),
      lock: (on) => this.overlay.lock(on),
      busy: (on) => this.overlay.updating(on),
      offer: (offer) => this.overlay.offerUpdate(offer),
      stayed: () => {},
    });
    this.hear = updates.at;
    return { updates, reload };
  }

  /** What this device is told arrives with its own globals in place. */
  end(link: Link): Link {
    return {
      send: (m) => link.send(m), close: () => link.close(),
      onMessage: (listener) => link.onMessage((m) => this.on(() => listener(m))),
      onClose: (listener) => link.onClose(() => this.on(listener)),
    };
  }

  run(time: number): void {
    this.on(() => this.nextFrame(time));
    this.camera = drawn.camera;
  }

  play(dt: number): void {
    const raf = this.page.__raf;
    if (!raf || raf.sim.state.winner) return;
    const { x, z } = this.on(() => this.script(raf.sim, dt));
    raf.ui.stick = () => ({ x, y: z });
  }

  one = (name: string): Node | undefined => this.root.all(name)[0];

  click(name: string, at = 0): void {
    const node = this.root.all(name).at(at);
    if (!node) throw new Error(`no ${name} on: ${this.screen}`);
    this.on(() => node.dispatchEvent(new Event('click')));
  }

  /** Buttons over the match act on a finger, not on a click. */
  touch(node: Node): void {
    for (const type of ['pointerdown', 'pointerup']) {
      this.on(() => node.dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId: 1, clientX: 5, clientY: 5 })));
    }
  }

  /** The menu that is open, or '' during a match. */
  get screen(): string {
    const screen = this.one('raf-screen')!;
    return screen.hidden ? '' : screen.textContent;
  }

  get sim(): Lockstep {
    return this.page.__raf!.sim;
  }

  /** Vehicle and shell; the HUD's own cards come first. */
  pick(vehicle = 'Howitzer', shell = 'Shell'): void {
    for (const name of [vehicle, shell]) {
      const card = this.root.all('raf-card').filter((c) => c.textContent.startsWith(name)).at(-1)!;
      this.on(() => card.dispatchEvent(new Event('click')));
    }
  }

  hide(on: boolean): void {
    this.document.hidden = on;
    this.on(() => this.document.dispatchEvent(new Event('visibilitychange')));
  }

  /** As the overlay itself shows it when the phone is held upright: the game is paused. */
  turn(upright: boolean): void {
    this.one('raf-rotate')!.hidden = !upright;
  }

  /** The graphics context is lost, or comes back. */
  blind(on: boolean): void {
    this.on(() => this.canvas.dispatchEvent(new Event(on ? 'webglcontextlost' : 'webglcontextrestored')));
  }

  /** What is said about the other device over the match. */
  get peer(): string {
    const line = this.one('raf-peer')!;
    return line.hidden ? '' : line.textContent;
  }

  get quit(): Node {
    return this.root.all('raf-settings-quit').find((n) => n.textContent === 'Disconnect')!;
  }

  /** Presses New match, or Disconnect, in the panel of Settings. */
  pressQuit(): void {
    this.touch(this.one('raf-settings')!);
    this.touch(this.one('raf-settings-quit')!);
  }

  /** Answers the open dialog. */
  answer(name: 'raf-yes' | 'raf-no'): void {
    this.touch(this.root.all('raf-confirm').find((n) => !n.hidden)!.all(name)[0]);
  }

  /** Stores these counters, of now: nothing had been earned before the levels were raised. */
  count(counts: Record<string, number>): void {
    this.store.set('raf-awards', JSON.stringify({ v: 1, counts }));
    this.store.set('raf-award-floors', JSON.stringify({ v: 1, floors: {} }));
  }

  /** The stored counters of the awards, those of two players or all others. */
  counts(pvp: boolean): Record<string, number> {
    const { counts } = JSON.parse(this.store.get('raf-awards') ?? '{"counts":{}}') as { counts: Record<string, number> };
    return Object.fromEntries(Object.entries(counts).filter(([key]) => key.startsWith('pvp.') === pvp));
  }
}

let clock: Clock;
let phones: [Phone, Phone];
let link: Loopback;

/** Both devices with an open link, on the vehicle screen. */
async function connect(options: LoopbackOptions = {}, query: string | [host: string, guest: string] = '&seed=5'): Promise<void> {
  clock = new Clock();
  link = createLoopback({ ...options, schedule: clock.after });
  const [first, second] = typeof query === 'string' ? [query, query] : query;
  phones = [new Phone(first), new Phone(second)];
  for (const [i, phone] of phones.entries()) {
    await phone.load();
    phone.click('raf-to-versus');
    phone.click('raf-primary', i); // host, join
    const { host, guest } = link;
    phone.on(() => phone.onLink(phone.end(i === 0 ? host : guest)));
  }
  run(() => phones.every((p) => p.screen.includes('Choose a vehicle')));
}

/** Runs both devices, each with its own frames, until `done`. */
function run(done: () => boolean, seconds = 900): void {
  const until = clock.now + seconds * 1000;
  while (!done()) {
    if (clock.now > until) throw new Error(`not reached; screens: ${phones.map((p) => p.screen || 'match').join(' | ')}`);
    const phone = phones[0].next <= phones[1].next ? phones[0] : phones[1];
    clock.to(Math.max(clock.now, phone.next));
    const ms = phone.frame();
    if (!phone.document.hidden) {
      phone.play(ms / 1000);
      phone.run(clock.now);
    }
    phone.next = clock.now + ms;
  }
}

const wait = (seconds: number) => {
  const until = clock.now + seconds * 1000;
  run(() => clock.now >= until, seconds + 1);
};

/** Both start a match; with `hp` it is a short one. */
function start(hp?: number, picks: [string, string][] = [['Howitzer', 'Shell'], ['Tiger', 'Lance']]): Lockstep[] {
  const before = phones.map((p) => p.page.__raf?.sim);
  phones.forEach((p, i) => {
    p.script = createDuelist(31 + i, 0.01);
    if (p.screen.includes('Rematch')) p.click('raf-primary', -1);
    else p.pick(...picks[i]);
  });
  run(() => phones.every((p, i) => p.page.__raf && p.sim !== before[i]));
  const sims = phones.map((p) => p.sim);
  // The same change on both sides, before the first tick with it is compared.
  if (hp) for (const { rules } of sims) rules.state.player.hp = rules.state.computer.hp = hp;
  agreeOn(sims[1]);
  return sims;
}

/** The guest takes the match as it is now, with what the test has changed on both devices, for what both have alike. */
function agreeOn(guest: Lockstep): void {
  Object.assign(guest, { agreed: { tick: guest.ticks, match: structuredClone(guest.rules.save()) } });
}

const finished = () => phones.every((p) => /Victory|Defeat/.test(p.screen));

/** One won and one lost, with the same match to the last digit. */
function expectOneEnd(sims: Lockstep[]): void {
  const [a, b] = sims;
  expect(a.rules.hash()).toBe(b.rules.hash());
  expect(a.rules.state.winner).toBe(b.rules.state.winner);
  sims.forEach((sim, i) => {
    expect(sim.state.winner).toBe(sim.rules.state.winner === sim.local ? 'player' : 'computer');
    expect(phones[i].screen).toContain(sim.state.winner === 'player' ? 'Victory' : 'Defeat');
  });
  expect(new Set(sims.map((s) => s.state.winner))).toEqual(new Set(['player', 'computer']));
}

beforeEach(() => {
  vi.stubGlobal('navigator', { language: 'en-US', userAgent: 'test', maxTouchPoints: 0 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock('../src/ui/pairing');
  vi.resetModules();
});

describe('a session of two games', () => {
  it('goes from the title over the lobby to one result, seen from both sides', async () => {
    await connect();
    const [host, guest] = phones;
    host.pick();
    run(() => guest.one('raf-notice') !== undefined || clock.now > 5000);
    expect(host.screen).toContain('Waiting for your opponent to get ready');
    expect(guest.screen).toContain('Choose a vehicle');
    guest.pick('Tiger', 'Lance');
    run(() => phones.every((p) => p.page.__raf));
    const sims = phones.map((p) => p.sim);
    expect(sims.map((s) => [s.local, s.state.player.id, s.state.computer.id])).toEqual([
      ['player', 'howitzer', 'tiger2'], ['computer', 'tiger2', 'howitzer'],
    ]);
    phones.forEach((p, i) => (p.script = createDuelist(41 + i)));
    run(finished);
    expectOneEnd(sims);
    expect(sims.map((s) => s.mismatches + s.repairs)).toEqual([0, 0]);
  }, 60_000);

  it('ends alike with other frame rates, 300 ms of delay and jitter', async () => {
    let n = 0;
    await connect({ delay: () => 150 + ((n++ * 7919) % 150) });
    phones[0].frame = () => 1000 / 24;
    phones[1].frame = () => 6 + ((n++ * 31) % 20);
    const sims = start(2500);
    run(finished);
    expectOneEnd(sims);
    expect(sims.map((s) => s.mismatches)).toEqual([0, 0]);
  }, 60_000);

  it('goes on when the two stand still for their scenes for other lengths of time', async () => {
    await connect();
    const sims = start(3000);
    phones.forEach((p, i) => {
      // A scene after every shot: 0.3 s here, 3.5 s there.
      const { renderer } = p.page.__raf!;
      const seconds = i === 0 ? 0.3 : 3.5;
      let shots = -1;
      let from = 0;
      renderer.inScene = () => {
        const { turnNumber, phase } = p.sim.state;
        if (phase === 'flight' && shots !== turnNumber) {
          shots = turnNumber;
          from = clock.now;
        }
        return shots >= 0 && clock.now - from < seconds * 1000;
      };
    });
    run(finished);
    expectOneEnd(sims);
    expect(sims.map((s) => s.mismatches)).toEqual([0, 0]);
  }, 60_000);

  it('repairs a match that has come to differ, and says so', async () => {
    await connect({ delay: () => 40 });
    const sims = start(4000);
    run(() => sims[1].rules.state.turnNumber === 2);
    sims[1].rules.state.player.x += 0.5;
    run(() => sims[1].repairs === 1, 5);
    expect(phones[1].root.textContent).toContain('Match resynchronised');
    expect(sims[0].mismatches).toBe(1);
    run(finished);
    expectOneEnd(sims);
    expect(sims[1].repairs).toBe(1);
  }, 60_000);

  it('plays rematch after rematch, and the first move changes hands', async () => {
    await connect();
    const first: Side[] = [];
    for (let i = 0; i < 4; i++) {
      const sims = start(1000);
      first.push(sims[0].state.turn);
      expect(sims.map((s) => s.state.turn)).toEqual(i % 2 ? ['computer', 'player'] : ['player', 'computer']);
      expect(sims.map((s) => s.state.player.id)).toEqual(['howitzer', 'tiger2']);
      run(finished);
      expectOneEnd(sims);
    }
    expect(first).toEqual(['player', 'computer', 'player', 'computer']);
    // One asks, the other one is told; then it picks something else.
    phones[0].click('raf-primary', -1);
    run(() => phones[1].screen.includes('Your opponent is ready'), 5);
    phones[1].click('raf-change');
    phones[1].pick('Stokes', 'Molotov');
    run(() => phones.every((p) => p.screen === ''), 5);
    expect(phones[0].sim.state.computer.id).toBe('mortar');
  }, 90_000);

  it('tells a host whose "All random" the other one declines, then begins an ordinary match and plays it to one end', async () => {
    await connect();
    const [before] = start(1000);
    run(finished);
    const [host, guest] = phones;
    host.click('raf-change');
    host.click('raf-all-random');
    run(() => guest.screen.includes('Opponent proposes: All random'), 5);
    guest.click('raf-change');
    guest.pick('Stokes', 'Molotov');
    run(() => host.screen.includes('Opponent chose their own: ordinary match'), 5);
    expect(host.sim).toBe(before);
    run(() => phones.every((p) => p.screen === ''), 5);
    const sims = phones.map((p) => p.sim);
    expect([sims[0].state.computer.id, sims[1].state.player.id]).toEqual(['mortar', 'mortar']);
    for (const { rules } of sims) rules.state.player.hp = rules.state.computer.hp = 1000;
    run(finished);
    expectOneEnd(sims);
    expect(phones.map((p) => p.counts(true)['pvp.luck'])).toEqual([undefined, undefined]);
  }, 90_000);
});

describe('the end of a session', () => {
  it('by choice in the middle of a match: no result, and the other one is told', async () => {
    await connect();
    start();
    wait(3);
    const [host, guest] = phones;
    expect(host.quit.hidden).toBe(false);
    host.pressQuit();
    const dialog = host.root.all('raf-confirm').find((n) => !n.hidden)!;
    expect(dialog.textContent).toContain('This match will have no result');
    host.touch(dialog.all('raf-yes')[0]);
    wait(1);
    expect(host.screen).toContain('Start game');
    expect(host.one('raf-notice')).toBeUndefined();
    expect(guest.screen).toContain('Start game');
    expect(guest.one('raf-notice')!.textContent).toBe('Your opponent has disconnected. The match ended without a result.');
    for (const p of phones) {
      expect(p.counts(true)).toEqual({ 'pvp.started': 1 });
      expect(p.store.has('raf-record-pvp')).toBe(false);
    }
  });

  it('by an update on the result screen: the other one is told of a leaving', async () => {
    await connect({ delay: () => 40 });
    start(1000);
    const [host, guest] = phones;
    expect(host.screens.at(-1)).toBe('match two');
    run(finished);
    let told: Promise<unknown> | null = null;
    host.on(() => (told = host.overlay.leave()));
    expect(told).toBeInstanceOf(Promise);
    expect(host.screen).toContain('Start game');
    wait(0.5);
    expect(guest.screen).toContain('Your opponent has disconnected.');
    expect(host.overlay.leave()).toBeNull(); // nobody to tell any more
    expect(guest.overlay.leave()).toBeNull();
  }, 30_000);

  it('by an update: nothing starts or joins a match before the reload', async () => {
    await connect({ delay: () => 40 });
    start(1000);
    const [host] = phones;
    run(finished);
    const { updates, reload } = host.wireUpdates();
    host.on(() => {
      updates.at('match', 'two');
      updates.ready();
      updates.at('result', 'two');
    });
    vi.useFakeTimers();
    try {
      host.click('raf-update-now');
      expect(host.screen).toContain('Start game');
      host.click('raf-start');
      host.click('raf-to-versus');
      expect(host.screen).toContain('Start game');
      const location = (host.page as unknown as Window).location;
      location.hash = '#join=nonsense';
      host.on(() => host.page.dispatchEvent(new Event('hashchange')));
      expect(host.screen).toContain('Start game');
      expect(location.hash).toBe('#join=nonsense'); // for the page that is loaded next
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(LEAVE_WAIT);
      expect(reload).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000); // still here: still nothing, until asked to try again
      host.click('raf-start');
      host.click('raf-to-versus');
      expect(host.screen).toContain('Start game');
      host.click('raf-update-retry');
      expect(reload).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('by an update on the title: an invitation waits for the next load, also on a page that stays', async () => {
    const phone = new Phone('&seed=5');
    await phone.load();
    const { updates, reload } = phone.wireUpdates();
    vi.useFakeTimers();
    try {
      phone.on(() => updates.ready());
      expect(reload).toHaveBeenCalledTimes(1);
      const location = (phone.page as unknown as Window).location;
      location.hash = '#join=nonsense';
      phone.on(() => phone.page.dispatchEvent(new Event('hashchange')));
      expect(phone.screen).toContain('Start game');
      expect(location.hash).toBe('#join=nonsense');
      for (const ms of [RELOAD_WAIT, 60_000]) {
        phone.on(() => vi.advanceTimersByTime(ms));
        expect(location.hash).toBe('#join=nonsense');
        expect(phone.one('raf-pairing')).toBeUndefined();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('by an update: both sides in one page pick nothing before the reload', async () => {
    const phone = new Phone('&seed=5&pvp=loopback');
    await phone.load();
    await vi.waitFor(() => expect(phone.screen).toContain('Choose a vehicle'));
    const card = (name: string) => phone.root.all('raf-card').filter((c) => c.textContent.startsWith(name)).at(-1)!;
    const press = (name: string) => phone.on(() => card(name).dispatchEvent(new Event('click')));
    press('Howitzer');
    phone.on(() => phone.overlay.lock(true));
    press('Shell');
    expect(phone.screen).not.toBe('');
    expect(phone.page.__raf).toBeUndefined();
    phone.on(() => phone.overlay.lock(false));
    press('Shell');
    await vi.waitFor(() => expect(phone.page.__raf).toBeDefined());
    expect(phone.screen).toBe('');
  });

  it('by a cut link with a new version waiting: it comes on the two-player screen', async () => {
    await connect();
    start();
    wait(2);
    const [host] = phones;
    const { updates, reload } = host.wireUpdates();
    host.on(() => {
      updates.at('match', 'two');
      updates.ready();
    });
    expect(reload).not.toHaveBeenCalled();
    link.cut();
    wait(0.1);
    expect(host.screen).toContain('Host a match');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('by a cut link', async () => {
    await connect();
    start();
    wait(2);
    link.cut();
    wait(0.1);
    for (const p of phones) {
      expect(p.screen).toContain('Host a match'); // where the two can connect again
      expect(p.one('raf-notice')!.textContent).toContain('The connection to your opponent was lost.');
      p.click('raf-back', -1);
      expect(p.screen).toContain('Start game');
    }
  });

  it('after 20 s without a word, of which the player hears after 2', async () => {
    await connect();
    start();
    wait(2);
    const peer = (p: Phone) => (p.one('raf-peer')!.hidden ? '' : p.one('raf-peer')!.textContent);
    link.pause(true);
    wait(1.5);
    expect(phones.map(peer)).toEqual(['', '']);
    wait(1.5);
    expect(phones.map(peer)).toEqual(['Waiting for opponent', 'Waiting for opponent']);
    wait(WAIT_LIMIT - 4);
    expect(phones.map((p) => p.screen)).toEqual(['', '']);
    wait(2);
    for (const p of phones) {
      expect(p.one('raf-notice')!.textContent).toContain('was lost. The match ended without a result.');
      expect(peer(p)).toBe('');
      expect(p.counts(true)).toEqual({ 'pvp.started': 1 });
    }
  });

  it('leaves the result on the screen, without the way to a rematch', async () => {
    await connect();
    start(1000);
    run(finished);
    phones[0].click('raf-leave');
    wait(0.5);
    const [host, guest] = phones;
    expect(host.screen).toContain('Start game');
    expect(guest.screen).toMatch(/Victory|Defeat/);
    expect(guest.screen).toContain('Your opponent has disconnected.');
    expect(guest.screen).not.toContain('Rematch');
    guest.click('raf-leave');
    expect(guest.screen).toContain('Start game');
  }, 30_000);

  it('leaves no result on either device when the link breaks before both have confirmed the end', async () => {
    await connect({ delay: () => 100 });
    const sims = start(1000);
    run(() => sims.some((s) => s.state.winner !== null));
    expect(sims.map((s) => s.settled)).toEqual([false, false]);
    link.cut();
    wait(10);
    for (const p of phones) {
      expect(p.one('raf-notice')!.textContent).toContain('was lost. The match ended without a result.');
      expect(p.counts(true)).toEqual({ 'pvp.started': 1 });
      expect(p.store.has('raf-record-pvp')).toBe(false);
    }
  }, 30_000);

  it('leaves the same result on both when it breaks after that, during the last explosion', async () => {
    await connect({ delay: () => 100 });
    const sims = start(1000);
    run(() => sims.every((s) => s.settled));
    expect(finished()).toBe(false);
    link.cut();
    run(finished, 60);
    expectOneEnd(sims);
    const records = phones.map((p) => JSON.parse(p.store.get('raf-record-pvp')!) as { wins: number; losses: number });
    expect(records.map((r) => [r.wins, r.losses]).sort()).toEqual([[0, 1], [1, 0]]);
  }, 30_000);

  it('leaves the way out to a guest whose end of the match is not confirmed, but taken back', async () => {
    await connect({ delay: () => 40 });
    const sims = start();
    for (const p of phones) p.script = () => ({ x: 0, z: 0 });
    wait(1);
    const { quit } = phones[1];
    expect(quit.hidden).toBe(false);
    Object.assign(sims[1].rules.state, { phase: 'over', winner: 'player' });
    run(() => {
      expect(quit.hidden).toBe(false);
      return sims[1].repairs === 1;
    }, 5);
    wait(0.1);
    expect(sims[1].state.phase).toBe('move');
    expect(quit.hidden).toBe(false);
  });

  it('by choice at an end that the other one has yet to confirm: no result', async () => {
    await connect({ delay: () => 100 });
    const sims = start(1000);
    run(() => sims.some((s) => s.state.winner !== null));
    link.pause(true);
    const at = sims.findIndex((s) => s.state.winner !== null);
    const phone = phones[at];
    wait(5);
    expect([sims[at].settled, phone.screen, phone.quit.hidden]).toEqual([false, '', false]);
    phone.pressQuit();
    phone.answer('raf-yes');
    expect(phone.screen).toContain('Start game');
    wait(5);
    expect(phone.counts(true)).toEqual({ 'pvp.started': 1 });
    expect(phone.store.has('raf-record-pvp')).toBe(false);
  }, 30_000);

  it('no longer by choice once both have confirmed it, not even from a dialog that was open', async () => {
    await connect({ delay: () => 100 });
    const sims = start(1000);
    run(() => sims.some((s) => s.state.winner !== null));
    const at = sims.findIndex((s) => s.state.winner !== null);
    const phone = phones[at];
    phone.pressQuit();
    run(() => sims.every((s) => s.settled), 5);
    phone.answer('raf-yes');
    wait(0.1);
    expect(phone.quit.hidden).toBe(true);
    run(finished, 60);
    expectOneEnd(sims);
    expect(phone.store.has('raf-record-pvp')).toBe(true);
  }, 30_000);

  it('in the lobby: both are back at the title', async () => {
    await connect();
    phones[0].click('raf-back', -1);
    wait(0.1);
    expect(phones[0].screen).toContain('Start game');
    expect(phones[1].one('raf-notice')!.textContent).toBe('Your opponent has disconnected.');
  });
});

describe('what is heard of the end', () => {
  beforeEach(() => void (outcomes.length = 0));

  it('the result, won on one device and lost on the other, once each', async () => {
    await connect();
    start(1000);
    run(finished);
    wait(1);
    expect([...outcomes].sort()).toEqual(['lost', 'won']);
  }, 30_000);

  it('no result, on the device that is told of one', async () => {
    await connect();
    start();
    wait(2);
    link.cut();
    wait(0.1);
    expect(outcomes).toEqual(['none', 'none']);
    await connect();
    outcomes.length = 0;
    phones[0].click('raf-back', -1); // in the lobby there was no match to lose
    wait(0.1);
    expect(outcomes).toEqual([]);
  });
});

describe('a hidden page', () => {
  it('makes the other one wait, and the match goes on when it is back', async () => {
    await connect();
    const sims = start(2500);
    wait(2);
    phones[1].hide(true);
    wait(5);
    const [host] = phones;
    expect(host.one('raf-peer')!.textContent).toBe('Opponent away');
    expect(host.one('raf-peer')!.hidden).toBe(false);
    const { turnNumber } = sims[0].state;
    wait(5);
    expect(sims[0].state.turnNumber).toBe(turnNumber);
    phones[1].hide(false);
    wait(1);
    expect(host.one('raf-peer')!.hidden).toBe(true);
    run(finished);
    expectOneEnd(sims);
  }, 30_000);
});

describe('a pause of a page that is shown', () => {
  it('makes the other one wait, and the match goes on after it', async () => {
    await connect();
    const sims = start(2500);
    wait(2);
    const [host, guest] = phones;
    guest.pressQuit(); // the question whether to disconnect pauses its device
    wait(5);
    expect(host.peer).toBe('Opponent away');
    wait(25);
    expect(phones.map((p) => p.screen)).toEqual(['', '']);
    expect(host.peer).toBe('Opponent away');
    guest.answer('raf-no');
    wait(1);
    expect(host.peer).toBe('');
    run(finished);
    expectOneEnd(sims);
    expect(sims.map((s) => s.mismatches)).toEqual([0, 0]);
  }, 30_000);

  /** What happens to the guest after so many seconds, both reasons to be away among it. */
  it.each<[string, [number, (guest: Phone) => void][]]>([
    ['a pause alone', [[0, (p) => p.turn(true)]]],
    ['a page hidden during the pause', [[0, (p) => p.turn(true)], [50, (p) => p.hide(true)], [80, (p) => p.hide(false)]]],
    ['a pause begun behind a hidden page', [[0, (p) => p.hide(true)], [50, (p) => p.turn(true)], [80, (p) => p.hide(false)]]],
    ['a pause ended behind a hidden page', [[0, (p) => p.turn(true)], [50, (p) => p.hide(true)], [80, (p) => p.turn(false)]]],
  ])('ends the match after 120 s: %s', async (_name, steps) => {
    await connect();
    start();
    wait(2);
    const [host, guest] = phones;
    let passed = 0;
    for (const [at, step] of steps) {
      wait(at - passed);
      passed = at;
      step(guest);
    }
    wait(AWAY_LIMIT - 3 - passed);
    expect([host.screen, host.peer]).toEqual(['', 'Opponent away']);
    wait(5);
    expect(host.one('raf-notice')!.textContent).toContain('was lost. The match ended without a result.');
    expect(host.counts(true)).toEqual({ 'pvp.started': 1 });
  }, 30_000);

  it('is known to the other one when the match begins during it', async () => {
    await connect();
    const [host, guest] = phones;
    guest.pick('Tiger', 'Lance');
    guest.turn(true);
    wait(1);
    host.pick();
    wait(WAIT_LIMIT + 5);
    expect([host.screen, host.peer]).toEqual(['', 'Opponent away']);
    guest.turn(false);
    wait(1);
    expect(host.peer).toBe('');
  }, 30_000);

  it('is not limited in the lobby, and a match can start after it', async () => {
    await connect();
    const [host, guest] = phones;
    host.pick();
    guest.turn(true);
    wait(150);
    expect(host.screen).toContain('Waiting for your opponent to get ready');
    expect(host.screen).not.toContain('Opponent away');
    guest.turn(false);
    guest.pick('Tiger', 'Lance');
    run(() => phones.every((p) => p.page.__raf), 5);
    expect(phones.map((p) => p.screen)).toEqual(['', '']);
  }, 30_000);

  it('is not limited on the result screen, and a rematch can start after it', async () => {
    await connect();
    start(1000);
    run(finished);
    const [host, guest] = phones;
    guest.turn(true);
    wait(150);
    expect(finished()).toBe(true);
    for (const p of phones) expect(p.screen).toContain('Rematch');
    expect(host.screen).not.toContain('Opponent away');
    guest.turn(false);
    start();
    expect(phones.map((p) => p.screen)).toEqual(['', '']);
  }, 30_000);

  it('is no reason to be away when the link opens, but a lost picture is', async () => {
    clock = new Clock();
    link = createLoopback({ schedule: clock.after });
    phones = [new Phone(''), new Phone('')];
    for (const [i, phone] of phones.entries()) {
      await phone.load();
      phone.click('raf-to-versus');
      phone.click('raf-primary', i);
      if (i === 1) {
        phone.turn(true);
        phone.blind(true);
        phone.run(0);
      }
      phone.on(() => phone.onLink(phone.end(i === 0 ? link.host : link.guest)));
    }
    wait(0.5);
    phones[0].pick(); // the screens of the vehicles say nothing about the other one
    wait(1);
    expect(phones[0].one('raf-notice')!.textContent).toBe('Opponent away');
    phones[1].blind(false);
    wait(1);
    expect(phones[0].screen).not.toContain('Opponent away');
  });
});

describe('a lost picture', () => {
  it('leaves the match going on, and offers to load the page again until it is back', async () => {
    await connect();
    const sims = start(2500);
    wait(2);
    const [host, guest] = phones;
    const reload = guest.one('raf-reload')!;
    guest.blind(true);
    wait(RELOAD_AFTER - 0.5);
    expect([guest.peer, reload.hidden]).toEqual(['Graphics paused. Restoring…', true]);
    wait(1);
    expect([guest.peer, reload.hidden]).toEqual(['Graphics paused. Restoring…Reload', false]);
    guest.touch(reload);
    expect(guest.reload).toHaveBeenCalledOnce();
    const { turnNumber } = sims[0].state;
    run(() => sims[0].state.turnNumber > turnNumber + 1, 60); // shots are fired and fly meanwhile
    expect(host.screen).toBe('');
    guest.blind(false);
    wait(0.1);
    expect(reload.hidden).toBe(true);
    expect(guest.peer).not.toContain('Graphics');
    run(finished);
    expectOneEnd(sims);
    expect(sims.map((s) => s.mismatches)).toEqual([0, 0]);
  }, 30_000);
});

describe('how long the other one waits', () => {
  it('120 s for a page that said it is hidden, and 20 s again once it is back but silent', async () => {
    await connect();
    start();
    wait(2);
    const [host, guest] = phones;
    guest.hide(true);
    wait(AWAY_LIMIT - 5);
    expect(host.screen).toBe('');
    // It says that it is back, but nothing follows.
    guest.hide(false);
    guest.document.hidden = true;
    wait(WAIT_LIMIT - 2);
    expect(host.screen).toBe('');
    wait(4);
    expect(host.one('raf-notice')!.textContent).toContain('was lost. The match ended without a result.');
  }, 30_000);

  it('and no longer than 120 s', async () => {
    await connect();
    start();
    wait(2);
    phones[1].hide(true);
    wait(AWAY_LIMIT + 2);
    expect(phones[0].screen).toContain('Host a match');
    phones[1].hide(false);
    wait(0.5);
    expect(phones[1].one('raf-notice')!.textContent).toContain('without a result');
  }, 30_000);
});

describe('the lobby', () => {
  it('waits for a player who takes long to pick, and for one who holds the phone upright', async () => {
    await connect();
    phones[0].pick();
    wait(3 * LOBBY_LIMIT);
    expect(phones[1].screen).toContain('Choose a vehicle');
    const upright = phones[1].root.all('raf-rotate')[0];
    upright.hidden = false; // as the overlay itself shows it: the game is paused
    wait(2 * LOBBY_LIMIT);
    upright.hidden = true;
    phones[1].pick();
    run(() => phones.every((p) => p.page.__raf), 5);
  }, 30_000);

  it('does not wait for a device that has gone silent, neither before a match nor after one', async () => {
    await connect();
    phones[0].pick();
    link.pause(true);
    wait(LOBBY_LIMIT - 6);
    expect(phones[0].screen).toContain('Waiting for your opponent');
    wait(8);
    for (const p of phones) expect(p.one('raf-notice')!.textContent).toBe('The connection to your opponent was lost.');

    await connect();
    start(1000);
    run(finished);
    link.pause(true);
    wait(LOBBY_LIMIT + 2);
    for (const p of phones) {
      expect(p.screen).toMatch(/Victory|Defeat/);
      expect(p.screen).toContain('The connection to your opponent was lost.');
    }
  }, 30_000);

  it('waits longer for a page that is hidden, also when the link opened behind it', async () => {
    clock = new Clock();
    link = createLoopback({ schedule: clock.after });
    phones = [new Phone(''), new Phone('')];
    for (const [i, phone] of phones.entries()) {
      await phone.load();
      phone.click('raf-to-versus');
      phone.click('raf-primary', i);
      phone.document.hidden = i === 1;
      phone.on(() => phone.onLink(phone.end(i === 0 ? link.host : link.guest)));
    }
    wait(AWAY_LIMIT - 5);
    expect(phones[0].screen).toContain('Choose a vehicle');
    wait(10);
    expect(phones[0].one('raf-notice')!.textContent).toBe('The connection to your opponent was lost.');
  }, 30_000);
});

describe('from the connection screens', () => {
  let net: FakeNet;
  let copied: string;

  beforeEach(() => {
    clock = new Clock();
    net = new FakeNet(clock.after);
    copied = '';
    vi.stubGlobal('RTCPeerConnection', net.Peer);
    vi.stubGlobal('navigator', {
      language: 'en-US', userAgent: 'test', maxTouchPoints: 0, clipboard: { writeText: async (text: string) => void (copied = text) },
    });
  });

  /** Lets the messages under way arrive, and what waits for them go on. */
  async function settle(done: () => boolean): Promise<void> {
    for (let i = 0; i < 200; i++) {
      if (done()) return;
      clock.to(clock.now + 5);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error(`not reached; screens: ${phones.map((p) => p.screen).join(' | ')}`);
  }

  /** What this phone's connection reports arrives with its own globals in place. */
  const as = (phone: Phone) => (net.owner = (work) => phone.on(work));

  async function copy(phone: Phone): Promise<string> {
    copied = '';
    phone.click('raf-share');
    await settle(() => copied !== '');
    return copied;
  }

  /** The host's link opens the guest's page, and the reply is pasted at the host's. */
  async function pair(): Promise<void> {
    const host = new Phone('&seed=5');
    phones = [host, host];
    await host.load(true);
    as(host);
    host.click('raf-to-versus');
    host.click('raf-primary', 0);
    await settle(() => host.one('raf-qr') !== undefined);
    const invitation = await copy(host);
    const guest = new Phone('&seed=5', new URL(invitation).hash);
    phones = [host, guest];
    as(guest);
    await guest.load(true);
    expect(guest.screen).toContain('Join a match');
    expect(guest.address).toBe('/raf/?q=low&map=battlefield&seed=5');
    guest.click('raf-join');
    await settle(() => guest.one('raf-qr') !== undefined);
    host.one('raf-paste')!.value = await copy(guest);
    const connect = host.root.all('raf-btn').find((n) => n.textContent === 'Connect')!;
    host.on(() => connect.dispatchEvent(new Event('click')));
    await settle(() => phones.every((p) => p.screen.includes('Choose a vehicle')));
  }

  it('to the result of a match, and after a lost link to a new connection', async () => {
    await pair();
    const sims = start(2500);
    run(finished);
    expectOneEnd(sims);
    expect(sims.map((s) => s.mismatches)).toEqual([0, 0]);
    start();
    wait(1);
    net.all('failed');
    wait(0.1);
    for (const p of phones) {
      expect(p.screen).toContain('Host a match');
      expect(p.one('raf-notice')!.textContent).toContain('was lost. The match ended without a result.');
    }
  }, 60_000);

  it('and a chosen disconnect reaches the other one as such', async () => {
    await pair();
    phones[0].click('raf-back', -1);
    wait(0.5);
    expect(phones[1].one('raf-notice')!.textContent).toBe('Your opponent has disconnected.');
  });

  it('an invitation that is no good says so on the join screen; during a match it has to wait', async () => {
    const bad = new Phone('', '#join=nonsense');
    phones = [bad, bad];
    await bad.load(true);
    expect(bad.screen).toContain('Join a match');
    expect(bad.one('raf-notice')!.textContent).toContain('not a valid invitation');
    expect(bad.address).not.toContain('#');

    const code = encodeSignal({
      role: 'host', id: 1, ufrag: 'abcd', pwd: 'a'.repeat(24), fingerprint: new Uint8Array(32),
      candidates: [{ type: 'host', kind: 'v4', address: '10.0.0.1', port: 9 }],
    });
    const busy = new Phone('&seed=1&vehicle=howitzer', `#join=${code}`);
    await busy.load(true);
    expect(busy.screen).toBe('');
    expect(busy.root.textContent).toContain('Finish this match first');
    expect(busy.address).not.toContain('#');
  });
});

describe('what the guest sees', () => {
  it('is itself as "You", behind its own gun, and it may play in its own turn only', async () => {
    await connect();
    const sims = start();
    for (const p of phones) p.script = () => ({ x: 0, z: 0 });
    wait(1);
    const [host, guest] = phones;
    const hud = (p: Phone, side: Side) => p.one(`raf-${side}`)!.textContent;
    expect(hud(guest, 'player')).toMatch(/^YouTiger/);
    expect(hud(guest, 'computer')).toMatch(/^OpponentPvPHowitzer/);
    expect(hud(host, 'player')).toMatch(/^YouHowitzer/);
    expect(guest.one('raf-banner')!.textContent).toContain("Opponent's turn");
    expect(host.one('raf-banner')!.textContent).toContain('Your turn');
    const shown = (p: Phone) => !p.one('raf-end-move')!.hidden;
    expect(phones.map(shown)).toEqual([true, false]);
    expect(guest.on(() => sims[1].endMove())).toBe(false);

    host.on(() => (sims[0].endMove(), sims[0].setAim(sims[0].state.player.yaw, 1.2), sims[0].fire()));
    run(() => sims[1].state.turn === 'player' && sims[1].state.phase === 'move', 60);
    expect(guest.one('raf-banner')!.textContent).toContain('Your turn');
    expect(phones.map((p) => p.one('raf-round-count')!.textContent)).toEqual(['Round 1', 'Round 1']);
    guest.on(() => sims[1].endMove());
    wait(4);
    expect(sims[1].state.phase).toBe('aim');
    const me = sims[1].rules.state.computer;
    const camera = guest.camera as { position: { x: number; z: number } };
    expect(Math.hypot(camera.position.x - me.x, camera.position.z - me.z)).toBeLessThan(12);
    expect(camera.position.x).toBeGreaterThan(me.x); // it looks along the gun, towards the host

    // The aim follows the finger at once, before the rules have it.
    const { yaw } = sims[1].state.player;
    guest.on(() => sims[1].setAim(yaw + 0.3, 0.5));
    expect(sims[1].state.player.yaw).toBeCloseTo(yaw + 0.3);
    expect(me.yaw).toBeCloseTo(yaw);
    expect(sims[1].preview().points.length).toBeGreaterThan(2);
    wait(0.5);
    expect(me.yaw).toBeCloseTo(yaw + 0.3);
    expect(sims[0].state.computer.yaw).toBeCloseTo(yaw + 0.3);
  }, 30_000);
});

describe('awards', () => {
  it('count matches of two players apart from all others, and only with a result', async () => {
    const old = { 'wins.easy': 3, 'shell.lance': 7, direct: 9 };
    await connect();
    const earlier = { 'pvp.matches': 4 }; // this match reaches the first level
    for (const p of phones) p.count({ ...old, ...earlier });
    const sims = start(3000);
    run(() => sims[0].state.turnNumber > 2);
    expect(phones.map((p) => p.counts(true))).toEqual([{ ...earlier, 'pvp.started': 1 }, { ...earlier, 'pvp.started': 1 }]);
    run(finished);
    phones.forEach((p, i) => {
      const won = sims[i].state.winner === 'player';
      expect(p.counts(false)).toEqual(old);
      expect(p.counts(true)).toMatchObject({
        'pvp.started': 1, 'pvp.matches': 5, [won ? 'pvp.wins' : 'pvp.losses']: 1,
        [`pvp.vehicle.${i === 0 ? 'howitzer' : 'tiger2'}`]: 1,
      });
      expect(p.counts(true)).not.toHaveProperty([won ? 'pvp.losses' : 'pvp.wins']);
      expect(Object.keys(p.counts(true)).some((key) => key.startsWith('pvp.shell.'))).toBe(true);
      expect(JSON.parse(p.store.get('raf-record-pvp')!)).toEqual({ wins: won ? 1 : 0, losses: won ? 0 : 1 });
      expect(p.store.has('raf-record')).toBe(false);
      expect(p.screen).toContain('PvP: Sparring Partner');
    });
  }, 30_000);

  it.each([['', 1], ['&seed=16', undefined]])('are given for luck in an "All random" match, but not when the URL gives the seed: "%s"', async (query, luck) => {
    await connect({}, query);
    phones[0].click('raf-all-random');
    run(() => phones.every((p) => p.page.__raf));
    const sims = phones.map((p) => p.sim);
    for (const { rules } of sims) rules.state.player.hp = rules.state.computer.hp = 1500;
    agreeOn(sims[1]);
    phones.forEach((p, i) => (p.script = createDuelist(31 + i, 0.01)));
    run(finished);
    const winner = phones[sims[0].state.winner === 'player' ? 0 : 1];
    expect([winner.counts(true)['pvp.wins'], winner.counts(true)['pvp.luck']]).toEqual([1, luck]);
  }, 60_000);

  it.each<[string, [string, string], number | undefined]>([
    ['no luck when the URL of the host names the seed', ['&seed=16', ''], undefined], ['luck when only its own does', ['', '&seed=16'], 1],
  ])('give a guest that wins an "All random" match %s', async (_name, queries, luck) => {
    await connect({}, queries);
    // The seed of a host whose URL names none, fixed. Not any will do: a host that draws the beam and lives to a second
    // turn has it still cooling, and its script below, which only fires, then never ends that turn.
    const chance = vi.spyOn(Math, 'random').mockReturnValue(3280387012 / 2 ** 32);
    phones[0].click('raf-all-random');
    run(() => phones.every((p) => p.page.__raf));
    chance.mockRestore();
    const sims = phones.map((p) => p.sim);
    for (const { rules: { state } } of sims) {
      state.player.hp = 1; // the host's
      if (state.player.id === 'runner') refreshVehicle(Object.assign(state.player, { id: 'howitzer', maxHp: 10_000, wheelsHit: [false, false] }), state.terrain);
    }
    agreeOn(sims[1]);
    phones.forEach((p, i) => (p.script = i === 1 ? createDuelist(32, 0.01) : (sim) => {
      if (sim.state.turn === 'player' && sim.state.phase === 'move') {
        sim.endMove();
        sim.setAim(Math.PI, 0.3); // at nothing
        sim.fire();
      }
      return { x: 0, z: 0 };
    }));
    run(finished);
    expect(sims[1].state.winner).toBe('player');
    expect([phones[1].counts(true)['pvp.wins'], phones[1].counts(true)['pvp.luck']]).toEqual([1, luck]);
  }, 60_000);

  it('of a match against the computer leave those of two players alone', async () => {
    clock = new Clock();
    const phone = new Phone('&seed=1&vehicle=howitzer');
    phone.count({ 'pvp.wins': 2 });
    await phone.load();
    for (let i = 1; i < 5; i++) phone.run(i * 16);
    Object.assign(phone.page.__raf!.sim.state.computer, { hp: 1 });
    phone.on(() => {
      const { sim } = phone.page.__raf!;
      sim.endMove();
      sim.setAim(1.571, 0.247);
      sim.fire();
    });
    for (let i = 5; i < 900; i++) phone.run(i * 16);
    expect(phone.counts(true)).toEqual({ 'pvp.wins': 2 });
    expect(phone.counts(false)['shell.shell']).toBe(1);
    expect(phone.store.has('raf-record-pvp')).toBe(false);
  });
});

describe('the awards of a match that was repaired', () => {
  it('count what happened in it, and not what the repair took back', async () => {
    await connect();
    const sims = start(4000);
    const [host, guest] = sims;
    const shots = new Set<number>(); // the guest's, by the host's match
    const told = host.onEvents!;
    host.onEvents = (tick, events) => {
      told(tick, events);
      if (events.some((e) => e.type === 'fired' && e.side === 'computer')) shots.add(tick);
    };
    const { script } = phones[1];
    phones[1].script = (sim, dt) => (sim.state.phase === 'aim' && sim.state.turn === 'player' ? { x: 0, z: 0 } : script(sim, dt));
    run(() => host.state.phase === 'aim' && host.state.turn === 'computer' && guest.state.phase === 'aim'
      && host.ticks % 60 < 30 && guest.ticks >= host.ticks, 60);
    const copy = { n: host.ticks, s: JSON.parse(JSON.stringify(host.rules.save())) as Snapshot };
    // A shot that only the guest's device knows of, until the host's match replaces its own.
    guest.rules.fire('computer');
    run(() => guest.ticks > copy.n + 10, 1);
    expect(guest.state.phase).toBe('flight');
    phones[1].on(() => {
      guest.receive({ t: 'hash', m: 1, n: copy.n, h: 1, e: 0 });
      expect(guest.receive({ t: 'snap', m: 1, e: 1, ...copy })).toBe(true);
    });
    (host as unknown as { epoch: number }).epoch = 1;
    expect(guest.state.phase).toBe('aim');
    // The same for a shot from as long ago as a repair can go back.
    const { ticks } = guest;
    phones[1].on(() => {
      guest.onEvents!(ticks, [{ type: 'fired', side: 'player', shell: 'beam', proc: false }]);
      guest.onEvents!(ticks + KEEP, [{ type: 'phase', phase: 'move', turn: 'player' }]);
      guest.onRewind!(ticks);
    });
    phones[1].script = script;
    run(finished);
    expectOneEnd(sims);
    expect([guest.repairs, guest.mismatches, host.mismatches]).toEqual([1, 1, 0]);
    const counted = Object.entries(phones[1].counts(true)).filter(([key]) => key.startsWith('pvp.shell.'));
    expect(shots.size).toBeGreaterThan(0);
    expect(counted.reduce((sum, [, n]) => sum + n, 0)).toBe(shots.size);
  }, 30_000);

  describe('on a map with sheep', () => {
    beforeEach(() => {
      vi.doMock('../src/sim/maps/battlefield', async (original) => {
        const { battlefield } = await original<{ battlefield: (rng: () => number) => Builder }>();
        const make: typeof battlefield = (rng) => {
          const b = battlefield(rng);
          b.strewn.push({ kind: 'sheep', count: 20, area: [16, 48, 8, 36] });
          return b;
        };
        return { battlefield: make };
      });
    });
    afterEach(() => void vi.doUnmock('../src/sim/maps/battlefield'));

    /** The guest's vehicle comes over a sheep, or only its own device has it so; then it wins with its next hit. */
    async function guestWins(harms: 'missed' | 'made up' | 'seen'): Promise<Lockstep[]> {
      await connect();
      const sims = start();
      const [host, guest] = sims;
      const { script } = phones[1];
      phones[1].script = () => ({ x: 0, z: 0 });
      run(() => sims.every(({ state: { turnNumber, phase } }) => turnNumber === 2 && phase === 'move') && guest.ticks % 60 === 10 && host.ticks % 60 < 30, 120);
      const { state } = host.rules;
      const flat = ({ cell }: { cell: number }) => [-3, -2, -1, 0, 1, 2, 3].every((dz) => [-3, -2, -1, 0, 1, 2, 3].every((dx) => (
        state.terrain.height[cell + dz * MAP_W + dx] === state.terrain.height[cell]
      )));
      const { cell } = state.scenery.find(flat)!;
      for (const { rules } of sims) {
        rules.state.player.hp = 1;
        rules.state.scenery = rules.state.scenery.filter((one) => one.cell === cell); // no other one comes in its way
        if (harms !== 'made up') Object.assign(rules.state.computer, { x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });
        refreshVehicle(rules.state.computer, rules.state.terrain);
      }
      agreeOn(guest);
      if (harms !== 'seen') guest.rules.state.scenery = [];
      if (harms === 'made up') {
        guest.rules.state.harmed.computer++;
        phones[1].on(() => guest.onEvents!(guest.ticks, [
          { type: 'sceneryBroken', kind: 'sheep', cell, cause: 'vehicle', side: 'player' }, { type: 'fired', side: 'player', shell: 'mjolnir', proc: false },
        ]));
      } else phones[1].script = () => ({ x: 1, z: 0 });
      const { ticks } = guest;
      run(() => guest.ticks > ticks + 20, 5);
      phones[1].script = () => ({ x: 0, z: 0 });
      run(() => guest.ticks > ticks + 100, 5);
      expect(state.scenery.some((one) => one.cell === cell)).toBe(harms === 'made up');
      phones[1].script = script;
      run(finished);
      expectOneEnd(sims);
      expect(guest.state.winner).toBe('player');
      return sims;
    }

    it.each([['seen', 0, 1], ['missed', 1, 1], ['made up', 1, 0]] as const)(
      'store the one for sparing them by the match that both ended with: one was harmed, %s', async (harms, repairs, harmed) => {
        const sims = await guestWins(harms);
        expect([sims[1].repairs, ...sims.map(({ rules }) => rules.state.harmed.computer)]).toEqual([repairs, harmed, harmed]);
        const [host, guest] = phones.map((p) => p.counts(true));
        expect([guest['pvp.wins'], guest['pvp.kindToAnimals'] ?? 0]).toEqual([1, 1 - harmed]);
        expect([host['pvp.losses'], host['pvp.kindToAnimals'] ?? 0]).toEqual([1, 0]);
        expect(guest).not.toHaveProperty(['pvp.shell.mjolnir']); // a shot that was made up along with it
      }, 30_000,
    );
  });
});

/**
 * A fire that catches in these matches at tick `at`, told like one of the rules' own. The sides are the
 * host's: given to both matches it is shared, given to one it makes the two come to differ. Without
 * `heard` it is only there, as one that began earlier; with `hit` a hit is told along with it.
 */
function ignite(
  matches: Lockstep[], at: number,
  { side = 'player' as Side, heard = true, hit = false, left = 4 } = {},
): void {
  for (const match of matches) {
    const { rules } = match;
    const step = rules.step.bind(rules);
    let lit = false;
    rules.step = (dt, drives) => {
      const events = step(dt, drives);
      if (!lit && dt > 0 && match.ticks === at) {
        lit = true;
        Object.assign(rules.state[side], { burnStacks: 1, burnTurnsLeft: left });
        const copy = structuredClone(rules.save());
        copy.shots.fires![side] = 'player'; // who has fired by then
        rules.load(copy);
        if (heard) events.push({ type: 'burn', side, stacks: 1 });
        if (hit) events.push({ ...HIT, side, by: 'player' });
      }
      return events;
    };
  }
}

/**
 * A fire that catches at tick `at`, and that only the host's match still has: the guest's lost it after the two had
 * compared their matches, without a word of it to the player. It has burnt for a turn: no guest takes a new one that nothing
 * has lit.
 */
function loseFire([host, guest]: Lockstep[], at: number, side: Side): void {
  ignite([host], at, { side, left: 3 });
  run(() => host.ticks > at, 5);
  agreeOn(guest);
  const { agreed } = guest as unknown as { agreed: { match: Snapshot } };
  Object.assign(agreed.match.state[side], { burnStacks: 1, burnTurnsLeft: 3 });
  agreed.match.shots.fires = { [side]: 'player' };
}

const HIT = { type: 'damage', side: 'player' as Side, amount: 1, cause: 'direct', part: 'body', crit: false, halved: false, hpAfter: 1, by: 'computer' } as const;

describe('the fire messages of a match that was repaired', () => {
  const told = (phone: Phone, words: RegExp) => phone.root.textContent.match(words)?.length ?? 0;
  const CAUGHT = /vehicle is burning ×1/g;
  const OUT = /fire is out/g;

  const toasts = (phone: Phone) => phone.root.all('raf-toast');
  /** Counts the messages that match `words` among those put up from now on. */
  function from(phone: Phone) {
    const before = new Set(toasts(phone));
    return (words: RegExp) => toasts(phone).filter((n) => !before.has(n) && n.textContent.match(words)).length;
  }

  /** The page's timers run by the match's clock, so that what it shows goes in its time. */
  const expire = (phone: Phone) => void Object.assign(phone.page, { setTimeout: clock.after });

  /** A match in its second turn, the toasts timed by the match's clock and not by the machine's. */
  async function begin(prepare = () => {}) {
    await connect();
    prepare();
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
    const sims = start(8000);
    run(() => sims.every((s) => s.state.turnNumber === 2));
    return sims;
  }

  it('say that a vehicle caught fire, though the drifted match had told the same before', async () => {
    const sims = await begin();
    const [, guest] = sims;
    const early = guest.ticks + 5;
    ignite([guest], early);
    run(() => guest.ticks > early, 10);
    expect(told(phones[1], CAUGHT)).toBe(1); // told by the drifted match
    run(() => guest.repairs === 1, 10);
    expect(guest.rules.state.player.burnStacks).toBe(0);
    const announced = phones.map(from);
    const at = Math.max(...sims.map((s) => s.ticks)) + 90;
    ignite(sims, at);
    run(() => sims.every((s) => s.ticks > at + 5), 60);
    expect(guest.repairs).toBe(1);
    expect(announced[0](CAUGHT)).toBe(1);
    expect(announced[1](CAUGHT)).toBe(1);
  }, 30_000);

  it('say that a fire went out, though only the repair had brought it', async () => {
    const sims = await begin();
    const [host, guest] = sims;
    loseFire(sims, host.ticks + 5, 'player');
    run(() => guest.repairs === 1, 10);
    expect(guest.rules.state.player.burnStacks).toBe(1);
    expect(told(phones[1], CAUGHT)).toBe(0); // the repair itself tells of no fire
    run(() => host.rules.state.player.burnStacks === 0, 120);
    wait(2);
    expect(guest.repairs).toBe(1);
    expect(told(phones[0], OUT)).toBe(1);
    expect(told(phones[1], OUT)).toBe(1);
  }, 30_000);

  it('say that the fire on its own vehicle went out, though only the repair had brought it', async () => {
    const sims = await begin();
    const [host, guest] = sims;
    loseFire(sims, host.ticks + 5, 'computer'); // the guest drives it
    run(() => guest.repairs === 1, 10);
    expect(guest.state.player.burnStacks).toBe(1);
    const announced = from(phones[1]);
    run(() => host.rules.state.computer.burnStacks === 0, 120);
    wait(2);
    expect(guest.repairs).toBe(1);
    expect(announced(OUT)).toBe(1);
  }, 30_000);

  it('are taken down with the hit banner by the repair, which leaves its own notice and those of the page', async () => {
    const sims = await begin(() => expire(phones[1])); // the name of the map has had its time by now
    const [, guest] = sims;
    const [, phone] = phones;
    (phone.page as unknown as Window).location.hash = '#join=abc';
    phone.on(() => phone.page.dispatchEvent(new Event('hashchange')));
    const at = guest.ticks + 5;
    ignite([guest], at, { hit: true });
    run(() => guest.ticks > at, 10);
    expect(told(phone, CAUGHT)).toBe(1);
    expect(phone.root.all('raf-hit').length).toBe(1);
    run(() => guest.repairs === 1, 10);
    expect(toasts(phone).map((n) => n.textContent)).toEqual([
      'Finish this match first, then open the invitation again.', 'Match resynchronised',
    ]);
    expect(phone.root.all('raf-hit')).toEqual([]);
  }, 30_000);

  it('leave the name of the map up for its own time when the repair comes early', async () => {
    await connect();
    const [, phone] = phones;
    expire(phone);
    const [, guest] = start(8000);
    const shown = clock.now; // the match opened within a frame of this
    const named = () => told(phone, /Battlefield/g);
    expect(named()).toBe(1);
    guest.rules.state.player.x += 0.5;
    run(() => guest.repairs === 1, 2);
    expect(phone.root.textContent).toContain('Match resynchronised');
    expect(named()).toBe(1);
    run(() => clock.now >= shown + 2400, 3);
    expect(named()).toBe(1);
    run(() => clock.now >= shown + 2600, 1);
    expect(named()).toBe(0);
  }, 30_000);

  it('leave the notice of sudden death up through a repair of the finished match', async () => {
    await connect({ delay: () => 100 });
    const sims = start(undefined, [['Howitzer', 'Destroyer Death Ray'], ['Tiger', 'Lance']]);
    const [, guest] = sims;
    const [, phone] = phones;
    // The last quiet turn, with a shell that is cooling, so that it can be passed.
    for (const { rules } of sims) Object.assign(rules.state, { beamCooldown: { player: 1, computer: 0 }, quietTurns: 29 });
    agreeOn(guest);
    // The guest's match differs from the moment it ends.
    const pass = guest.rules.passTurn.bind(guest.rules);
    guest.rules.passTurn = (side) => {
      const passed = pass(side);
      guest.rules.state.player.x += 0.5;
      return passed;
    };
    const at = sims.findIndex((s) => s.state.turn === 'player');
    phones[at].on(() => sims[at].endMove());
    run(() => sims[at].state.phase === 'aim', 5);
    phones[at].on(() => sims[at].passTurn());
    const notice = () => toasts(phone).filter((n) => n.textContent === 'HP verdict: more HP wins').length;
    run(() => notice() === 1, 5);
    expect(guest.repairs).toBe(0);
    run(() => guest.repairs === 1, 5);
    expect(guest.state.phase).toBe('over');
    expect(phone.root.textContent).toContain('Match resynchronised');
    expect(notice()).toBe(1);
  }, 30_000);

  it('and the hit banner are shown in a match against the computer', async () => {
    clock = new Clock();
    const phone = new Phone('&seed=1&vehicle=howitzer');
    await phone.load();
    phone.run(16);
    const { sim } = phone.page.__raf!;
    const step = sim.step.bind(sim);
    sim.step = (dt, drives) => [...step(dt, drives), { type: 'burn', side: 'player', stacks: 1 }, HIT];
    phone.run(32);
    expect(told(phone, CAUGHT)).toBe(1);
    expect(phone.root.all('raf-hit').length).toBe(1);
  });
});

describe('two builds of the game', () => {
  function meet(builds: [string, string]) {
    const own = new Clock();
    const { host, guest } = createLoopback({ schedule: own.after });
    const told: string[][] = [[], []];
    const hooks = (i: number): SessionHooks => ({
      onOpen: () => told[i].push('open'), onMatch: () => told[i].push('match'), onPeer: () => {}, onRepair: () => {},
      onEnd: (reason) => told[i].push(reason),
    });
    const sessions = [host, guest].map((end, i) => new Session(end, i === 0 ? 'host' : 'guest', hooks(i), { build: builds[i] }));
    sessions.forEach((s) => s.begin());
    own.to(1000);
    return { told, guest, own };
  }

  it('do not play with each other, and both say why', () => {
    expect(meet(['v1', 'v2']).told).toEqual([['version'], ['version']]);
    expect(meet(['v1', 'v1']).told).toEqual([['open'], ['open']]);
  });

  it('nor do two protocols', async () => {
    clock = new Clock();
    link = createLoopback({ schedule: clock.after });
    const phone = new Phone('');
    phones = [phone, phone];
    await phone.load();
    phone.click('raf-to-versus');
    phone.click('raf-primary', 1);
    link.host.send({ v: PROTOCOL + 1, t: 'greetings' });
    clock.to(10); // it is there before anyone listens
    phone.on(() => phone.onLink(phone.end(link.guest)));
    expect(phone.one('raf-notice')!.textContent).toContain('Update the game on both');
  });

  it('end the session when the other side sends rubbish', () => {
    const { told, guest, own } = meet(['v1', 'v1']);
    guest.send({ v: PROTOCOL, t: 'in', m: 1, n: -4 });
    own.to(2000);
    expect(told[0]).toEqual(['open', 'lost']);
  });
});

describe('a pause of one device in the last ticks', () => {
  it.each([16, 18, 19])('of %i s costs neither the result nor the rematch', (pause) => {
    const own = new Clock();
    const { host, guest } = createLoopback({ schedule: own.after });
    const told: string[][] = [[], []];
    const sessions = [host, guest].map((end, i) => new Session(end, i === 0 ? 'host' : 'guest', {
      onOpen: () => told[i].push('open'),
      onMatch({ rules }) {
        told[i].push('match');
        Object.assign(rules.state, { phase: 'aim', playerShell: 'beam', beamCooldown: { player: 1, computer: 0 }, quietTurns: 29 });
      },
      onPeer: () => {}, onRepair: () => told[i].push('repair'), onEnd: (reason) => told[i].push(reason),
    }, { build: 'v1', pickMatch: () => ({ seed: 5, map: 'battlefield' }) }));
    const END = 48; // the tick at which both come to the end
    /** So many seconds of both devices; the match on one that is paused stands still. */
    const pass = (seconds: number) => {
      for (let i = 0; i < seconds * 60; i++) {
        own.to(own.now + 1000 / 60);
        sessions.forEach((session, at) => {
          const { match } = session;
          const waits = at === 1 && !resumed && match?.ticks === END - 3;
          if (match && !waits) {
            // Passing the last quiet turn ends the match; it takes effect after the input delay.
            if (at === 0 && match.ticks === END - INPUT_DELAY - 2) match.passTurn();
            match.step(1 / 60, { x: 0, z: 0 });
          }
          session.frame(1 / 60, waits);
        });
      }
    };
    let resumed = false;
    sessions.forEach((s) => s.begin());
    pass(0.1);
    sessions.forEach((s) => s.ready({ vehicle: 'abrams', shell: 'shell' }));
    pass(1);
    const [a, b] = sessions.map((s) => s.match!);
    expect([a.ticks, b.ticks, a.state.phase]).toEqual([END, END - 3, 'over']);
    pass(pause);
    expect([a.settled, b.settled]).toEqual([false, false]);
    resumed = true;
    pass(12);
    expect([a.settled, b.settled]).toEqual([true, true]);
    expect([a.state.winner, b.state.winner]).toEqual(['player', 'computer']);
    expect(told).toEqual([['open', 'match'], ['open', 'match']]);
    sessions.forEach((s) => s.ready({ vehicle: 'abrams', shell: 'shell' }));
    pass(0.5);
    expect(told).toEqual([['open', 'match', 'match'], ['open', 'match', 'match']]);
    expect(sessions.map((s) => s.match!.ticks > 10)).toEqual([true, true]);
  });
});

describe('a host that does not keep to the rules of the session', () => {
  const HOST = { vehicle: 'abrams', shell: 'shell' } as const;
  const GUEST = { vehicle: 'tiger2', shell: 'lance' } as const;
  const setup: MatchSetup = { seed: 5, map: 'battlefield', host: 'player', delay: INPUT_DELAY, player: HOST, computer: GUEST };

  /** A guest that has picked, and the host's end of the link in the hands of the test. */
  function join() {
    const own = new Clock();
    const { host, guest } = createLoopback({ schedule: own.after });
    const told: string[] = [];
    const session = new Session(guest, 'guest', {
      onOpen: () => told.push('open'), onMatch: () => told.push('match'), onPeer: () => {},
      onRepair: () => told.push('repair'), onEnd: (reason) => told.push(reason),
    }, { build: 'v1' });
    session.begin();
    const say = (message: object) => {
      host.send({ v: PROTOCOL, ...message });
      own.to(own.now + 10);
    };
    say({ t: 'hello', build: 'v1' });
    say({ t: 'map', map: setup.map });
    session.ready(GUEST);
    /** The host says what it has picked, and starts the match. */
    const start = (change: Partial<MatchSetup> = {}, m = 1) => {
      say({ t: 'ready', m, ...HOST });
      say({ t: 'start', m, ...setup, ...change });
    };
    /** So many seconds of frames, and what the host says in each of them. */
    const pass = (seconds: number, each: (second: number) => void = () => {}) => {
      for (let i = 0; i < seconds && !session.ended; i++) {
        each(i);
        session.match?.step(0.1, { x: 0, z: 0 });
        session.frame(1);
      }
    };
    return { told, session, say, start, pass };
  }

  it('has 20 s to start the match once both are ready, whatever else it says', () => {
    const { told, say, pass } = join();
    pass(3 * LOBBY_LIMIT, () => say({ t: 'away', on: false }));
    expect(told).toEqual(['open']); // it has yet to pick
    say({ t: 'ready', m: 1, ...HOST });
    pass(START_LIMIT - 1, () => (say({ t: 'away', on: false }), say({ t: 'ready', m: 1, ...HOST })));
    expect(told).toEqual(['open']);
    pass(1);
    expect(told).toEqual(['open', 'lost']);
  });

  it('gets no more time for a hidden page by saying so again', () => {
    const { told, say, start, pass } = join();
    start();
    pass(1); // the first ticks need nothing from the host
    say({ t: 'away', on: true });
    pass(AWAY_LIMIT - 1, () => say({ t: 'away', on: true }));
    expect(told).toEqual(['open', 'match']);
    pass(1);
    expect(told).toEqual(['open', 'match', 'lost']);
  });

  it('nor for a match that stands still by saying that its page is there', () => {
    const { told, say, start, pass } = join();
    start();
    pass(1);
    pass(WAIT_LIMIT - 1, () => say({ t: 'away', on: false }));
    expect(told).toEqual(['open', 'match']);
    pass(1, () => say({ t: 'away', on: false }));
    expect(told).toEqual(['open', 'match', 'lost']);
  });

  it('nor without end by coming and going', () => {
    const { told, session, say, start, pass } = join();
    start();
    pass(1);
    let seconds = 0;
    pass(10 * STALL_LIMIT, (i) => {
      seconds = i + 1;
      if (i % 10 === 0) say({ t: 'away', on: !session.peer.away });
    });
    expect(told).toEqual(['open', 'match', 'lost']);
    expect(seconds).toBe(STALL_LIMIT);
  });

  it.each<[string, () => object, number]>([
    ['many messages', () => ({ t: 'hash', m: 9, n: 1, h: 1, e: 0 }), EARLY_MAX],
    ['large ones', () => ({ t: 'in', m: 9, n: 1, i: new Array(200).fill({}) }), Math.floor(EARLY_SIZE / 600)],
  ])('cannot fill the memory before the start with %s', (_name, message, most) => {
    const { told, session, say } = join();
    let n = 0;
    for (; n < 2000 && !session.ended; n++) say(message());
    expect(told).toEqual(['open', 'lost']);
    expect(n).toBeGreaterThan(1);
    expect(n).toBeLessThanOrEqual(most + 1);
  });

  it('may say all it has to before the guest starts', () => {
    const { told, session, say, start } = join();
    const own: object[] = [];
    const host = new Lockstep('host', 1, setup, (m) => own.push(m));
    host.endMove();
    for (let i = 0; i < 300; i++) {
      host.setAim(1.2345678901234567 + i / 1000, 0.123456789012345678);
      host.step(1 / 60, { x: 0.12345678901234567, z: -0.12345678901234567 });
    }
    expect(own.length).toBeGreaterThan(1);
    own.forEach(say);
    for (let i = 0; i < 6; i++) say({ t: 'away', on: i % 2 === 0 });
    start();
    expect(told).toEqual(['open', 'match']);
    session.match!.step(0.1, { x: 0, z: 0 });
    expect(session.match!.ticks).toBeGreaterThan(5);
  });

  it('gets the match both have agreed on, first the one way and then the other', () => {
    const { told, session, start } = join();
    start();
    expect(told).toEqual(['open', 'match']);
    session.ready(GUEST);
    start({ host: 'computer', player: GUEST, computer: HOST }, 2);
    expect(told).toEqual(['open', 'match', 'match']);
  });

  it.each<[string, Partial<MatchSetup>]>([
    ['another vehicle for the host than it has said', { player: { ...HOST, vehicle: 'mortar' } }],
    ['another shell for the host than it has said', { player: { ...HOST, shell: 'beam' } }],
    ['another vehicle for the guest', { computer: { ...GUEST, vehicle: 'mortar' } }],
    ['another shell for the guest', { computer: { ...GUEST, shell: 'beam' } }],
    ['the first move for the wrong side', { host: 'computer', player: GUEST, computer: HOST }],
    ['the picks exchanged', { player: GUEST, computer: HOST }],
    ['another delay', { delay: 60 }],
    ['another map than the guest was told of', { map: 'farm' }],
    ['a random map instead of that', { map: undefined }],
  ])('gets no match with %s: the session ends', (_name, change) => {
    const { told, session, start } = join();
    start(change);
    expect(told).toEqual(['open', 'lost']);
    expect([session.ended, session.match]).toEqual([true, null]);
  });

  it('ends the session with a copy of the match that nobody asked for', () => {
    const { told, session, say, start } = join();
    start();
    say({ t: 'snap', m: 1, n: 2 ** 40, e: 1, s: session.match!.rules.save() });
    expect(told).toEqual(['open', 'match', 'lost']);
    expect([session.match!.ticks, session.match!.repairs]).toEqual([0, 0]);
  });
});

describe('a page with the test range', () => {
  const open = async (query: string, hash = '') => {
    const phone = new Phone(query, hash);
    await phone.load();
    return phone;
  };

  it('offers no other device to play with, as its farm is not theirs, and follows no invitation', async () => {
    expect((await open('')).root.all('raf-to-versus')).toHaveLength(1);
    const invited = await open('', '#join=abc');
    expect([invited.screens.includes('match two'), invited.address]).toEqual([true, '/raf/?q=low&map=battlefield']);
    for (const how of ['marked', 'hidden']) {
      const phone = await open(`&testrange=${how}`, '#join=abc');
      expect(phone.root.all('raf-to-versus')).toEqual([]);
      expect(phone.root.all('raf-to-awards')).toHaveLength(1); // that is the title
      expect([phone.screens.includes('match two'), phone.address]).toEqual([false, null]);
    }
  });

  it('can still be played by both sides in one page', async () => {
    const phone = await open('&testrange=marked&pvp=loopback');
    await new Promise((done) => setTimeout(done, 20));
    phone.pick();
    await new Promise((done) => setTimeout(done, 20));
    expect([phone.sim.state.map, phone.sim.state.fuel.length]).toEqual(['farm', 4]);
  });
});

describe('both sides in one page', () => {
  afterEach(() => void vi.useRealTimers());

  it('can be played, switched and left', async () => {
    clock = new Clock();
    vi.useFakeTimers();
    const phone = new Phone('&seed=5&pvp=loopback');
    await phone.load();
    const go = (n: number) => {
      for (let i = 0; i < n; i++) phone.on(() => {
        vi.advanceTimersByTime(16);
        phone.run((clock.now += 16));
      });
    };
    go(5);
    phone.pick();
    go(20);
    const mine = phone.sim;
    expect([mine.local, mine.state.turn]).toEqual(['player', 'player']);
    const button = phone.root.all('raf-tool').find((n) => n.textContent === 'Switch side')!;
    expect(button.hidden).toBe(false);
    phone.touch(button);
    go(20);
    expect([phone.sim.local, phone.sim.state.turn]).toEqual(['computer', 'computer']);
    phone.on(() => phone.page.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Tab' })));
    expect(phone.sim).toBe(mine);
    phone.on(() => {
      mine.endMove();
      mine.setAim(1.57, 1);
      mine.fire();
    });
    for (let i = 0; i < 100 && mine.state.turn === 'player'; i++) go(20);
    expect(mine.state.turn).toBe('computer');
    expect(mine.mismatches).toBe(0);
    expect(phone.counts(true)).toEqual({});
    vi.useRealTimers();
  });

  /** A match in one page, this screen on the host's side. */
  async function begin() {
    clock = new Clock();
    vi.useFakeTimers();
    const phone = new Phone('&seed=5&pvp=loopback');
    await phone.load();
    const go = (n: number) => {
      for (let i = 0; i < n; i++) phone.on(() => {
        vi.advanceTimersByTime(16);
        phone.run((clock.now += 16));
      });
    };
    go(5);
    phone.pick();
    go(20);
    const mine = phone.sim;
    const button = phone.root.all('raf-tool').find((n) => n.textContent === 'Switch side')!;
    phone.touch(button);
    const theirs = phone.sim;
    phone.touch(button);
    const at = () => Math.max(mine.ticks, theirs.ticks) + 5;
    return { phone, go, mine, theirs, button, at };
  }

  it('says that a fire went out which began before the sides were switched', async () => {
    // The other side picks at random: here the first of each, so that no shot lights a fire or has to cool.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { phone, go, mine, theirs, button, at } = await begin();
    ignite([mine, theirs], at(), { heard: false });
    go(20);
    const fire = () => mine.rules.state.player;
    expect([fire().burnStacks, fire().burnTurnsLeft]).toEqual([1, 4]);
    /** The side on turn takes its shot, and the next turn begins. */
    const shoot = () => {
      const sim = mine.state.turn === 'player' ? mine : theirs;
      const { turnNumber } = mine.state;
      phone.on(() => sim.endMove());
      go(20);
      phone.on(() => {
        sim.setAim(1.57, 1);
        sim.fire();
      });
      for (let i = 0; i < 100 && (mine.state.turnNumber === turnNumber || theirs.state.turnNumber === turnNumber); i++) go(20);
    };
    // Each turn that begins takes one from it: with one left it goes out as the next one begins.
    for (let i = 0; i < 3; i++) shoot();
    expect([fire().burnStacks, fire().burnTurnsLeft]).toEqual([1, 1]);
    phone.touch(button);
    expect(phone.root.textContent).not.toContain('fire is out');
    shoot();
    go(20);
    expect([mine.mismatches, theirs.mismatches]).toEqual([0, 0]);
    expect(phone.root.textContent).toContain('fire is out');
  });

  it('takes the messages and the hit banner of the other seat down on a switch', async () => {
    const { phone, go, mine, theirs, button, at } = await begin();
    ignite([mine, theirs], at(), { hit: true });
    go(20);
    expect(phone.root.textContent).toContain('Your vehicle is burning');
    expect(phone.root.all('raf-hit').length).toBe(1);
    phone.touch(button);
    expect(phone.sim).toBe(theirs);
    expect(phone.root.textContent).not.toContain('is burning');
    expect(phone.root.all('raf-hit')).toEqual([]);
  });
});

describe('the screen stays awake', () => {
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const held = async () => {
    await settle();
    for (const p of phones) expect(p.wake.most()).toBeLessThanOrEqual(1);
    return phones.map((p) => p.wake.held());
  };
  const hideAndShow = (p: Phone) => {
    p.wake.lose();
    p.hide(true);
    p.hide(false);
  };

  it.each([['host', 0], ['join', 1]])('while the %s screen is open, and not on the menus around it', async (_, at) => {
    const phone = new Phone('');
    phones = [phone, phone];
    await phone.load();
    phone.click('raf-to-versus');
    expect(await held()).toEqual([0, 0]);
    phone.click('raf-primary', at);
    expect(await held()).toEqual([1, 1]);
    hideAndShow(phone);
    expect(await held()).toEqual([1, 1]);
    phone.click('raf-back', -1);
    expect(await held()).toEqual([0, 0]);
    hideAndShow(phone);
    phone.click('raf-back', -1);
    expect(phone.screen).toContain('Start game');
    expect(await held()).toEqual([0, 0]);
  });

  it('on a page opened with an invitation', async () => {
    const phone = new Phone('', '#join=abc');
    phones = [phone, phone];
    await phone.load();
    expect(await held()).toEqual([1, 1]);
  });

  it('from the lobby through match, result and rematch, until one disconnects', async () => {
    await connect();
    expect(await held()).toEqual([1, 1]);
    start(1000);
    expect(await held()).toEqual([1, 1]);
    hideAndShow(phones[0]);
    expect(await held()).toEqual([1, 1]);
    run(finished);
    expect(await held()).toEqual([1, 1]);
    start(1000);
    run(finished);
    expect(await held()).toEqual([1, 1]);
    phones[0].click('raf-leave');
    expect(await held()).toEqual([0, 1]); // the other one has yet to hear of it
    wait(1);
    // Its result stays on the screen, but there is no session behind it.
    expect(phones[1].screen).toMatch(/Victory|Defeat/);
    expect(await held()).toEqual([0, 0]);
    hideAndShow(phones[1]);
    expect(await held()).toEqual([0, 0]);
    phones[1].click('raf-leave');
    expect(await held()).toEqual([0, 0]);
  }, 60_000);

  it('no longer once the link is lost', async () => {
    await connect();
    start();
    wait(2);
    link.cut();
    wait(0.1);
    expect(await held()).toEqual([0, 0]);
  });

  it('during a match against the computer, until its result', async () => {
    const phone = new Phone('&seed=5');
    phones = [phone, phone];
    await phone.load();
    expect(await held()).toEqual([0, 0]);
    phone.click('raf-primary', 0);
    expect(await held()).toEqual([0, 0]);
    phone.pick();
    expect(await held()).toEqual([1, 1]);
    hideAndShow(phone);
    expect(await held()).toEqual([1, 1]);
    phone.touch(phone.one('raf-settings')!); // the match waits behind the panel, which the page came back with
    Object.assign(phone.page.__raf!.sim.state, { phase: 'over', winner: 'player' });
    for (let ms = 100; ms < 6000; ms += 40) phone.run(ms);
    expect(phone.screen).toContain('Victory');
    expect(await held()).toEqual([0, 0]);
  });

  it('no longer after quitting a match against the computer', async () => {
    const phone = new Phone('&vehicle=howitzer');
    phones = [phone, phone];
    await phone.load();
    expect(await held()).toEqual([1, 1]);
    expect(phone.one('raf-settings-quit')!.textContent).toBe('New match');
    phone.pressQuit();
    phone.touch(phone.root.all('raf-confirm').find((n) => !n.hidden)!.all('raf-yes')[0]);
    expect(phone.screen).toContain('Start game');
    expect(await held()).toEqual([0, 0]);
  });
});
