import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmData from 'zxing-wasm/reader/zxing_reader.wasm?url&inline';
import type { Link } from '../src/net/link';
import { createLoopback } from '../src/net/loopback';
import { BROKEN_LIMIT, Dial, GATHER_LIMIT, readCode, STATS_LIMIT, STUN_SERVER } from '../src/net/rtc';
import {
  codeIn, decodeSignal, encodeSignal, invitationLink, readDescription, takeInvitation, writeDescription, type Signal,
} from '../src/net/signal';
import { createDecoder } from '../src/ui/decoder';
import { drawQr } from '../src/ui/qr';
import { FakeNet, HOME } from './fakertc';

const PRINT = Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256);
const HEX = PRINT.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
const signal = (role: Signal['role'], more: Partial<Signal> = {}): Signal => ({
  role, id: 0xdeadbeef, ufrag: 'aB+/', pwd: 'abcdefghijklmnopqrstuv+/', fingerprint: Uint8Array.from(PRINT),
  candidates: [
    { type: 'host', kind: 'v4', address: '192.168.1.23', port: 54321 },
    { type: 'host', kind: 'v6', address: '2001:db8:85a3:0:0:8a2e:370:7334', port: 54322 },
    { type: 'host', kind: 'mdns', address: '3f2504e0-4f89-41d3-9a0c-0305e82c3301.local', port: 1 },
    { type: 'srflx', kind: 'v4', address: '203.0.113.77', port: 65535 },
    { type: 'srflx', kind: 'v6', address: '2001:db8:0:0:0:0:0:1', port: 61003 },
  ],
  ...more,
});

