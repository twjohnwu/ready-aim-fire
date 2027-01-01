// Fills the voxels of one cell at a time from the rules grid: ground, roads, rails, water beds,
// craters, trees and buildings. Every choice comes from hashes of the map position, so a rebuilt
// chunk looks the same and meets its neighbours. Heights below are in voxels unless noted.
import { Block, MAP_D, MAP_W, type Terrain } from '../contract';
import { CHRISTMAS_TREE } from '../sim/maps/builder';
import { OPEN_GROUND } from '../sim/terrain';
import { hash, Prop, Style, type Buildings, type Layout } from './buildings';
import { Covers } from './cover';
import type { LowLook } from './looks';
import { DEEP_OPACITY, deepShades } from './skins';
import { RUBBLE_COLORS } from './terrain';
import { Tile } from './textures';
import { GLOW, MAP_VX, MAP_VZ, material, PER, SWAY, tint, type Volume, WET } from './volume';

const GROUND = OPEN_GROUND * PER;

// ---------- fixed noise ----------

/** Noise in [0, 1) per voxel column; `salt` gives independent sets. */
function rnd(gx: number, gz: number, salt: number): number {
  let h = Math.imul(gx + 1, 374761393) ^ Math.imul(gz + 1, 668265263) ^ Math.imul(salt + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Noise that changes over `size` voxels. */
function waves(gx: number, gz: number, size: number, salt: number): number {
  const x = gx / size;
  const z = gz / size;
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = (x - x0) ** 2 * (3 - 2 * (x - x0));
  const fz = (z - z0) ** 2 * (3 - 2 * (z - z0));
  const a = rnd(x0, z0, salt) * (1 - fx) + rnd(x0 + 1, z0, salt) * fx;
  const b = rnd(x0, z0 + 1, salt) * (1 - fx) + rnd(x0 + 1, z0 + 1, salt) * fx;
  return a * (1 - fz) + b * fz;
}

/** Bumps of the ground (-1, 0, 1) and patches of its colour (0..3), the same on every map. */
const BUMP = new Int8Array(MAP_VX * MAP_VZ);
const PATCH = new Uint8Array(MAP_VX * MAP_VZ);
for (let gz = 0; gz < MAP_VZ; gz++) {
  for (let gx = 0; gx < MAP_VX; gx++) {
    const k = gz * MAP_VX + gx;
    const n = waves(gx, gz, 6, 60) * 0.8 + rnd(gx, gz, 61) * 0.2;
    BUMP[k] = n > 0.71 ? 1 : n < 0.3 ? -1 : 0;
    PATCH[k] = Math.min(3, Math.floor((waves(gx, gz, 14, 62) * 0.75 + waves(gx, gz, 5, 63) * 0.25) * 6 - 1));
    if (PATCH[k] > 3) PATCH[k] = 0; // a negative value wrapped round
  }
}

// ---------- looks ----------

const GRASS = [0x5f9a3e, 0x6fae4a, 0x7ab652, 0x93b355].map((c) => material(c, 2));
const DIRT = [0x7d5937, 0x8c6440, 0x94704b, 0xa07c52].map((c) => material(c, 2));
const SAND = [0xd2b87e, 0xdcc58c, 0xe2cd97, 0xead8a8].map((c) => material(c, 1));
const STONE = [0x7f8388, 0x8b8f94, 0x94989d, 0x9a968c].map((c) => material(c, 2));
const TOPS: Partial<Record<Block, number[]>> = {
  [Block.Grass]: GRASS, [Block.Dirt]: DIRT, [Block.Sand]: SAND, [Block.Stone]: STONE,
};
const EARTH = material(0x7a5636, 3);
const DEEP = material(0x5d5a58, 2);
const TUFTS = [0x86c45c, 0x4f8a34, 0x9ccf6a].map((c) => material(c, 0));
const FLOWERS = [0xf4f1e4, 0xf2c83a, 0xd8534a, 0xa678d0].map((c) => material(c, 0));
const PEBBLES = [0x9b9c9a, 0x76777a, 0xb4b0a4].map((c) => material(c, 0));
const SHELLS = [0xf6efe2, 0xf0b9a4].map((c) => material(c, 0));
const PUDDLE = material(0x4d6272, 0);
const SANDBAG = [0xb09a6c, 0xa08a5e].map((c) => material(c, 1));

const SNOW = [0xdde5ee, 0xe6edf4, 0xeef3f8, 0xf6f9fc].map((c) => material(c, 1));
/** Red, gold, blue and silver balls, the tree they hang on and the star on top. */
const BAUBLES = [0xff4438, 0xffc94a, 0x4a9cff, 0xf4f6ff].map((c) => material(c, 0, Tile.Plain, SWAY | GLOW));
const FIR = [0x1f6a3a, 0x2a7d46, 0x174a2a].map((c) => material(c, 2, Tile.Plain, SWAY));
const STAR = material(0xffe066, 0, Tile.Plain, SWAY | GLOW);

const CHAR = [0x1c1613, 0x29201b, 0x3b332d, 0x4a3a2c].map((c) => material(c, 2));
const EMBER = material(0xc4481a, 0, Tile.Plain, GLOW);
const RUBBLE = RUBBLE_COLORS.map((c) => material(c, 1));
const HEAP = [0xa39a8e, 0x8d847a, 0x9a6a58, 0x716a63].map((c) => material(c, 2));

const ASPHALT = [0x474a52, 0x4d5058].map((c) => material(c, 1));
const DASH = material(0xd9c65a, 0);
const ZEBRA = material(0xd8d8d2, 0);
const MANHOLE = material(0x2f3237, 0);
const KERB = material(0xc3c0b6, 1);
const REFLECTOR = material(0xff9a3c, 0, Tile.Plain, GLOW);
const PAVING = material(0xffffff, 1, Tile.Concrete);
const GRAVEL = [0x756d62, 0x68615a].map((c) => material(c, 3));
const SLEEPER = material(0x5f442d, 2);
const RAIL = material(0xb9bec6, 0);
const DECK = [0xa57443, 0x94643a].map((c) => material(c, 2));
const PILE = material(0x5f4329, 3);

const BED = [0xb79f6c, 0xa68f60].map((c) => material(c, 2));
const WEED = material(0x4c7a3c, 0);

/** Little-endian colour and opacity. */
const rgba = (c: number, a: number) => ((c >> 16) | (c & 0xff00) | ((c & 255) << 16) | (Math.round(a * 255) << 24)) >>> 0;
const FOAM = rgba(0xd8f1fb, 0.85);
const SHALLOW = rgba(0x7cc4e8, 0.62);
const BLUES = [rgba(0x3d86cc, 0.66), rgba(0x4a9be0, 0.62), rgba(0x58abe8, 0.6)];
const LILY = rgba(0x5f9f45, 1);

const BARK = [0x6a4628, 0x7a5330].map((c) => material(c, 2));
const MULCH = [0x5c4a2c, 0x4d6b2e].map((c) => material(c, 2));
const STUMP = material(0xc79a62, 1);
/** Two leaf shades and the inside of the crown, per kind of tree. */
const PALM_LEAF = [0x5a9a3c, 0x457f30].map((c) => material(c, 1, Tile.Plain, SWAY));
const LEAVES = [
  [0x3c7c34, 0x4f9440, 0x2a5a26], [0x5a8f34, 0x73a844, 0x3f6a26],
  [0x2c6a42, 0x3a7f4e, 0x1f4d31], [0x2f7040, 0x46884a, 0x214f2e],
].map((set) => set.map((c) => material(c, 2, Tile.Plain, SWAY)));
const FRUIT = [0xd8412f, 0xf2e6ea, 0xf0b03a].map((c) => material(c, 0, Tile.Plain, SWAY));

const BRICKS = [0xffffff, 0xd8b49a, 0xb9b4b0, 0xffd9b0].map((c) => material(c, 1, Tile.Brick));
const TRIM = [0xd8ccb4, 0xb9a88c, 0xe4ded0];
const CORNICE = material(0x3b2a24, 1);
const IVY = [0x3f7a35, 0x53913f].map((c) => material(c, 2));
const LIMESTONE = material(0xcfc3a6, 1);
const PIER = material(0xe0d6be, 1);
const SPANDREL = material(0x8d7a58, 1);
const GRANITE = material(0x77716a, 2);
const FIN = material(0xa9bcc4, 0);
const LOUVRE = material(0xffffff, 0, Tile.Louvre);
const PANES = [0x3b7b8d, 0x468c9c, 0x55a0ae, 0x6bb0bb].map((c) => material(c, 0));
const DARK_PANES = [0x2b3543, 0x39475a, 0x445468].map((c) => material(c, 0));
const LIT_PANES = [0xffd774, 0xf5bd55, 0xffe9a8].map((c) => material(c, 0, Tile.Plain, GLOW));
const SHOP_PANE = material(0xffe2a0, 0, Tile.Plain, GLOW);
const DOORS = [0x5a2f22, 0x24433a, 0x2a3550, 0x6b5a2e].map((c) => material(c, 1));
const AWNINGS = [0xb93a32, 0x2f6f52, 0x2c5a94, 0xc98a2c].map((c) => material(c, 1));
const AWNING_LIGHT = material(0xeee7d8, 1);
const ROOFS = [0xffffff, 0xd9cfc2, 0xc2c6cc].map((c) => material(c, 1, Tile.Roof));
const SKYLIGHT = material(0xbfe4ea, 0, Tile.Plain, GLOW);
const SHEET = [0x8fa0b2, 0x74859a].map((c) => material(c, 1));
const SHEET_TRIM = material(0x5b6b7e, 1);
const IRON = material(0x24272c, 0);
const AIRCON = material(0xc4c8cc, 1);
const FAN = material(0x50555c, 0);
const STAVES = material(0xa0744a, 3);
const HOOP = material(0x3c3430, 0);
const CAP = material(0x5a4a42, 2);
const STOOP = material(0xa98d78, 1);
const CRACK = material(0x17120f, 0);
const BEACON = material(0xff4a3a, 0, Tile.Plain, GLOW);
const LANTERN = material(0xffe0a0, 0, Tile.Plain, GLOW);
const STEEL = material(0xb9c2cc, 0);
const SIGN_MARK = material(0xfff6dc, 0, Tile.Plain, GLOW);

/** Share of the windows that are lit, by building style. */
const LIT = [0, 0.22, 0.3, 0.16];

/** How many voxels a natural edge drops, by its distance in voxels from the lower neighbour. */
function worn(k: number, n: number): number {
  return k === 0 ? (n < 0.6 ? 3 : 2) : k === 1 ? (n < 0.65 ? 2 : 1) : k === 2 ? (n < 0.55 ? 1 : 0) : 0;
}

function natural(kind: number): boolean {
  return kind === Block.Grass || kind === Block.Dirt || kind === Block.Sand || kind === Block.Stone
    || kind === Block.Scorched || kind === Block.Rubble;
}

export class Sculptor {
  private covers = new Covers();
  /** The map being drawn; set by load() and body(). */
  private t!: Terrain;
  /** Drawn top of every voxel column of the map, in voxels, without what stands loose on it. */
  readonly tops = new Uint8Array(MAP_VX * MAP_VZ);
  /** Footprints of Metal that are a block thick at most: the walls of a shed, not a tower. */
  private sheds = new Set<number>();
  /** The leaves of a map that has its own. */
  private leaves: number[] | null = null;
  /** Three shades of its deep water. */
  private deeps: number[] = [];
  /** Of the cell being filled: how far each neighbour lies below it, in blocks, and its kind. */
  private drop = [0, 0, 0, 0];
  private beside = [0, 0, 0, 0];

  constructor(
    private v: Volume, private buildings: Buildings, private lane: Uint8Array, private cut: Uint8Array,
    private cracked: Uint8Array,
  ) {}

  load(t: Terrain, layout: Layout): void {
    this.t = t;
    this.covers.load(t, this.buildings.look.traffic, layout);
    const { look } = this.buildings;
    this.deeps = deepShades(look.deepWater).map((c) => rgba(c, DEEP_OPACITY));
    this.leaves = look.leaves?.map((c) => material(c, 2, Tile.Plain, SWAY)) ?? null;
    this.findSheds();
  }

  private findSheds(): void {
    const { style, seed, look } = this.buildings;
    this.sheds.clear();
    for (let i = 0; i < style.length; i++) if (style[i] === Style.Glass) this.sheds.add(seed[i]);
    if (look.sheds) return;
    for (let i = 0; i + MAP_W + 1 < style.length; i++) {
      const same = (j: number) => style[j] === Style.Glass && seed[j] === seed[i];
      if (i % MAP_W < MAP_W - 1 && same(i) && same(i + 1) && same(i + MAP_W) && same(i + MAP_W + 1)) this.sheds.delete(seed[i]);
    }
  }

  /** The body of a cell; cut columns are filled to `cutTop` voxels only. */
  body(t: Terrain, i: number, cutTop: number): void {
    this.t = t;
    const h = t.height[i];
    const kind = t.kind[i];
    const crater = t.crater[i] === 1;
    for (let side = 0; side < 4; side++) {
      const j = this.buildings.next(i, side);
      this.drop[side] = j < 0 ? 0 : h - t.height[j];
      this.beside[side] = j < 0 ? kind : t.kind[j];
    }
    const cut = this.cut[i] === 1;
    const top = cut ? Math.min(h * PER, cutTop) : h * PER;
    if (this.covers.intact(t, i)) {
      this.covers.sculpt(this.v, i, top, cut);
      this.level(i, h * PER);
    } else if (this.standing(i)) this.building(i, h * PER, top, cut);
    else if (kind === Block.Leaf && !crater) this.tree(i, h * PER, top, cut);
    else if (cut) this.flat(i, top, natural(kind) ? STONE[0] : PAVING, h * PER);
    else if (crater) this.crater(i, h * PER);
    else if (kind === Block.Rubble) this.heap(i, h * PER);
    else if (h > OPEN_GROUND && this.buildings.look.low?.[kind as Block]) this.low(i, h, this.buildings.look.low[kind as Block]!);
    else if (natural(kind)) this.natural(i, h, kind);
    else if (kind === Block.Water) this.bed(i, h * PER);
    else this.made(i, h, kind);
    if (this.cracked[i] === 1) this.crack(i, top);
  }

  /** What hangs over the cell's edge or stands on its roof; nothing for a cut column. */
  extras(i: number): void {
    if (this.cut[i] === 1 || !this.standing(i) || this.covers.intact(this.t, i)) return;
    this.trim(i);
    this.props(i);
  }

  private get snow(): boolean {
    return this.buildings.look.weathering === 'snow';
  }

  private standing(i: number): boolean {
    return this.buildings.intact(this.t, i);
  }

  private put(gx: number, gz: number, top: number): void {
    if (this.v.owns(gx, gz)) this.tops[gz * MAP_VX + gx] = top;
  }

  /** Records a cell whose surface is level. */
  private level(i: number, top: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    for (let z = 0; z < PER; z++) for (let x = 0; x < PER; x++) this.put(x0 + x, z0 + z, top);
  }

  /** A column cut down to `top`, that really stands `whole` high. */
  private flat(i: number, top: number, mat: number, whole: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    for (let z = 0; z < PER; z++) for (let x = 0; x < PER; x++) this.v.run(x0 + x, z0 + z, 0, top, mat);
    this.level(i, whole);
  }

  // ---------- ground ----------

  /** Rock, earth and one voxel of `mat` on top. */
  private soil(gx: number, gz: number, top: number, mat: number, under = EARTH): void {
    const { v } = this;
    v.run(gx, gz, 0, Math.min(5, top), DEEP);
    v.run(gx, gz, 5, top - 1, under);
    v.run(gx, gz, top - 1, top, mat);
    this.put(gx, gz, top);
  }

  /** One loose voxel on the surface. */
  private loose(gx: number, gz: number, top: number, mat: number): void {
    this.v.set(gx, top, gz, mat);
  }

  /** Voxels from the middle of a column to the nearest cell that is (or is not) a crater. */
  private craterDistance(gx: number, gz: number, crater: number, reach: number): number {
    const { t } = this;
    const cx = gx >> 2;
    const cz = gz >> 2;
    let best = 99;
    for (let z = Math.max(0, cz - reach); z <= Math.min(MAP_D - 1, cz + reach); z++) {
      for (let x = Math.max(0, cx - reach); x <= Math.min(MAP_W - 1, cx + reach); x++) {
        if (t.crater[z * MAP_W + x] !== crater) continue;
        const dx = Math.max(x * PER - gx - 0.5, gx + 0.5 - (x + 1) * PER, 0);
        const dz = Math.max(z * PER - gz - 0.5, gz + 0.5 - (z + 1) * PER, 0);
        best = Math.min(best, Math.hypot(dx, dz));
      }
    }
    return best;
  }

  /** True for a cell that touches a crater. */
  private singed(i: number): boolean {
    const { crater } = this.t;
    const cx = i % MAP_W;
    const cz = Math.floor(i / MAP_W);
    for (let z = Math.max(0, cz - 1); z <= Math.min(MAP_D - 1, cz + 1); z++) {
      for (let x = Math.max(0, cx - 1); x <= Math.min(MAP_W - 1, cx + 1); x++) if (crater[z * MAP_W + x] === 1) return true;
    }
    return false;
  }

  /** Distance in voxels from a column of the cell (x, z in 0..3) to its edge on one side. */
  private toEdge(side: number, x: number, z: number): number {
    return side === 0 ? 3 - x : side === 1 ? x : side === 2 ? 3 - z : z;
  }

  /** The deepest wear that lower neighbours cause at a column of the cell. */
  private wear(gx: number, gz: number, hard: boolean): number {
    let wear = 0;
    for (let side = 0; side < 4; side++) {
      if (this.drop[side] <= 0) continue;
      const k = this.toEdge(side, gx & 3, gz & 3);
      // A stone wall only crumbles a little along its top.
      const n = rnd(gx, gz, 10 + side);
      wear = Math.max(wear, hard && this.drop[side] > 1 ? (k === 0 && n < 0.3 ? 1 : 0) : worn(k, n));
    }
    return wear;
  }

  private natural(i: number, h: number, kind: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    const singed = this.singed(i);
    // Higher ground is lighter, so height reads in the straight-down view.
    const light = 1 + Math.max(-3, Math.min(h - OPEN_GROUND, 8)) * 0.06;
    const snow = this.snow && kind !== Block.Sand;
    const shades = snow ? SNOW : TOPS[kind as Block] ?? DIRT;
    const under = kind === Block.Sand ? SAND[0] : kind === Block.Stone ? STONE[0] : EARTH;
    const trench = kind !== Block.Sand && this.drop.some((d, s) => d > 0 && this.beside[s] === Block.Dirt);
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        const k = gz * MAP_VX + gx;
        const n = rnd(gx, gz, 1);
        let kerb = false;
        for (let side = 0; side < 4; side++) {
          if (this.drop[side] === 0 && this.beside[side] === Block.Road && this.toEdge(side, x, z) === 0) kerb = true;
        }
        const wear = this.wear(gx, gz, kind === Block.Stone);
        let off = wear > 0 ? -wear : kerb ? 1 : BUMP[k];
        let mat = shades[PATCH[k]];
        if (kerb && wear === 0) mat = KERB;
        else if (wear > 1 && kind === Block.Grass && n < 0.6) mat = DIRT[PATCH[k]];
        let bare = off <= 0 && wear < 2;
        if (singed) {
          const d = this.craterDistance(gx, gz, 1, 1);
          // The lip that the blast threw up, a voxel or two out from the hole.
          if (wear === 0 && !kerb && d >= 0.9 && d < 3 && n < 0.8) off = 1;
          mat = d < 2 ? CHAR[Math.floor(n * 3) + 1] : tint(mat, d < 4 ? 0.62 : 0.8);
          bare = false;
          if (off <= 0 && rnd(gx, gz, 2) < 0.12) this.loose(gx, gz, h * PER + off, RUBBLE[Math.floor(n * 4)]);
        }
        if (light !== 1) mat = tint(mat, light);
        const top = h * PER + off;
        this.soil(gx, gz, top, mat, under);
        if (trench && wear === 1 && rnd(gx >> 1, gz >> 1, 3) < 0.55) {
          this.loose(gx, gz, top, SANDBAG[(gx + gz) & 1]);
        } else if (bare && !snow) this.growth(gx, gz, top, kind, n);
      }
    }
  }

  /** Tufts, flowers, pebbles, shells and puddles: single voxels, never more than one above the rules height. */
  private growth(gx: number, gz: number, top: number, kind: number, n: number): void {
    const pick = rnd(gx, gz, 4);
    const patch = PATCH[gz * MAP_VX + gx];
    if (kind === Block.Grass) {
      // Flowers grow in patches.
      const bed = waves(gx, gz, 9, 64) > 0.66;
      if (n < 0.016) this.loose(gx, gz, top, TUFTS[Math.floor(pick * 3)]);
      else if (bed && n < 0.055) this.loose(gx, gz, top, FLOWERS[Math.floor(rnd(gx >> 5, gz >> 5, 5) * 3 + pick * 1.4) & 3]);
      else if (n > 0.997) this.loose(gx, gz, top, PEBBLES[Math.floor(pick * 3)]);
    } else if (kind === Block.Dirt) {
      if (!this.buildings.look.dry && patch === 0 && BUMP[gz * MAP_VX + gx] < 0) this.v.paint(gx, top - 1, gz, PUDDLE);
      else if (n < 0.012) this.loose(gx, gz, top, PEBBLES[Math.floor(pick * 3)]);
      else if (n > 0.992) this.loose(gx, gz, top, TUFTS[1]);
    } else if (kind === Block.Sand) {
      if (n < 0.003) this.loose(gx, gz, top, SHELLS[pick < 0.6 ? 0 : 1]);
      else if (n > 0.997) this.loose(gx, gz, top, PEBBLES[2]);
    } else if (n < 0.01) this.loose(gx, gz, top, PEBBLES[Math.floor(pick * 3)]);
  }

  /** A bowl: the rim leans up to the ground around, the middle is deepest. */
  private crater(i: number, h: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        const n = rnd(gx, gz, 1);
        const d = this.craterDistance(gx, gz, 0, 2) + (rnd(gx, gz, 6) - 0.5) * 1.4;
        let off = d < 1.6 ? 1 : d < 3.6 ? 0 : d < 6 ? -1 : -2;
        const wear = this.wear(gx, gz, false);
        if (wear > 0) off = Math.min(off, -wear);
        const top = Math.max(1, h + off);
        const deep = d >= 6;
        const mat = n > 0.975 ? EMBER : CHAR[Math.min(3, Math.floor(n * (deep ? 2 : 3)) + (d < 2 ? 1 : 0))];
        this.v.run(gx, gz, 0, top - 1, CHAR[2]);
        this.v.run(gx, gz, top - 1, top, mat);
        this.put(gx, gz, top);
        if (off <= 0 && n < 0.07) this.loose(gx, gz, top, RUBBLE[Math.floor(rnd(gx, gz, 7) * 4)]);
      }
    }
  }

  /** Broken blocks of a collapsed building: lumps two voxels wide, worn down at the edge of the heap. */
  private heap(i: number, h: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        const lump = rnd(gx >> 1, gz >> 1, 40);
        const wear = this.wear(gx, gz, false);
        const top = h + (wear > 0 ? -wear : lump < 0.3 ? -1 : lump > 0.7 ? 1 : 0);
        this.soil(gx, gz, top, HEAP[Math.floor(rnd(gx >> 1, gz >> 1, 41) * 4)], HEAP[3]);
        if (rnd(gx, gz, 42) < 0.1) this.loose(gx, gz, top, RUBBLE[Math.floor(rnd(gx, gz, 43) * 4)]);
      }
    }
  }

  private bed(i: number, h: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    const top = Math.max(1, h - 3);
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        const n = rnd(gx, gz, 1);
        this.v.run(gx, gz, 0, top, BED[PATCH[gz * MAP_VX + gx] & 1]);
        // Marks and shadows lie on the water, which is drawn elsewhere.
        this.put(gx, gz, h);
        if (n < 0.014) this.loose(gx, gz, top, n < 0.009 ? WEED : PEBBLES[1]);
      }
    }
  }

  /** Colour and opacity of the water at a voxel column of `t`: foam at the bank, else three blues, darker ones where it is `deep`. */
  water({ kind }: Terrain, gx: number, gz: number, deep: boolean): number {
    let bank = 99;
    for (let z = Math.max(0, (gz >> 2) - 1); z <= Math.min(MAP_D - 1, (gz >> 2) + 1); z++) {
      for (let x = Math.max(0, (gx >> 2) - 1); x <= Math.min(MAP_W - 1, (gx >> 2) + 1); x++) {
        if (kind[z * MAP_W + x] === Block.Water) continue;
        const dx = Math.max(x * PER - gx - 0.5, gx + 0.5 - (x + 1) * PER, 0);
        const dz = Math.max(z * PER - gz - 0.5, gz + 0.5 - (z + 1) * PER, 0);
        bank = Math.min(bank, Math.hypot(dx, dz));
      }
    }
    const n = rnd(gx, gz, 30);
    const wave = waves(gx, gz, 9, 33);
    const [dark, plain, light] = deep ? this.deeps : BLUES;
    const open = wave < 0.38 ? dark : wave < 0.64 ? plain : light;
    if (deep) return bank < 0.9 && n < 0.7 ? FOAM : open;
    if (bank < 0.9) return n < 0.7 ? FOAM : SHALLOW;
    if (bank < 2) return n < 0.25 ? FOAM : SHALLOW;
    // Lily pads near the bank, two by two voxels now and then.
    if (bank < 4 && rnd(gx >> 1, gz >> 1, 31) < 0.05 && waves(gx, gz, 11, 32) > 0.5) return LILY;
    return open;
  }

  // ---------- roads, pavements, rails, bridges ----------

  private made(i: number, h: number, kind: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    const singed = this.singed(i);
    const { snow } = this;
    const wet = this.buildings.look.weathering === 'wet';
    const zebra = kind === Block.Road ? this.crossing(i) : 0;
    const cover = kind === Block.Road && !this.lane[i] && !zebra && hash(i) % 29 === 0 && this.drop.every((d) => d === 0);
    const base = h * PER;
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        const patch = PATCH[gz * MAP_VX + gx];
        let off = 0;
        let mat = PAVING;
        let under = PAVING;
        if (kind === Block.Road) {
          mat = ASPHALT[patch & 1];
          under = DEEP;
          const lane = this.lane[i];
          if (lane === 1 && z === 2 && gx % 8 < 5) mat = DASH;
          else if (lane === 2 && x === 2 && gz % 8 < 5) mat = DASH;
          else if (zebra === 1 && gx % 2 === 0) mat = ZEBRA;
          else if (zebra === 2 && gz % 2 === 0) mat = ZEBRA;
          else if (cover && x < 3 && z < 3 && x > 0 && z > 0) mat = MANHOLE;
          else if (patch === 0 && waves(gx, gz, 7, 65) < (wet ? 0.55 : 0.3)) mat = PUDDLE;
          if (wet) mat = (mat === PUDDLE ? mat : tint(mat, 0.74)) | WET;
          // Traffic keeps parts of the road clear.
          else if (snow && (patch === 0 || patch === 3) && mat !== DASH && mat !== ZEBRA) mat = SNOW[patch];
        } else if (kind === Block.Wood) {
          mat = DECK[this.deckRow(gx, gz)];
          under = PILE;
        } else if (kind === Block.Metal) mat = under = SHEET[(gx >> 1) & 1];
        else if (kind === Block.Brick) mat = under = BRICKS[0];
        else if (kind === Block.Rail) {
          [off, mat] = this.track(i, x, z, gx, gz);
          under = GRAVEL[0];
          if (snow && off < 0) mat = SNOW[patch];
        } else if (snow) mat = SNOW[patch];
        else if (wet) mat = tint(mat, 0.82) | WET;

        for (let side = 0; side < 4; side++) {
          const k = this.toEdge(side, x, z);
          const drop = this.drop[side];
          const other = this.beside[side];
          if (kind === Block.Road && drop === 1 && other !== Block.Concrete && other !== Block.Stone && other !== Block.Scorched) {
            // A ramp, in steps of a voxel.
            off = Math.min(off, k - 3);
          } else if (k > 0) continue;
          else if (kind === Block.Road && drop > 0 && other !== Block.Scorched && off === 0) {
            off = 1;
            mat = (side < 2 ? gz : gx) % 8 === 0 ? REFLECTOR : KERB;
          } else if (kind === Block.Concrete && drop === 0 && other === Block.Road) {
            off = 1;
            mat = KERB;
          } else if (kind === Block.Wood && drop > 0) {
            off = 1;
            mat = PILE;
          }
        }
        if (singed) {
          const d = this.craterDistance(gx, gz, 1, 1);
          const n = rnd(gx, gz, 1);
          // Broken away at the hole, heaved up behind it.
          if (d < 0.9 && off >= 0) off = n < 0.6 ? -1 : 0;
          else if (d < 3 && off === 0 && n < 0.5) off = 1;
          mat = d < 1.6 ? CHAR[1 + Math.floor(n * 3)] : tint(mat, d < 4 ? 0.62 : 0.8);
          if (off <= 0 && rnd(gx, gz, 2) < 0.14) this.loose(gx, gz, base + off, RUBBLE[Math.floor(n * 4)]);
        }
        const top = base + off;
        this.v.run(gx, gz, 0, top - 1, under);
        this.v.run(gx, gz, top - 1, top, mat);
        this.put(gx, gz, top);
      }
    }
  }

  /** A bus, a stall or the like: a body with a strip of windows around it under a striped top. */
  private low(i: number, h: number, { body, band, top: tops }: LowLook): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    const top = h * PER;
    const inside = material(body, 1);
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const [gx, gz] = [x0 + x, z0 + z];
        this.v.run(gx, gz, 0, top - 1, inside);
        this.v.set(gx, top - 2, gz, material(band, 0));
        this.v.run(gx, gz, top - 1, top, this.snow ? SNOW[2] : material(tops[((gx + gz) >> 1) & 1], 0));
        this.put(gx, gz, top);
      }
    }
  }

  /** Boards two voxels wide, laid across the way over the water. */
  private deckRow(gx: number, gz: number): number {
    const { t } = this;
    const i = (gz >> 2) * MAP_W + (gx >> 2);
    let wide = 0;
    let deep = 0;
    while ((i % MAP_W) + wide + 1 < MAP_W && t.kind[i + wide + 1] === Block.Wood) wide++;
    while ((i % MAP_W) - deep - 1 >= 0 && t.kind[i - deep - 1] === Block.Wood) deep++;
    // Bridges span more than 5 cells along x; anything narrower runs along z.
    return ((wide + deep + 1 >= 6 ? gx : gz) >> 1) & 1;
  }

  /** Height and look of ballast, sleepers and rails; the line runs along z unless x is longer. */
  private track(i: number, x: number, z: number, gx: number, gz: number): [number, number] {
    const rail = (side: number) => this.beside[side] === Block.Rail && this.drop[side] === 0;
    const alongX = rail(0) && rail(1) && !(rail(2) && rail(3));
    const across = alongX ? z : x;
    const along = alongX ? gx : gz;
    // Two cells side by side share one track; a single cell carries both rails.
    const low = rail(alongX ? 3 : 1);
    const high = rail(alongX ? 2 : 0);
    const isRail = low === high ? across === 0 || across === 3 : low ? across === 2 : across === 1;
    if (isRail) return [1, RAIL];
    if (along % 4 < 2) return [0, SLEEPER];
    return [-1, GRAVEL[Math.floor(rnd(gx, gz, 8) * 2)]];
  }

  /**
   * 1 (stripes along z) or 2 (along x) where a narrow street meets a wide one, else 0.
   * Reads only the kinds, so a crater nearby does not repaint the street.
   */
  private crossing(i: number): number {
    const { kind } = this.t;
    const cx = i % MAP_W;
    const cz = Math.floor(i / MAP_W);
    const road = (x: number, z: number) => x >= 0 && z >= 0 && x < MAP_W && z < MAP_D && kind[z * MAP_W + x] === Block.Road;
    const paved = (x: number, z: number) => x >= 0 && z >= 0 && x < MAP_W && z < MAP_D && kind[z * MAP_W + x] === Block.Concrete;
    for (let along = 0; along < 2; along++) {
      const [ax, az] = along === 0 ? [1, 0] : [0, 1];
      // Pavement on both sides within two cells, and none beside the next cell of the street.
      let a = 1;
      while (a < 3 && road(cx + ax * a, cz + az * a)) a++;
      let b = 1;
      while (b < 3 && road(cx - ax * b, cz - az * b)) b++;
      if (a + b - 1 > 2 || !paved(cx + ax * a, cz + az * a) || !paved(cx - ax * b, cz - az * b)) continue;
      for (const way of [1, -1]) {
        const x = cx + az * way;
        const z = cz + ax * way;
        if (road(x, z) && road(x + ax * a, z + az * a) && road(x - ax * b, z - az * b)) return along + 1;
      }
    }
    return 0;
  }

  // ---------- trees ----------

  /** The tree of a cell by itself, `h` voxels high, without the soil under it; returns the height of its foot. */
  lone(i: number, h: number): number {
    const { v } = this;
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    const foot = Math.min(GROUND, h - PER);
    v.centre(x0, z0);
    this.tree(i, h, h, false);
    for (let z = 0; z < PER; z++) for (let x = 0; x < PER; x++) v.carve(x0 + x, z0 + z, 0, foot);
    return foot;
  }

  private tree(i: number, h: number, top: number, cut: boolean): void {
    const { v } = this;
    const cx = i % MAP_W;
    const cz = Math.floor(i / MAP_W);
    const x0 = cx * PER;
    const z0 = cz * PER;
    const foot = Math.min(cut ? top : GROUND, h - PER);
    if (!cut && h <= GROUND + 2 * PER) return this.hedge(i, h);
    const seed = hash(i);
    const bark = BARK[seed & 1];
    // The trunk ends inside the crown.
    const trunk = foot + Math.round((h - foot) * 0.6);
    // The whole cell blocks a shot: bare soil and roots mark its four by four voxels.
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        this.soil(gx, gz, foot, MULCH[rnd(gx, gz, 1) < 0.65 ? 0 : 1]);
        this.put(gx, gz, h);
        if (x > 0 && x < 3 && z > 0 && z < 3) {
          if (cut) v.run(gx, gz, foot, foot + 1, STUMP);
          else v.run(gx, gz, foot, trunk, bark);
        } else if (!cut) {
          const corner = (x === 0 || x === 3) && (z === 0 || z === 3);
          const n = rnd(gx, gz, 9);
          v.run(gx, gz, foot, foot + (corner ? 1 : n < 0.5 ? 2 : 1), corner ? LEAVES[seed & 3][2] & ~SWAY : BARK[1]);
        }
      }
    }
    if (cut) return;

    if (this.buildings.look.palms) return this.palm(x0, z0, trunk, h);
    if (this.buildings.look.lights && h >= CHRISTMAS_TREE * PER) return this.christmasTree(x0, z0, foot, trunk, h);
    const { snow } = this;
    const conical = !this.leaves && (seed >>> 3) % 5 < 2;
    const [leafA, leafB, inside] = this.leaves ?? LEAVES[(conical ? 2 : 0) + ((seed >>> 6) & 1)];
    const low = foot + Math.max(4, Math.round((h - foot) * (conical ? 0.22 : 0.34)));
    const span = h - low;
    const fruit = (seed >>> 8) % 3 === 0 && !conical ? FRUIT[(seed >>> 10) % 3] : 0;
    const tiers = Math.max(3, Math.round(span / 4.5));
    /** Of the crown at height y. */
    const radius = (y: number) => {
      const f = (y - low + 0.5) / span;
      if (!conical) return Math.max(0.8, 3.75 * Math.sqrt(Math.max(0, 1 - ((f - 0.42) / 0.62) ** 2)));
      return Math.max(0.8, (3.4 * (1 - f) ** 0.85 + 0.75) * (1 - 0.35 * ((f * tiers) % 1)));
    };
    for (let z = -2; z < PER + 2; z++) {
      for (let x = -2; x < PER + 2; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        const d = Math.hypot(x - 1.5, z - 1.5);
        v.crown(gx, gz, low, span);
        for (let y = d < 1 ? Math.max(low, trunk) : low; y < h; y++) {
          const r = radius(y);
          if (d > r || (conical && y >= h - 2 && (x !== 1 || z !== 1))) continue;
          const n = rnd(gx, gz, 100 + y);
          const shell = d > r - 1.1;
          // Gaps in the outer leaves let the darker inside show.
          if (shell && d > 1 && n < 0.16) continue;
          if (snow && (y + 1 === h || d > radius(y + 1))) {
            v.set(gx, y, gz, SNOW[2] | SWAY);
            continue;
          }
          const clump = rnd(gx >> 1, gz >> 1, 300 + (y >> 1));
          v.set(gx, y, gz, !shell ? inside : fruit !== 0 && n > 0.965 ? fruit : clump < 0.55 ? leafA : leafB);
        }
      }
    }
  }

  /** A wide green cone in tiers, hung with shining balls, and a star on top. */
  private christmasTree(x0: number, z0: number, foot: number, trunk: number, h: number): void {
    const { v, snow } = this;
    const low = foot + 3;
    const span = h - low;
    const radius = (y: number) => {
      const f = (y - low + 0.5) / span;
      return Math.max(0.8, (4.3 * (1 - f) ** 0.9 + 0.7) * (1 - 0.3 * ((f * 6) % 1)));
    };
    for (let z = -3; z < PER + 3; z++) {
      for (let x = -3; x < PER + 3; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        const d = Math.hypot(x - 1.5, z - 1.5);
        v.crown(gx, gz, low, span);
        for (let y = d < 1 ? Math.max(low, trunk) : low; y < h; y++) {
          const r = radius(y);
          if (d > r) continue;
          const n = rnd(gx, gz, 100 + y);
          const shell = d > r - 1.1;
          if (shell && n < 0.12) v.set(gx, y, gz, BAUBLES[Math.floor(n * 400) & 3]);
          else if (snow && n < 0.7 && (y + 1 === h || d > radius(y + 1))) v.set(gx, y, gz, SNOW[2] | SWAY);
          else v.set(gx, y, gz, shell ? FIR[n < 0.6 ? 0 : 1] : FIR[2]);
        }
      }
    }
    for (let k = 0; k < 4; k++) v.run(x0 + 1 + (k & 1), z0 + 1 + (k >> 1), h, h + 3, STAR);
    for (const [x, z] of [[0, 1], [3, 1], [1, 0], [1, 3], [0, 2], [3, 2], [2, 0], [2, 3]]) v.set(x0 + x, h + 1, z0 + z, STAR);
  }

  /** Leaves too low for a tree fill their cell, with a ragged top. */
  private hedge(i: number, h: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const [gx, gz] = [x0 + x, z0 + z];
        this.soil(gx, gz, GROUND, MULCH[0]);
        const top = h - (rnd(gx, gz, 9) < 0.3 ? 1 : 0);
        for (let y = GROUND; y < top; y++) this.v.set(gx, y, gz, LEAVES[0][rnd(gx, gz, 100 + y) < 0.5 ? 0 : 1] & ~SWAY);
        this.put(gx, gz, h);
      }
    }
  }

  /** A bare trunk up to a star of drooping fronds. */
  private palm(x0: number, z0: number, trunk: number, h: number): void {
    const { v } = this;
    for (let k = 0; k < 4; k++) v.run(x0 + 1 + (k & 1), z0 + 1 + (k >> 1), trunk, h - 1, BARK[k & 1]);
    for (let z = -3; z < PER + 3; z++) {
      for (let x = -3; x < PER + 3; x++) {
        const [a, b] = [Math.abs(x - 1.5), Math.abs(z - 1.5)];
        const out = Math.max(a, b);
        if (Math.min(a, b) > 0.5 && Math.abs(a - b) > 0.5) continue;
        v.crown(x0 + x, z0 + z, h - PER, PER);
        v.set(x0 + x, h - (out > 3 ? 3 : out > 2 ? 2 : 1), z0 + z, PALM_LEAF[(x + z) & 1]);
      }
    }
  }

  /** A jagged dark line down every face of a column and across its roof, the same each time the cell is drawn. */
  private crack(i: number, top: number): void {
    const { v } = this;
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    let at = hash(i + 501) % PER;
    for (let y = top - 1; y >= GROUND; y--) {
      const n = hash(i * 97 + y);
      if (y < top - 1 && hash(i * 31 + (y >> 2)) % 4 === 0) continue; // it breaks off here and there
      at = Math.max(0, Math.min(PER - 1, at + (n % 3) - 1));
      for (let k = 0; k < PER; k++) {
        v.paint(x0 + at, y, z0 + k, CRACK);
        v.paint(x0 + k, y, z0 + at, CRACK);
      }
    }
  }

  // ---------- buildings ----------

  /**
   * Walls with one voxel of relief: windows, doors and the lower steps of a setback are carved
   * out of the cell's outermost voxels, so nothing leaves the footprint.
   */
  private building(i: number, h: number, top: number, cut: boolean): void {
    const { v, buildings, drop } = this;
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    const style = buildings.style[i] as Style;
    const seed = buildings.seed[i];
    const shed = style === Style.Glass && this.sheds.has(seed);
    const f = buildings.tone[i] * (1 + Math.min(h / PER - OPEN_GROUND, 8) * 0.015);
    const own = buildings.wall(i);
    const wall = tint(own !== null ? material(own, 1) : shed ? SHEET[0] : style === Style.Brick ? BRICKS[seed % 4]
      : style === Style.Deco ? LIMESTONE : PANES[0], f);
    const roofs = buildings.look.roofs;
    const roof = this.snow ? SNOW[seed & 3] : tint(roofs ? material(roofs[seed % roofs.length], 1) : ROOFS[seed % 3], f);
    for (let z = 0; z < PER; z++) {
      for (let x = 0; x < PER; x++) {
        const gx = x0 + x;
        const gz = z0 + z;
        v.run(gx, gz, 0, top - 1, wall);
        v.run(gx, gz, top - 1, top, roof);
        this.put(gx, gz, cut ? h : this.facade(i, gx, gz, h, style, seed, shed, wall));
      }
    }
    if (cut || drop.some((d) => d > 0)) return;
    // Roof hatches let light out here and there.
    if (buildings.props[i] === 0 && hash(i + 77) % 9 === 0) {
      for (let k = 0; k < 4; k++) v.paint(x0 + 1 + (k & 1), h - 1, z0 + 1 + (k >> 1), SKYLIGHT);
    }
  }

  /** Works one voxel column of a wall cell; returns its top. */
  private facade(
    i: number, gx: number, gz: number, h: number, style: Style, seed: number, shed: boolean, wall: number,
  ): number {
    const { v, drop, buildings } = this;
    const { mansard, arcade } = buildings.look;
    const own = buildings.wall(i) !== null;
    const x = gx & 3;
    const z = gz & 3;
    let depth = 9;
    let side = 0;
    let faces = 0;
    for (let s = 0; s < 4; s++) {
      if (drop[s] <= 0) continue;
      const k = this.toEdge(s, x, z);
      if (k === 0) faces++;
      if (k >= depth) continue;
      depth = k;
      side = s;
    }
    if (depth > 2) return h;
    const a = side < 2 ? z : x;
    // Below the neighbour's roof there is nothing to see.
    const from = Math.max(GROUND, h - drop[side] * PER);
    const corner = faces > 1;

    if (shed) {
      // Sheet steel ribs under a strip of windows.
      if (depth > 1) return h;
      const at = side < 2 ? gz : gx;
      if (depth === 0 && !corner) {
        if (a % 2 === 1) v.carve(gx, gz, from + 1, h - 5);
        if (a !== 0) v.carve(gx, gz, h - 4, h - 2);
        v.run(gx, gz, h - 5, h - 4, SHEET_TRIM);
      } else if (depth === 1) {
        v.run(gx, gz, from, h - 5, own ? tint(wall, 0.85) : SHEET[1]);
        v.run(gx, gz, h - 4, h - 2, hash((at >> 2) + i * 3) % 4 === 0 ? LIT_PANES[1] : PANES[1]);
      }
      v.run(gx, gz, h - 1, h, SHEET_TRIM);
      return h;
    }

    if (style === Style.Deco) {
      const slate = mansard === undefined ? 0 : material(mansard, 1);
      const [stone, pier, spandrel, base] = own ? [wall, tint(wall, 1.1), tint(wall, 0.72), tint(wall, 0.6)]
        : [LIMESTONE, PIER, SPANDREL, GRANITE];
      if (depth === 0) {
        v.run(gx, gz, from, Math.min(from + PER, h - PER), from === GROUND ? base : stone);
        if (corner || a === 0 || a === 3) v.run(gx, gz, from + PER, h - PER, pier);
        else v.carve(gx, gz, from + PER, h - PER - 1);
        if (from === GROUND && !corner && (a === 1 || a === 2) && this.doorAt(i, side)) v.carve(gx, gz, from, from + 3);
        // Two setbacks near the top, each a voxel in.
        v.carve(gx, gz, h - PER, h);
        v.paint(gx, h - PER - 1, gz, pier);
        return h - PER;
      }
      if (depth === 1) {
        if (from === GROUND && this.doorAt(i, side)) v.run(gx, gz, from, from + 3, LIT_PANES[1]);
        for (let y = from + PER; y < h - PER; y++) {
          v.paint(gx, y, gz, (y & 3) === 0 ? spandrel : this.pane(i, side, y, Style.Deco));
        }
        v.carve(gx, gz, h - 2, h);
        if (slate) v.run(gx, gz, h - PER, h - 2, slate);
        else v.paint(gx, h - 3, gz, pier);
        return h - 2;
      }
      if (slate) v.run(gx, gz, h - 2, h, slate);
      else v.paint(gx, h - 1, gz, pier);
      return h;
    }

    if (depth > 1) return h;
    if (style === Style.Glass) {
      const plant = h - 2 * PER; // the floor of machines behind louvres
      if (depth === 0) {
        if (corner || a === 0) v.run(gx, gz, from, h, FIN);
        else v.carve(gx, gz, from + (from === GROUND ? 1 : 0), h - 1);
        if (h - from > 3 * PER) v.run(gx, gz, plant, plant + 3, LOUVRE);
        v.run(gx, gz, h - 1, h + 1, FIN);
        return h + 1;
      }
      for (let y = from; y < h - 1; y++) {
        if (from === GROUND && y < from + 3) v.paint(gx, y, gz, SHOP_PANE); // the lobby
        else v.paint(gx, y, gz, (y & 3) === 3 ? SHEET_TRIM : this.pane(i, side, y, Style.Glass));
      }
      return h;
    }

    // Brick and brownstone.
    const stone = material(TRIM[seed % 3], 1);
    const street = from === GROUND;
    const door = street && this.doorAt(i, side);
    const shop = street && !door && this.shopAt(i, side);
    if (arcade && street && !corner && a !== 0) v.carve(gx, gz, from, from + 3);
    const ivy = !buildings.look.plain && (seed >>> 9) % 5 === 0 && side === (seed >>> 5) % 4;
    if (depth === 0) {
      for (let y = from; y < h; y++) {
        const row = y & 3;
        const storey = (y - from) >> 2;
        const opening = !corner && (a === 1 || a === 2);
        if (street && storey === 0) {
          if (corner) v.paint(gx, y, gz, stone);
          else if (door && opening && row < 3) v.carve(gx, gz, y, y + 1);
          else if (shop && a !== 0 && (row === 1 || row === 2)) v.carve(gx, gz, y, y + 1);
          else if (row === 3) v.paint(gx, y, gz, shop ? DOORS[seed % 4] : stone);
        } else if (opening && y < h - 2) {
          if (row === 1 || row === 2) v.carve(gx, gz, y, y + 1);
          else if (row === 0) v.paint(gx, y, gz, stone);
        }
        if (ivy && y < from + 14 && waves(gx * 3 + gz * 3, y * 3, 7, 66) * 16 > y - from + 2) {
          v.paint(gx, y, gz, IVY[(gx + gz + y) & 1]);
        }
      }
      v.run(gx, gz, h - 1, h + 1, CORNICE);
      return h + 1;
    }
    for (let y = from; y < h - 2; y++) {
      if (street && y < from + PER) {
        if (arcade && a !== 0 && y < from + 3) continue;
        v.paint(gx, y, gz, door ? DOORS[(seed >>> 2) % 4] : shop ? SHOP_PANE : wall);
      } else if ((y & 3) === 1 || (y & 3) === 2) v.paint(gx, y, gz, this.pane(i, side, y, Style.Brick));
    }
    return h;
  }

  /** Glass of the window at height y: some rooms are lit, some reflect more sky. */
  private pane(i: number, side: number, y: number, style: Style): number {
    const n = hash(i * 4 + side + (y >> 2) * 10007);
    if ((n % 1000) / 1000 < LIT[style]) return LIT_PANES[(n >>> 10) % 3];
    const own = style === Style.Glass ? this.buildings.wall(i) : null;
    if (own !== null) return tint(material(own, 0), [0.86, 0.95, 1.06][(n >>> 10) % 3] + ((y & 3) === 2 ? 0.08 : 0));
    if (style === Style.Glass) return PANES[((n >>> 10) % 3) + ((y & 3) === 2 ? 1 : 0)];
    return DARK_PANES[((n >>> 10) & 1) + ((y & 3) === 2 ? 1 : 0)];
  }

  private doorAt(i: number, side: number): boolean {
    const { props, face } = this.buildings;
    if (props[i] & Prop.Stoop) return face[i] === side;
    return !(props[i] & Prop.Escape) && hash(i * 4 + side) % 7 === 0;
  }

  /** Shops take the ground floor of some buildings, on the sides that face pavement or street. */
  private shopAt(i: number, side: number): boolean {
    const { seed, props } = this.buildings;
    if (seed[i] % 3 === 0 || props[i] & (Prop.Stoop | Prop.Escape)) return false;
    const j = this.buildings.next(i, side);
    return j >= 0 && (this.t.kind[j] === Block.Concrete || this.t.kind[j] === Block.Road);
  }

  /** The voxel `out` steps outside the cell's face, `a` along it. */
  private outside(i: number, side: number, a: number, out: number, y: number, mat: number): void {
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    const gx = side === 0 ? x0 + 3 + out : side === 1 ? x0 - out : x0 + a;
    const gz = side === 2 ? z0 + 3 + out : side === 3 ? z0 - out : z0 + a;
    this.v.set(gx, y, gz, mat);
  }

  /** Cornices, awnings, lanterns and window air conditioners. */
  private trim(i: number): void {
    const { buildings, t } = this;
    if (buildings.look.signs && buildings.style[i] !== Style.Glass) this.signs(i);
    if (buildings.style[i] !== Style.Brick) return;
    const h = t.height[i] * PER;
    const seed = buildings.seed[i];
    for (let side = 0; side < 4; side++) {
      if (!buildings.open(t, i, side)) continue;
      const j = buildings.next(i, side);
      const from = j < 0 ? 0 : t.height[j] * PER;
      const door = this.doorAt(i, side);
      const awning = from === GROUND && !door && this.shopAt(i, side) && (seed >>> 7) % 3 !== 0;
      for (let a = 0; a < PER; a++) {
        this.outside(i, side, a, 1, h - 1, CORNICE);
        if (a % 2 === 0 && h - 2 >= from) this.outside(i, side, a, 1, h - 2, CORNICE);
        if (awning) this.outside(i, side, a, 1, GROUND + 3, a % 2 === 0 ? AWNINGS[(seed >>> 4) % 4] : AWNING_LIGHT);
      }
      if (from !== GROUND) continue;
      if (door) this.outside(i, side, 3, 1, GROUND + 4, LANTERN);
      const n = hash(i * 4 + side + 5000);
      const escape = buildings.props[i] & Prop.Escape && buildings.face[i] === side;
      if (n % 6 === 0 && !escape) {
        const y = GROUND + PER * (1 + (n >>> 8) % 3) + 1;
        if (y < h - 3) this.outside(i, side, 1 + ((n >>> 4) & 1), 0, y, AIRCON);
        if (y < h - 3) this.outside(i, side, 1 + ((n >>> 4) & 1), 1, y, FAN);
      }
    }
  }

  /** Upright signs that stand out from the wall over the pavement. */
  private signs(i: number): void {
    const { buildings, t } = this;
    for (let side = 0; side < 4; side++) {
      const color = buildings.sign(i, side);
      const j = buildings.next(i, side);
      if (color === null || j < 0 || t.height[j] > OPEN_GROUND) continue;
      const top = Math.min(t.height[i] * PER - 3, GROUND + 12);
      for (let y = GROUND + 6; y < top; y++) {
        for (const out of [1, 2]) this.outside(i, side, 1, out, y, (y & 3) === 1 ? SIGN_MARK : material(color, 0, Tile.Plain, GLOW));
      }
    }
  }

  private props(i: number): void {
    const { v, buildings, t } = this;
    const props = buildings.props[i];
    if (props === 0) return;
    const h = t.height[i] * PER;
    const x0 = (i % MAP_W) * PER;
    const z0 = Math.floor(i / MAP_W) * PER;
    const slab = (y: number, inset: number, mat: number, round = false) => {
      for (let z = inset; z < PER - inset; z++) {
        for (let x = inset; x < PER - inset; x++) {
          const corner = (x === inset || x === PER - 1 - inset) && (z === inset || z === PER - 1 - inset);
          if (!(round && corner)) v.set(x0 + x, y, z0 + z, mat);
        }
      }
    };
    if (props & Prop.Escape) this.fireEscape(i, buildings.face[i], h);
    if (props & Prop.Stoop) {
      for (let a = 1; a < 3; a++) {
        this.outside(i, buildings.face[i], a, 1, GROUND, STOOP);
        this.outside(i, buildings.face[i], a, 1, GROUND + 1, STOOP);
        this.outside(i, buildings.face[i], a, 2, GROUND, STOOP);
      }
    }
    if (props & Prop.Spire) {
      slab(h, 0, PIER, true);
      slab(h + 1, 1, PIER);
      slab(h + 2, 1, SPANDREL);
      for (let y = h + 3; y < h + 11; y++) v.set(x0 + 1, y, z0 + 1, STEEL);
      v.set(x0 + 1, h + 11, z0 + 1, BEACON);
    }
    if (props & Prop.AirCon) {
      for (let k = 0; k < 6; k++) {
        v.set(x0 + (k % 3), h, z0 + 1 + (k < 3 ? 0 : 1), AIRCON);
        v.set(x0 + (k % 3), h + 1, z0 + 1 + (k < 3 ? 0 : 1), k % 3 === 1 ? FAN : AIRCON);
      }
    }
    if (props & Prop.Hut && !this.sheds.has(buildings.seed[i])) {
      for (let y = h; y < h + 3; y++) slab(y, 0, BRICKS[1]);
      v.set(x0 + 1, h, z0 + 3, DOORS[2]);
      v.set(x0 + 1, h + 1, z0 + 3, DOORS[2]);
      slab(h + 3, 0, CAP);
    }
    if (props & Prop.Tank) {
      for (let k = 0; k < 4; k++) v.run(x0 + (k & 1) * 3, z0 + (k >> 1) * 3, h, h + 3, IRON);
      for (let y = h + 2; y < h + 6; y++) slab(y, 0, y === h + 4 ? HOOP : STAVES, y !== h + 2);
      slab(h + 6, 0, CAP, true);
      slab(h + 7, 1, CAP);
    }
  }

  /** A landing per storey, joined by stairs that climb one way and then the other. */
  private fireEscape(i: number, side: number, h: number): void {
    for (let y = GROUND + PER; y < h - 1; y += PER) {
      for (let a = 0; a < PER; a++) this.outside(i, side, a, 1, y, IRON);
      if (y + PER >= h - 1) continue;
      const back = (y / PER) % 2 === 0;
      for (let k = 0; k < 3; k++) this.outside(i, side, back ? 3 - k : k, 1, y + 1 + k, IRON);
    }
  }
}
