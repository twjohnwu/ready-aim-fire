// The country around the playable area: an apron of ground that starts at the height and in the
// material of the map's edge, with the scenery of outskirts.ts on it. It is built once per match into
// a few merged meshes. The fog of the barrel view ends well inside it, so its far edge never shows.
import * as THREE from 'three';
import { Block, MAP_D, MAP_W, type MapId, type Terrain } from '../contract';
import { OPEN_GROUND } from '../sim/terrain';
import { type Beyond, offMap, outBy } from './beyond';
import type { Weathering } from './looks';
import type { Land, Spot } from './outskirts';
import { pickQuality, type Quality } from './quality';
import type { Res } from './res';
import { bump, DEEP_WATER, groundSkins, natural, rnd, shade, type Skin, skin, waterSkin } from './skins';
import { COLORS, SWAY_REACH, WIND_X, WIND_Z } from './terrain';
import { paintTiles, VERTEX_UNIT, voxelMaterial, type VoxelUniforms } from './textures';
import { THEMES } from './themes';
import { quadIndex, Quads } from './volume';

/** How far the ground goes on past the border, in blocks. */
export const REACH = 640;
/** Width of the strip along the border that has the bumps of the voxel terrain. */
const FRINGE = 2;
/** Up to here the ground has patches of colour as small as on the map. */
const NEAR = 8;
const VOXEL = 0.25;
const UNITS = 1 / VERTEX_UNIT;
/** What hangs this high over the field, as a crane's jib does, fades while the camera is over it. */
const ALOFT = OPEN_GROUND + 4;
const FADED = 0.25;
/** Distances from the border up to which the cells of the ground have a size. */
const CELL_SIZES: Record<Quality, [number, number][]> = {
  high: [[16, 1], [48, 2], [104, 4], [160, 8], [240, 80], [400, 160], [REACH, 240]],
  low: [[4, 1], [104, 4], [160, 8], [240, 80], [400, 160], [REACH, 240]],
};
/** Side of the squares in which solid scenery is looked up. */
const BUCKET = 8;
/** Meshes the ground and scenery are split into, by the side of the map, so those out of view are skipped. */
const SECTORS = 4;
/** Distance between the posts on the border, and the dashes between them: length and period. */
const POST_EVERY = 4;
const DASH = 1.25;
const DASH_EVERY = 2;

/** Positions of the cell edges along one axis: whole blocks on and near the map, coarser farther out. */
function edges(size: number, quality: Quality): number[] {
  const out: number[] = [];
  let d = 0;
  for (const [to, step] of CELL_SIZES[quality]) while (d < to) out.push(d += step);
  const list = out.map((v) => -v).reverse();
  for (let v = 0; v <= size; v++) list.push(v);
  return list.concat(out.map((v) => size + v));
}

/** The cell that holds each whole block along one axis, from -REACH on. */
function lookup(list: number[]): Uint16Array {
  const cells = new Uint16Array(list[list.length - 1] + REACH);
  for (let i = 0; i + 1 < list.length; i++) cells.fill(i, list[i] + REACH, list[i + 1] + REACH);
  return cells;
}

/** Something on the ground that stops a shot. */
interface Solid { x0: number; x1: number; z0: number; z1: number; top: number; kind: Block }

/** Ground cells between two lists of edges; a cell without a top is left out. */
class Patch {
  readonly nx: number;
  readonly h: Float32Array;
  readonly top: (Skin | null)[];
  readonly side: Skin[];

  constructor(readonly xs: number[], readonly zs: number[]) {
    this.nx = xs.length - 1;
    const cells = this.nx * (zs.length - 1);
    this.h = new Float32Array(cells);
    this.top = new Array<Skin | null>(cells).fill(null);
    this.side = new Array<Skin>(cells);
  }

  /** Draws the tops and, down to what `floor` gives beside them, the sides. */
  mesh(floor: (x: number, z: number) => number, add: AddQuad): void {
    this.tops(add);
    for (let dir = 0; dir < 6; dir++) if (dir >> 1 !== 1) this.sides(dir, floor, add);
  }