let net: FakeNet;
beforeEach(() => {
  vi.useFakeTimers();
  net = new FakeNet();
  vi.stubGlobal('RTCPeerConnection', net.Peer);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('the code of an invitation or a reply', () => {
  it('comes back as it was', () => {
    for (const role of ['host', 'guest'] as const) {
      const code = encodeSignal(signal(role));
      expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeSignal(code)).toEqual(signal(role));
    }
  });

  it('is refused when damaged, cut short, too long or no code at all', () => {
    const code = encodeSignal(signal('host'));
    for (let n = 0; n < code.length; n++) expect(decodeSignal(code.slice(0, n)), `${n}`).toBe('invalid');
    for (let n = 0; n < code.length - 1; n++) { // the last one also has bits that mean nothing
      const wrong = code.slice(0, n) + (code[n] === 'A' ? 'B' : 'A') + code.slice(n + 1);
      expect(decodeSignal(wrong), `${n}`).toBe('invalid');
    }
    for (const text of ['', 'hello', 'https://example.com', `${code}AAAA`, 'A'.repeat(5000), '條碼', `${code}\n`]) {
      expect(decodeSignal(text), text.slice(0, 20)).toBe('invalid');
    }
  });

  it('is refused when what it says could not come from a browser', () => {
    const bad: Partial<Signal>[] = [
      { ufrag: 'a\r\na' }, { ufrag: 'abc' }, { pwd: 'short' }, { pwd: `${'a'.repeat(22)}\n` }, { candidates: [] },
      { fingerprint: new Uint8Array(31) }, { candidates: Array(7).fill(signal('host').candidates[0]) },
      { candidates: [{ type: 'host', kind: 'v4', address: '10.0.0.1', port: 0 }] },
    ];
    for (const more of bad) expect(decodeSignal(encodeSignal(signal('host', more))), JSON.stringify(more)).toBe('invalid');
  });

  it('names another version of the game, and the wrong one of the two codes', () => {
    const code = encodeSignal(signal('host'), 'v0.1 (aaaaaaa)');
    expect(decodeSignal(code, 'v0.1 (aaaaaaa)')).toEqual(signal('host'));
    expect(decodeSignal(code, 'v0.2 (bbbbbbb)')).toBe('version');
    expect(() => readCode(encodeSignal(signal('host')), 'guest')).toThrow('invalid');
  });

  it('is found in a link, in a message around it, and with line breaks in it', () => {
    const link = invitationLink('https://game.example/raf/?seed=1#x', 'abc-_1');
    expect(link).toBe('https://game.example/raf/#join=abc-_1');
    expect(codeIn(link)).toBe('abc-_1');
    expect(codeIn(`Play with me!\n${link}\nBye`)).toBe('abc-_1');
    expect(codeIn(' abc\n-_1 ')).toBe('abc-_1');
  });

  it('is taken out of the address once read', () => {
    const history = { state: 7, replaceState: vi.fn() };
    const at = (hash: string) => takeInvitation(
      { hash, pathname: '/raf/', search: '?q=low' } as Location, history as unknown as History,
    );
    expect([at(''), at('#other')]).toEqual([null, null]);
    expect(history.replaceState).not.toHaveBeenCalled();
    expect(at('#join=abc')).toBe('abc');
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(7, '', '/raf/?q=low');
  });
});

describe('descriptions', () => {
  it('are rebuilt with all a browser needs', () => {
    for (const [role, type, setup] of [['host', 'offer', 'actpass'], ['guest', 'answer', 'active']] as const) {
      const { type: built, sdp } = writeDescription(signal(role));
      expect(built).toBe(type);
      expect(sdp!.split('\r\n')).toEqual([
        'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0',
        'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:0',
        'a=ice-ufrag:aB+/', 'a=ice-pwd:abcdefghijklmnopqrstuv+/', `a=fingerprint:sha-256 ${HEX}`, `a=setup:${setup}`,
        'a=sctp-port:5000', 'a=max-message-size:262144',
        'a=candidate:1 1 udp 2130706431 192.168.1.23 54321 typ host',
        'a=candidate:2 1 udp 2130706175 2001:db8:85a3:0:0:8a2e:370:7334 54322 typ host',
        'a=candidate:3 1 udp 2130705919 3f2504e0-4f89-41d3-9a0c-0305e82c3301.local 1 typ host',
        'a=candidate:4 1 udp 1694498047 203.0.113.77 65535 typ srflx raddr 0.0.0.0 rport 0',
        'a=candidate:5 1 udp 1694497791 2001:db8:0:0:0:0:0:1 61003 typ srflx raddr :: rport 0',
        'a=end-of-candidates', '',
      ]);
    }
  });

  it('give the same signal when read again, without what is of no use', () => {
    const { sdp } = writeDescription(signal('guest'));
    expect(readDescription(sdp!, 'guest', 0xdeadbeef)).toEqual(signal('guest'));
    const extra = sdp!.replace('a=end-of', ['a=candidate:9 1 tcp 1 10.0.0.1 9 typ host tcptype active',
      'a=candidate:9 1 udp 1 10.0.0.1 9 typ relay raddr 0.0.0.0 rport 0', 'a=candidate:9 1 udp 1 odd.name 9 typ host', 'a=end-of'].join('\r\n'));
    expect(readDescription(extra, 'guest', 0xdeadbeef)!.candidates).toHaveLength(5);
    expect(readDescription(sdp!.replace(/^a=candidate.*\r\n/gm, ''), 'guest', 1)).toBeNull();
  });

  it('keep the real addresses, IPv4 before all, when there are more than fit', () => {
    const name = (n: number) => `3f2504e0-4f89-41d3-9a0c-0305e82c330${n}.local`;
    const line = (address: string, type = 'typ host') => `a=candidate:1 1 udp 1 ${address} 5000 ${type}`;
    const lines = [
      ...[1, 2, 3, 4].map((n) => line(name(n))), line('2001:db8::1'), line('192.168.1.23'),
      ...[1, 2, 3].map((n) => line(`203.0.113.${n}`, 'typ srflx raddr 0.0.0.0 rport 0')),
    ];
    const sdp = writeDescription(signal('host')).sdp!.replace(/(^a=candidate.*\r\n)+/m, `${lines.join('\r\n')}\r\n`);
    expect(readDescription(sdp, 'host', 1)!.candidates.map((c) => c.address)).toEqual([
      '192.168.1.23', '2001:db8::1', name(1), name(2), '203.0.113.1', '203.0.113.2',
    ]);
  });
});

describe('the QR codes', () => {
  const wasmBinary = Uint8Array.from(atob(wasmData.split(',')[1]), (c) => c.charCodeAt(0)).buffer;

  /** What the bundled reader sees of the code, four dots to a square. */
  async function read(text: string): Promise<string[]> {
    await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
    const code = drawQr(text);
    const width = (code.size + 8) * 4;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    for (let i = 0; i < width * width; i++) {
      if (code.get((i % width >> 2) - 4, (i / width >> 2) - 4)) data.fill(0, i * 4, i * 4 + 3);
    }
    const found = await readBarcodes({ data, width, height: width, colorSpace: 'srgb' } as ImageData, { formats: ['QRCode'] });
    return found.map((f) => f.text);
  }

  it('are small enough for a phone, and the bundled reader reads them', async () => {
    vi.useRealTimers();
    const v4 = HOME;
    const v6 = [
      HOME[1], HOME[1].replace('54322', '54323').replace('7334', '7335'),
      'a=candidate:4 1 udp 1686052607 2001:db8::77 61002 typ srflx raddr :: rport 0',
    ];
    const hidden = [
      'a=candidate:1 1 udp 2113937151 3f2504e0-4f89-41d3-9a0c-0305e82c3301.local 54321 typ host generation 0', HOME[3],
    ];
    const sizes: Record<string, number[]> = {};
    for (const [name, lines] of Object.entries({ v4, v6, hidden })) {
      for (const role of ['host', 'guest'] as const) {
        const sdp = writeDescription(signal(role)).sdp!.replace(/(^a=candidate.*\r\n)+/m, `${lines.join('\r\n')}\r\n`);
        const code = encodeSignal(readDescription(sdp, role, 1)!);
        const text = role === 'host' ? invitationLink('https://games.example-voxels.test/raf/', code) : code;
        const version = (drawQr(text).size - 17) / 4;
        sizes[`${name} ${role}`] = [atob(code.replace(/-/g, '+').replace(/_/g, '/')).length, text.length, version];
        expect(version).toBeLessThanOrEqual(11);
        expect(await read(text)).toEqual([text]);
      }
    }
    // payload bytes, characters in the QR code, QR version
    expect(sizes).toMatchInlineSnapshot(`
      {
        "hidden guest": [
          98,
          131,
          8,
        ],
        "hidden host": [
          98,
          175,
          9,
        ],
        "v4 guest": [
          105,
          140,
          8,
        ],
        "v4 host": [
          105,
          184,
          10,
        ],
        "v6 guest": [
          129,
          172,
          9,
        ],
        "v6 host": [
          129,
          216,
          11,
        ],
      }
    `);
  });
});

describe('the bundled reader', () => {
  it('loads its file from the build, never from the CDN its library would use', async () => {
    vi.useRealTimers();
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL) => {
      asked.push(String(url));
      throw new Error('offline');
    });
    await expect(createDecoder()).rejects.toThrow();
    await expect(createDecoder()).rejects.toThrow(); // a failed try is not kept
    expect(asked.length).toBeGreaterThanOrEqual(2);
    for (const url of asked) {
      expect(url).toMatch(/zxing_reader.*\.wasm/);
      expect(url).not.toMatch(/^https?:|jsdelivr/);
    }
  });
});

