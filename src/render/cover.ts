// Tells the small cover objects (barriers, crate stacks, containers) from ground and buildings,
// and gives each its voxel shape. The shapes fill their cells, as the rules do.
import { Block, MAP_D, MAP_W, type Terrain } from '../contract';
import { hash } from './buildings';
import { material, PER, type Volume } from './volume';

const CELLS = MAP_W * MAP_D;

const enum Cover { None, Barrier, Crates, Container }

const BARRIER = material(0xb9b6ac, 1);
const BARRIER_FOOT = material(0x9a978e, 2);
const BARRIER_LIP = material(0xd3d0c6, 1);
const HAZARD = [material(0xe0a92c, 1), material(0x2b2a2c, 1)];

const FRAME = [0x7a5230, 0x6b4a34, 0x84602f].map((c) => material(c, 2));
const PLANKS = [0xb98a52, 0xa9794a, 0xc49a5c].map((c) => material(c, 3));
const PLANK_GAP = material(0x5a3d24, 1);
const BRACKET = material(0x665f57, 1);

/** Side, the shade in the corrugation, and the frame of each container colour. */
const CONTAINERS = [
  [0xb8432f, 0x8e3224, 0x7a2a1f], [0x2f6fa8, 0x235480, 0x1d466b], [0x3f8a55, 0x2f6a41, 0x275736],
  [0xd98a2b, 0xac6c20, 0x8f591a], [0xc9ccca, 0x9fa3a2, 0x868a8a], [0x2f8f94, 0x236d71, 0x1d5a5d],
].map((set) => set.map((c) => material(c, 1)));
const DOOR_BAR = material(0xd9dde0, 1);
const DOOR_SEAM = material(0x24262a, 0);
const MARKING = material(0xf0eee6, 1);

export class Covers {
  private type = new Uint8Array(CELLS);
  private height = new Uint8Array(CELLS);
  /** Ground level around the object. */
  private base = new Uint8Array(CELLS);
  /** Footprint of the object each cell belongs to. */
  private x0 = new Uint8Array(CELLS);
  private z0 = new Uint8Array(CELLS);
  private w = new Uint8Array(CELLS);
  private d = new Uint8Array(CELLS);

