// The terrain at low quality: one instanced column per cell, plus instanced trunks, tiered tree
// crowns (swaying in the wind), water and the boxes that dress the buildings.
// Each mesh keeps its shown instances packed at the front, so nothing hidden is submitted.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Block, MAP_D, MAP_W, type Terrain } from '../contract';
import { DX, DZ, Style, type AddBox } from './buildings';
import { Covers } from './cover';
import { CHRISTMAS_TREE } from '../sim/maps/builder';
import { OPEN_GROUND } from '../sim/terrain';
import { terrainTop } from './projectiles';
import type { Res } from './res';
import { DEEP_WATER, natural } from './skins';
import { CELLS, COLORS, noise, RUBBLE_COLORS, SWAY_REACH, SWAY_STEP, TerrainView, WIND_X, WIND_Z } from './terrain';
import { paintTiles, Tile, tiledMaterial } from './textures';

/** Height of the crown at the top of a tree; the trunk fills the rest of the column. */
const LEAF_HEIGHT = 2.4;
/** The tiers of a crown: bottom and top as shares of its height, and width in blocks. */
const TIERS = [[0, 0.42, 1.5], [0.38, 0.74, 1.1], [0.7, 1, 0.7]];
/** Room for building decorations; boxes past it are not drawn. */
const MAX_DECOR = 4096;

/** Balls on a Christmas tree, their colours and that of the star. */
const BAUBLES = 10;
const BAUBLE_COLORS = [0xff4438, 0xffc94a, 0x4a9cff, 0xf4f6ff];
const STAR = 0xffe066;

/** Brightness kept by the cells around a crater. */
const SINGED = 0.68;
/** Brightness kept by a column with cracks, the least and what the noise of its cell adds. */
const CRACKED = [0.5, 0.3];
const CRACK = 0x17120f;
/** Brightness of the bed under deep water, which the sheet lets through. */
const DEEP_BED = 0.2;
/** Share of the cells around a crater that carry loose rubble. */
const RUBBLE = 0.45;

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
  [Block.Rubble]: [Tile.Gravel, Tile.Gravel, Tile.Gravel],
};

/** Leaves with snow on them: brighter than their tile. */
const SNOW_ON_LEAVES = new THREE.Color(2.4, 2, 2.6);
const WHITE = new THREE.Color(0xffffff);

/** Window tile of each building style, and the share of its windows that are lit. */
const FACADES: [Tile, number][] = [[Tile.Brick, 0], [Tile.Brownstone, 0.22], [Tile.Deco, 0.3], [Tile.Glass, 0.18]];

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

export class BoxTerrain extends TerrainView {
  readonly fine = false;
  private ground: Layer;
  private trunks: Layer;
  private leaves: Layer;
  private water: Layer;
  /** Setbacks, cornices, fire escapes and rooftop props, rebuilt when the terrain changes. */
  private decor: THREE.InstancedMesh;
  private decorTile: THREE.InstancedBufferAttribute;
  /** Height of each leaf block, and of its bottom where it sways. */
  private leafH = new Float32Array(CELLS);
  private leafBase = new Float32Array(CELLS);
  /** Tells the traffic of the highway from buildings. */
  private covers = new Covers();
  private windTime = 0;
  private windWait = 0;

  constructor(private res: Res) {
    super(res);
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
  }

  protected build(t: Terrain): void {
    this.tell(t);
    for (const layer of this.layers()) {
      layer.mesh.count = 0;
      layer.slot.fill(-1);
    }
    for (let i = 0; i < CELLS; i++) this.setCell(t, i);
    this.flush();
    this.dress(t);
  }

  protected tell(t: Terrain): void {
    this.covers.load(t, this.buildings.look.traffic, this.layout);
  }

