import { describe, expect, it } from 'vitest';
// @ts-expect-error: a build script, without types
import { FDLIBM, PACKAGES, thirdPartyNotices } from '../scripts/notices.mjs';

const folders = (PACKAGES as { folder: string }[]).map((p) => p.folder);

// Read through Vite, as the other tests do: this project has no types for Node.
const files = import.meta.glob<string>('../third-party-licences/*', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const project = (path: string): string => files[`../${path}`];
const copy = (file: string): string => project(`third-party-licences/${file}`);
const sha256 = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');

/** The entries of the notices, as the rules between them cut them. */
const entries = (text: string): string[] => text.split(`\n\n${'#'.repeat(78)}\n\n`);

const manifest = import.meta.glob<string>('../package.json', { query: '?raw', import: 'default', eager: true });

/** Where each package keeps its licence; Vite's is LICENSE.md, with those of what Vite itself bundles after its own. */
const licencePath = (folder: string): string => `node_modules/${folder}/${folder === 'vite' ? 'LICENSE.md' : 'LICENSE'}`;

/** The upstream copies that the generator reads. */
const NEEDED = [
  'apache-2.0.txt',
  'zxing-wasm-LICENSE.txt',
  'spdx-BSD-3-Clause.txt',
  'stb-LICENSE.txt',
  'emscripten-LICENSE.txt',
  'musl-COPYRIGHT.txt',
  'libcxx-LICENSE.txt',
  'libcxxabi-LICENSE.txt',
  'compiler-rt-LICENSE.txt',
];

/** Packages as npm installs them, each with a licence of its own; the upstream copies are the real ones. */
const installed = (path: string): string => {
  if (path.startsWith('third-party-licences/')) return project(path);
  const folder = path.split('/')[1];
  if (path.endsWith('package.json')) return JSON.stringify({ name: folder, version: '1.2.3' });
  const own = `Some License\n\nCopyright (c) 2020 ${folder} people\n\nTerms of ${folder}.\n`;
  if (folder !== 'vite') return own;
  return `# Vite core license\n\nMIT License\n\nCopyright (c) 2020 vite people\n\nTerms of vite.\n\n# Licenses of bundled dependencies\n\nCopyright (c) 2020 someone else\n`;
};

describe('third-party notices', () => {
  it('list every dependency of package.json', () => {
    const { dependencies } = JSON.parse(manifest['../package.json']) as { dependencies: Record<string, string> };
    expect(Object.keys(dependencies).length).toBeGreaterThan(0);
    for (const name of Object.keys(dependencies)) expect(folders, name).toContain(name);
  });

  it('hold the own licence of Vite, without those of what Vite bundles', () => {
    for (const read of [installed, undefined]) {
      const part = entries(thirdPartyNotices(read)).find((p) => p.startsWith('vite '));
      expect(part).toBeDefined();
      expect(part).not.toContain('bundled dependencies');
      expect(part).not.toContain('someone else');
    }
    const real = entries(thirdPartyNotices()).find((p) => p.startsWith('vite '))!;
    expect(real).toContain('MIT License\n\nCopyright (c) 2019-present, VoidZero Inc. and Vite contributors\n');
    expect(real.trimEnd().endsWith('SOFTWARE.')).toBe(true);
    const unexpected = (asked: string) => (asked === licencePath('vite') ? 'MIT License\n\nCopyright (c) 2020 x\n' : installed(asked));
    expect(() => thirdPartyNotices(unexpected)).toThrow(licencePath('vite'));
  });

  it('name every shipped package with its version, copyright and licence', () => {
    for (const name of ['three', 'lean-qr', 'barcode-detector', 'zxing-wasm', 'workbox-core']) expect(folders).toContain(name);
    const text: string = thirdPartyNotices(installed);
    for (const folder of folders) {
      expect(text).toContain(`${folder} 1.2.3\nCopyright (c) 2020 ${folder} people\n`);
      expect(text).toContain(`Terms of ${folder}.`);
    }
  });

  it('hold the real licences, the Apache one of zxing-cpp and the notice of fdlibm', () => {
    const text: string = thirdPartyNotices();
    for (const folder of folders) {
      const part = entries(text).find((p) => p.startsWith(`${folder} `));
      expect(part, folder).toMatch(/^\S+ \d+\.\d+\.\d+\nCopyright .+\n/m);
      expect(part, folder).toContain('Permission is hereby granted');
      expect(part, folder).toMatch(/WITHOUT WARRANTY OF ANY KIND/);
    }
    expect(text).toContain('zxing-cpp');
    expect(text).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
    expect(text).toContain('END OF TERMS AND CONDITIONS');
    expect(text).toContain(FDLIBM);
    expect(FDLIBM).toContain('Copyright (C) 1993 by Sun Microsystems, Inc.');
    expect(text).not.toMatch(/\/(Users|home|Volumes)\//);
  });

  it('fail on a licence file that is missing or empty, and name it', () => {
    for (const folder of folders) {
      const path = licencePath(folder);
      const missing = (asked: string) => {
        if (asked === path) throw new Error('ENOENT');
        return installed(asked);
      };
      expect(() => thirdPartyNotices(missing)).toThrow(path);
      expect(() => thirdPartyNotices((asked: string) => (asked === path ? ' \n' : installed(asked)))).toThrow(path);
    }
  });

  it('give every component of the QR reader WebAssembly file its copyright and a text', () => {
    const text: string = thirdPartyNotices();
    // A new version of zxing-wasm means looking at its components again.
    expect(text).toContain('\nzxing-wasm 3.1.9\n');
    expect(text).toContain('Components compiled into the QR reader WebAssembly file (zxing-wasm 3.1.9, reader build)');
    const entry = (start: string): string => {
      const found = entries(text).find((p) => p.startsWith(start));
      expect(found, start).toBeDefined();
      return found!;
    };

    const wrapper = entry('zxing-wasm C++ wrapper (ZXingWasm.cpp)');
    for (const line of ['Copyright 2016 Nu-book Inc.', 'Copyright 2023 Axel Waggershauser', 'Copyright 2023 Ze-Zheng Wu']) {
      expect(wrapper).toContain(line);
      expect(copy('zxing-wasm-cpp-LICENSE.txt')).toContain(line);
    }
    expect(wrapper).toContain('Apache-2.0');
    const cpp = entry('zxing-cpp\n');
    expect(cpp).toContain('Copyright the zxing-cpp authors (including ZXing authors, Nu-book Inc., Axel Waggershauser');
    expect(cpp).toContain('Apache-2.0');
    expect(cpp).toContain('Source file headers include:\nCopyright 2016 Nu-book Inc.\nCopyright 2016 ZXing authors\nCopyright 2020 Axel Waggershauser\n');

    const decoder = entry('UTF-8 decoder by Bjoern Hoehrmann');
    expect(decoder).toContain('Copyright (c) 2008-2009 Bjoern Hoehrmann <bjoern@hoehrmann.de>');
    expect(decoder).toContain('Permission is hereby granted');
    expect(decoder).toContain('OTHER DEALINGS IN THE\nSOFTWARE.');
    const zueci = entry('libzueci, BSD-3-Clause');
    expect(zueci).toContain('Copyright (C) 2022 gitlost');
    expect(zueci).toContain('Upstream ships no separate licence file.');
    expect(zueci).toContain('Redistributions in binary form must reproduce');
    expect(zueci).not.toContain('<year>');

    expect(entry('stb_image, MIT or public domain (Unlicense)')).toContain(copy('stb-LICENSE.txt').trim());
    expect(entry('Emscripten runtime, MIT or NCSA')).toContain(copy('emscripten-LICENSE.txt').trim());
    expect(entry('musl libc, MIT')).toContain(copy('musl-COPYRIGHT.txt').trim());
    for (const [name, file] of [['libc++', 'libcxx'], ['libc++abi', 'libcxxabi'], ['compiler-rt', 'compiler-rt']]) {
      expect(entry(`${name}, Apache-2.0 WITH LLVM-exception\n`)).toContain(copy(`${file}-LICENSE.txt`).trim());
    }
    expect(entry('dlmalloc: public domain, written by Doug Lea.')).not.toContain('\n');
    expect(text).not.toMatch(/\/private\//);
  });

  it('print the Apache text once, byte for byte as upstream has it', async () => {
    const header = 'Apache License, Version 2.0\n\n';
    const part = entries(thirdPartyNotices()).find((p) => p.startsWith(header))!;
    const printed = part.slice(header.length);
    expect(printed).toBe(copy('apache-2.0.txt'));
    expect(await sha256(printed)).toBe('cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30');
    // (libc++'s licence file holds the Apache text too, in its own layout.)
    expect(thirdPartyNotices().split(printed).length).toBe(2);
  });

  it('keep the upstream copies as the table of their folder records them', async () => {
    const rows = [...copy('README.md').matchAll(/^\| (\S+) \|.*\| (https:\S+) \| ([0-9a-f]{64}) \|$/gm)];
    const copies = Object.keys(files)
      .filter((path) => path.startsWith('../third-party-licences/') && !path.endsWith('/README.md'))
      .map((path) => path.split('/')[2]);
    expect(rows.map((r) => r[1]).sort()).toEqual(copies.sort());
    for (const file of NEEDED) expect(copies).toContain(file);
    for (const [, file, , digest] of rows) expect(await sha256(copy(file)), file).toBe(digest);
  });

  it('fail on an upstream copy that is missing or empty, and name it', () => {
    for (const file of NEEDED) {
      const path = `third-party-licences/${file}`;
      const missing = (asked: string) => {
        if (asked === path) throw new Error('ENOENT');
        return installed(asked);
      };
      expect(() => thirdPartyNotices(missing)).toThrow(`${path} is missing or empty`);
      expect(() => thirdPartyNotices((asked: string) => (asked === path ? ' \n' : installed(asked)))).toThrow(`${path} is missing or empty`);
    }
  });
});
