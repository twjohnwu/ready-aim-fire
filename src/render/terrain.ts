// Terrain: one instanced column per cell, plus instanced trunks, tiered tree crowns (swaying in
// the wind), water and the boxes that dress the buildings. All carry textures (textures.ts).
// Each mesh keeps its shown instances packed at the front, so nothing hidden is submitted.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Block, MAP_D, MAP_W, type Terrain, type VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import { OPEN_GROUND } from '../sim/terrain';
import { Buildings, Style, type AddBox } from './buildings';
import { terrainTop } from './projectiles';
import type { Res } from './res';
import { paintTiles, Tile, tiledMaterial } from './textures';

const CELLS = MAP_W * MAP_D;
/** Columns this close to the barrel camera, or to its line of sight, are in the way (blocks). */
const NEAR_CAMERA = 3;
const SIGHT_HALF_WIDTH = 2;
/** Height of the crown at the top of a tree; the trunk fills the rest of the column. */
const LEAF_HEIGHT = 2.4;
/** The tiers of a crown: bottom and top as shares of its height, and width in blocks. */
const TIERS = [[0, 0.42, 1.5], [0.38, 0.74, 1.1], [0.7, 1, 0.7]];
/** Room for building decorations; boxes past it are not drawn. */
const MAX_DECOR = 4096;
/** Opacity of the outline left where a column is drawn cut down. */
const GHOST_OPACITY = 0.18;

/** Brightness kept by the cells around a crater. */
const SINGED = 0.68;
/** Share of the cells around a crater that carry loose rubble. */
const RUBBLE = 0.45;
const RUBBLE_COLORS = [0x6d5a48, 0x4a3d33, 0x8b8f94, 0x2c241f];

const COLORS: Record<Block, number> = {
  [Block.Grass]: 0x6fae4a,
  [Block.Dirt]: 0x8c6440,
  [Block.Sand]: 0xdcc58c,
  [Block.Stone]: 0x8b8f94,
  [Block.Road]: 0x4a4d55,
  [Block.Rail]: 0x756d62,
  [Block.Wood]: 0x9c6b3c,
  [Block.Leaf]: 0x3c7c34,
  [Block.Brick]: 0xa85342,
  [Block.Concrete]: 0xb5b3aa,
  [Block.Metal]: 0x7f91a6,
  [Block.Water]: 0x2f6fb5,
  [Block.Scorched]: 0x332a25,
};

/** Colours of the debris thrown out of a column, by the kind at its top. */
const DEBRIS_OF: number[][] = Object.values(COLORS).map((color, kind) => {
  if (kind === Block.Grass) return [color, COLORS[Block.Dirt], COLORS[Block.Dirt]];
  if (kind === Block.Leaf) return [color, color, COLORS[Block.Wood]];
  if (kind === Block.Water) return [0x4a9be0, 0x9fd0f5, 0xffffff];
  return [color, new THREE.Color(color).multiplyScalar(0.7).getHex()];
});

/** Face tiles of a column by kind: top, side in the topmost block, side below. */
const TILES: Record<Block, [Tile, Tile, Tile]> = {
  [Block.Grass]: [Tile.GrassTop, Tile.GrassSide, Tile.Dirt],
  [Block.Dirt]: [Tile.Dirt, Tile.Dirt, Tile.Dirt],
  [Block.Sand]: [Tile.Sand, Tile.Sand, Tile.Sand],
  [Block.Stone]: [Tile.Stone, Tile.Stone, Tile.Stone],
  [Block.Road]: [Tile.Road, Tile.RoadSide, Tile.Stone],
  [Block.Rail]: [Tile.RailTop, Tile.Gravel, Tile.Gravel],
  [Block.Wood]: [Tile.Planks, Tile.Planks, Tile.Planks],
  [Block.Leaf]: [Tile.Leaf, Tile.Leaf, Tile.Leaf],
  [Block.Brick]: [Tile.Brick, Tile.Brick, Tile.Brick],
  [Block.Concrete]: [Tile.Concrete, Tile.Concrete, Tile.Concrete],
  [Block.Metal]: [Tile.Metal, Tile.Metal, Tile.Metal],
  [Block.Water]: [Tile.Sand, Tile.Sand, Tile.Sand],
  [Block.Scorched]: [Tile.Scorched, Tile.Scorched, Tile.Scorched],
};