  private tops(add: AddQuad): void {
    const { nx, h, top, xs, zs } = this;
    const nz = zs.length - 1;
    const done = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const c = j * nx + i;
        const look = top[c];
        if (!look || done[c]) continue;
        const same = (k: number) => !done[k] && top[k] === look && h[k] === h[c];
        let w = 1;
        while (i + w < nx && same(c + w)) w++;
        let d = 1;
        grow: for (; j + d < nz; d++) for (let n = 0; n < w; n++) if (!same(c + d * nx + n)) break grow;
        for (let n = 0; n < d; n++) done.fill(1, c + n * nx, c + n * nx + w);
        add(2, h[c], xs[i], xs[i + w], zs[j], zs[j + d], look);
      }
    }
  }

  private sides(dir: number, floor: (x: number, z: number) => number, add: AddQuad): void {
    const { nx, h, top, side, xs, zs } = this;
    const nz = zs.length - 1;
    const acrossX = dir < 2;
    const far = (dir & 1) === 0 ? 1 : 0;
    const out = far ? 0.01 : -0.01;
    const [lines, along] = acrossX ? [nx, zs] : [nz, xs];
    for (let a = 0; a < lines; a++) {
      const at = (acrossX ? xs : zs)[a + far];
      let from = 0;
      let last = -1;
      let low = 0;
      const flush = (end: number) => {
        if (last >= 0) add(dir, at, along[from], along[end], low, h[last], side[last]);
        last = -1;
      };
      for (let b = 0; b + 1 < along.length; b++) {
        const c = acrossX ? b * nx + a : a * nx + b;
        const middle = (along[b] + along[b + 1]) / 2;
        const down = top[c] ? (acrossX ? floor(at + out, middle) : floor(middle, at + out)) : Infinity;
        if (last >= 0 && down === low && h[c] === h[last] && side[c] === side[last]) continue;
        flush(b);
        if (down >= h[c]) continue;
        from = b;
        last = c;
        low = down;
      }
      flush(along.length - 1);
    }
  }
}

/** A face as in Quads.add, in blocks. */
type AddQuad = (dir: number, at: number, u0: number, u1: number, v0: number, v1: number, look: Skin) => void;

/** The mesh of these faces, with buffers of just their size. */
function solidify(quads: Quads, material: THREE.Material): THREE.Mesh {
  const n = quads.count;
  const shape = new THREE.BufferGeometry();
  shape.setAttribute('position', new THREE.BufferAttribute(quads.position.slice(0, n * 16), 4));
  shape.setAttribute('aColor', new THREE.BufferAttribute(new Uint8Array(quads.color.slice(0, n * 4).buffer), 4, true));
  shape.setAttribute('aFace', new THREE.BufferAttribute(new Uint8Array(quads.face.slice(0, n * 4).buffer), 4));
  shape.setIndex(new THREE.BufferAttribute(quadIndex(n), 1));
  shape.computeBoundingSphere();
  const mesh = new THREE.Mesh(shape, material);
  mesh.scale.setScalar(VERTEX_UNIT);
  return mesh;
}

/** The ground of the map's edge next to a point outside, without what is built on it. */
function edgeOf(t: Terrain, x: number, z: number): Spot {
  const cx = Math.max(0, Math.min(MAP_W - 1, Math.floor(x)));
  const cz = Math.max(0, Math.min(MAP_D - 1, Math.floor(z)));
  const i = cz * MAP_W + cx;
  const kind = t.kind[i] as Block;
  const h = t.height[i];
  // Embankments and slopes are ground; anything else above the open ground stands on it.
  if (h <= OPEN_GROUND || natural(kind) || kind === Block.Rail) return { kind, h };
  return { kind: kind === Block.Leaf ? Block.Grass : Block.Concrete, h: OPEN_GROUND };
}