/** The promises of a Link, whatever carries it. */
describe.each([
  ['the link in memory', async (): Promise<[Link, Link, () => void]> => {
    const all = createLoopback();
    return [all.host, all.guest, all.cut];
  }],
  ['the link between two devices', async (): Promise<[Link, Link, () => void]> => {
    const [host, guest] = await join();
    return [host, guest, () => net.all('failed')];
  }],
])('%s', (_name, open) => {
  it('hands everything over in order, as it was when sent, also what came before the listener', async () => {
    const [a, b] = await open();
    const message = { n: 0 };
    for (; message.n < 5; message.n++) a.send(message);
    await pass(50);
    const got: unknown[] = [];
    b.onMessage((m) => got.push(m));
    expect(got).toEqual([0, 1, 2, 3, 4].map((n) => ({ n })));
    a.send({ n: 'last' });
    b.send({ back: true });
    await pass(50);
    expect(got.at(-1)).toEqual({ n: 'last' });
    const back: unknown[] = [];
    a.onMessage((m) => back.push(m));
    expect(back).toEqual([{ back: true }]);
  });

  it('delivers what was sent before close(), then tells the other side only, once', async () => {
    const [a, b] = await open();
    const told: unknown[] = [];
    a.onClose(() => told.push('a'));
    b.onClose(() => told.push('b'));
    b.onMessage((m) => told.push(m));
    a.send({ t: 'bye' });
    a.close();
    a.close();
    a.send({ t: 'late' });
    await pass(20_000);
    expect(told).toEqual([{ t: 'bye' }, 'b']);
    b.send({ t: 'late' });
    b.close();
    await pass(20_000);
    expect(told).toHaveLength(2);
  });

  it('tells both sides once when it is lost, at once if nobody listened before', async () => {
    const [a, b, cut] = await open();
    const told: string[] = [];
    a.onClose(() => told.push('a'));
    cut();
    await pass(20_000);
    expect(told).toEqual(['a']);
    b.onClose(() => told.push('b'));
    expect(told).toEqual(['a', 'b']);
  });
});

