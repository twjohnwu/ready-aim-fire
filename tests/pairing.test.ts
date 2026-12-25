import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang, t, TABLES, type MessageKey } from '../src/i18n';
import type { Link, Role } from '../src/net/link';
import { STATS_LIMIT } from '../src/net/rtc';
import { encodeSignal, decodeSignal, type Signal } from '../src/net/signal';
import {
  APPLY_LIMIT, createClock, createPairing, GUEST_NOTICE, isAndroid, JOIN_LIMIT, OFFER_LIFE, REPLY_GRACE, REPLY_LIFE, STILL, type Pairing,
} from '../src/ui/pairing';
import { ASK_LIMIT } from '../src/ui/scanner';
import { FakeNet, HOME, type FakePeer } from './fakertc';

/** The reader for browsers without their own; here it only tells that it was loaded. */
const decoder = vi.hoisted(() => ({ loaded: 0, fails: false }));
vi.mock('../src/ui/decoder', () => ({
  createDecoder: async () => {
    decoder.loaded++;
    if (decoder.fails) throw new Error('offline');
    return { detect: async () => seen.map((rawValue) => ({ rawValue })) };
  },
}));

/** What the camera has in view. */
let seen: string[] = [];

/** As much of an element as the screens touch. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  innerHTML = '';
  value = '';
  readyState = 4;
  srcObject: unknown = null;
  play = async () => {};
  private text = '';
  constructor(readonly tag = 'div') {
    super();
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('\n');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = [];
  }
  appendChild(child: Node): void {
    this.children.push(child);
  }
  setAttribute(): void {}
  all(match: (n: Node) => boolean): Node[] {
    return [...(match(this) ? [this] : []), ...this.children.flatMap((c) => c.all(match))];
  }
}

/** One device's connection screen. */
class Screen {
  readonly root = new Node();
  readonly links: Link[] = [];
  /** How long the phone has slept, ms; timers did not run then. */
  slept = 0;
  readonly pairing: Pairing;
  constructor(role: Role, invitation?: string, leave?: () => void) {
    const clock = () => Date.now() + this.slept;
    this.pairing = createPairing(role, (link) => this.links.push(link), () => this.draw(), invitation, leave, clock);
    this.draw();
  }
  draw(): void {
    this.root.textContent = '';
    this.pairing.render(this.root as unknown as HTMLElement);
  }
  get text(): string {
    return this.root.textContent;
  }
  has(key: MessageKey): boolean {
    return this.text.includes(t(key, { minutes: OFFER_LIFE, reply: REPLY_LIFE }));
  }
  find(key: MessageKey): Node | undefined {
    return this.root.all((n) => n.tag === 'button' && n.textContent === t(key))[0];
  }
  async click(key: MessageKey): Promise<void> {
    const node = this.find(key);
    if (!node) throw new Error(`no "${t(key)}" on: ${this.text}`);
    node.dispatchEvent(new Event('click'));
    await pass(20);
  }
  async paste(text: string, go: MessageKey): Promise<void> {
    this.root.all((n) => n.tag === 'textarea').at(-1)!.value = text;
    await this.click(go);
  }
  /** Says yes to the invitation the screen asks about. */
  async join(): Promise<void> {
    expect(this.has('pair.confirm')).toBe(true);
    await this.click('pair.useInvitation');
  }
  /** The link or reply on the screen, by its button. */
  async code(key: MessageKey): Promise<string> {
    copied = '';
    await this.click(key);
    return copied;
  }
  get qr(): boolean {
    return this.root.all((n) => n.className === 'raf-qr').some((n) => n.innerHTML.startsWith('<svg'));
  }
}

let net: FakeNet;
let copied = '';
let page: EventTarget & { hidden: boolean };
let tracks: { stop: ReturnType<typeof vi.fn>; addEventListener(): void }[];
let camera: ReturnType<typeof vi.fn>;
let screens: Screen[];

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
async function open(role: Role, invitation?: string, leave?: () => void): Promise<Screen> {
  const screen = new Screen(role, invitation, leave);
  screens.push(screen);
  await pass(20);
  return screen;
}
const clipboard = { writeText: async (text: string) => void (copied = text) };
const navigate = (more: object = {}) => vi.stubGlobal('navigator', {
  language: 'en-US', clipboard, mediaDevices: { getUserMedia: camera }, ...more,
});
/** Every camera that was turned on is off again. */
const off = () => tracks.length > 0 && tracks.every((track) => track.stop.mock.calls.length > 0);

beforeEach(() => {
  vi.useFakeTimers();
  setLang('en-US');
  net = new FakeNet();
  copied = '';
  seen = [];
  tracks = [];
  screens = [];
  Object.assign(decoder, { loaded: 0, fails: false });
  camera = vi.fn(async () => {
    net.log.push('camera');
    const track = { stop: vi.fn(() => void net.log.push('off')), addEventListener: () => {} };
    tracks.push(track);
    return { getTracks: () => [track] };
  });
  page = Object.assign(new EventTarget(), { hidden: false, createElement: (tag: string) => new Node(tag) });
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', { location: { href: 'https://game.example/?seed=4' } });
  vi.stubGlobal('RTCPeerConnection', net.Peer);
  navigate();
});
afterEach(() => {
  for (const screen of screens) screen.pairing.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setLang('zh-TW');
});