/** The match's seed is not in its state, but the map it made is. */
function seedOf(t: Terrain): number {
  let h = 2166136261;
  for (let i = 0; i < t.kind.length; i++) h = Math.imul(h ^ (t.kind[i] * 32 + t.height[i]), 16777619);
  return (h ^ (h >>> 15)) & 0xffff;
}

export class Surround implements Beyond {
  readonly group = new THREE.Group();
  private readonly fine: boolean;
  private solid: THREE.Material;
  private wetness: THREE.Material;
  private hanging: THREE.Material;
  private uniforms: VoxelUniforms = {
    uTime: { value: 0 }, uWind: { value: new THREE.Vector3(WIND_X, WIND_Z, SWAY_REACH) },
  };
  private xs: number[];
  private zs: number[];
  private cellX: Uint16Array;
  private cellZ: Uint16Array;
  /** Of every cell of the ground: what it is made of, its height, and its water's surface (-1 without). */
  private kind: Uint8Array;
  private height: Float32Array;
  private water: Float32Array;
  private solids = new Map<number, Solid[]>();
  private weathering: Weathering | undefined;
  /** The deep water of the map, which goes on beyond its border, and its colour. */
  private deep: ReadonlySet<number> = new Set();
  private deepWater = DEEP_WATER;

  constructor(res: Res, quality: Quality = pickQuality()) {
    this.fine = quality === 'high';
    this.xs = edges(MAP_W, quality);
    this.zs = edges(MAP_D, quality);
    this.cellX = lookup(this.xs);
    this.cellZ = lookup(this.zs);
    const cells = (this.xs.length - 1) * (this.zs.length - 1);
    this.kind = new Uint8Array(cells);
    this.height = new Float32Array(cells);
    this.water = new Float32Array(cells);
    const tiles = res.own(paintTiles());
    this.solid = voxelMaterial(res, tiles, this.uniforms);
    this.wetness = voxelMaterial(res, tiles, this.uniforms, { transparent: true, depthWrite: false });
    this.hanging = voxelMaterial(res, tiles, this.uniforms, { transparent: true });
    res.own(this);
  }

  /**
   * Builds the surroundings of a match and frees those built before. They go by `laid`, the terrain as the match began, where `t`
   * may be dug by then: so they stay the same for the whole match, however often it is loaded.
   */
  load(map: MapId, t: Terrain, deep: readonly number[] = [], laid: Terrain = t): void {
    this.dispose();
    this.deep = new Set(deep);
    this.deepWater = THEMES[map].look?.deepWater ?? DEEP_WATER;
    this.weathering = THEMES[map].look?.weathering;
    const sectors = Array.from({ length: SECTORS }, () => new Quads(2000));
    const sheet = new Quads(500);
    const high = new Quads(200);
    let lowest = Infinity;
    const land = this.survey(map, laid);

    const put = (quads: Quads, dir: number, at: number, u0: number, u1: number, v0: number, v1: number, look: Skin) => {
      quads.add(dir, at * UNITS, u0 * UNITS, u1 * UNITS, v0 * UNITS, v1 * UNITS, look.rgba, look.tile, look.look);
    };
    const add: AddQuad = (dir, at, u0, u1, v0, v1, look) => {
      const u = (u0 + u1) / 2;
      const x = dir < 2 ? at : u;
      const z = dir < 2 ? u : dir < 4 ? (v0 + v1) / 2 : at;
      put(sectors[sectorOf(x, z)], dir, at, u0, u1, v0, v1, look);
    };

    this.ground(add);
    this.pour((dir, at, u0, u1, v0, v1, look) => put(sheet, dir, at, u0, u1, v0, v1, look));
    this.border(add);
    THEMES[map].dress({
      ...land,
      ground: (x, z) => this.level(x, z),
      box: (x0, x1, y0, y1, z0, z1, side, roof = side, bottom = false) => {
        const isAloft = y0 >= ALOFT && x0 < MAP_W && x1 > 0 && z0 < MAP_D && z1 > 0;
        if (isAloft) lowest = Math.min(lowest, y0);
        const face: AddQuad = isAloft ? (dir, at, u0, u1, v0, v1, look) => put(high, dir, at, u0, u1, v0, v1, look) : add;
        face(0, x1, z0, z1, y0, y1, side);
        face(1, x0, z0, z1, y0, y1, side);
        face(4, z1, x0, x1, y0, y1, side);
        face(5, z0, x0, x1, y0, y1, side);
        face(2, y1, x0, x1, z0, z1, roof);
        if (bottom) face(3, y0, x0, x1, z0, z1, side);
      },
      flat: (x0, x1, y, z0, z1, look) => add(2, y, x0, x1, z0, z1, look),
      stops: (x0, x1, z0, z1, top, kind) => this.stops({ x0, x1, z0, z1, top, kind }),
    });

    for (const quads of sectors) if (quads.count > 0) this.group.add(solidify(quads, this.solid));
    if (sheet.count > 0) this.group.add(solidify(sheet, this.wetness));
    if (high.count > 0) {
      const mesh = solidify(high, this.hanging) as THREE.Mesh;
      mesh.name = 'aloft';
      mesh.onBeforeRender = (_renderer, _scene, camera) => {
        this.hanging.opacity = camera.position.y > lowest ? FADED : 1;
        this.hanging.depthWrite = this.hanging.opacity === 1;
      };
      this.group.add(mesh);
    }
  }

