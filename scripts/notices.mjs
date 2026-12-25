// The licence files of the published build: LICENSE.txt, the game's own, and
// THIRD-PARTY-NOTICES.txt for the code of others in it. Made anew by every build.
import { readFileSync } from 'node:fs';

/** Everything the build ships that npm installed. A new dependency belongs in here too. */
export const PACKAGES = [
  { folder: 'three' },
  { folder: 'lean-qr' },
  { folder: 'barcode-detector' },
  { folder: 'zxing-wasm', note: 'Its WebAssembly file also contains zxing-cpp and other components; see below.' },
  { folder: 'workbox-core', note: 'Workbox. Also covers workbox-precaching, workbox-routing and workbox-strategies.' },
  { folder: 'workbox-window' },
  { folder: 'vite-plugin-pwa', note: 'The code that registers the service worker.' },
  {
    folder: 'vite',
    note: 'The small runtime code that the build adds, such as the module preload helper.',
    file: 'LICENSE.md',
    // Its own licence only: the rest of the file is of what the Vite tool itself bundles.
    from: 'MIT License',
    to: '# Licenses of bundled dependencies',
  },
];

/** Also at the top of the coefficients in src/sim/trig.ts. */
export const FDLIBM = `Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
Developed at SunSoft, a Sun Microsystems, Inc. business.
Permission to use, copy, modify, and distribute this software is freely granted, provided that this notice is preserved.`;

// Not '=' or '-': some of the licence texts draw lines of those themselves.
const RULE = '#'.repeat(78);

/** Reads a file of the project, by its path from the root. */
const readProject = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function mustRead(read, path, folder) {
  let text = '';
  try {
    text = read(path);
  } catch {
    // told below, as for an empty one
  }
  if (!text.trim()) throw new Error(`Third-party notices: ${path} is missing or empty, and the build ships ${folder}`);
  return text;
}

/** A verbatim upstream copy; third-party-licences/README.md says where each is from. */
const upstream = (read, file, component) => mustRead(read, `third-party-licences/${file}`, component);

/** Fills a place in a text, and fails rather than print the notice with it unfilled. */
function mustReplace(text, pattern, replacement, file) {
  if (!pattern.test(text)) throw new Error(`Third-party notices: third-party-licences/${file} is not the expected text`);
  return text.replace(pattern, () => replacement);
}

/** What the QR reader's WebAssembly file is compiled from. */
function wasmNotices(read) {
  const entry = (...lines) => lines.join('\n');
  const text = (file, component) => upstream(read, file, component).trim();

  const mit = text('zxing-wasm-LICENSE.txt', 'the UTF-8 decoder');
  const permission = mit.indexOf('Permission is hereby granted');
  if (permission < 0) throw new Error('Third-party notices: third-party-licences/zxing-wasm-LICENSE.txt is not the expected text');

  const bsd = mustReplace(
    text('spdx-BSD-3-Clause.txt', 'libzueci'),
    /^Copyright \(c\) <year> <owner>.*$/m,
    'Copyright (C) 2022 gitlost',
    'spdx-BSD-3-Clause.txt',
  );
  const apache = upstream(read, 'apache-2.0.txt', 'zxing-cpp');

  return [
    'Components compiled into the QR reader WebAssembly file (zxing-wasm 3.1.9, reader build)',
    entry(
      'zxing-wasm C++ wrapper (ZXingWasm.cpp)',
      'Copyright 2016 Nu-book Inc.',
      'Copyright 2023 Axel Waggershauser',
      'Copyright 2023 Ze-Zheng Wu',
      'Licensed under Apache-2.0; the text is printed below, under "Apache License, Version 2.0".',
    ),
    entry(
      'zxing-cpp',
      'Copyright the zxing-cpp authors (including ZXing authors, Nu-book Inc., Axel Waggershauser and others; see the source file headers)',
      'Source file headers include:',
      'Copyright 2016 Nu-book Inc.',
      'Copyright 2016 ZXing authors',
      'Copyright 2020 Axel Waggershauser',
      'Licensed under Apache-2.0; the text is printed below, under "Apache License, Version 2.0".',
    ),
    entry(
      "UTF-8 decoder by Bjoern Hoehrmann (inside zxing-cpp's Utf.cpp), MIT",
      'Copyright (c) 2008-2009 Bjoern Hoehrmann <bjoern@hoehrmann.de>',
      '',
      mit.slice(permission),
    ),
    entry('libzueci, BSD-3-Clause', 'Upstream ships no separate licence file.', '', bsd),
    entry('stb_image, MIT or public domain (Unlicense)', '', text('stb-LICENSE.txt', 'stb_image')),
    entry('Emscripten runtime, MIT or NCSA', '', text('emscripten-LICENSE.txt', 'the Emscripten runtime')),
    entry('musl libc, MIT', '', text('musl-COPYRIGHT.txt', 'musl libc')),
    // One entry each: the three files differ in their legacy copyright lines.
    ...[['libc++', 'libcxx'], ['libc++abi', 'libcxxabi'], ['compiler-rt', 'compiler-rt']].map(([name, file]) =>
      entry(`${name}, Apache-2.0 WITH LLVM-exception`, '', text(`${file}-LICENSE.txt`, name))),
    'dlmalloc: public domain, written by Doug Lea.',
    // Verbatim, not trimmed: the entries above share this one copy.
    `Apache License, Version 2.0\n\n${apache}`,
  ];
}

/** The part of a licence file from one mark up to another. */
function cut(text, from, to, path) {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`Third-party notices: ${path} is not the expected text`);
  return text.slice(start, end).trim();
}

function packageNotice({ folder, note, file = 'LICENSE', from, to }, read) {
  const { name, version } = JSON.parse(mustRead(read, `node_modules/${folder}/package.json`, folder));
  const path = `node_modules/${folder}/${file}`;
  const whole = mustRead(read, path, folder).trim();
  const licence = from ? cut(whole, from, to, path) : whole;
  const copyright = licence.match(/^Copyright .+$/m)?.[0];
  if (!copyright) throw new Error(`Third-party notices: no copyright line in ${path}`);
  return [`${name} ${version}`, copyright, ...(note ? [note] : []), '', licence].join('\n');
}

/** The text of THIRD-PARTY-NOTICES.txt. Throws when a licence is missing. */
export function thirdPartyNotices(read = readProject) {
  return [
    'Ready, Aim, Fire contains the following third-party software.\nThe licence of the game itself is in LICENSE.txt.',
    ...PACKAGES.map((entry) => packageNotice(entry, read)),
    ...wasmNotices(read),
    `fdlibm\nThe coefficients of the sine, cosine and arctangent in src/sim/trig.ts.\n\n${FDLIBM}`,
  ].join(`\n\n${RULE}\n\n`) + '\n';
}

/** Vite plugin: puts both files into the build. */
export function licenceFiles() {
  return {
    name: 'raf-licence-files',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source: mustRead(readProject, 'LICENSE', 'the game') });
      this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-NOTICES.txt', source: thirdPartyNotices() });
    },
  };
}