describe('two devices find each other', () => {
  it('by pasted link and pasted reply: one link on each side', async () => {
    const host = await open('host');
    expect(host.qr).toBe(true);
    const link = await host.code('pair.shareLink'); // no Web Share here: it copies
    expect(link).toMatch(/^https:\/\/game\.example\/#join=[A-Za-z0-9_-]+$/);
    expect(host.has('pair.copied')).toBe(true);
    const guest = await open('guest');
    expect(guest.has('pair.enter')).toBe(true);
    await guest.paste(link, 'pair.useInvitation');
    await guest.join();
    expect(guest.qr).toBe(true);
    const reply = await guest.code('pair.shareReply');
    expect(reply).toMatch(/^[A-Za-z0-9_-]+$/);
    await host.paste(reply, 'pair.useReply');
    await pass(OFFER_LIFE * 60_000);
    expect([host, guest].map((s) => s.links.length)).toEqual([1, 1]);
    const got = vi.fn();
    guest.links[0].onMessage(got);
    host.links[0].send({ hello: 1 });
    await pass(20);
    expect(got).toHaveBeenCalledExactlyOnceWith({ hello: 1 });
  });

  it('by camera on both sides, turned off after the scan', async () => {
    const host = await open('host');
    const guest = await open('guest');
    expect(camera).toHaveBeenCalledOnce(); // the host's, for its invitation
    seen = [await host.code('pair.shareLink')];
    await guest.click('pair.scanInvitation');
    expect(camera).toHaveBeenLastCalledWith({ audio: false, video: { facingMode: { ideal: 'environment' } } });
    await pass(400);
    expect(off()).toBe(true);
    await guest.join();
    seen = [await guest.code('pair.shareReply')];
    await host.click('pair.scanReply');
    await pass(400);
    expect(off()).toBe(true);
    expect(tracks).toHaveLength(4); // on each side one for the code and one for the scan
    expect([host, guest].map((s) => s.links.length)).toEqual([1, 1]);
  });

  it('by an opened link: the reply only after Join, and nothing is contacted before', async () => {
    const host = await open('host');
    const link = await host.code('pair.shareLink');
    const made = net.peers.length;
    const guest = await open('guest', link.split('#join=')[1]);
    await pass(60_000);
    expect(guest.has('pair.confirm')).toBe(true);
    expect(net.peers).toHaveLength(made);
    await guest.join();
    expect(net.peers).toHaveLength(made + 1);
    expect(guest.has('pair.showReply')).toBe(true);
  });

  it('a pasted or scanned invitation is asked about too', async () => {
    const host = await open('host');
    const link = await host.code('pair.shareLink');
    const made = net.peers.length;
    const pasted = await open('guest');
    await pasted.paste(link, 'pair.useInvitation');
    const scanned = await open('guest');
    seen = [link];
    await scanned.click('pair.scanInvitation');
    await pass(400);
    expect(off()).toBe(true);
    for (const guest of [pasted, scanned]) expect(guest.has('pair.confirm')).toBe(true);
    expect(net.peers).toHaveLength(made);
  });

  it('Cancel takes the invitation out of the address and leaves', async () => {
    const host = await open('host');
    const code = (await host.code('pair.shareLink')).split('#join=')[1];
    const made = net.peers.length;
    const replaceState = vi.fn();
    vi.stubGlobal('window', {
      location: { href: `https://game.example/?seed=4#join=${code}`, pathname: '/', search: '?seed=4', hash: `#join=${code}` },
      history: { state: null, replaceState },
    });
    const leave = vi.fn();
    const guest = await open('guest', code, leave);
    await guest.click('pair.cancel');
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/?seed=4');
    expect(leave).toHaveBeenCalledOnce();
    expect(net.peers).toHaveLength(made);
  });

  it('says what pairing gives away, to the host and before joining, in every language', async () => {
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      const host = new Screen('host');
      screens.push(host);
      expect(host.has('pair.making')).toBe(true);
      expect(host.has('pair.privacy')).toBe(true);
      await pass(20);
      expect(host.qr).toBe(true);
      expect(host.has('pair.privacy')).toBe(true);
      const guest = await open('guest', (await host.code('pair.shareLink')).split('#join=')[1]);
      expect(guest.has('pair.confirm')).toBe(true);
      expect(guest.has('pair.privacy')).toBe(true);
      expect(TABLES[lang]['pair.privacy']).toContain('STUN');
    }
  });

  it('shares where the browser can, and copies when that fails but not when the player says no', async () => {
    const share = vi.fn(async (_data: ShareData) => {});
    navigate({ share });
    const host = await open('host');
    await host.click('pair.shareLink');
    expect(share.mock.calls[0][0]).toMatchObject({ url: expect.stringContaining('#join=') });
    expect(copied).toBe('');
    share.mockRejectedValueOnce(Object.assign(new Error(), { name: 'AbortError' }));
    await host.click('pair.shareLink');
    expect(copied).toBe('');
    share.mockRejectedValueOnce(new Error());
    await host.click('pair.shareLink');
    expect(copied).toContain('#join=');
    const guest = await open('guest', copied);
    await guest.join();
    await guest.click('pair.shareReply');
    expect(Object.keys(share.mock.lastCall![0])).toEqual(['text']); // no link: it would open a new page
  });
});

