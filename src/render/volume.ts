// Quarter-block voxels of one chunk, and the mesher that turns them into merged quads.
// A column of voxels is a row of bits, so hidden faces are dropped a word at a time.
// Everything here is allocated once and reused by every rebuild.
import { MAP_D, MAP_W } from '../contract';
import { FACE_GLINT, FACE_GLOW, Tile, VERTEX_UNIT } from './textures';

/** Voxels per block along each axis. */
export const PER = 4;
/** Voxels across the whole map. */
export const MAP_VX = MAP_W * PER;
export const MAP_VZ = MAP_D * PER;
/** Chunk size in cells: 4 by 2 chunks cover the map. */
export const CHUNK_W = 16;
export const CHUNK_D = 20;
/** The ring of voxels around a chunk that is filled too, so faces against the next chunk are hidden. */
const PAD = PER;
const SX = CHUNK_W * PER + 2 * PAD;
const SZ = CHUNK_D * PER + 2 * PAD;
/** Voxels up: the tallest column (24 blocks) and what stands on its roof. */
const SY = 128;
const WORDS = SY / 32;
const COLUMNS = SX * SZ;
/** Vertex units per voxel. */
const UNITS = 1 / (PER * VERTEX_UNIT);
/** Brightness kept by a face at the foot of a wall. */
const FOOT = 0.7;

// ---------- materials ----------
// A voxel's look packed in 31 bits: 7 per colour channel, 5 for the texture layer, 2 for the
// spread of its shades, then three flags. Equal numbers merge into one face.

/** The voxel shines by itself. */
export const GLOW = 1 << 28;
/** The voxel is part of a crown and leans with the wind. */
export const SWAY = 1 << 29;
/** The voxel is wet and glints like water. */
export const WET = 1 << 30;

export function material(color: number, spread = 2, tile: Tile = Tile.Plain, flags = 0): number {
  return ((color >> 17) & 127) | (((color >> 9) & 127) << 7) | (((color >> 1) & 127) << 14)
    | (tile << 21) | (spread << 26) | flags;
}

/** The same look, brighter or darker. */
export function tint(mat: number, f: number): number {
  const r = Math.min(127, Math.round((mat & 127) * f));
  const g = Math.min(127, Math.round(((mat >> 7) & 127) * f));
  const b = Math.min(127, Math.round(((mat >> 14) & 127) * f));
  return (mat & ~0x1fffff) | r | (g << 7) | (b << 14);
}

const wide = (c: number) => (c << 1) | (c >> 6);

// ---------- quads ----------

/** Faces of a mesh being built. Grows if it must, and keeps its size for the next one. */
export class Quads {
  count = 0;
  /** x, y, z and an unused fourth per vertex, in VERTEX_UNITs. */
  position = new Int16Array(0);
  color = new Uint32Array(0);
  face = new Uint32Array(0);

  constructor(private room: number) {
    this.grow(room);
  }

  private grow(room: number): void {
    const { position, color, face } = this;
    this.room = room;
    this.position = new Int16Array(room * 16);
    this.color = new Uint32Array(room * 4);
    this.face = new Uint32Array(room * 4);
    this.position.set(position);
    this.color.set(color);
    this.face.set(face);
  }

  /**
   * A rectangle facing `dir` (0..5: +x -x +y -y +z -z) at `at` on that axis. u runs along z, x, x
   * for the x, y and z axes and v along y, z, y. `rgba` is little-endian; `leanLow` and
   * `leanHigh` are the shares of the wind's lean (0..255) at the two ends of v.
   */
  add(
    dir: number, at: number, u0: number, u1: number, v0: number, v1: number,
    rgba: number, tile: Tile, look: number, leanLow = 0, leanHigh = 0,
  ): void {
    if (this.count === this.room) this.grow(this.room * 2);
    const n = this.count++;
    const { position, color, face } = this;
    const axis = dir >> 1;
    // Counter-clockwise as seen from outside.
    const turned = axis === 2 ? dir === 5 : (dir & 1) === 0;
    const word = tile | (dir << 8) | (look << 16);
    for (let k = 0; k < 4; k++) {
      const u = (k === 1 || k === 2) !== turned ? u1 : u0;
      const v = k < 2 ? v0 : v1;
      const p = n * 16 + k * 4;
      position[p] = axis === 0 ? at : u;
      position[p + 1] = axis === 1 ? at : v;
      position[p + 2] = axis === 0 ? u : axis === 1 ? v : at;
      color[n * 4 + k] = rgba;
      face[n * 4 + k] = (word | ((k < 2 ? leanLow : leanHigh) << 24)) >>> 0;
    }
  }
}

