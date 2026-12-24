// Writes the PWA icons into public/: a blocky pixel-art cannon on a dark background.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const GRID = 32;
const BG = [0x1b, 0x1f, 0x2a];

// [x, y, width, height, color] on the 32x32 grid; later entries paint over earlier ones.
const SHAPES = [
  [3, 26, 26, 3, [0x5a, 0x8f, 0x3c]], // grass
  [3, 29, 26, 1, [0x7a, 0x52, 0x30]], // dirt
  // barrel, stepping up to the right
  [8, 16, 8, 7, [0x4a, 0x50, 0x5e]],
  [13, 13, 8, 7, [0x4a, 0x50, 0x5e]],
  [18, 10, 8, 7, [0x4a, 0x50, 0x5e]],
  [8, 16, 5, 2, [0x7d, 0x85, 0x96]],
  [13, 13, 5, 2, [0x7d, 0x85, 0x96]],
  [18, 10, 6, 2, [0x7d, 0x85, 0x96]],
  [24, 9, 3, 9, [0x2e, 0x32, 0x3d]], // muzzle
  // wheel
  [9, 19, 7, 7, [0x8a, 0x5a, 0x2b]],
  [11, 21, 3, 3, [0x3d, 0x28, 0x14]],
  [12, 22, 1, 1, [0xd9, 0xb3, 0x6c]],
  // muzzle flash
  [27, 6, 2, 2, [0xff, 0xd2, 0x3f]],
  [25, 5, 2, 2, [0xff, 0x7a, 0x1a]],
  [28, 9, 2, 2, [0xff, 0x7a, 0x1a]],
];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function colorAt(gx, gy) {
  let color = BG;
  for (const [x, y, w, h, c] of SHAPES) {
    if (gx >= x && gx < x + w && gy >= y && gy < y + h) color = c;
  }
  return color;
}

// inset: fraction of the icon left as plain background on each side (maskable safe zone).
function png(size, inset = 0) {
  const stride = size * 3 + 1; // one filter byte per row
  const raw = Buffer.alloc(stride * size);
  const art = size * (1 - 2 * inset);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = Math.floor(((x + 0.5 - size * inset) / art) * GRID);
      const gy = Math.floor(((y + 0.5 - size * inset) / art) * GRID);
      raw.set(colorAt(gx, gy), y * stride + 1 + x * 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = new URL('../public/', import.meta.url);
mkdirSync(outDir, { recursive: true });
for (const [name, size, inset] of [
  ['icon-192.png', 192, 0],
  ['icon-512.png', 512, 0],
  ['icon-maskable-512.png', 512, 0.12],
  ['apple-touch-icon.png', 180, 0],
]) {
  writeFileSync(new URL(name, outDir), png(size, inset));
}