  /** The water glints on the same clock as the picture. */
  update(dt: number): void {
    this.uniforms.uTime.value += dt;
  }

  dispose(): void {
    for (const mesh of this.group.children) (mesh as THREE.Mesh).geometry.dispose();
    this.group.clear();
    this.solids.clear();
  }

  top(x: number, z: number): number {
    const c = this.cellAt(x, z);
    let top = this.water[c] >= 0 ? this.water[c] : this.onFringe(x, z) ? this.fringeTop(x, z) : this.height[c];
    for (const s of this.solids.get(bucketOf(x, z)) ?? []) {
      if (s.top > top && x >= s.x0 && x < s.x1 && z >= s.z0 && z < s.z1) top = s.top;
    }
    return top;
  }

  wet(x: number, z: number): boolean {
    const water = this.water[this.cellAt(x, z)];
    return water >= 0 && this.top(x, z) === water;
  }

  debris(x: number, z: number): readonly number[] {
    const top = this.top(x, z);
    const s = this.solids.get(bucketOf(x, z))?.find((o) => o.top === top && x >= o.x0 && x < o.x1 && z >= o.z0 && z < o.z1);
    const color = COLORS[s?.kind ?? (this.kind[this.cellAt(x, z)] as Block)];
    return [color, shade(color, 0.7)];
  }

  /** Water's surface or the ground, without bumps and what stands there. */
  private level(x: number, z: number): number {
    const c = this.cellAt(x, z);
    return this.water[c] >= 0 ? this.water[c] : this.height[c];
  }

  private cellAt(x: number, z: number): number {
    const i = Math.max(0, Math.min(this.cellX.length - 1, Math.floor(x) + REACH));
    const j = Math.max(0, Math.min(this.cellZ.length - 1, Math.floor(z) + REACH));
    return this.cellZ[j] * (this.xs.length - 1) + this.cellX[i];
  }

  private onFringe(x: number, z: number): boolean {
    return this.fine && outBy(x, z) < FRINGE;
  }

  /** Natural ground has the bumps that sculpt.ts gives it on the map. */
  private fringeTop(x: number, z: number): number {
    const c = this.cellAt(x, z);
    const bumpy = natural(this.kind[c] as Block);
    return this.height[c] + (bumpy ? bump(Math.floor(x / VOXEL), Math.floor(z / VOXEL)) * VOXEL : 0);
  }

