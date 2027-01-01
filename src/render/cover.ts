// Tells the small cover objects (barriers, crate stacks, containers) and the traffic of the highway from ground and buildings, as they were laid,
// and gives each its voxel shape. The shapes fill their cells, as the rules do.
import { Block, MAP_D, MAP_W, type MapObject, type Terrain } from '../contract';
import { hash, Layout, nextTo } from './buildings';
import { Tile } from './textures';
import { GLOW, material, PER, type Volume } from './volume';

const CELLS = MAP_W * MAP_D;

const enum Cover { None, Barrier, Crates, Container, Car, Van, Truck }

/** What the rules have scattered, by its shape. */
const SHAPES: Record<MapObject['kind'], Cover> = {
  barrier: Cover.Barrier, crates: Cover.Crates, container: Cover.Container, building: Cover.None,
};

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

/** Paint of cars and vans, and of the cabs of trucks. */
const PAINT = [0xb93a32, 0x2c5a94, 0xd8d8d2, 0x3a3d42, 0xc98a2c, 0x2f6f52, 0x7fa8c4, 0xe0c23a];
const LOAD = 0xdcdcd4;
const WINDOWS = 0x39475a;
const GLASS = material(WINDOWS, 0);
const TYRE = material(0x1f2226, 0);
const LOAD_SEAM = material(0xb0b0a8, 0);
const HEADLIGHT = material(0xfff2c4, 0, Tile.Plain, GLOW);
const TAIL_LIGHT = material(0xe0342a, 0, Tile.Plain, GLOW);
/** Voxels of a container from its floor to its roof. */
const CONTAINER_HIGH = 8;
/** Voxels of a truck's cab along its length, and how high it is. */
const CAB = 6;
const CAB_HIGH = 10;

export class Covers {
  private type = new Uint8Array(CELLS);
  private height = new Uint8Array(CELLS);
  private kind = new Uint8Array(CELLS);
  /** Ground level around the object. */
  private base = new Uint8Array(CELLS);
  /** Footprint of the object each cell belongs to. */
  private x0 = new Uint8Array(CELLS);
  private z0 = new Uint8Array(CELLS);
  private w = new Uint8Array(CELLS);
  private d = new Uint8Array(CELLS);
  /** See Layout.isKnown. */
  private isKnown = false;