describe('what goes wrong', () => {
  const other = (role: Role, build?: string): string => {
    const made: Signal = {
      role, id: 5, ufrag: 'abcd', pwd: 'a'.repeat(24), fingerprint: new Uint8Array(32),
      candidates: [{ type: 'host', kind: 'v4', address: '10.0.0.1', port: 5 }],
    };
    return encodeSignal(made, build);
  };

  it('a wrong code: says so, and the right one still works', async () => {
    const host = await open('host');
    const link = await host.code('pair.shareLink');
    const guest = await open('guest');
    for (const [text, key] of [
      ['nonsense', 'pair.fail.invitation'], [other('guest'), 'pair.fail.invitation'], [other('host', 'v9'), 'pair.fail.version'],
    ] as const) {
      await guest.paste(text, 'pair.useInvitation');
      expect(guest.has(key), key).toBe(true);
    }
    await guest.paste(link, 'pair.useInvitation');
    await guest.join();
    const reply = await guest.code('pair.shareReply');
    for (const [text, key] of [
      ['nonsense', 'pair.fail.reply'], [link, 'pair.fail.reply'], [other('guest', 'v9'), 'pair.fail.version'],
      [other('guest'), 'pair.fail.mismatch'],
    ] as const) {
      await host.paste(text, 'pair.useReply');
      expect(host.has(key), key).toBe(true);
      expect(host.qr).toBe(true);
    }
    await host.paste(reply, 'pair.useReply');
    expect([host, guest].map((s) => s.links.length)).toEqual([1, 1]);
  });

  it('a wrong code before the camera: it says so and goes on looking', async () => {
    const guest = await open('guest');
    seen = ['https://example.com/menu'];
    await guest.click('pair.scanInvitation');
    await pass(1000);
    expect(guest.has('pair.fail.invitation')).toBe(true);
    expect(off()).toBe(false);
    seen = [other('host')];
    await pass(300);
    expect(off()).toBe(true);
    await guest.join();
    expect(guest.has('pair.showReply')).toBe(true);
  });

  it('no way to the other device: the host starts again with a new invitation, the guest with a new reply', async () => {
    net.reachable = false;
    const host = await open('host');
    const first = await host.code('pair.shareLink');
    const guest = await open('guest', first.split('#join=')[1]);
    await guest.join();
    const reply = await guest.code('pair.shareReply');
    await host.paste(reply, 'pair.useReply');
    await pass(JOIN_LIMIT * 1000);
    expect(host.has('pair.fail.connect')).toBe(true);
    expect(guest.has('pair.showReply')).toBe(true);
    expect(guest.qr).toBe(true);
    await guest.click('pair.newReply');
    expect(await guest.code('pair.shareReply')).not.toBe(reply);
    await host.click('pair.again');
    const second = await host.code('pair.shareLink');
    expect((decodeSignal(second.split('#join=')[1]) as Signal).id).not.toBe((decodeSignal(first.split('#join=')[1]) as Signal).id);
  });

  it('no answer within the time: the same, and an old invitation is given up', async () => {
    const host = await open('host');
    await host.paste(other('guest'), 'pair.useReply');
    const { id } = decodeSignal((await host.code('pair.shareLink')).split('#join=')[1]) as Signal;
    const lost = encodeSignal({ ...(decodeSignal(other('guest')) as Signal), id });
    await host.paste(lost, 'pair.useReply');
    expect(host.has('pair.joining')).toBe(true);
    expect(JOIN_LIMIT).toBe(60);
    await pass(JOIN_LIMIT * 1000 - 100);
    expect(host.has('pair.joining')).toBe(true);
    await pass(100);
    expect(host.has('pair.fail.connect')).toBe(true);
    await host.click('pair.again');
    expect(host.has('pair.showInvitation')).toBe(true);
    await pass(OFFER_LIFE * 60_000);
    expect(host.has('pair.fail.stale')).toBe(true);
    expect(net.peers.every((p) => p.connectionState === 'closed')).toBe(true);
    await host.click('pair.again');
    expect(host.qr).toBe(true);
  });

  it('a reply the host never uses: given up after three minutes, while the invitation lasts five, with a way to begin again', async () => {
    expect([OFFER_LIFE, REPLY_LIFE]).toEqual([5, 3]);
    const host = await open('host');
    for (const text of ['good for 5 minutes', 'within 3 minutes']) expect(host.text).toContain(text);
    const guest = await open('guest', other('host'));
    await guest.join();
    expect(guest.text).toContain('within 3 minutes');
    await pass(179_000);
    expect(guest.has('pair.showReply')).toBe(true);
    await pass(1000);
    expect(host.has('pair.showInvitation')).toBe(true);
    expect(guest.has('pair.fail.replyStale')).toBe(true);
    expect(guest.qr).toBe(false);
    await pass(119_900);
    expect(host.has('pair.showInvitation')).toBe(true);
    await pass(100);
    expect(host.has('pair.fail.stale')).toBe(true);
    expect(net.peers.every((p) => p.connectionState === 'closed')).toBe(true);
    await guest.click('pair.again');
    expect(guest.find('pair.scanInvitation')).toBeDefined();
    expect(guest.find('pair.useInvitation')).toBeDefined();
  });

  it('no address, or a browser that cannot connect at all', async () => {
    net.candidates = [];
    const host = await open('host');
    expect(host.has('pair.fail.connect')).toBe(true);
    vi.stubGlobal('RTCPeerConnection', undefined);
    await host.click('pair.again');
    expect(host.has('pair.fail.unsupported')).toBe(true);
    expect(host.find('pair.again')).toBeDefined();
  });

  it('no clipboard: the text is there to be copied by hand', async () => {
    navigate({ clipboard: undefined });
    const host = await open('host');
    await host.click('pair.shareLink');
    expect(host.has('pair.copyByHand')).toBe(true);
    expect(host.root.all((n) => n.tag === 'textarea')[0].value).toContain('#join=');
  });
});

