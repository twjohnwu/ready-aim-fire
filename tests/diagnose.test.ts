import { describe, expect, it } from 'vitest';
import {
  addressClass, addSample, browserOf, CHANGES_MAX, errorText, inVpnRange, networkLines, PAIRS_MAX, reachOf, sampleOf, SAMPLES_MAX, statsOf, Timeline, traceLines,
  word, type Report, type Sample,
} from '../src/net/diagnose';
import type { Candidate } from '../src/net/signal';

const real: Candidate = { type: 'host', kind: 'v4', address: '192.168.1.23', port: 54321 };
const real6: Candidate = { type: 'host', kind: 'v6', address: '2001:db8::7334', port: 54322 };
const hidden: Candidate = { type: 'host', kind: 'mdns', address: '3f2504e0-4f89-41d3-9a0c-0305e82c3301.local', port: 1 };
const seen: Candidate = { type: 'srflx', kind: 'v4', address: '203.0.113.77', port: 61002 };

const tailscale: Candidate = { type: 'host', kind: 'v4', address: '100.101.102.103', port: 41641 };
const carrier: Candidate = { type: 'srflx', kind: 'v4', address: '100.64.0.1', port: 5 };

describe('the summary of the addresses in a code', () => {
  it.each([
    ['real, hidden and public', [real, real6, hidden, seen], { real: 2, vpn: 0, hidden: 1, public: true, v4: true, v6: true }],
    ['hidden only', [hidden, hidden], { real: 0, vpn: 0, hidden: 2, public: false, v4: false, v6: false }],
    ['one of a VPN', [real, tailscale, carrier], { real: 2, vpn: 1, hidden: 0, public: true, v4: true, v6: false }],
    ['public only', [seen], { real: 0, vpn: 0, hidden: 0, public: true, v4: true, v6: false }],
    ['none', [], { real: 0, vpn: 0, hidden: 0, public: false, v4: false, v6: false }],
  ])('%s: counts and yes or no, never an address', (_name, candidates, reach) => {
    expect(reachOf(candidates)).toEqual(reach);
    expect(JSON.stringify(reachOf(candidates))).not.toMatch(/\d+\.\d+|::|\.local/);
  });
});

describe('the range of a VPN or a phone company', () => {
  it.each([
    ['100.64.0.1', true], ['100.127.255.254', true], ['100.128.0.1', false], ['100.63.255.255', false], ['192.168.1.5', false],
    ['fd7a:115c:a1e0::1', true], ['fe80::1', false], ['2001:db8::1', false], ['fd::1', false],
  ])('%s: %s', (address, inside) => {
    expect(inVpnRange({ kind: address.includes(':') ? 'v6' : 'v4', address })).toBe(inside);
  });

  it('is not told of a hidden address, whatever its name begins with', () => {
    expect(inVpnRange({ kind: 'mdns', address: 'fd7a115c-4f89-41d3-9a0c-0305e82c3301.local' })).toBe(false);
  });
});

/** As Chrome tells it, with everything that must not get out. */
const SECRETS = { usernameFragment: 'aB+/', ufrag: 'aB+/', pwd: 'abcdefghijklmnopqrstuv+/', fingerprint: 'AB:CD:EF:01' };
const entries = [
  { type: 'candidate-pair', id: 'p1', state: 'failed', nominated: false, localCandidateId: 'l1', remoteCandidateId: 'r1',
    requestsSent: 9, responsesReceived: 0, requestsReceived: 0, responsesSent: 0, bytesSent: 0, bytesReceived: 0, ...SECRETS },
  { type: 'candidate-pair', id: 'p2', state: 'succeeded', nominated: true, localCandidateId: 'l2', remoteCandidateId: 'r2',
    requestsSent: 12, responsesReceived: 10, requestsReceived: 5, responsesSent: 4, bytesSent: 1200, bytesReceived: 0 },
  { type: 'local-candidate', id: 'l1', candidateType: 'host', protocol: 'udp', address: '100.101.102.103', port: 54321, ...SECRETS },
  { type: 'local-candidate', id: 'l2', candidateType: 'host', protocol: 'udp', ip: '192.168.1.23', port: 54322 },
  { type: 'remote-candidate', id: 'r1', candidateType: 'host', protocol: 'udp', address: '3f2504e0-4f89-41d3-9a0c-0305e82c3301.local', port: 54323 },
  { type: 'remote-candidate', id: 'r2', candidateType: 'prflx', protocol: 'udp', address: '2001:db8::7334', port: 54324 },
  { type: 'transport', id: 't', dtlsState: 'failed', dtlsRole: 'client', tlsVersion: 'FEFD', iceState: 'connected', iceRole: 'controlled',
    dtlsCipher: 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', selectedCandidatePairId: 'p2', selectedCandidatePairChanges: 1,
    localCertificateId: 'CF:AB:CD', iceLocalUsernameFragment: 'aB+/', ...SECRETS },
  { type: 'certificate', id: 'c', fingerprint: 'AB:CD:EF:01', base64Certificate: 'MIIB' },
  null,
];
const report = (more: Partial<Report> = {}): Report => ({
  here: reachOf([]), there: null, ice: 'disconnected', connection: 'failed', role: 'guest', waited: 26_140, accepts: 0, hidden: false,
  changes: [], missed: 0, samples: [], networks: [], lastPairs: null, stats: [], ...more,
});