  load(t: Terrain, traffic = false, layout = new Layout().load(t)): void {
    this.type.fill(Cover.None);
    this.isKnown = layout.isKnown;
    const seen = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) if (!seen[i] && !layout.isGround(i)) this.classify(layout, i, seen, traffic);
  }

  /** Looks at the footprint of a cell as it was laid, and at what surrounded it. */
  private classify(layout: Layout, first: number, seen: Uint8Array, traffic: boolean): void {
    const { laid, of } = layout;
    const one = of[first];
    const kind = laid.kind[first];
    if (kind !== Block.Concrete && kind !== Block.Wood && kind !== Block.Metal) return;
    const h = laid.height[first];
    const cells = layout.footprint(first, seen, true);
    let below = h;
    let beside = 0;
    let [x0, x1, z0, z1] = [MAP_W, 0, MAP_D, 0];
    for (const i of cells) {
      const x = i % MAP_W;
      const z = Math.floor(i / MAP_W);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
      for (let side = 0; side < 4; side++) {
        const j = nextTo(i, side);
        if (j < 0 || laid.height[j] >= h) continue;
        below = Math.min(below, laid.height[j]);
        beside = Math.max(beside, laid.height[j]);
      }
    }
    const w = x1 - x0 + 1;
    const d = z1 - z0 + 1;
    let type = SHAPES[one?.kind ?? 'building'];
    if (cells.length !== w * d || (type === Cover.None && below === h)) return;
    // What is scattered stands on level ground, whatever drops or rises right beside it.
    let rise = h - (one && type !== Cover.None ? one.ground[0] : below);
    // What the map itself has laid out has no name yet: it is told by its footprint and height.
    if (type === Cover.None) {
      if (kind === Block.Wood && cells.length <= 4) type = Cover.Crates;
      else if (kind === Block.Concrete && cells.length <= 3 && rise <= 2) type = Cover.Barrier;
      else if (kind === Block.Metal && cells.length === 8 && Math.min(w, d) === 2) type = Cover.Container;
    }
    if (type === Cover.Barrier) rise = 1;
    else if (type === Cover.Container) rise = Math.max(2, rise); // of a stack, one container to every two blocks
    // At the edge of the road one side of a car looks down on the slope, so the higher ground counts.
    if (traffic && kind === Block.Metal && Math.min(w, d) === 2) {
      const high = h - beside;
      const car = cells.length === 6 && high === 2 ? Cover.Car : cells.length === 8 && high === 3 ? Cover.Van
        : cells.length === 12 && high === 3 ? Cover.Truck : Cover.None;
      if (car !== Cover.None) [type, rise] = [car, high];
    }
    for (const i of cells) {
      this.type[i] = type;
      this.height[i] = h;
      this.kind[i] = kind;
      this.base[i] = h - rise;
      this.x0[i] = x0;
      this.z0[i] = z0;
      this.w[i] = w;
      this.d[i] = d;
    }
  }

  /** True while the cell carries an object that stands as it was laid; where that is not known, one that is as high and no rubble. */
  intact(t: Terrain, i: number): boolean {
    return this.type[i] !== Cover.None && t.crater[i] === 0 && t.height[i] === this.height[i]
      && (this.isKnown ? t.kind[i] === this.kind[i] : t.kind[i] !== Block.Rubble);
  }

  /** For the plain drawing: colour of a car, van or truck in one cell and of the windows around it, else null. */
  paint(t: Terrain, i: number): { body: number; windows: number | null } | null {
    const type = this.type[i] as Cover;
    if (type < Cover.Car || !this.intact(t, i)) return null;
    const { along } = this.lengthwise(i, (i % MAP_W) * PER, Math.floor(i / MAP_W) * PER);
    const loaded = type === Cover.Truck && along >= CAB + 2;
    return { body: loaded ? LOAD : PAINT[this.seed(i) % PAINT.length], windows: loaded ? null : WINDOWS };
  }

  private seed(i: number): number {
    return hash(this.z0[i] * MAP_W + this.x0[i]);
  }

  /** Voxels from the front of a vehicle, and across it; either end may be the front. */
  private lengthwise(i: number, px: number, pz: number): { along: number; across: number; long: number } {
    const alongX = this.w[i] > this.d[i];
    const long = Math.max(this.w[i], this.d[i]) * PER;
    const [lx, lz] = [px - this.x0[i] * PER, pz - this.z0[i] * PER];
    const at = alongX ? lx : lz;
    return { along: (this.seed(i) >>> 5) % 2 === 0 ? at : long - 1 - at, across: alongX ? lz : lx, long };
  }

  /** Draws the part of the object in one cell; cut down to `top` voxels it is a plain stump. */
  sculpt(v: Volume, i: number, top: number, cut: boolean): void {
    const type = this.type[i] as Cover;
    const gx = (i % MAP_W) * PER;
    const gz = Math.floor(i / MAP_W) * PER;
    const seed = this.seed(i);
    const plain = type === Cover.Barrier ? BARRIER : type === Cover.Crates ? FRAME[seed % 3] : type === Cover.Container ? CONTAINERS[seed % 6][1]
      : material(PAINT[seed % PAINT.length], 1);
    for (let z = 0; z < PER; z++) for (let x = 0; x < PER; x++) v.run(gx + x, gz + z, 0, top, plain);
    if (cut) return;
    const base = this.base[i] * PER;
    if (type === Cover.Barrier) this.barrier(v, i, gx, gz, base);
    else if (type === Cover.Crates) this.crates(v, i, gx, gz, base, top);
    else if (type === Cover.Container) {
      // From the top down, each in a paint of its own.
      for (let level = 0; top - (level + 1) * CONTAINER_HIGH >= base; level++) {
        this.container(v, i, gx, gz, top - (level + 1) * CONTAINER_HIGH, seed + level);
      }
    }
    else this.vehicle(v, i, gx, gz, base, top, type, plain);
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

  /** Wheels under a painted body: a car with a cabin, a van that is one box, or a truck with its load behind the cab. */
  private vehicle(v: Volume, i: number, gx: number, gz: number, base: number, top: number, type: Cover, paint: number): void {
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const [px, pz] = [gx + x, gz + z];
        const { along, across, long } = this.lengthwise(i, px, pz);
        const fromEnd = Math.min(along, long - 1 - along);
        const side = across === 0 || across === 7;
        const wheel = side && (fromEnd === 2 || fromEnd === 3);
        if (wheel) v.run(px, pz, base, base + 2, TYRE);
        else if (side || fromEnd === 0) v.carve(px, pz, base, base + 1);
        else v.paint(px, base, pz, TYRE);

        if (type === Cover.Car) {
          // Bonnet and boot are lower than the cabin.
          if (along < 3 || along > long - 3) v.carve(px, pz, base + 5, top);
          else if (side || along === 3 || along === long - 3) v.run(px, pz, base + 5, top - 1, GLASS);
        } else if (type === Cover.Van) {
          if (along === 0) v.carve(px, pz, base + 6, top);
          else if (along === 1 || (side && along < 6)) v.run(px, pz, base + 6, top - 2, GLASS);
        } else if (along < CAB) {
          v.carve(px, pz, base + CAB_HIGH, top);
          if (along === 0 || (side && along < 4)) v.run(px, pz, base + 5, base + 8, GLASS);
        } else if (along < CAB + 2) v.carve(px, pz, base + 3, top);
        else v.run(px, pz, base + 3, top, side && along % 4 === 0 ? LOAD_SEAM : material(LOAD, 1));

        const lamp = across === 1 || across === 6;
        if (lamp && along === 0) v.paint(px, base + 3, pz, HEADLIGHT);
        else if (lamp && along === long - 1) v.paint(px, base + 3, pz, TAIL_LIGHT);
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
