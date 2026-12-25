import { describe, expect, it } from 'vitest';
import {
  addSample, browserOf, CHANGES_MAX, errorText, inVpnRange, PAIRS_MAX, reachOf, sampleOf, SAMPLES_MAX, statsOf, Timeline, traceLines,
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
  changes: [], missed: 0, samples: [], stats: [], ...more,
});

describe('the log of a connection', () => {
  it('tells what each pair did, the most active first, and nothing that names a device or opens a connection', () => {
    const timeline = new Timeline();
    timeline.add(0, 'ice', word('checking'));
    timeline.add(420, 'ice', word('connected'));
    timeline.add(430, 'dtls', word('connecting'));
    timeline.add(25_600, 'dtls', word('192.168.1.23'));
    timeline.add(25_600, 'dtls error', errorText({ errorDetail: 'dtls-failure', sentAlert: 40, receivedAlert: null, message: '192.168.1.23' }));
    const { changes } = timeline;
    const samples = [sampleOf(entries, 1000)];
    const lines = traceLines(report({ changes, samples, stats: [{ at: 26_000, stats: statsOf(entries) }] }), ['about']);
    expect(lines).toEqual([
      'about',
      'guest, since the reply was made: 26.1 s',
      'page hidden: never',
      'ice: 0.0 checking, 0.4 connected',
      'dtls: 0.4 connecting, 25.6 ?',
      'dtls error: 25.6 dtls-failure sentAlert 40',
      'second: checks sent/answered received/answered',
      '1.0: 21/10 5/4 dtls failed ice connected',
      'stats at 26.0 s: pairs 2, remote prflx yes',
      'transport: dtls failed, role client, version FEFD, cipher TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256; '
        + 'ice connected, role controlled, selected pair yes, changes 1',
      '#1 succeeded nominated selected host/udp/v4 > prflx/udp/v6: checks sent 12 answered 10, received 5 answered 4, bytes out 1200 in 0',
      '#2 failed host/udp/v4/vpn > host/udp/name: checks sent 9 answered 0, received 0 answered 0, bytes out 0 in 0',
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