describe('the log of a connection', () => {
  it('tells what each pair did, the most active first, and nothing that names a device or opens a connection', () => {
    const timeline = new Timeline();
    timeline.add(0, 'ice', word('ice', 'checking'));
    timeline.add(420, 'ice', word('ice', 'connected'));
    timeline.add(430, 'dtls', word('dtls', 'connecting'));
    timeline.add(25_600, 'dtls', word('dtls', '192.168.1.23'));
    timeline.add(25_600, 'dtls error', errorText({ errorDetail: 'dtls-failure', sentAlert: 40, receivedAlert: null, message: '192.168.1.23' }));
    const { changes } = timeline;
    const samples = [sampleOf(entries, 1000)];
    const networks = networkLines([real, tailscale, hidden, seen], [real6]);
    const lines = traceLines(report({ changes, samples, networks, stats: [{ at: 26_000, stats: statsOf(entries) }] }), ['about']);
    expect(lines).toEqual([
      'about',
      'guest, since the reply was made: 26.1 s',
      'this: host v4-192.168, host v4-cgnat, host name, srflx v4-public',
      'other: host v6-global',
      'same IPv4 /24: none to compare',
      'same IPv6 /64: none to compare',
      'fe80 on both: no',
      'page hidden: never',
      'ice: 0.0 checking, 0.4 connected',
      'dtls: 0.4 connecting, 25.6 ?',
      'dtls error: 25.6 dtls-failure sentAlert 40',
      'second: checks sent/answered received/answered',
      '1.0: 21/10 5/4 dtls failed ice connected',
      'stats at 26.0 s: pairs 2, remote prflx yes',
      'transport: dtls failed, role client, version FEFD, cipher TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256; '
        + 'ice connected, role controlled, selected pair yes, changes 1',
      '#1 succeeded nominated selected host/udp/v4-192.168 > prflx/udp/v6-global: checks sent 12 answered 10, received 5 answered 4, bytes out 1200 in 0',
      '#2 failed host/udp/v4-cgnat > host/udp/name: checks sent 9 answered 0, received 0 answered 0, bytes out 0 in 0',
    ]);
    const text = lines.join('\n');
    for (const secret of [
      /\d+\.\d+\.\d+/, /[0-9a-f]+:[0-9a-f]*:/i, /\.local/, /[0-9a-f]{8}-/i, /5432\d/, /aB\+/, /abcdefgh/, /AB:CD/, /MIIB/,
    ]) {
      expect(JSON.stringify(entries) + '192.168.1.23').toMatch(secret);
      expect(text).not.toMatch(secret);
    }
  });

  it('makes do with entries that lack everything, and with none', () => {
    const bare = statsOf([{ type: 'candidate-pair', id: 1 }, { type: 'transport' }]);
    const host = report({ role: 'host', waited: null, hidden: true, stats: [{ at: 0, stats: bare }, { at: 0, stats: 'missing' }] });
    expect(traceLines(host, [])).toEqual([
      'host, from invitation to reply: none, replies used: 0',
      'page hidden: yes',
      'stats at 0.0 s: pairs 1, remote prflx no',
      'transport: dtls ?, role ?, version ?, cipher ?; ice ?, role ?, selected pair no, changes ?',
      '#1 ? nominated? ?/?/? > ?/?/?: checks sent ? answered ?, received ? answered ?, bytes out ? in ?',
      'stats at 0.0 s: not offered by this browser',
    ]);
    expect(statsOf([])).toEqual({ pairs: [], total: 0, transports: [], prflx: false });
    expect(sampleOf([], 5)).toEqual({ at: 5, checks: [null, null, null, null], dtls: '?', ice: '?' });
    expect([undefined, null, {}, 'x'].map(errorText)).toEqual(['?', '?', '?', '?']);
  });

  it('lets nothing through where a key stands in for a state', () => {
    const key = 'fade'; // a real ufrag could be this
    const wrong = [
      { type: 'candidate-pair', id: 'p', state: key, localCandidateId: 'l', remoteCandidateId: 'r' },
      { type: 'local-candidate', id: 'l', candidateType: key, protocol: key, address: key },
      { type: 'remote-candidate', id: 'r', candidateType: key, protocol: key, foundation: key },
      { type: 'transport', dtlsState: key, dtlsRole: key, tlsVersion: key, dtlsCipher: key, iceState: key, iceRole: key },
    ];
    const timeline = new Timeline();
    timeline.add(0, 'dtls error', errorText({ errorDetail: key, sentAlert: key }));
    timeline.add(0, 'ice', word('ice', key));
    const { changes } = timeline;
    const lines = traceLines(report({ changes, samples: [sampleOf(wrong, 0)], stats: [{ at: 0, stats: statsOf(wrong) }] }), []);
    expect(lines).toContain('dtls error: 0.0 ?');
    expect(lines.join('\n').toLowerCase()).not.toContain(key);
  });

  it('has a limit, which leaves the beginning and the end', () => {
    const timeline = new Timeline();
    for (let at = 0; at < 100; at++) timeline.add(at, 'ice', 'checking');
    expect(timeline.changes).toHaveLength(CHANGES_MAX);
    expect([timeline.changes[0].at, timeline.changes.at(-1)!.at, timeline.missed]).toEqual([0, 99, 100 - CHANGES_MAX]);
    expect(traceLines(report(timeline), []).at(-1)).toBe('changes left out: 76');
    const many = statsOf(Array.from({ length: 30 }, (_, id) => ({ type: 'candidate-pair', id, bytesSent: id })));
    expect(many.pairs).toHaveLength(PAIRS_MAX);
    expect(many.pairs[0].counts[4]).toBe(29);
    expect(many.total).toBe(30);
  });

  it('keeps the seconds in which something changed, spread over the whole time, and every new state', () => {
    const samples: Sample[] = [];
    for (let s = 1; s <= 300; s++) {
      const checks = [s, Math.min(s, 100), 0, 0]; // the answers stop after 100 s
      addSample(samples, { at: s * 1000, checks, dtls: s < 26 ? 'connecting' : 'failed', ice: 'connected' });
      addSample(samples, { at: s * 1000 + 500, checks: [...checks], dtls: s < 26 ? 'connecting' : 'failed', ice: 'connected' });
    }
    expect(samples).toHaveLength(SAMPLES_MAX);
    expect(samples.every((s) => s.at % 1000 === 0)).toBe(true); // nothing had changed in between
    expect([samples[0].at, samples.at(-1)!.at]).toEqual([1000, 300_000]);
    expect(samples.find((s) => s.dtls === 'failed')!.at).toBe(26_000);
    for (let i = 1; i < samples.length; i++) expect(samples[i].at - samples[i - 1].at).toBeLessThan(40_000);
  });

  it('names the browser and the system, no device', () => {
    expect(browserOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1'))
      .toBe('Version/26.2 Safari/604.1 iPhone OS 18_7');
    expect(browserOf('Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'))
      .toBe('Chrome/143.0 Safari/537.36 Android 16');
    expect(browserOf('')).toBe('unknown');
  });
});

describe('the networks of the two devices', () => {
  it.each([
    ['192.168.1.5', 'v4-192.168'], ['192.169.0.1', 'v4-public'], ['10.0.0.1', 'v4-10'], ['11.0.0.1', 'v4-public'],
    ['172.15.0.1', 'v4-public'], ['172.16.0.1', 'v4-172.16'], ['172.31.255.255', 'v4-172.16'], ['172.32.0.1', 'v4-public'],
    ['169.254.1.1', 'v4-link-local'], ['100.63.255.255', 'v4-public'], ['100.64.0.0', 'v4-cgnat'], ['100.128.0.0', 'v4-public'],
    ['203.0.113.77', 'v4-public'], ['fe80::1', 'v6-link-local'], ['FEBF::1%en0', 'v6-link-local'], ['fec0::1', 'v6-global'],
    ['fc00::1', 'v6-ula'], ['fd00::1', 'v6-ula'], ['64:ff9b::c000:201', 'v6-nat64'], ['64:ff9b::192.0.2.1', 'v6-nat64'],
    ['64:ff9b:1::1', 'v6-global'], ['2001:db8::1', 'v6-global'], ['2001:db8:0:0:0:0:0:1', 'v6-global'], [hidden.address, 'name'],
    ['odd', '?'], ['1:2', '?'], ['', '?'],
  ])('%s is %s', (address, name) => {
    expect(addressClass(address)).toBe(name);
  });

  const at = (address: string, type: Candidate['type'] = 'host'): Candidate => (
    { type, kind: address.includes(':') ? 'v6' : 'v4', address, port: 54321 });
  const compared = (here: string[], there: string[] | null) => networkLines(here.map((a) => at(a)), there && there.map((a) => at(a))).slice(2);

  it('are the same or not, or cannot be compared', () => {
    const none = ['same IPv4 /24: none to compare', 'same IPv6 /64: none to compare', 'fe80 on both: no'];
    expect(compared(['192.168.1.5', '2001:db8:1:2::5', 'fe80::1'], ['10.0.0.1', '192.168.1.77', '2001:db8:1:2:0:0:0:9', 'fe80::2'])).toEqual([
      'same IPv4 /24: yes', 'same IPv6 /64: yes', 'fe80 on both: yes',
    ]);
    expect(compared(['192.168.1.5', '2001:db8:1:2::5'], ['192.168.2.5', '2001:db8:1:3::5'])).toEqual([
      'same IPv4 /24: no', 'same IPv6 /64: no', 'fe80 on both: no',
    ]);
    expect(compared(['192.168.1.5'], ['2001:db8::1'])).toEqual(none);
    expect(compared(['fe80::1'], ['fe80::2'])).toEqual([none[0], none[1], 'fe80 on both: yes']);
    expect(compared(['192.168.1.5'], null)).toEqual(none);
    expect(networkLines([], null).slice(0, 2)).toEqual(['this: none', 'other: no code']);
    // What the internet sees is not the own network.
    expect(networkLines([at('203.0.113.7', 'srflx')], [at('203.0.113.8', 'srflx')])[2]).toBe(none[0]);
  });

  it('are told of a pair without addresses by the number in the other code, never by a port', () => {
    const pair = (local: object, remote: object) => statsOf([
      { type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r' },
      { type: 'local-candidate', id: 'l', candidateType: 'host', ...local },
      { type: 'remote-candidate', id: 'r', candidateType: 'host', ...remote },
    ], [real6, tailscale]).pairs.map(({ local: a, remote: b }) => [a.network, b.network])[0];
    expect(pair({ port: real.port }, { port: tailscale.port })).toEqual(['?', '?']);
    expect(pair({ address: '', ip: '10.0.0.1' }, { address: '10.0.0.1', ip: '' })).toEqual(['v4-10', 'v4-10']);
    expect(pair({}, { foundation: '1', candidateType: 'srflx' })).toEqual(['?', '?']);
    expect(pair({ port: 1, foundation: '1' }, { foundation: '1' })).toEqual(['?', 'v6-global']);
    expect(pair({ address: '', port: seen.port }, { foundation: '9' })).toEqual(['?', '?']);
  });
});

describe('the last pairs', () => {
  const { pairs } = statsOf(entries);
  const lastPairs = { at: 25_200, pairs };

  it('are shown when the browser has forgotten them at the end, and only then', () => {
    const empty = { at: 26_400, stats: statsOf([]) };
    const lines = traceLines(report({ lastPairs, stats: [empty] }), []);
    expect(lines.slice(-3)).toEqual([
      'last pairs, at 25.2 s:', expect.stringMatching(/^#1 succeeded .*prflx/), expect.stringMatching(/^#2 failed .*sent 9 answered 0/),
    ]);
    expect(lines.join()).not.toMatch(/\d+\.\d+\.\d+|[0-9a-f]+:[0-9a-f]*:|\.local|5432\d|aB\+/i);
    expect(traceLines(report({ lastPairs, stats: [{ at: 26_400, stats: statsOf(entries) }] }), []).join()).not.toContain('last pairs');
  });

  it('and the totals tell a count of nothing from no count', () => {
    const line = (more: object) => traceLines(report({ samples: [sampleOf([{ type: 'candidate-pair', requestsSent: 9, ...more }], 1000)] }), []).at(-1);
    expect(line({ responsesReceived: 0 })).toBe('1.0: 9/0 ?/? dtls ? ice ?');
    expect(line({ responsesReceived: 0, requestsReceived: 0, responsesSent: 0 })).toBe('1.0: 9/0 0/0 dtls ? ice ?');
  });
});