/** Window tile of each building style, and the share of its windows that are lit. */
const FACADES: [Tile, number][] = [[Tile.Brick, 0], [Tile.Brownstone, 0.22], [Tile.Deco, 0.3], [Tile.Glass, 0.18]];

/** Crowns are moved this often. */
const SWAY_STEP = 1 / 30;
/** The way the wind blows, as a unit vector in x and z. */
const WIND_X = 0.8;
const WIND_Z = 0.6;
/** Largest movement of the top of a crown; lower tiers move in proportion to their height. */
const SWAY_REACH = 0.11;

/** Fixed per-cell noise in [0, 1), so a rebuilt cell keeps its shade. */
function noise(i: number): number {
  return ((Math.imul(i + 1, 2654435761) >>> 8) % 1000) / 1000;
}

/** An instanced mesh with at most one instance per cell, and which slot each cell holds. */
interface Layer {
  mesh: THREE.InstancedMesh;
  /** Slot of each cell, -1 while the cell has no instance here. */
  slot: Int16Array;
  /** Cell of each slot below mesh.count. */
  cell: Int16Array;
  /** Face tiles of each slot: top, topmost side, lower side, share of lit windows. */
  tile: THREE.InstancedBufferAttribute;
}

export class TerrainView {
  readonly group = new THREE.Group();
  private ground: Layer;
  private trunks: Layer;
  private leaves: Layer;
  private water: Layer;
  /** The removed upper part of each cut column: it still blocks shots and driving. */
  private ghosts: THREE.InstancedMesh;
  readonly buildings = new Buildings();
  /** Setbacks, cornices, fire escapes and rooftop props, rebuilt when the terrain changes. */
  private decor: THREE.InstancedMesh;
  private decorTile: THREE.InstancedBufferAttribute;
  /** 1 on a road cell that carries a lane dash: 1 along x, 2 along z. */
  private lane = new Uint8Array(CELLS);
  private m = new THREE.Matrix4();
  private color = new THREE.Color();
  /** 1 where the column is drawn cut down to `cutLevel`; `want` is this frame's answer. */
  private cut = new Uint8Array(CELLS);
  private want = new Uint8Array(CELLS);
  private cutLevel = 0;
  /** Kind each cell is drawn as; still the old one while the events of a crater are handled. */
  private kinds = new Uint8Array(CELLS);
  /** Height of each leaf block, and of its bottom where it sways. */
  private leafH = new Float32Array(CELLS);
  private leafBase = new Float32Array(CELLS);
  private windTime = 0;
  private windWait = 0;

  constructor(res: Res) {
    /** A mesh of textured boxes; the shape is copied because it gains a per-instance attribute. */
    const instanced = (shape: THREE.BufferGeometry, mat: THREE.Material, max: number) => {
      const tile = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
      shape.setAttribute('aTile', tile);
      const mesh = res.own(new THREE.InstancedMesh(res.own(shape), mat, max));
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.setColorAt(0, this.color); // allocates the colours now rather than in play
      mesh.count = 0;
      this.group.add(mesh);
      return { mesh, tile };
    };
    const make = (mat: THREE.Material, shape: THREE.BufferGeometry = res.box.clone()): Layer => (
      { ...instanced(shape, mat, CELLS), slot: new Int16Array(CELLS).fill(-1), cell: new Int16Array(CELLS) }
    );
    const tiles = res.own(paintTiles());
    const lit = tiledMaterial(res, tiles);
    // A crown is its tiers as one shape, standing on y = 0 and one unit high.
    const tiers = TIERS.map(([y0, y1, w]) => new THREE.BoxGeometry(w, y1 - y0, w).translate(0, (y0 + y1) / 2, 0));
    const crown = mergeGeometries(tiers);
    for (const tier of tiers) tier.dispose();
    this.ground = make(lit);
    this.trunks = make(lit);
    this.leaves = make(lit, crown);
    this.water = make(tiledMaterial(res, tiles, { transparent: true, opacity: 0.6, depthWrite: false }));
    const decor = instanced(res.box.clone(), lit, MAX_DECOR);
    this.decor = decor.mesh;
    this.decorTile = decor.tile;
    this.ghosts = res.own(new THREE.InstancedMesh(res.box, res.own(new THREE.MeshLambertMaterial({
      color: 0xffffff, transparent: true, opacity: GHOST_OPACITY, depthWrite: false,
    })), CELLS));
    this.ghosts.frustumCulled = false;
    this.ghosts.setColorAt(0, this.color); // allocates the colours now rather than in play
    this.ghosts.count = 0;
    this.group.add(this.ghosts);
    // A dark plinth so the map edge does not float in the sky.
    res.cube(this.group, res.solid(0x3b3028), MAP_W + 0.6, 1, MAP_D + 0.6, MAP_W / 2, -0.55, MAP_D / 2);
  }