describe('the camera', () => {
  it('refused, missing, or without a reader: it says so, and pasting is there', async () => {
    const refuse = async () => Promise.reject(new DOMException('', 'NotAllowedError'));
    for (const broken of [
      () => camera.mockImplementationOnce(refuse), () => navigate({ mediaDevices: undefined }),
    ]) {
      const guest = await open('guest');
      broken();
      await guest.click('pair.scanInvitation');
      expect(guest.has('pair.fail.camera')).toBe(true);
      expect(guest.find('pair.useInvitation')).toBeDefined();
      expect(guest.find('pair.reload')).toBeUndefined();
    }
  });

  it('the reader cannot be loaded: it says so, with a button that loads the page again', async () => {
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { href: 'https://game.example/', reload } });
    decoder.fails = true;
    const guest = await open('guest');
    await guest.click('pair.scanInvitation');
    expect(guest.has('pair.fail.reader')).toBe(true);
    expect(guest.find('pair.useInvitation')).toBeDefined();
    expect(off()).toBe(true); // there was a picture but no reader
    await guest.click('pair.reload');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('is off once closed, left or hidden, and when permission comes too late', async () => {
    const ends: ((s: Screen) => unknown)[] = [
      (s) => s.click('pair.closeCamera'),
      (s) => s.pairing.stop(),
      () => {
        page.hidden = true;
        page.dispatchEvent(new Event('visibilitychange'));
      },
    ];
    for (const end of ends) {
      page.hidden = false;
      const guest = await open('guest');
      await guest.click('pair.scanInvitation');
      expect(off()).toBe(false);
      await end(guest);
      expect(off()).toBe(true);
    }
    page.hidden = false;
    let allow = (_: unknown) => {};
    camera.mockImplementationOnce(() => new Promise((resolve) => (allow = resolve)));
    const guest = await open('guest');
    await guest.click('pair.scanInvitation');
    guest.pairing.stop();
    const track = { stop: vi.fn(), addEventListener: () => {} };
    allow({ getTracks: () => [track] });
    await pass(10);
    expect(track.stop).toHaveBeenCalled();
  });

  it('uses the reader of the browser when it knows QR codes, and loads ours only otherwise', async () => {
    const native = (formats: string[]) => vi.stubGlobal('BarcodeDetector', class {
      static getSupportedFormats = async () => formats;
      detect = async () => [];
    });
    native(['qr_code']);
    await (await open('guest')).click('pair.scanInvitation');
    expect(decoder.loaded).toBe(0);
    native(['ean_13']);
    const guest = await open('guest');
    expect(decoder.loaded).toBe(1); // ahead of any scan, when the screen is made
    await guest.click('pair.scanInvitation');
    expect(decoder.loaded).toBe(2);
  });
});