  load(t: Terrain): void {
    this.type.fill(Cover.None);
    this.height.set(t.height);
    const seen = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      const kind = t.kind[i];
      if (seen[i] || (kind !== Block.Concrete && kind !== Block.Wood && kind !== Block.Metal)) continue;
      this.classify(t, i, seen);
    }
  }

  /** Looks at the connected cells of one kind and height, and at what surrounds them. */
  private classify(t: Terrain, first: number, seen: Uint8Array): void {
    const kind = t.kind[first];
    const h = t.height[first];
    const cells = [first];
    seen[first] = 1;
    let below = h;
    let [x0, x1, z0, z1] = [MAP_W, 0, MAP_D, 0];
    for (let n = 0; n < cells.length; n++) {
      const x = cells[n] % MAP_W;
      const z = Math.floor(cells[n] / MAP_W);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
      for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_D) continue;
        const j = nz * MAP_W + nx;
        if (t.kind[j] === kind && t.height[j] === h) {
          if (!seen[j]) cells.push(j);
          seen[j] = 1;
        } else if (t.height[j] < h) below = Math.min(below, t.height[j]);
      }
    }
    const w = x1 - x0 + 1;
    const d = z1 - z0 + 1;
    if (cells.length !== w * d || below === h) return;
    let type = Cover.None;
    let rise = h - below;
    if (kind === Block.Wood && cells.length <= 4) type = Cover.Crates;
    else if (kind === Block.Concrete && cells.length <= 3 && rise <= 2) {
      type = Cover.Barrier;
      rise = 1;
    } else if (kind === Block.Metal && cells.length === 8 && Math.min(w, d) === 2) {
      type = Cover.Container;
      rise = 2;
    }
    for (const i of cells) {
      this.type[i] = type;
      this.base[i] = h - rise;
      this.x0[i] = x0;
      this.z0[i] = z0;
      this.w[i] = w;
      this.d[i] = d;
    }
  }

  /** True while the cell carries an object that stands as it did at the start. */
  intact(t: Terrain, i: number): boolean {
    return this.type[i] !== Cover.None && t.crater[i] === 0 && t.height[i] === this.height[i]
      && t.kind[i] !== Block.Rubble;
  }

  /** Draws the part of the object in one cell; cut down to `top` voxels it is a plain stump. */
  sculpt(v: Volume, i: number, top: number, cut: boolean): void {
    const type = this.type[i] as Cover;
    const gx = (i % MAP_W) * PER;
    const gz = Math.floor(i / MAP_W) * PER;
    const seed = hash(this.z0[i] * MAP_W + this.x0[i]);
    const plain = type === Cover.Barrier ? BARRIER : type === Cover.Crates ? FRAME[seed % 3] : CONTAINERS[seed % 6][1];
    for (let z = 0; z < PER; z++) for (let x = 0; x < PER; x++) v.run(gx + x, gz + z, 0, top, plain);
    if (cut) return;
    const base = this.base[i] * PER;
    if (type === Cover.Barrier) this.barrier(v, i, gx, gz, base);
    else if (type === Cover.Crates) this.crates(v, i, gx, gz, base, top);
    else this.container(v, i, gx, gz, base, seed);
  }

  /** A wide foot, a narrow stem and a lip as wide as the foot, with hazard paint at the ends. */
  private barrier(v: Volume, i: number, gx: number, gz: number, base: number): void {
    const alongX = this.w[i] >= this.d[i];
    const long = Math.max(this.w[i], this.d[i]) * PER;
    const start = (alongX ? this.x0[i] : this.z0[i]) * PER;
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const across = alongX ? z : x;
        const along = (alongX ? gx + x : gz + z) - start;
        const end = along < 2 || along >= long - 2;
        v.paint(gx + x, base, gz + z, BARRIER_FOOT);
        v.paint(gx + x, base + 3, gz + z, end ? HAZARD[(along + across) & 1] : BARRIER_LIP);
        if (across === 0 || across === 3) v.carve(gx + x, gz + z, base + 1, base + 3);
      }
    }
  }

  /** One crate per block of height: a dark frame with metal corners around sunken planks. */
  private crates(v: Volume, i: number, gx: number, gz: number, base: number, top: number): void {
    for (let y0 = base; y0 < top; y0 += PER) {
      const n = hash(i * 7 + y0);
      const planks = PLANKS[n % 3];
      const upright = (n >>> 4) % 2 === 0;
      for (let z = 0; z < PER; z++) {
        for (let x = 0; x < PER; x++) {
          const edgeX = x === 0 || x === 3;
          const edgeZ = z === 0 || z === 3;
          if (edgeX && edgeZ) {
            v.set(gx + x, y0, gz + z, BRACKET);
            v.set(gx + x, y0 + 3, gz + z, BRACKET);
          } else if (edgeX || edgeZ) {
            v.carve(gx + x, gz + z, y0 + 1, y0 + 3);
          } else {
            const a = (x + z) & 1;
            v.run(gx + x, gz + z, y0 + 1, y0 + 3, upright && a === 1 ? PLANK_GAP : planks);
            if (y0 + PER === top) {
              v.carve(gx + x, gz + z, y0 + 3, y0 + 4);
              v.paint(gx + x, y0 + 2, gz + z, x === 1 ? planks : FRAME[(n >>> 6) % 3]);
            } else v.set(gx + x, y0 + 3, gz + z, planks);
          }
        }
      }
    }
  }

  /** Corrugated walls between corner posts, doors with lock bars at one end, a white marking. */
  private container(v: Volume, i: number, gx: number, gz: number, base: number, seed: number): void {
    const [side, groove, frame] = CONTAINERS[seed % CONTAINERS.length];
    const alongX = this.w[i] > this.d[i];
    const long = Math.max(this.w[i], this.d[i]) * PER;
    const wide = Math.min(this.w[i], this.d[i]) * PER;
    const doorsLow = (seed >>> 5) % 2 === 0;
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const lx = gx + x - this.x0[i] * PER;
        const lz = gz + z - this.z0[i] * PER;
        const along = alongX ? lx : lz;
        const across = alongX ? lz : lx;
        const px = gx + x;
        const pz = gz + z;
        const fromEnd = Math.min(along, long - 1 - along);
        const fromSide = Math.min(across, wide - 1 - across);
        v.run(px, pz, base, base + 8, side);
        v.paint(px, base, pz, frame);
        v.paint(px, base + 7, pz, fromEnd === 0 || fromSide === 0 ? frame : along % 2 === 0 ? side : groove);
        if (fromEnd === 0 && fromSide === 0) {
          v.run(px, pz, base, base + 8, frame);
        } else if (fromSide === 0) {
          const marked = across === 0 ? along >= 4 && along < 9 : along >= 7 && along < 12;
          if (along % 2 === 1) {
            v.carve(px, pz, base + 1, base + (marked ? 4 : 7));
            if (marked) v.carve(px, pz, base + 6, base + 7);
          }
          if (marked) v.run(px, pz, base + 4, base + 6, MARKING);
        } else if (fromEnd === 0) {
          const doors = (along === 0) === doorsLow;
          if (doors && (across === 2 || across === 5)) v.run(px, pz, base + 1, base + 7, DOOR_BAR);
          else if (doors || across % 2 === 1) v.carve(px, pz, base + 1, base + 7);
          if (doors && (across === 1 || across === 6)) v.set(px, base + 3, pz, DOOR_BAR);
        } else if (fromSide === 1) {
          v.run(px, pz, base + 1, base + 7, groove);
        } else if (fromEnd === 1) {
          const doors = (along === 1) === doorsLow;
          v.run(px, pz, base + 1, base + 7, doors ? (across === 3 || across === 4 ? DOOR_SEAM : side) : groove);
        }
      }
    }
  }
}