/** Both links of two devices that have exchanged their codes. */
async function join(): Promise<[Link, Link]> {
  const links: Link[] = [];
  const dial = (role: 'host' | 'guest', i: number) => new Dial(role, { onLink: (l) => (links[i] = l), onFail: () => {} });
  const host = dial('host', 0);
  const guest = dial('guest', 1);
  const offer = host.invite();
  await pass(10);
  const reply = guest.reply(readCode(await offer, 'host'));
  await pass(10);
  await host.accept(await reply);
  await pass(20);
  expect(links).toHaveLength(2);
  return links as [Link, Link];
}

describe('the connection between two devices', () => {
  it('uses one ordered, reliable channel and one public server, for the address only', async () => {
    await join();
    for (const { config, channel } of net.peers) {
      expect(config).toEqual({ iceServers: [{ urls: STUN_SERVER }] });
      expect(channel.init).toEqual({ negotiated: true, id: 0, ordered: true });
    }
  });

  it('makes do with the addresses found when the search does not end', async () => {
    net.completes = false;
    const done = vi.fn();
    void new Dial('host', { onLink: () => {}, onFail: () => {} }).invite().then(done);
    await pass(GATHER_LIMIT - 100);
    expect(done).not.toHaveBeenCalled();
    await pass(200);
    expect(decodeSignal(done.mock.calls[0][0])).toMatchObject({ role: 'host', candidates: { length: 3 } });
  });

  it('has failed when the channel closes before it was ever open', async () => {
    const onFail = vi.fn();
    void new Dial('host', { onLink: () => {}, onFail }).invite();
    await pass(10);
    net.peers[0].channel.end();
    expect(onFail).toHaveBeenCalledExactlyOnceWith(true); // for good
    net.peers[0].change('failed');
    expect(onFail).toHaveBeenCalledTimes(1);

    const mayYet = vi.fn();
    void new Dial('host', { onLink: () => {}, onFail: mayYet }).invite();
    await pass(10);
    net.peers[1].change('failed');
    expect(mayYet).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('writes down every change with its time, and how long the reply took', async () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', page);
    const dial = (role: 'host' | 'guest') => new Dial(role, { onLink: () => {}, onFail: () => {} });
    const [host, guest] = [dial('host'), dial('guest')];
    expect(host.report()).toMatchObject({ role: 'host', waited: null, accepts: 0, hidden: false, changes: [], stats: [] });
    const offer = host.invite();
    await pass(10);
    const reply = guest.reply(readCode(await offer, 'host'));
    await pass(1000);
    net.reachable = false;
    net.peers[1].secure('connecting');
    await pass(25_000);
    net.peers[1].secure('failed', { errorDetail: 'dtls-failure', receivedAlert: 40 });
    await host.accept(await reply);
    await pass(10);
    const at = (d: Dial) => d.report().changes.map((c) => `${(c.at / 1000).toFixed(1)} ${c.part} ${c.state}`);
    expect(at(guest)).toEqual([
      '0.0 sctp connecting', '0.0 dtls new', '0.0 gathering complete', '1.0 dtls connecting', '26.0 dtls failed',
      '26.0 dtls error dtls-failure receivedAlert 40', '26.0 ice failed', '26.0 connection failed',
    ]);
    expect(at(host).slice(-2)).toEqual(['26.0 ice failed', '26.0 connection failed']);
    expect(host.report()).toMatchObject({ waited: 26_005, accepts: 1, hidden: false });
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(1000);
    expect(host.report()).toMatchObject({ waited: 26_005, hidden: true });
    expect(at(host).at(-1)).toBe('26.0 page hidden');
    expect(guest.report().waited).toBe(27_005);
    await expect(host.accept(await reply)).rejects.toThrow('connect');
    expect(host.report().accepts).toBe(2);
    guest.close();
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(at(guest).at(-1)).toBe('26.0 page hidden');
    host.close();
  });

  it('asks the browser every second while it tries, up to a limit, and no longer once it is over', async () => {
    let asked = 0;
    net.stats = async () => [{ type: 'candidate-pair', requestsSent: ++asked }];
    const dial = new Dial('host', { onLink: () => {}, onFail: () => {} });
    void dial.invite();
    await pass(3500);
    expect(asked).toBe(3);
    expect(dial.report().samples.map((s) => [s.at, s.checks[0]])).toEqual([[1000, 1], [2000, 2], [3000, 3]]);
    net.stats = async () => (++asked, []); // as Safari after a failure
    await pass(400_000);
    expect(asked).toBe(300);
    expect(dial.report().lastPairs).toMatchObject({ at: 3000, pairs: [{ counts: [3, null, null, null, null, null] }] });
    expect(dial.report().networks.slice(0, 2)).toEqual(['this: host v4-192.168, host v6-global, srflx v4-public', 'other: no code']);
    dial.close();

    asked = 0;
    const given = new Dial('host', { onLink: () => {}, onFail: () => {} });
    void given.invite();
    await pass(1500);
    given.close();
    await join();
    await pass(10_000);
    expect(asked).toBe(1);
  });

  it('asks it as often again once the host has a reply, and never twice at a time', async () => {
    const dials = (['host', 'guest'] as const).map((role) => new Dial(role, { onLink: () => {}, onFail: () => {} }));
    net.reachable = false;
    const offer = dials[0].invite();
    await pass(10);
    const reply = dials[1].reply(readCode(await offer, 'host'));
    await pass(10);
    const code = await reply;
    dials[1].close();
    let asked = 0;
    let answer = () => {};
    net.stats = async () => {
      asked++;
      await new Promise<void>((resolve) => (answer = resolve));
      return [];
    };
    await pass(1000);
    expect(asked).toBe(1); // and it has not answered when the reply comes
    const first = answer;
    net.stats = async () => (asked++, []);
    await dials[0].accept(code);
    first();
    await pass(10_000);
    expect(asked).toBe(11);
    await pass(400_000);
    expect(asked).toBe(301);
    dials[0].close();
  });

  it('gives up the search for addresses at once when closed', async () => {
    net.completes = false;
    const dial = new Dial('host', { onLink: () => {}, onFail: () => {} });
    const code = dial.invite();
    await pass(10);
    dial.close();
    await expect(code).rejects.toThrow('connect');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('tells what the browser knows of the wire, or why it does not, within a time', async () => {
    const dial = new Dial('host', { onLink: () => {}, onFail: () => {} });
    void dial.invite();
    await pass(10);
    net.stats = async () => [{ type: 'candidate-pair', state: 'failed' }];
    expect(await dial.stats()).toMatchObject({ at: 10, stats: { total: 1, pairs: [{ state: 'failed' }] } });
    net.stats = async () => Promise.reject(new Error());
    expect((await dial.stats()).stats).toBe('failed');
    net.stats = () => new Promise(() => {});
    const slow = dial.stats();
    await pass(STATS_LIMIT);
    expect((await slow).stats).toBe('slow');
    Object.assign(net.peers[0], { getStats: undefined });
    expect((await dial.stats()).stats).toBe('missing');
  });

  it('is lost after 8 s of interruption, not before', async () => {
    const [a, b] = await join();
    const lost = [vi.fn(), vi.fn()];
    [a, b].forEach((link, i) => link.onClose(lost[i]));
    net.all('disconnected');
    await pass(BROKEN_LIMIT - 100);
    net.all('connected');
    await pass(BROKEN_LIMIT * 2);
    expect(lost.map((f) => f.mock.calls.length)).toEqual([0, 0]);
    net.all('disconnected');
    await pass(BROKEN_LIMIT - 100);
    expect(lost.map((f) => f.mock.calls.length)).toEqual([0, 0]);
    await pass(200);
    net.all('failed');
    await pass(BROKEN_LIMIT);
    expect(lost.map((f) => f.mock.calls.length)).toEqual([1, 1]);
  });

  it('hands on what is no JSON as nothing, which ends the session', async () => {
    const [, b] = await join();
    const got: unknown[] = [];
    b.onMessage((m) => got.push(m));
    for (const data of ['{', new ArrayBuffer(4)]) net.peers[0].channel.send(data);
    await pass(50);
    expect(got).toEqual([undefined, undefined]);
  });
});