/** Two triangles per quad, for the vertices Quads writes. */
export function quadIndex(quads: number): Uint32Array {
  const index = new Uint32Array(quads * 6);
  for (let n = 0; n < quads; n++) {
    index[n * 6] = index[n * 6 + 3] = n * 4;
    index[n * 6 + 1] = n * 4 + 1;
    index[n * 6 + 2] = index[n * 6 + 4] = n * 4 + 2;
    index[n * 6 + 5] = n * 4 + 3;
  }
  return index;
}

/** Look bits of a face from a packed material. */
function lookOf(mat: number): number {
  return ((mat >> 26) & 3) | (mat & GLOW ? FACE_GLOW : 0) | (mat & WET ? FACE_GLINT : 0);
}

function rgbaOf(mat: number, f: number): number {
  const r = Math.round(wide(mat & 127) * f);
  const g = Math.round(wide((mat >> 7) & 127) * f);
  const b = Math.round(wide((mat >> 14) & 127) * f);
  return (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0;
}

// ---------- volume ----------

/** Step to the neighbouring column for each side direction. */
const BESIDE = [1, -1, 0, 0, SX, -SX];

export class Volume {
  private solid = new Int32Array(COLUMNS * WORDS);
  private mats = new Int32Array(COLUMNS * SY);
  /** Foot and height of the crown each column belongs to, in voxels. */
  private crownFoot = new Uint8Array(COLUMNS);
  private crownSpan = new Uint8Array(COLUMNS);
  private faces = new Int32Array(COLUMNS * WORDS);
  private dark = new Int32Array(COLUMNS * WORDS);
  /** Map position of column 0. */
  private ox = 0;
  private oz = 0;

  /** Empties the volume and places it over a chunk. */
  begin(chunkX: number, chunkZ: number): void {
    this.place(chunkX * CHUNK_W * PER - PAD, chunkZ * CHUNK_D * PER - PAD);
  }

  /** Empties the volume and places its middle at a voxel column, for a thing drawn by itself. */
  centre(gx: number, gz: number): void {
    this.place(gx - SX / 2, gz - SZ / 2);
  }

  private place(ox: number, oz: number): void {
    this.solid.fill(0);
    this.ox = ox;
    this.oz = oz;
  }

  /** True for a voxel column of the chunk itself, not of the ring around it. */
  owns(gx: number, gz: number): boolean {
    const x = gx - this.ox - PAD;
    const z = gz - this.oz - PAD;
    return x >= 0 && z >= 0 && x < CHUNK_W * PER && z < CHUNK_D * PER;
  }

  private column(gx: number, gz: number): number {
    const x = gx - this.ox;
    const z = gz - this.oz;
    // Nothing is drawn past the edge of the map either.
    return x < 0 || z < 0 || x >= SX || z >= SZ || gx < 0 || gz < 0 || gx >= MAP_VX || gz >= MAP_VZ ? -1 : z * SX + x;
  }

  private bits(c: number, y0: number, y1: number, on: boolean): void {
    for (let w = y0 >> 5; w <= (y1 - 1) >> 5; w++) {
      const from = Math.max(0, y0 - w * 32);
      const to = Math.min(32, y1 - w * 32);
      const mask = to - from === 32 ? -1 : ((1 << (to - from)) - 1) << from;
      if (on) this.solid[c * WORDS + w] |= mask;
      else this.solid[c * WORDS + w] &= ~mask;
    }
  }

  /** Fills y0 up to but not including y1. */
  run(gx: number, gz: number, y0: number, y1: number, mat: number): void {
    const c = this.column(gx, gz);
    if (c < 0 || y1 <= y0) return;
    this.bits(c, y0, y1, true);
    this.mats.fill(mat, c * SY + y0, c * SY + y1);
  }

  set(gx: number, y: number, gz: number, mat: number): void {
    const c = this.column(gx, gz);
    if (c < 0 || y < 0 || y >= SY) return;
    this.solid[c * WORDS + (y >> 5)] |= 1 << (y & 31);
    this.mats[c * SY + y] = mat;
  }

  /** Changes the look of a voxel that is already there. */
  paint(gx: number, y: number, gz: number, mat: number): void {
    const c = this.column(gx, gz);
    if (c >= 0 && y >= 0 && y < SY) this.mats[c * SY + y] = mat;
  }

  carve(gx: number, gz: number, y0: number, y1: number): void {
    const c = this.column(gx, gz);
    if (c >= 0 && y1 > y0) this.bits(c, y0, y1, false);
  }

  /** Says which crown the SWAY voxels of this column belong to. */
  crown(gx: number, gz: number, foot: number, span: number): void {
    const c = this.column(gx, gz);
    if (c < 0) return;
    this.crownFoot[c] = foot;
    this.crownSpan[c] = span;
  }

  // ---------- mesher ----------

  /** Appends the visible faces of the chunk, merged where neighbours look the same. */
  mesh(out: Quads): void {
    for (let dir = 0; dir < 6; dir++) {
      const axis = dir >> 1;
      if (axis === 1) {
        this.seeFlat(dir);
        this.mergeFlat(dir, out);
      } else {
        this.seeSides(BESIDE[dir]);
        this.mergeSides(dir, out);
      }
    }
  }

  /** Finds the side faces, and those at the foot of a wall. */
  private seeSides(beside: number): void {
    const { solid, faces, dark } = this;
    const step = beside * WORDS;
    for (let z = PAD; z < SZ - PAD; z++) {
      for (let k = (z * SX + PAD) * WORDS, end = k + CHUNK_W * PER * WORDS; k < end; k += WORDS) {
        for (let w = 0; w < WORDS; w++) faces[k + w] = solid[k + w] & ~solid[k + step + w];
        for (let w = 0; w < WORDS; w++) {
          const vis = faces[k + w];
          if (vis === 0) {
            dark[k + w] = 0;
            continue;
          }
          const above = (vis >>> 1) | (w + 1 < WORDS ? faces[k + w + 1] << 31 : 0);
          const ground = (solid[k + step + w] << 1) | (w > 0 ? solid[k + step + w - 1] >>> 31 : 0);
          dark[k + w] = vis & above & ground;
        }
      }
    }
  }

  /** Finds the top (dir 2) or bottom faces, and the tops at the foot of something 2 voxels higher. */
  private seeFlat(dir: number): void {
    const { solid, faces, dark } = this;
    const row = SX * WORDS;
    for (let z = PAD; z < SZ - PAD; z++) {
      for (let k = (z * SX + PAD) * WORDS, end = k + CHUNK_W * PER * WORDS; k < end; k += WORDS) {
        for (let w = 0; w < WORDS; w++) {
          const own = solid[k + w];
          dark[k + w] = 0;
          if (own === 0) {
            faces[k + w] = 0;
            continue;
          }
          if (dir === 3) {
            // The underside of the ground is never seen.
            faces[k + w] = own & ~((own << 1) | (w > 0 ? solid[k + w - 1] >>> 31 : 1));
            continue;
          }
          const last = w + 1 === WORDS;
          const vis = own & ~((own >>> 1) | (last ? 0 : solid[k + w + 1] << 31));
          faces[k + w] = vis;
          if (vis === 0) continue;
          const beside = solid[k + w + WORDS] | solid[k + w - WORDS] | solid[k + w + row] | solid[k + w - row];
          const above = last ? 0
            : solid[k + w + WORDS + 1] | solid[k + w - WORDS + 1] | solid[k + w + row + 1] | solid[k + w - row + 1];
          dark[k + w] = vis & ((beside >>> 2) | (above << 30));
        }
      }
    }
  }

  /** True if the face at y of column c shows, looks like `mat` and is as dark. */
  private same(c: number, y: number, mat: number, dark: number): boolean {
    const k = c * WORDS + (y >> 5);
    const bit = y & 31;
    return ((this.faces[k] >>> bit) & 1) === 1 && ((this.dark[k] >>> bit) & 1) === dark && this.mats[c * SY + y] === mat;
  }

  private mergeSides(dir: number, out: Quads): void {
    const { faces, dark, mats } = this;
    const alongZ = dir < 2;
    const step = alongZ ? SX : 1;
    for (let z = PAD; z < SZ - PAD; z++) {
      for (let x = PAD; x < SX - PAD; x++) {
        const c = z * SX + x;
        const room = alongZ ? SZ - PAD - z : SX - PAD - x;
        for (let w = 0; w < WORDS; w++) {
          while (faces[c * WORDS + w] !== 0) {
            const bits = faces[c * WORDS + w];
            const y = w * 32 + 31 - Math.clz32(bits & -bits);
            const mat = mats[c * SY + y];
            const foot = (dark[c * WORDS + w] >>> (y & 31)) & 1;
            let top = y + 1;
            while (top < SY && this.same(c, top, mat, foot)) top++;
            let n = 1;
            grow: for (; n < room; n++) {
              for (let v = y; v < top; v++) if (!this.same(c + n * step, v, mat, foot)) break grow;
            }
            for (let k = 0; k < n; k++) this.clear(c + k * step, y, top);
            const u = alongZ ? this.oz + z : this.ox + x;
            const at = (alongZ ? this.ox + x : this.oz + z) + ((dir & 1) === 0 ? 1 : 0);
            this.emit(out, dir, at, u, u + n, y, top, c, mat, foot);
          }
        }
      }
    }
  }

  private mergeFlat(dir: number, out: Quads): void {
    const { faces, dark, mats } = this;
    for (let z = PAD; z < SZ - PAD; z++) {
      for (let x = PAD; x < SX - PAD; x++) {
        const c = z * SX + x;
        for (let w = 0; w < WORDS; w++) {
          while (faces[c * WORDS + w] !== 0) {
            const bits = faces[c * WORDS + w];
            const y = w * 32 + 31 - Math.clz32(bits & -bits);
            const mat = mats[c * SY + y];
            const foot = (dark[c * WORDS + w] >>> (y & 31)) & 1;
            let n = 1;
            while (x + n < SX - PAD && this.same(c + n, y, mat, foot)) n++;
            let d = 1;
            grow: for (; z + d < SZ - PAD; d++) {
              for (let k = 0; k < n; k++) if (!this.same(c + d * SX + k, y, mat, foot)) break grow;
            }
            for (let j = 0; j < d; j++) {
              for (let k = 0; k < n; k++) faces[(c + j * SX + k) * WORDS + w] &= ~(1 << (y & 31));
            }
            this.emit(out, dir, dir === 2 ? y + 1 : y, this.ox + x, this.ox + x + n, this.oz + z, this.oz + z + d, c, mat, foot);
          }
        }
      }
    }
  }

  private clear(c: number, y0: number, y1: number): void {
    for (let y = y0; y < y1; y++) this.faces[c * WORDS + (y >> 5)] &= ~(1 << (y & 31));
  }

  private emit(
    out: Quads, dir: number, at: number, u0: number, u1: number, v0: number, v1: number,
    c: number, mat: number, foot: number,
  ): void {
    let low = 0;
    let high = 0;
    if (mat & SWAY) {
      const flat = dir >> 1 === 1;
      low = this.lean(c, flat ? at : v0);
      high = this.lean(c, flat ? at : v1);
    }
    out.add(
      dir, at * UNITS, u0 * UNITS, u1 * UNITS, v0 * UNITS, v1 * UNITS,
      rgbaOf(mat, foot ? FOOT : 1), ((mat >> 21) & 31) as Tile, lookOf(mat), low, high,
    );
  }

  private lean(c: number, y: number): number {
    return Math.max(0, Math.min(255, Math.round((255 * (y - this.crownFoot[c])) / this.crownSpan[c])));
  }
}