  protected redraw(t: Terrain, cells: readonly number[], dug: boolean): void {
    for (const i of cells) {
      if (i < 0 || i >= CELLS) continue;
      this.setCell(t, i);
      if (!dug) continue;
      // The neighbours of a new crater are singed.
      const x = i % MAP_W;
      const z = Math.floor(i / MAP_W);
      for (let nz = Math.max(0, z - 1); nz <= Math.min(MAP_D - 1, z + 1); nz++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(MAP_W - 1, x + 1); nx++) this.setCell(t, nz * MAP_W + nx);
      }
    }
    this.flush();
    this.dress(t);
  }

  surface(t: Terrain, x: number, z: number): number {
    return terrainTop(t, x, z);
  }

  /**
   * Leans the crowns from the top of their trunks, with a gust that now and then travels
   * across the map. Drawing only; works on whatever crowns are shown, at most 30 times a second.
   */
  animate(_t: Terrain, dt: number): void {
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

  tree(i: number, height: number): THREE.Object3D {
    const { res } = this;
    const { look } = this.buildings;
    const group = new THREE.Group();
    const whole = height - Math.min(OPEN_GROUND, height - 1);
    const christmas = look.lights !== undefined && height >= CHRISTMAS_TREE;
    const leafH = christmas ? whole : Math.min(LEAF_HEIGHT, whole);
    const trunkH = whole - leafH;
    if (trunkH > 0) res.cube(group, res.solid(COLORS[Block.Wood]), 1, trunkH, 1, 0, trunkH / 2, 0);
    this.color.setHex(look.leaves?.[noise(i) < 0.5 ? 0 : 1] ?? COLORS[Block.Leaf]);
    if (look.weathering === 'snow' && !christmas) this.color.lerp(WHITE, 0.5);
    const leaves = res.solid(this.color.getHex());
    for (const [y0, y1, w] of TIERS) res.cube(group, leaves, w, (y1 - y0) * leafH, w, 0, trunkH + ((y0 + y1) / 2) * leafH, 0);
    if (!christmas) return group;
    this.hang(i, trunkH, leafH, (x, y, z, size, color) => res.cube(group, res.flat(color), size, size, size, x, y, z));
    return group;
  }

  /** Repacks the decorations of every building column that stands whole and is not cut. */
  private dress(t: Terrain): void {
    this.decor.count = 0;
    for (let i = 0; i < CELLS; i++) {
      if (this.cut[i] !== 0 || this.bare[i] !== 0) continue;
      const car = this.covers.paint(t, i);
      if (car) this.windows(t, i, car.windows);
      else if (this.buildings.intact(t, i)) this.buildings.decorate(t, i, this.addBox);
      else if (this.christmas(t, i)) this.baubles(t, i);
      this.rubble(t, i);
      if (this.cracked[i] === 1) this.fissure(t, i);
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

  /** Two dark lines down the sides of a column with cracks, one above the other and out of line. */
  private fissure(t: Terrain, i: number): void {
    const n = noise(i);
    const [x, z] = [i % MAP_W, Math.floor(i / MAP_W)];
    const foot = Math.min(OPEN_GROUND, t.height[i] - 1);
    const half = (t.height[i] - foot) / 2;
    for (const [part, at] of [[0, 0.2 + n * 0.5], [1, 0.3 + n * 0.5]]) {
      const y = foot + half * (part + 0.5);
      this.addBox(x + at, y, z + 0.5, 0.07, half, 1.02, CRACK, Tile.Plain, Tile.Plain, Tile.Plain, 0);
      this.addBox(x + 0.5, y, z + at, 1.02, half, 0.07, CRACK, Tile.Plain, Tile.Plain, Tile.Plain, 0);
    }
  }

  /** A dark band around a car, just under its roof. */
  private windows(t: Terrain, i: number, color: number | null): void {
    if (color === null) return;
    this.addBox(
      (i % MAP_W) + 0.5, t.height[i] - 0.45, Math.floor(i / MAP_W) + 0.5, 1.02, 0.5, 1.02, color, Tile.Plain, Tile.Plain, Tile.Plain, 0,
    );
  }

  private christmas(t: Terrain, i: number): boolean {
    return this.buildings.look.lights !== undefined && t.kind[i] === Block.Leaf && t.crater[i] === 0 && t.height[i] >= CHRISTMAS_TREE;
  }

  /** Balls on the four sides of the crown's tiers, and a star on top. */
  private baubles(t: Terrain, i: number): void {
    const x = (i % MAP_W) + 0.5;
    const z = Math.floor(i / MAP_W) + 0.5;
    this.hang(i, this.leafBase[i], this.leafH[i], (dx, y, dz, size, color) => (
      this.addBox(x + dx, y, z + dz, size, size, size, color, Tile.Plain, Tile.Plain, Tile.Plain, 0)
    ));
  }

  private hang(
    i: number, base: number, leafH: number, put: (dx: number, y: number, dz: number, size: number, color: number) => void,
  ): void {
    for (let k = 0; k < BAUBLES; k++) {
      const share = (k + 0.5) / BAUBLES;
      const half = TIERS[TIERS.findIndex(([, to]) => share < to)][2] / 2;
      const along = (noise(i + k * CELLS) - 0.5) * half * 1.6;
      put(
        DX[k % 4] * half + DZ[k % 4] * along, base + share * leafH, DZ[k % 4] * half + DX[k % 4] * along,
        0.24, BAUBLE_COLORS[(k >> 1) % BAUBLE_COLORS.length],
      );
    }
    put(0, base + leafH + 0.2, 0, 0.45, STAR);
  }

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

  /** A loose cube or two on a heap and on the open ground at the edge of a crater, the same at every rebuild. */
  private rubble(t: Terrain, i: number): void {
    const kind = t.kind[i] as Block;
    if (kind === Block.Water || kind === Block.Leaf) return;
    const n = noise(i + CELLS);
    if (kind !== Block.Rubble && (this.buildings.style[i] !== Style.None || n >= RUBBLE || !this.rim(t, i))) return;
    if (t.crater[i] === 1) return;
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
    this.asGround(t, i, () => this.paintCell(t, i));
    this.kinds[i] = t.kind[i]; // debris is of the column, drawn or not
  }

  private paintCell(t: Terrain, i: number): void {
    const x = (i % MAP_W) + 0.5;
    const z = Math.floor(i / MAP_W) + 0.5;
    const cut = this.cut[i] === 1;
    let h = cut ? Math.min(t.height[i], this.cutLevel) : t.height[i];
    const kind = t.kind[i] as Block;
    this.kinds[i] = kind;
    const crater = t.crater[i] === 1;
    const n = noise(i);
    const style = this.buildings.style[i];
    const car = this.covers.paint(t, i);
    const intact = this.buildings.intact(t, i);
    // Where it is not known what was laid, a lower column of the same building keeps its facade.
    const building = !car && (this.layout.isKnown ? intact
      : style !== Style.None && !crater && kind !== Block.Scorched && kind !== Block.Rubble);
    // Higher columns are lighter so height reads in the straight-down view; facades less so.
    const shade = (building ? this.buildings.tone[i] : 0.9 + n * 0.16)
      * (1 + Math.max(-3, Math.min(h - OPEN_GROUND, 8)) * (building ? 0.025 : 0.07))
      * (this.rim(t, i) ? SINGED : 1);
    // The top two levels of an Art Deco tower are decorations, set back from the edge.
    if (!cut && building && style === Style.Deco && intact) h -= 2;

    this.hide(this.trunks, i);
    this.hide(this.leaves, i);
    this.hide(this.water, i);

    let top = h;
    let face = TILES[kind] ?? TILES[Block.Stone];
    let lit = 0;
    const { look } = this.buildings;
    const snow = look.weathering === 'snow';
    const own = building ? this.buildings.wall(i) : null;
    const low = !building && !crater && h > OPEN_GROUND ? look.low?.[kind] : undefined;
    if (building) {
      // Own colours go on a pale facade, or on sheet steel.
      const [window, share] = style === Style.Glass && look.sheds ? [Tile.Metal, 0] : FACADES[own !== null && style === Style.Brick ? Style.Deco : style];
      face = [Tile.Roof, window, window];
      lit = share;
      if (snow) face = [Tile.Plain, window, window];
    } else if (car || low) {
      face = [Tile.Plain, Tile.Plain, Tile.Plain];
    } else if (kind === Block.Road && this.lane[i]) {
      face = [this.lane[i] === 1 ? Tile.RoadDashX : Tile.RoadDashZ, face[1], face[2]];
    }
    // Snow covers the open ground, and what traffic leaves of it the roads.
    const snowed = snow && !crater && !building && !car && h <= OPEN_GROUND + 2
      && (natural(kind) || (kind === Block.Concrete && h <= OPEN_GROUND) || (kind === Block.Road && n < 0.35 && !this.lane[i]));
    if (snowed) face = [Tile.Plain, face[1], face[2]];
    if (crater) face = [Tile.Char, Tile.Scorched, Tile.Scorched];

    if (kind === Block.Leaf && cut) {
      face = TILES[Block.Grass];
    } else if (kind === Block.Leaf && !crater) {
      top = Math.min(OPEN_GROUND, Math.max(h - 1, 0));
      face = TILES[Block.Grass];
      // A shot is stopped by the whole column, so the trunk fills the cell's width.
      const leafH = this.christmas(t, i) ? h - top : Math.min(LEAF_HEIGHT, h - top);
      const trunkH = h - top - leafH;
      if (trunkH > 0) {
        this.m.makeScale(1, trunkH, 1).setPosition(x, top + trunkH / 2, z);
        this.color.setScalar(0.85);
        this.put(this.trunks, i, Tile.Planks, Tile.Bark, Tile.Bark);
      }
      this.leafH[i] = leafH;
      this.leafBase[i] = h - leafH;
      this.m.makeScale(1, leafH, 1).setPosition(x, h - leafH, z);
      const leaf = look.leaves ? Tile.Plain : Tile.Leaf;
      if (look.leaves) this.color.setHex(look.leaves[n < 0.5 ? 0 : 1]);
      else this.color.setScalar(0.85 + n * 0.3);
      if (snow && !this.christmas(t, i)) this.color.lerp(SNOW_ON_LEAVES, 0.5);
      this.put(this.leaves, i, leaf, leaf, leaf);
    } else if (kind === Block.Water && !crater) {
      top = Math.max(h - 0.6, 0.1);
      face = TILES[Block.Sand];
      this.m.makeScale(1, 0.1, 1).setPosition(x, Math.max(h - 0.15, 0.25), z);
      const water = this.deep[i] ? Tile.Plain : Tile.Water;
      if (this.deep[i]) this.color.setHex(look.deepWater ?? DEEP_WATER);
      else this.color.setScalar(1);
      this.color.multiplyScalar(0.9 + n * 0.2);
      this.put(this.water, i, water, water, water);
    }

    if (top <= 0) this.hide(this.ground, i);
    else {
      const wet = look.weathering === 'wet' && !crater && kind === Block.Road ? 0.78 : 1;
      const bed = kind === Block.Water && !crater ? (this.deep[i] ? DEEP_BED : 0.6) : shade * wet;
      this.m.makeScale(1, top, 1).setPosition(x, top / 2, z);
      if (car) this.color.setHex(car.body);
      else if (low) this.color.setHex(low.body);
      else if (own !== null) this.color.setHex(own).multiplyScalar(bed);
      else this.color.setScalar(bed);
      // The ground under a model shows no cracks: in play nobody tells of those of what has just come down.
      if (this.cracked[i] === 1 && (this.bare[i] === 0 || !this.layout.isKnown)) this.color.multiplyScalar(CRACKED[0] + CRACKED[1] * n);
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