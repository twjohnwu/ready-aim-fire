import { describe, expect, it } from 'vitest';
import { inVpnRange, reachOf } from '../src/net/diagnose';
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
