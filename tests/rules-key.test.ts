import { describe, expect, it } from 'vitest';
// @ts-expect-error: a build script, without types
import { projectRulesKey, rulesKey } from '../scripts/rules-key.mjs';
import type { Link } from '../src/net/link';
import { Session } from '../src/net/session';
import { decodeSignal, encodeSignal, type Signal } from '../src/net/signal';

const key = rulesKey as (files: Record<string, string>) => string;

const files = {
  'README.md': 'about\n',
  'src/contract.ts': 'export const MAP_W = 64;\n',
  'src/net/link.ts': 'export {};\n',
  'src/sim/damage.ts': 'export const BASE = 1;\n',
  'src/sim/maps/field.ts': 'export {};\n',
  'src/ui/menus.ts': 'export {};\n',
};

describe('rules key', () => {
  it('is the same for the same files, in whatever order they are listed', () => {
    expect(key(files)).toMatch(/^[0-9a-f]{8}$/);
    expect(key({ ...files })).toBe(key(files));
    expect(key(Object.fromEntries(Object.entries(files).reverse()))).toBe(key(files));
  });

  it('changes with the rules, the net code and the contract', () => {
    for (const path of ['src/contract.ts', 'src/net/link.ts', 'src/sim/damage.ts', 'src/sim/maps/field.ts'] as const) {
      expect(key({ ...files, [path]: `${files[path]}// more\n` }), path).not.toBe(key(files));
    }
    expect(key({ ...files, 'src/sim/new.ts': '' })).not.toBe(key(files));
    const { 'src/sim/damage.ts': moved, ...rest } = files;
    expect(key({ ...rest, 'src/sim/harm.ts': moved })).not.toBe(key(files));
  });

  it('does not change with the README, the screens or a file the system made', () => {
    for (const path of ['README.md', 'src/ui/menus.ts', 'src/sim/.DS_Store']) {
      expect(key({ ...files, [path]: 'changed' }), path).toBe(key(files));
    }
  });

  it('is the same with Windows line endings', () => {
    const windows = Object.fromEntries(Object.entries(files).map(([path, text]) => [path, text.replace(/\n/g, '\r\n')]));
    expect(key(windows)).toBe(key(files));
  });

  it('is read from the files of the project', () => {
    const sources = import.meta.glob<string>(['../src/contract.ts', '../src/sim/**/*', '../src/net/**/*'], {
      query: '?raw', import: 'default', eager: true,
    });
    const real = Object.fromEntries(Object.entries(sources).map(([path, text]) => [path.slice('../'.length), text]));
    expect(projectRulesKey()).toBe(key(real));
  });

  it('is what two devices compare, not the version on screen', () => {
    expect(__RULES_KEY__).toMatch(/^[0-9a-f]{8}$/);
    const signal: Signal = {
      role: 'host', id: 1, ufrag: 'abcd', pwd: 'a'.repeat(22), fingerprint: new Uint8Array(32),
      candidates: [{ type: 'host', kind: 'v4', address: '192.0.2.1', port: 9 }],
    };
    expect(decodeSignal(encodeSignal(signal), __RULES_KEY__)).toEqual(signal);
    expect(decodeSignal(encodeSignal(signal, __RULES_KEY__))).toEqual(signal);

    const sent: unknown[] = [];
    const link: Link = { send: (data) => void sent.push(data), onMessage: () => {}, onClose: () => {}, close: () => {} };
    const nothing = () => {};
    new Session(link, 'host', { onOpen: nothing, onMatch: nothing, onPeer: nothing, onRepair: nothing, onEnd: nothing }).begin();
    expect(sent).toMatchObject([{ t: 'hello', build: __RULES_KEY__ }]);
  });
});