describe('the camera for the sake of the connection', () => {
  const invitation = async () => (await (await open('host')).code('pair.shareLink')).split('#join=')[1];

  it('is on before there is a connection and until all addresses are found, once for each code', async () => {
    const host = new Screen('host');
    screens.push(host);
    expect(host.has('pair.whyCamera')).toBe(true);
    await pass(20);
    expect(net.log).toEqual(['camera', 'peer', 'offer', 'gathered', 'off']);
    expect(camera).toHaveBeenLastCalledWith(expect.objectContaining({ audio: false }));
    const guest = await open('guest', (await host.code('pair.shareLink')).split('#join=')[1]);
    net.log = [];
    await guest.join();
    const once = ['camera', 'peer', 'answer', 'gathered', 'off'];
    expect(net.log).toEqual(once);
    net.all('failed');
    net.log = [];
    await guest.click('pair.newReply');
    expect(net.log).toEqual(once);
  });

  it('is not touched, nor is any connection made, before Join, which says why it will be', async () => {
    const code = await invitation();
    net.log = [];
    const guest = await open('guest', code);
    await pass(60_000);
    expect(guest.has('pair.whyCamera')).toBe(true);
    expect(net.log).toEqual([]);
  });

  it('refused, missing or never answered: there is a code all the same', async () => {
    camera.mockImplementation(async () => Promise.reject(new DOMException('', 'NotAllowedError')));
    const guest = await open('guest', await invitation());
    await guest.join();
    expect(guest.has('pair.showReply')).toBe(true);
    expect(camera).toHaveBeenCalledTimes(2);
    navigate({ mediaDevices: undefined });
    expect((await open('host')).qr).toBe(true);

    let allow = (_: unknown) => {};
    camera.mockImplementation(() => new Promise((resolve) => (allow = resolve)));
    navigate();
    const host = await open('host');
    await pass(ASK_LIMIT - 100);
    expect(host.has('pair.making')).toBe(true);
    await pass(200);
    expect(host.qr).toBe(true);
    const track = { stop: vi.fn() };
    allow({ getTracks: () => [track] });
    await pass(10);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('is off at once when the player leaves, and a late yes makes no connection', async () => {
    net.completes = false;
    const host = await open('host');
    expect(off()).toBe(false);
    host.pairing.stop();
    expect(off()).toBe(true);

    let allow = (_: unknown) => {};
    camera.mockImplementationOnce(() => new Promise((resolve) => (allow = resolve)));
    const next = await open('host');
    const made = net.peers.length;
    next.pairing.stop();
    const track = { stop: vi.fn() };
    allow({ getTracks: () => [track] });
    await pass(10);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(net.peers).toHaveLength(made);
  });

  it('is not asked for by a browser that cannot connect at all', async () => {
    vi.stubGlobal('RTCPeerConnection', undefined);
    expect((await open('host')).has('pair.fail.unsupported')).toBe(true);
    expect(camera).not.toHaveBeenCalled();
  });
});

describe('what a failed connection says', () => {
  const STEPS = ['pair.step.android', 'pair.step.camera', 'pair.step.vpn', 'pair.step.wifi', 'pair.step.open'] as const;
  const HIDDEN = ['a=candidate:1 1 udp 2113937151 3f2504e0-4f89-41d3-9a0c-0305e82c3301.local 54321 typ host generation 0'];

  it('the kinds of addresses on both sides, the states and the camera, but no address', async () => {
    net.reachable = false;
    net.candidates = [...HOME, HOME[0].replace('192.168.1.23', '100.101.102.103')];
    const host = await open('host');
    const link = await host.code('pair.shareLink');
    net.candidates = HIDDEN;
    camera.mockImplementationOnce(async () => Promise.reject(new DOMException('', 'NotAllowedError')));
    const guest = await open('guest', link.split('#join=')[1]);
    await guest.join();
    await host.paste(await guest.code('pair.shareReply'), 'pair.useReply');
    await pass(OFFER_LIFE * 60_000);
    const all = 'local addresses 3 real, 0 hidden; public address: yes; IPv4: yes; IPv6: yes\nVPN-range addresses: 1';
    const few = 'local addresses 0 real, 1 hidden; public address: no; IPv4: no; IPv6: no\nVPN-range addresses: 0';
    for (const [screen, here, there, allowed] of [[host, all, few, 'yes'], [guest, few, all, 'no']] as const) {
      const details = screen.root.all((n) => n.className === 'raf-details')[0].textContent;
      expect(details).toContain(`This phone: ${here}`);
      expect(details).toContain(`Other phone: ${there}`);
      expect(details).toContain(`ICE: failed; connection: failed; camera allowed: ${allowed}`);
      // the build's own version number is three numbers too, and no address
      expect(screen.text.replaceAll(__BUILD_VERSION__, '')).not.toMatch(/\d+\.\d+\.\d+|[0-9a-f]+:[0-9a-f:]+:|\.local/i);
      for (const step of STEPS) expect(screen.has(step), step).toBe(true);
    }
    await host.click('pair.again');
    expect(host.root.all((n) => n.className === 'raf-details')).toEqual([]);
  });

  /** A guest that shows its reply, whose own try has failed after 15 s, and that has been told after 60 s. */
  async function waiting(): Promise<[Screen, Screen]> {
    const host = await open('host');
    const guest = await open('guest', (await host.code('pair.shareLink')).split('#join=')[1]);
    await guest.join();
    const before = guest.text;
    await pass(15_000);
    net.peers.at(-1)!.change('failed');
    await pass(0);
    guest.draw();
    expect(guest.text).toBe(before); // no notice and no details
    await pass(GUEST_NOTICE * 1000 - 15_100);
    expect(guest.text).toBe(before);
    await pass(100);
    expect(guest.has('pair.late')).toBe(true);
    expect(guest.has('pair.showReply')).toBe(true);
    expect(guest.text).toContain('stats at 15.0 s:');
    return [host, guest];
  }

  it('when the guest has given up by itself: the reply stays, with a way to a new one', async () => {
    const [, guest] = await waiting();
    expect(guest.qr).toBe(true);
    expect(guest.has('pair.showReply')).toBe(true);
    for (const key of ['pair.shareReply', 'pair.newReply'] as const) expect(guest.find(key), key).toBeDefined();
    const reply = await guest.code('pair.shareReply');
    expect(guest.has('pair.copied')).toBe(true);
    await guest.click('pair.newReply');
    expect(await guest.code('pair.shareReply')).not.toBe(reply);
  });

  /** The places of these in the text of the screen, which is in document order. */
  const places = (screen: Screen, keys: MessageKey[]) => keys.map((key) => screen.text.indexOf(t(key, { reply: REPLY_LIFE })));

  it('first of all that the guest could not reach the host, with what to do, before the details and the rest', async () => {
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      const [, guest] = await waiting();
      const notice = guest.root.all((n) => n.className.includes('raf-late'));
      expect(notice.map((n) => n.textContent)).toEqual([t('pair.late')]);
      const buttons = guest.root.all((n) => n.tag === 'button').map((n) => n.textContent);
      expect(buttons.slice(0, 3)).toEqual([t('pair.newInvitation'), t('pair.newReply'), t('pair.detail.copy')]);
      expect(buttons.filter((text) => text === t('pair.newReply'))).toHaveLength(1);
      const order = places(guest, ['pair.late', 'pair.detail.copy', 'pair.step.android', 'pair.detail.title', 'pair.showReply', 'pair.shareReply']);
      expect(order[0]).toBeGreaterThanOrEqual(0);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
  });

  it('and scrolls up to it once, not while the player is scrolling', async () => {
    const side = (screen: Screen) => screen.root.all((n) => n.className === 'raf-pair-side')[0] as Node & { scrollTop: number };
    const join = async () => {
      const guest = await open('guest', (await (await open('host')).code('pair.shareLink')).split('#join=')[1]);
      await guest.join();
      side(guest).scrollTop = 300;
      return guest;
    };
    const guest = await join();
    await pass(GUEST_NOTICE * 1000);
    expect(guest.has('pair.late')).toBe(true);
    expect(side(guest).scrollTop).toBe(0);
    side(guest).scrollTop = 120;
    net.peers.at(-1)!.change('failed');
    await guest.click('pair.detail.copy');
    expect(side(guest).scrollTop).toBe(120);

    const busy = await join();
    const text = side(busy);
    await pass(GUEST_NOTICE * 1000 - 100);
    text.dispatchEvent(new Event('scroll'));
    await pass(STILL - 100);
    expect(side(busy)).toBe(text); // not even drawn anew
    text.dispatchEvent(new Event('scroll'));
    await pass(200);
    expect(text.scrollTop).toBe(300);
    await pass(STILL);
    expect(busy.has('pair.late')).toBe(true);
    expect(side(busy).scrollTop).toBe(0);
  });

  it('what to do before the advice and the details, once it is over', async () => {
    const failing = await open('host');
    net.peers.at(-1)!.change('failed');
    await pass(0);
    const late = await open('guest', (await (await open('host')).code('pair.shareLink')).split('#join=')[1]);
    await late.join();
    await pass(OFFER_LIFE * 60_000);
    for (const [screen, message] of [[failing, 'pair.fail.connect'], [late, 'pair.fail.replyStale']] as const) {
      const order = places(screen, [message, 'pair.again', 'pair.detail.copy', ...STEPS, 'pair.detail.title']);
      expect(order[0]).toBeGreaterThanOrEqual(0);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
  });

  it('nothing when the link opens within the minute, though the browser had given up', async () => {
    const host = await open('host');
    const guest = await open('guest', (await host.code('pair.shareLink')).split('#join=')[1]);
    await guest.join();
    const reply = await guest.code('pair.shareReply');
    await pass(15_000);
    net.peers.at(-1)!.change('failed');
    await pass(30_000);
    await host.paste(reply, 'pair.useReply');
    await pass(OFFER_LIFE * 60_000);
    expect([host, guest].map((s) => s.links.length)).toEqual([1, 1]);
    expect(guest.has('pair.late')).toBe(false);
  });

  it('after a minute also when the browser has not given up, with how things stand', async () => {
    const guest = await open('guest', (await (await open('host')).code('pair.shareLink')).split('#join=')[1]);
    await guest.join();
    await pass(GUEST_NOTICE * 1000);
    expect(guest.has('pair.late')).toBe(true);
    expect(guest.text).toContain('ICE: new; connection: new');
    expect(guest.text).toContain('stats at 60.0 s:');
    net.peers.at(-1)!.change('failed');
    await pass(OFFER_LIFE * 60_000);
    expect(guest.has('pair.fail.replyStale')).toBe(true);
    expect(guest.text).toContain('ICE: failed; connection: failed');
  });

  it('nothing at all when the host still comes after that', async () => {
    const [host, guest] = await waiting();
    const reply = await guest.code('pair.shareReply');
    await pass(90_000);
    await host.paste(reply, 'pair.useReply');
    await pass(OFFER_LIFE * 60_000);
    expect([host, guest].map((s) => s.links.length)).toEqual([1, 1]);
    expect(guest.has('pair.fail.replyStale')).toBe(false);
  });

  it('when the reply expires, how the guest\'s try had failed and what to do', async () => {
    const [, guest] = await waiting();
    await pass((REPLY_LIFE * 60 - GUEST_NOTICE - 1) * 1000);
    expect(guest.has('pair.showReply')).toBe(true);
    await pass(1000);
    expect(guest.has('pair.fail.replyStale')).toBe(true);
    expect(guest.text).toContain('ICE: failed; connection: failed');
    for (const at of ['15.0', '180.0']) expect(guest.text).toContain(`stats at ${at} s:`);
    for (const step of STEPS) expect(guest.has(step), step).toBe(true);
    await guest.click('pair.again');
    expect(guest.has('pair.enter')).toBe(true);
    expect(guest.root.all((n) => n.className === 'raf-details')).toEqual([]);
  });

  it('asks the browser before it closes the connection, and says the rest when that does not work', async () => {
    const asked: string[] = [];
    net.reachable = false;
    for (const stats of [
      async () => [],
      () => new Promise<object[]>(() => {}),
      async () => Promise.reject(new Error()),
    ]) {
      net.stats = stats;
      const host = await open('host');
      const peer = net.peers.at(-1)!;
      const { getStats } = peer;
      peer.getStats = () => (asked.push(peer.connectionState), getStats());
      const guest = await open('guest', (await host.code('pair.shareLink')).split('#join=')[1]);
      await guest.join();
      await host.paste(await guest.code('pair.shareReply'), 'pair.useReply');
      await pass(JOIN_LIMIT * 1000);
      expect(host.has('pair.fail.connect')).toBe(true);
      expect(host.text).toContain('This phone: local addresses 2 real');
      await pass(STATS_LIMIT);
      expect(host.text).toMatch(/stats at 0\.\d s:[^]*stats at 60\.\d s:/);
      expect(peer.connectionState).toBe('closed');
      expect(asked.at(-1)).toBe('failed');
    }
    expect(asked).not.toContain('closed');
  });

  /** A host that has used a reply 200 ms or less ago, and whose guest cannot be reached yet. */
  async function joining(): Promise<[Screen, FakePeer]> {
    const host = await open('host');
    const peer = net.peers.at(-1)!;
    const { id } = decodeSignal((await host.code('pair.shareLink')).split('#join=')[1]) as Signal;
    await host.paste(encodeSignal({
      role: 'guest', id, ufrag: 'abcd', pwd: 'a'.repeat(24), fingerprint: new Uint8Array(32),
      candidates: [{ type: 'host', kind: 'v4', address: '10.0.0.1', port: 5 }],
    }), 'pair.useReply');
    await pass(15_000);
    peer.change('failed');
    await pass(0);
    expect(host.has('pair.joining')).toBe(true);
    expect(host.find('pair.useReply')).toBeUndefined(); // one reply at a time
    expect(host.root.all((n) => n.className === 'raf-details')).toEqual([]);
    expect(peer.connectionState).toBe('failed'); // and not closed
    return [host, peer];
  }

  it('nothing on the host either while the two may still meet, though its browser has given up', async () => {
    const [host, peer] = await joining();
    await pass(25_000);
    peer.channel.start();
    await pass(JOIN_LIMIT * 1000);
    expect(host.links).toHaveLength(1);
    expect(host.has('pair.fail.connect')).toBe(false);
  });

  it('on the host after the full minute, with how it had failed; then nobody asks the browser any more', async () => {
    let asked = 0;
    net.stats = async () => (asked++, []);
    const [host, peer] = await joining();
    peer.change('disconnected');
    peer.change('failed');
    await pass(JOIN_LIMIT * 1000 - 15_100);
    expect(host.has('pair.joining')).toBe(true);
    await pass(100);
    expect(host.has('pair.fail.connect')).toBe(true);
    expect(host.text).toContain('ICE: failed; connection: failed');
    expect(host.text).toMatch(/stats at 15\.\d s:[^]*stats at 60\.\d s:/);
    expect(peer.connectionState).toBe('closed');
    const before = asked;
    expect(before).toBeGreaterThan(50); // it went on after the failure
    await pass(OFFER_LIFE * 60_000);
    expect(asked).toBe(before);
  });

  it('that a new reply is no use once the host has used one: it belongs to another invitation', async () => {
    net.reachable = false;
    const host = await open('host');
    const guest = await open('guest', (await host.code('pair.shareLink')).split('#join=')[1]);
    await guest.join();
    await host.paste(await guest.code('pair.shareReply'), 'pair.useReply');
    await pass(JOIN_LIMIT * 1000);
    expect(guest.has('pair.late')).toBe(true);
    await host.click('pair.again');
    await guest.click('pair.newReply');
    await host.paste(await guest.code('pair.shareReply'), 'pair.useReply');
    expect(host.has('pair.fail.mismatch')).toBe(true);
    await pass(GUEST_NOTICE * 1000);
    await guest.click('pair.newInvitation');
    expect(guest.has('pair.enter')).toBe(true);
  });

  it('at once when the other side has closed the channel: there is nothing more to wait for', async () => {
    const [host, hosting] = await joining();
    const [, guest] = await waiting();
    for (const [screen, peer] of [[host, hosting], [guest, net.peers.at(-1)!]] as const) {
      peer.channel.end();
      expect(screen.has('pair.fail.connect')).toBe(true);
      await pass(0);
      expect(peer.connectionState).toBe('closed');
    }
  });

  it('can be copied as it is shown, or by hand', async () => {
    navigate({ userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/143.0.0.0 Mobile Safari/537.36' });
    const [, guest] = await waiting();
    const shown = () => guest.root.all((n) => n.className === 'raf-details')[0].textContent;
    expect(shown()).toContain('Chrome/143.0 Safari/537.36 Android 16');
    expect(shown()).toMatch(/build .+, rules [0-9a-f]{8}\n/);
    expect(await guest.code('pair.detail.copy')).toBe(shown());
    expect(guest.has('pair.detail.copied')).toBe(true);
    navigate({ clipboard: undefined });
    await guest.click('pair.detail.copy');
    expect(guest.has('pair.copyByHand')).toBe(true);
    expect(guest.has('pair.showReply')).toBe(true);
  });

  it('nothing of the other phone when its code never came, and no advice for other faults', async () => {
    net.candidates = [];
    const host = await open('host');
    expect(host.has('pair.fail.connect')).toBe(true);
    expect(host.text).toContain('Other phone: no code received');
    net.candidates = HIDDEN;
    await host.click('pair.again');
    await pass(OFFER_LIFE * 60_000);
    expect(host.has('pair.fail.stale')).toBe(true);
    for (const step of STEPS) expect(host.has(step), step).toBe(false);
  });
});

describe('the time that is left', () => {
  /** A guest with its reply, and the host it is for. */
  async function both(): Promise<{ host: Screen; guest: Screen; reply: string; peers: FakePeer[] }> {
    const host = await open('host');
    const guest = await open('guest', (await host.code('pair.shareLink')).split('#join=')[1]);
    await guest.join();
    return { host, guest, reply: await guest.code('pair.shareReply'), peers: net.peers.slice(-2) };
  }

  it('an expired reply is not shown any more, but a host that has used it gets through for another minute', async () => {
    const { host, guest, reply, peers } = await both();
    await pass(REPLY_LIFE * 60_000);
    expect(guest.has('pair.fail.replyStale')).toBe(true);
    expect(guest.qr).toBe(false);
    await pass(REPLY_GRACE * 1000 - 1000);
    peers[1].change('failed'); // which is not the end
    await host.paste(reply, 'pair.useReply');
    expect([host, guest].map((s) => s.links.length)).toEqual([1, 1]);

    const next = await both();
    await pass((REPLY_LIFE * 60 + REPLY_GRACE) * 1000);
    expect(next.peers[1].connectionState).toBe('closed');
    expect(next.guest.has('pair.fail.replyStale')).toBe(true);

    const left = await both();
    await pass(REPLY_LIFE * 60_000);
    expect(left.peers[1].connectionState).not.toBe('closed');
    await left.guest.click('pair.again');
    expect(left.peers[1].connectionState).toBe('closed');
  });

  it('a link that opens after a sleep past the end is closed, whatever the timers say', async () => {
    const { guest, peers } = await both();
    guest.slept = (REPLY_LIFE * 60 + REPLY_GRACE) * 1000;
    peers[1].channel.start();
    expect(guest.links).toEqual([]);
    expect(guest.has('pair.fail.replyStale')).toBe(true);

    const other = await both();
    net.reachable = false;
    await other.host.paste(other.reply, 'pair.useReply');
    expect(other.host.has('pair.joining')).toBe(true);
    other.host.slept = JOIN_LIMIT * 1000;
    other.peers[0].channel.start();
    expect(other.host.links).toEqual([]);
    expect(other.host.has('pair.fail.connect')).toBe(true);
    await pass(STATS_LIMIT);
    for (const peer of [peers[1], other.peers[0]]) expect(peer.connectionState).toBe('closed');
  });

  it('goes on while either clock of the browser does, and never back', () => {
    const steady = vi.spyOn(performance, 'now').mockReturnValue(5000);
    const clock = createClock();
    vi.setSystemTime(Date.now() + 1000);
    expect(clock()).toBe(1000); // asleep: only the wall clock went on
    vi.setSystemTime(Date.now() - 50_000);
    expect(clock()).toBe(1000);
    steady.mockReturnValue(5300);
    expect(clock()).toBe(1300);
    steady.mockRestore();
  });

  it('a reply that came in time is not lost to the end of the invitation while the browser reads it', async () => {
    const { host, peers: [peer], reply: early } = await both();
    await pass(OFFER_LIFE * 60_000 - 1000);
    const read = peer.setRemoteDescription.bind(peer);
    net.reachable = false;
    peer.setRemoteDescription = async (description) => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      return read(description);
    };
    await host.paste(early, 'pair.useReply');
    await pass(4000);
    expect(host.has('pair.joining')).toBe(true);
    await pass(JOIN_LIMIT * 1000); // which begin when it is read
    expect(host.has('pair.joining')).toBe(true);
    await pass(1000);
    expect(host.has('pair.fail.connect')).toBe(true);
  });

  it('a browser that never finishes reading the reply, or cannot', async () => {
    const slow = await both();
    slow.peers[0].setRemoteDescription = () => new Promise(() => {});
    await slow.host.paste(slow.reply, 'pair.useReply');
    await pass(APPLY_LIMIT * 1000 - 100);
    expect(slow.host.has('pair.joining')).toBe(true);
    await pass(100);
    expect(slow.host.has('pair.fail.connect')).toBe(true);

    const bad = await both();
    bad.peers[0].setRemoteDescription = async () => Promise.reject(new Error());
    await bad.host.paste(bad.reply, 'pair.useReply');
    expect(bad.host.has('pair.fail.connect')).toBe(true);
  });

  it('after a failure the connection is kept for its statistics only: no link, a second at most, less if the player goes on', async () => {
    for (const go of [(s: Screen) => s.click('pair.again'), (s: Screen) => s.pairing.stop(), null]) {
      net.stats = () => new Promise(() => {}); // a browser that never answers
      net.reachable = false;
      const { host, reply, peers: [peer] } = await both();
      await host.paste(reply, 'pair.useReply');
      await pass(JOIN_LIMIT * 1000);
      expect(host.has('pair.fail.connect')).toBe(true);
      expect(peer.connectionState).not.toBe('closed');
      if (go) await go(host);
      else {
        peer.channel.start();
        expect(host.links).toEqual([]);
        expect(peer.channel.readyState).toBe('closing');
        await pass(STATS_LIMIT);
      }
      expect(peer.connectionState).toBe('closed');
    }
  });

  it('nothing goes on when the player leaves during the question for the camera or the search for addresses', async () => {
    camera.mockImplementationOnce(() => new Promise(() => {}));
    const asked = await open('host');
    asked.pairing.stop();
    expect(vi.getTimerCount()).toBe(0);
    net.completes = false;
    const searching = await open('host');
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    searching.pairing.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('asks the browser once more at the failure and never again, and waits one second for it', async () => {
    net.reachable = false;
    // So the samples fall between the seconds, and one would come during the last.
    net.stats = () => new Promise((resolve) => setTimeout(resolve, 5, []));
    const { host, reply, peers: [peer] } = await both();
    await host.paste(reply, 'pair.useReply');
    await pass(JOIN_LIMIT * 1000 - 120); // paste() took 20 ms
    let asked = 0;
    peer.getStats = () => (asked++, new Promise(() => {})); // of the host alone
    await pass(100);
    expect(host.has('pair.fail.connect')).toBe(true);
    await pass(990);
    expect([asked, peer.connectionState === 'closed']).toEqual([1, false]);
    await pass(10);
    expect([asked, peer.connectionState === 'closed']).toEqual([1, true]);
  });
});

describe('the permission Chrome on Android needs', () => {
  const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1';

  it('is told on the invitation, before joining and with the reply, on Android only', async () => {
    expect([ANDROID, IPHONE, ''].map(isAndroid)).toEqual([true, false, false]);
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      expect(t('pair.android')).toContain('Nearby devices');
      for (const userAgent of [ANDROID, IPHONE]) {
        navigate({ userAgent });
        const host = await open('host');
        const guest = await open('guest', (await host.code('pair.shareLink')).split('#join=')[1]);
        const told = [host.has('pair.android'), guest.has('pair.android')];
        await guest.join();
        expect(guest.has('pair.showReply')).toBe(true);
        expect([...told, guest.has('pair.android')]).toEqual(Array(3).fill(userAgent === ANDROID));
      }
    }
  });

  it('comes first of at most five pieces of advice, and stands out on an Android that heard nothing', async () => {
    const pair = (answered?: number, received?: number) => (
      [{ type: 'candidate-pair', requestsSent: 9, responsesReceived: answered, requestsReceived: received }]);
    for (const [userAgent, stats, out] of [
      [ANDROID, pair(0, 0), true], [IPHONE, pair(0, 0), false], [ANDROID, pair(1, 0), false], [ANDROID, pair(0, 1), false],
      [ANDROID, pair(0), false], [ANDROID, pair(undefined, 0), false], [ANDROID, [], false],
    ] as const) {
      navigate({ userAgent });
      net.stats = async () => [...stats];
      const guest = await open('guest', (await (await open('host')).code('pair.shareLink')).split('#join=')[1]);
      await guest.join();
      for (const [seconds, key] of [[GUEST_NOTICE, 'pair.late'], [REPLY_LIFE * 60 - GUEST_NOTICE, 'pair.fail.replyStale']] as const) {
        await pass(seconds * 1000);
        expect(guest.has(key)).toBe(true);
        const items = guest.root.all((n) => n.tag === 'li');
        expect(items.length).toBeLessThanOrEqual(5);
        expect(items[0].textContent).toBe(t('pair.step.android'));
        expect(items.map((n) => n.className === 'raf-notice')).toEqual([out, false, false, false, false]);
      }
    }
  });
});

describe('texts', () => {
  it('are there in every language, each its own', () => {
    const keys = Object.keys(TABLES['zh-TW']).filter((key) => key.startsWith('pair.')) as MessageKey[];
    expect(keys.length).toBeGreaterThan(25);
    for (const key of keys) {
      expect(TABLES['en-US'][key], key).toMatch(/\S/);
      expect(TABLES['zh-TW'][key], key).toMatch(/[\u4e00-\u9fff]/);
    }
  });
});