  load(t: Terrain): void {
    this.buildings.load(t);
    this.markLanes(t);
    this.cut.fill(0);
    this.ghosts.count = 0;
    for (const layer of this.layers()) {
      layer.mesh.count = 0;
      layer.slot.fill(-1);
    }
    for (let i = 0; i < CELLS; i++) this.setCell(t, i);
    this.flush();
    this.dress(t);
  }

  update(t: Terrain, cells: number[]): void {
    for (const i of cells) {
      if (i < 0 || i >= CELLS) continue;
      this.setCell(t, i);
      // The neighbours of a new crater are singed.
      const x = i % MAP_W;
      const z = Math.floor(i / MAP_W);
      for (let nz = Math.max(0, z - 1); nz <= Math.min(MAP_D - 1, z + 1); nz++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(MAP_W - 1, x + 1); nx++) this.setCell(t, nz * MAP_W + nx);
      }
    }
    this.flush();
    this.dress(t);
    if (cells.some((i) => this.cut[i] === 1)) this.drawGhosts(t);
  }

  /**
   * Leans the crowns from the top of their trunks, with a gust that now and then travels
   * across the map. Drawing only; works on whatever crowns are shown, at most 30 times a second.
   */
  sway(dt: number): void {
    this.windTime += dt;
    this.windWait += dt;
    if (this.windWait < SWAY_STEP) return;
    this.windWait %= SWAY_STEP;
    const { mesh, cell } = this.leaves;
    if (mesh.count === 0) return;
    const t = this.windTime;
    for (let k = 0; k < mesh.count; k++) {
      const i = cell[k];
      const x = (i % MAP_W) + 0.5;
      const z = Math.floor(i / MAP_W) + 0.5;
      const gust = Math.max(0, Math.sin((x * WIND_X + z * WIND_Z) * 0.11 - t * 1.1)) ** 8;
      // Within -0.5 .. 1, so the reach of the crown is bounded.
      const lean = Math.sin(t * 1.7 + x * 0.9 + z * 1.4 + noise(i) * 6) * 0.5 + gust * 0.5;
      const reach = lean * SWAY_REACH;
      // A shear: the foot of the crown stays put and the top moves the most.
      this.m.set(
        1, reach * WIND_X, 0, x,
        0, this.leafH[i], 0, this.leafBase[i],
        0, reach * WIND_Z, 1, z,
        0, 0, 0, 1,
      );
      mesh.setMatrixAt(k, this.m);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** True where the ground is water. */
  wet(x: number, z: number): boolean {
    return this.kinds[this.cellAt(x, z)] === Block.Water;
  }

  /** Debris colours for a blast at a point: of the column there, or of the wall it struck. */
  debrisAt(t: Terrain, x: number, y: number, z: number): readonly number[] {
    let i = this.cellAt(x, z);
    if (t.height[i] < y - 0.6) {
      for (let n = 0; n < 4; n++) {
        const side = this.cellAt(x + (n === 0 ? 0.7 : n === 1 ? -0.7 : 0), z + (n === 2 ? 0.7 : n === 3 ? -0.7 : 0));
        if (t.height[side] > y) i = side;
      }
    }
    return DEBRIS_OF[this.kinds[i]] ?? DEBRIS_OF[Block.Stone];
  }

  private cellAt(x: number, z: number): number {
    const cx = Math.max(0, Math.min(MAP_W - 1, Math.floor(x)));
    const cz = Math.max(0, Math.min(MAP_D - 1, Math.floor(z)));
    return cz * MAP_W + cx;
  }

  /** Height the column at a point is drawn at right now. */
  shownTop(t: Terrain, x: number, z: number): number {
    const h = terrainTop(t, x, z);
    const cx = Math.max(0, Math.min(MAP_W - 1, Math.floor(x)));
    const cz = Math.max(0, Math.min(MAP_D - 1, Math.floor(z)));
    return this.cut[cz * MAP_W + cx] === 1 ? Math.min(h, this.cutLevel) : h;
  }

  /**
   * Height the column under a barrel camera at (x, z) is drawn at: that column is always
   * near the eye, so clearView() cuts it in the same frame if it may be cut at all.
   */
  topUnderCamera(t: Terrain, x: number, z: number, player: VehicleState, computer: VehicleState): number {
    const h = terrainTop(t, x, z);
    const level = this.levelFor(player);
    const cx = Math.max(0, Math.min(MAP_W - 1, Math.floor(x)));
    const cz = Math.max(0, Math.min(MAP_D - 1, Math.floor(z)));
    return this.mayCut(h, level, cx, cz, player, computer) ? level : h;
  }

  /**
   * Cuts down the tall columns that are near `eye` or between it and `at`, and restores the
   * others; a null eye restores all. Only the drawing changes. Matrices are rewritten only
   * for cells whose state changed.
   */
  clearView(
    t: Terrain, eye: THREE.Vector3 | null, at: THREE.Vector3, player: VehicleState, computer: VehicleState,
  ): void {
    const { cut, want } = this;
    const level = this.levelFor(player);
    want.fill(0);
    if (eye) {
      const reach = Math.max(NEAR_CAMERA, SIGHT_HALF_WIDTH);
      const x0 = Math.max(0, Math.floor(Math.min(eye.x, at.x) - reach));
      const x1 = Math.min(MAP_W - 1, Math.floor(Math.max(eye.x, at.x) + reach));
      const z0 = Math.max(0, Math.floor(Math.min(eye.z, at.z) - reach));
      const z1 = Math.min(MAP_D - 1, Math.floor(Math.max(eye.z, at.z) + reach));
      const dx = at.x - eye.x;
      const dz = at.z - eye.z;
      const length2 = dx * dx + dz * dz || 1;
      for (let cz = z0; cz <= z1; cz++) {
        for (let cx = x0; cx <= x1; cx++) {
          const i = cz * MAP_W + cx;
          const h = t.height[i];
          const x = cx + 0.5 - eye.x;
          const z = cz + 0.5 - eye.z;
          const along = Math.max(0, Math.min(1, (x * dx + z * dz) / length2));
          const near = Math.hypot(x, z) <= NEAR_CAMERA;
          if (!near && Math.hypot(x - dx * along, z - dz * along) > SIGHT_HALF_WIDTH) continue;
          if (this.mayCut(h, level, cx, cz, player, computer)) want[i] = 1;
        }
      }
    }
    const moved = level !== this.cutLevel;
    this.cutLevel = level;
    let changed = false;
    for (let i = 0; i < CELLS; i++) {
      if (want[i] === cut[i] && !(moved && want[i])) continue;
      cut[i] = want[i];
      this.setCell(t, i);
      changed = true;
    }
    if (!changed) return;
    this.flush();
    this.dress(t);
    this.drawGhosts(t);
  }

  /** Repacks the decorations of every building column that stands whole and is not cut. */
  private dress(t: Terrain): void {
    this.decor.count = 0;
    for (let i = 0; i < CELLS; i++) {
      if (this.cut[i] !== 0) continue;
      if (this.buildings.intact(t, i)) this.buildings.decorate(t, i, this.addBox);
      this.rubble(t, i);
    }
    this.decor.instanceMatrix.needsUpdate = true;
    this.decor.instanceColor!.needsUpdate = true;
    this.decorTile.needsUpdate = true;
  }

  private addBox: AddBox = (x, y, z, w, h, d, color, top, side, below, lit) => {
    const k = this.decor.count;
    if (k === MAX_DECOR) return;
    this.decor.count = k + 1;
    this.m.makeScale(w, h, d).setPosition(x, y, z);
    this.decor.setMatrixAt(k, this.m);
    this.decor.setColorAt(k, this.color.setHex(color));
    this.decorTile.setXYZW(k, top, side, below, lit);
  };

  /** True for a cell that is not a crater itself but touches one. */
  private rim(t: Terrain, i: number): boolean {
    if (t.crater[i] === 1) return false;
    const x = i % MAP_W;
    const z = Math.floor(i / MAP_W);
    for (let nz = Math.max(0, z - 1); nz <= Math.min(MAP_D - 1, z + 1); nz++) {
      for (let nx = Math.max(0, x - 1); nx <= Math.min(MAP_W - 1, x + 1); nx++) {
        if (t.crater[nz * MAP_W + nx] === 1) return true;
      }
    }
    return false;
  }

  /** A loose cube or two on the open ground at the edge of a crater, the same at every rebuild. */
  private rubble(t: Terrain, i: number): void {
    const kind = t.kind[i] as Block;
    if (kind === Block.Water || kind === Block.Leaf || this.buildings.style[i] !== Style.None) return;
    const n = noise(i + CELLS);
    if (n >= RUBBLE || !this.rim(t, i)) return;
    const pieces = n < RUBBLE / 3 ? 2 : 1;
    for (let k = 0; k < pieces; k++) {
      const a = noise(i + CELLS * (2 + k));
      const b = noise(i + CELLS * (4 + k));
      const size = 0.14 + a * 0.2;
      this.addBox(
        (i % MAP_W) + 0.2 + b * 0.6, t.height[i] + size * 0.4, Math.floor(i / MAP_W) + 0.2 + ((a * 7) % 1) * 0.6,
        size, size * 0.8, size * (0.8 + b * 0.5),
        RUBBLE_COLORS[Math.floor(b * RUBBLE_COLORS.length)], Tile.Plain, Tile.Plain, Tile.Plain, 0,
      );
    }
  }

  /** Lane dashes go down the middle of a street 3 to 9 cells wide, along its long way. */
  private markLanes(t: Terrain): void {
    const road = (x: number, z: number) => x >= 0 && z >= 0 && x < MAP_W && z < MAP_D
      && t.kind[z * MAP_W + x] === Block.Road;
    for (let i = 0; i < CELLS; i++) {
      const x = i % MAP_W;
      const z = Math.floor(i / MAP_W);
      this.lane[i] = 0;
      if (!road(x, z)) continue;
      let w = 0;
      let e = 0;
      let n = 0;
      let s = 0;
      while (road(x - w - 1, z)) w++;
      while (road(x + e + 1, z)) e++;
      while (road(x, z - n - 1)) n++;
      while (road(x, z + s + 1)) s++;
      const acrossZ = n + s + 1;
      const acrossX = w + e + 1;
      if (acrossZ < acrossX) {
        if (acrossZ >= 3 && acrossZ <= 9 && n === (acrossZ - 1) >> 1) this.lane[i] = 1;
      } else if (acrossX >= 3 && acrossX <= 9 && acrossX < acrossZ && w === (acrossX - 1) >> 1) this.lane[i] = 2;
    }
  }

  /** One see-through box per cut column, from the drawn top up to the real one. */
  private drawGhosts(t: Terrain): void {
    const { ghosts, cut } = this;
    let k = 0;
    for (let i = 0; i < CELLS; i++) {
      const height = t.height[i] - this.cutLevel;
      if (cut[i] !== 1 || height <= 0) continue;
      const x = (i % MAP_W) + 0.5;
      const z = Math.floor(i / MAP_W) + 0.5;
      this.m.makeScale(1, height, 1).setPosition(x, this.cutLevel + height / 2, z);
      ghosts.setMatrixAt(k, this.m);
      ghosts.setColorAt(k, this.color.setHex(COLORS[t.kind[i] as Block] ?? COLORS[Block.Stone]));
      k++;
    }
    ghosts.count = k;
    ghosts.instanceMatrix.needsUpdate = true;
    if (ghosts.instanceColor) ghosts.instanceColor.needsUpdate = true;
  }

  /** In a crater the open ground around is not in the way. */
  private levelFor(player: VehicleState): number {
    return Math.max(player.y, OPEN_GROUND);
  }

  private mayCut(
    h: number, level: number, cx: number, cz: number, player: VehicleState, computer: VehicleState,
  ): boolean {
    // The ground a vehicle stands on stays, or the vehicle would float.
    return h > level + 1 && !this.carries(player, cx, cz, h) && !this.carries(computer, cx, cz, h);
  }

  private carries(v: VehicleState, cx: number, cz: number, h: number): boolean {
    return h <= v.y && Math.hypot(cx + 0.5 - v.x, cz + 0.5 - v.z) <= VEHICLES[v.id].radius;
  }

  private layers(): Layer[] {
    return [this.ground, this.trunks, this.leaves, this.water];
  }

  /** Writes the cell's instance, taking the next free slot if it has none. */
  private put(layer: Layer, i: number, top: number, side: number, below: number, lit = 0): void {
    const { mesh, slot, cell, tile } = layer;
    let k = slot[i];
    if (k < 0) {
      k = mesh.count++;
      slot[i] = k;
      cell[k] = i;
    }
    mesh.setMatrixAt(k, this.m);
    mesh.setColorAt(k, this.color);
    tile.setXYZW(k, top, side, below, lit);
  }

  /** Removes the cell's instance; the last one moves into the gap. */
  private hide(layer: Layer, i: number): void {
    const { mesh, slot, cell } = layer;
    const k = slot[i];
    if (k < 0) return;
    slot[i] = -1;
    const last = --mesh.count;
    if (k === last) return;
    mesh.getMatrixAt(last, this.m);
    mesh.setMatrixAt(k, this.m);
    mesh.getColorAt(last, this.color);
    mesh.setColorAt(k, this.color);
    const { tile } = layer;
    tile.setXYZW(k, tile.getX(last), tile.getY(last), tile.getZ(last), tile.getW(last));
    cell[k] = cell[last];
    slot[cell[k]] = k;
  }

  private setCell(t: Terrain, i: number): void {
    const x = (i % MAP_W) + 0.5;
    const z = Math.floor(i / MAP_W) + 0.5;
    const cut = this.cut[i] === 1;
    let h = cut ? Math.min(t.height[i], this.cutLevel) : t.height[i];
    const kind = t.kind[i] as Block;
    this.kinds[i] = kind;
    const crater = t.crater[i] === 1;
    const n = noise(i);
    const style = this.buildings.style[i];
    const building = style !== Style.None && !crater && kind !== Block.Scorched;
    // Higher columns are lighter so height reads in the straight-down view; facades less so.
    const shade = (building ? this.buildings.tone[i] : 0.9 + n * 0.16)
      * (1 + Math.max(-3, Math.min(h - 3, 8)) * (building ? 0.025 : 0.07))
      * (this.rim(t, i) ? SINGED : 1);
    // The top two levels of an Art Deco tower are decorations, set back from the edge.
    if (!cut && style === Style.Deco && this.buildings.intact(t, i)) h -= 2;

    this.hide(this.trunks, i);
    this.hide(this.leaves, i);
    this.hide(this.water, i);

    let top = h;
    let face = TILES[kind] ?? TILES[Block.Stone];
    let lit = 0;
    if (building) {
      const [window, share] = FACADES[style];
      face = [Tile.Roof, window, window];
      lit = share;
    } else if (kind === Block.Road && this.lane[i]) {
      face = [this.lane[i] === 1 ? Tile.RoadDashX : Tile.RoadDashZ, face[1], face[2]];
    }
    if (crater) face = [Tile.Char, Tile.Scorched, Tile.Scorched];

    if (kind === Block.Leaf && cut) {
      face = TILES[Block.Grass];
    } else if (kind === Block.Leaf && !crater) {
      top = Math.min(3, Math.max(h - 1, 0));
      face = TILES[Block.Grass];
      // A shot is stopped by the whole column, so the trunk fills the cell's width.
      const leafH = Math.min(LEAF_HEIGHT, h - top);
      const trunkH = h - top - leafH;
      if (trunkH > 0) {
        this.m.makeScale(1, trunkH, 1).setPosition(x, top + trunkH / 2, z);
        this.color.setScalar(0.85);
        this.put(this.trunks, i, Tile.Planks, Tile.Bark, Tile.Bark);
      }
      this.leafH[i] = leafH;
      this.leafBase[i] = h - leafH;
      this.m.makeScale(1, leafH, 1).setPosition(x, h - leafH, z);
      this.color.setScalar(0.85 + n * 0.3);
      this.put(this.leaves, i, Tile.Leaf, Tile.Leaf, Tile.Leaf);
    } else if (kind === Block.Water && !crater) {
      top = Math.max(h - 0.6, 0.1);
      face = TILES[Block.Sand];
      this.m.makeScale(1, 0.1, 1).setPosition(x, Math.max(h - 0.15, 0.25), z);
      this.color.setScalar(0.9 + n * 0.2);
      this.put(this.water, i, Tile.Water, Tile.Water, Tile.Water);
    }

    if (top <= 0) this.hide(this.ground, i);
    else {
      const bed = kind === Block.Water && !crater ? 0.6 : shade;
      this.m.makeScale(1, top, 1).setPosition(x, top / 2, z);
      this.color.setScalar(bed);
      this.put(this.ground, i, face[0], face[1], face[2], lit);
    }
  }

  private flush(): void {
    for (const { mesh, tile } of this.layers()) {
      tile.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
}
