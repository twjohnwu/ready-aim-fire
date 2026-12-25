import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Renderer, Side, Ui } from '../src/contract';
import type { Link, Role } from '../src/net/link';
import type { Lockstep } from '../src/net/lockstep';
import { createLoopback, type Loopback, type LoopbackOptions } from '../src/net/loopback';
import { PROTOCOL } from '../src/net/protocol';
import { AWAY_LIMIT, Session, WAIT_LIMIT, type SessionHooks } from '../src/net/session';
import { encodeSignal } from '../src/net/signal';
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
    this.children.push(child);
  }
  setAttribute(): void {}
  remove(): void {}
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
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

  /** What the address bar was changed to. */
  address: string | null = null;

  constructor(query: string, hash = '') {
    const location = { search: `?q=low&map=battlefield${query}`, hash, pathname: '/raf/', href: 'https://game.example/raf/' };
    const replaceState = (_state: unknown, _title: string, url: string) => {
      this.address = url;
      location.hash = '';
    };
    this.page = Object.assign(new EventTarget(), {
      setTimeout: () => 0, clearTimeout: () => {}, matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
      location, history: { state: null, replaceState },
    });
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
    this.on(() => startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, this.root as unknown as HTMLElement));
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
async function connect(options: LoopbackOptions = {}, query = '&seed=5'): Promise<void> {
  clock = new Clock();
  link = createLoopback({ ...options, schedule: clock.after });
  phones = [new Phone(query), new Phone(query)];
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
  return sims;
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
});

describe('the end of a session', () => {
  it('by choice in the middle of a match: no result, and the other one is told', async () => {
    await connect();
    start();
    wait(3);
    const [host, guest] = phones;
    const quit = host.root.all('raf-tool').find((n) => n.textContent === 'Disconnect')!;
    host.touch(quit);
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

  it('does not take a decided match away when the link breaks during its last explosion', async () => {
    await connect();
    const sims = start(1000);
    run(() => sims.some((s) => s.state.winner !== null));
    link.cut();
    run(() => phones.every((p) => p.screen !== ''), 60);
    const winners = phones.filter((_, i) => sims[i].state.winner !== null);
    expect(winners.length).toBeGreaterThan(0);
    for (const p of winners) expect(p.screen).toMatch(/Victory|Defeat/);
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
    for (const p of phones) p.store.set('raf-awards', JSON.stringify({ v: 1, counts: old }));
    const sims = start(3000);
    run(() => sims[0].state.turnNumber > 2);
    expect(phones.map((p) => p.counts(true))).toEqual([{ 'pvp.started': 1 }, { 'pvp.started': 1 }]);
    run(finished);
    phones.forEach((p, i) => {
      const won = sims[i].state.winner === 'player';
      expect(p.counts(false)).toEqual(old);
      expect(p.counts(true)).toMatchObject({
        'pvp.started': 1, 'pvp.matches': 1, [won ? 'pvp.wins' : 'pvp.losses']: 1,
        [`pvp.vehicle.${i === 0 ? 'howitzer' : 'tiger2'}`]: 1,
      });
      expect(p.counts(true)).not.toHaveProperty([won ? 'pvp.losses' : 'pvp.wins']);
      expect(Object.keys(p.counts(true)).some((key) => key.startsWith('pvp.shell.'))).toBe(true);
      expect(JSON.parse(p.store.get('raf-record-pvp')!)).toEqual({ wins: won ? 1 : 0, losses: won ? 0 : 1 });
      expect(p.store.has('raf-record')).toBe(false);
      expect(p.screen).toContain('PvP: Sparring Partner');
    });
  }, 30_000);

  it('of a match against the computer leave those of two players alone', async () => {
    clock = new Clock();
    const phone = new Phone('&seed=1&vehicle=howitzer');
    phone.store.set('raf-awards', JSON.stringify({ v: 1, counts: { 'pvp.wins': 2 } }));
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

describe('both sides in one page', () => {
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
    phone.touch(phone.root.all('raf-tool').find((n) => n.textContent === 'New match')!);
    phone.touch(phone.root.all('raf-confirm').find((n) => !n.hidden)!.all('raf-yes')[0]);
    expect(phone.screen).toContain('Start game');
    expect(await held()).toEqual([0, 0]);
  });
});