  private stops(s: Solid): void {
    for (let z = Math.floor(s.z0 / BUCKET); z * BUCKET < s.z1; z++) {
      for (let x = Math.floor(s.x0 / BUCKET); x * BUCKET < s.x1; x++) {
        const key = bucketOf(x * BUCKET, z * BUCKET);
        const list = this.solids.get(key);
        if (list) list.push(s);
        else this.solids.set(key, [s]);
      }
    }
  }

  // ---------- ground ----------

  /** Asks the outskirts what every cell is, and notes it for the drawing and the shots. */
  private survey(map: MapId, laid: Terrain): Land {
    const { xs, zs, fine } = this;
    const seed = seedOf(laid);
    const land: Land = { fine, seed, snow: this.weathering === 'snow', chance: (x, z, salt) => rnd(x, z, salt * 131 + seed) };
    const outskirts = THEMES[map];
    for (let j = 0, c = 0; j + 1 < zs.length; j++) {
      for (let i = 0; i + 1 < xs.length; i++, c++) {
        const x = (xs[i] + xs[i + 1]) / 2;
        const z = (zs[j] + zs[j + 1]) / 2;
        if (!offMap(x, z)) continue;
        const { kind, h } = outskirts.land(x, z, outBy(x, z), edgeOf(laid, x, z), land);
        this.kind[c] = kind;
        this.water[c] = -1;
        this.height[c] = h;
        if (kind === Block.Water) {
          // Surface and bed as each quality draws them on the map.
          this.water[c] = h - (fine ? 3 : 2) * VERTEX_UNIT;
          this.height[c] = fine ? Math.max(1, h / VOXEL - 3) * VOXEL : Math.max(h - 0.5625, 0.125);
        } else if (kind === Block.Rail && fine) this.height[c] = h - VOXEL; // ballast between the sleepers
      }
    }
    return land;
  }

  private ground(add: AddQuad): void {
    const { xs, zs, fine } = this;
    const wide = new Patch(xs, zs);
    for (let j = 0, c = 0; j + 1 < zs.length; j++) {
      for (let i = 0; i + 1 < xs.length; i++, c++) {
        const x = (xs[i] + xs[i + 1]) / 2;
        const z = (zs[j] + zs[j + 1]) / 2;
        if (offMap(x, z) && !this.onFringe(x, z)) this.paint(wide, c, x, z, this.height[c]);
      }
    }
    // Under the map there is nothing, so a crater at the border shows the wall of the apron.
    const floor = (x: number, z: number) => (
      offMap(x, z) ? this.height[this.cellAt(x, z)] - (this.onFringe(x, z) ? VOXEL : 0) : 0
    );
    wide.mesh(floor, add);
    if (!fine) return;

    const line = (size: number) => Array.from({ length: (size + 2 * FRINGE) / VOXEL + 1 }, (_, i) => i * VOXEL - FRINGE);
    const strip = new Patch(line(MAP_W), line(MAP_D));
    for (let j = 0, c = 0; j + 1 < strip.zs.length; j++) {
      for (let i = 0; i + 1 < strip.xs.length; i++, c++) {
        const x = strip.xs[i] + VOXEL / 2;
        const z = strip.zs[j] + VOXEL / 2;
        if (!offMap(x, z)) continue;
        this.paint(strip, c, x, z, this.fringeTop(x, z));
        const along = x < 0 || x >= MAP_W ? z : x;
        const marked = outBy(x, z) < VOXEL && along - Math.floor(along / DASH_EVERY) * DASH_EVERY < DASH;
        if (marked && this.water[this.cellAt(x, z)] < 0) strip.top[c] = LINE;
      }
    }
    strip.mesh((x, z) => (!offMap(x, z) ? 0 : this.onFringe(x, z) ? this.fringeTop(x, z) : this.height[this.cellAt(x, z)]), add);
  }

  private paint(patch: Patch, c: number, x: number, z: number, h: number): void {
    const [top, side] = groundSkins(
      this.kind[this.cellAt(x, z)] as Block, x, z, h, this.fine, outBy(x, z) < (this.fine ? NEAR : 1), this.weathering,
    );
    patch.h[c] = h;
    patch.top[c] = top;
    patch.side[c] = side;
  }

