import { describe, expect, it } from 'vitest';
import { reachOf } from '../src/net/diagnose';
import type { Candidate } from '../src/net/signal';

const real: Candidate = { type: 'host', kind: 'v4', address: '192.168.1.23', port: 54321 };
const real6: Candidate = { type: 'host', kind: 'v6', address: '2001:db8::7334', port: 54322 };
const hidden: Candidate = { type: 'host', kind: 'mdns', address: '3f2504e0-4f89-41d3-9a0c-0305e82c3301.local', port: 1 };
const seen: Candidate = { type: 'srflx', kind: 'v4', address: '203.0.113.77', port: 61002 };

describe('the summary of the addresses in a code', () => {
  it.each([
    ['real, hidden and public', [real, real6, hidden, seen], { real: 2, hidden: 1, public: true, v4: true, v6: true }],
    ['hidden only', [hidden, hidden], { real: 0, hidden: 2, public: false, v4: false, v6: false }],
    ['public only', [seen], { real: 0, hidden: 0, public: true, v4: true, v6: false }],
    ['none', [], { real: 0, hidden: 0, public: false, v4: false, v6: false }],
  ])('%s: counts and yes or no, never an address', (_name, candidates, reach) => {
    expect(reachOf(candidates)).toEqual(reach);
    expect(JSON.stringify(reachOf(candidates))).not.toMatch(/\d+\.\d+|::|\.local/);
  });
});