  private pour(add: AddQuad): void {
    const { xs, zs, water, fine } = this;
    const sheet = new Patch(xs, zs);
    for (let j = 0, c = 0; j + 1 < zs.length; j++) {
      for (let i = 0; i + 1 < xs.length; i++, c++) {
        const x = (xs[i] + xs[i + 1]) / 2;
        const z = (zs[j] + zs[j + 1]) / 2;
        if (water[c] < 0 || !offMap(x, z)) continue;
        const dry = (px: number, pz: number) => offMap(px, pz) && water[this.cellAt(px, pz)] < 0;
        const bank = dry(xs[i] - 0.5, z) || dry(xs[i + 1] + 0.5, z) || dry(x, zs[j] - 0.5) || dry(x, zs[j + 1] + 0.5);
        sheet.h[c] = water[c];
        const [ex, ez] = [Math.min(MAP_W - 1, Math.max(0, Math.floor(x))), Math.min(MAP_D - 1, Math.max(0, Math.floor(z)))];
        sheet.top[c] = waterSkin(x, z, bank, fine, this.deep.has(ez * MAP_W + ex) ? this.deepWater : undefined);
      }
    }
    sheet.mesh(() => Infinity, add); // no sides
  }

  /** Marks where the playable area ends: low posts, buoys on water, and dashes on the ground. */
  private border(add: AddQuad): void {
    const mark = (x: number, z: number) => {
      const c = this.cellAt(x, z);
      if (this.kind[c] === Block.Road || this.kind[c] === Block.Rail) return; // nothing stands in the way there
      const wet = this.water[c] >= 0;
      const half = wet ? 0.1875 : 0.0625;
      const y0 = this.level(x, z) - VOXEL;
      const y1 = y0 + VOXEL + (wet ? 0.25 : 0.5);
      const side = wet ? CAP : POST;
      add(0, x + half, z - half, z + half, y0, y1, side);
      add(1, x - half, z - half, z + half, y0, y1, side);
      add(4, z + half, x - half, x + half, y0, y1, side);
      add(5, z - half, x - half, x + half, y0, y1, side);
      add(2, y1, x - half, x + half, z - half, z + half, CAP);
    };
    const off = 0.375;
    for (let x = 0; x <= MAP_W; x += POST_EVERY) for (const z of [-off, MAP_D + off]) mark(x, z);
    for (let z = POST_EVERY; z < MAP_D; z += POST_EVERY) for (const x of [-off, MAP_W + off]) mark(x, z);
    if (this.fine) return; // the fringe has the dashes in its voxels
    const dash = (x0: number, x1: number, z0: number, z1: number) => {
      const c = this.cellAt((x0 + x1) / 2, (z0 + z1) / 2);
      if (this.water[c] < 0) add(2, this.height[c] + VERTEX_UNIT, x0, x1, z0, z1, LINE);
    };
    for (let x = 0; x < MAP_W; x += DASH_EVERY) for (const z of [-VOXEL, MAP_D]) dash(x, x + DASH, z, z + VOXEL);
    for (let z = 0; z < MAP_D; z += DASH_EVERY) for (const x of [-VOXEL, MAP_W]) dash(x, x + VOXEL, z, z + DASH);
  }
}

const LINE = skin(0xd8d3b8, 0);
const POST = skin(0xd9d2c0, 1);
const CAP = skin(0xc8452e, 0);

function sectorOf(x: number, z: number): number {
  const dx = Math.max(-x, x - MAP_W);
  const dz = Math.max(-z, z - MAP_D);
  if (dx > dz) return x < 0 ? 0 : 1;
  return z < 0 ? 2 : 3;
}

function bucketOf(x: number, z: number): number {
  return Math.floor(z / BUCKET) * 4096 + Math.floor(x / BUCKET);
}
