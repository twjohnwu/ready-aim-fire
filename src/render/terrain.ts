// Terrain: one instanced column per cell, plus instanced trunks, leaf cubes (swaying in the wind)
// and water.
// Each mesh keeps its shown instances packed at the front, so nothing hidden is submitted.
import * as THREE from 'three';
import { Block, MAP_D, MAP_W, type Terrain, type VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import { OPEN_GROUND } from '../sim/terrain';
import { terrainTop } from './projectiles';
import type { Res } from './res';

const CELLS = MAP_W * MAP_D;
/** Columns this close to the barrel camera, or to its line of sight, are in the way (blocks). */
const NEAR_CAMERA = 3;
const SIGHT_HALF_WIDTH = 2;
/** Height of the leaf block at the top of a tree; the trunk fills the rest of the column. */
const LEAF_HEIGHT = 1.6;
/** Opacity of the outline left where a column is drawn cut down. */
const GHOST_OPACITY = 0.18;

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

/** Leaf blocks are moved this often. */
const SWAY_STEP = 1 / 30;
/** The way the wind blows, as a unit vector in x and z. */
const WIND_X = 0.8;
const WIND_Z = 0.6;
/** Largest shift and tilt of a leaf block; together its top moves about 0.1 blocks. */
const SWAY_SHIFT = 0.055;
const SWAY_TILT = 0.03;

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
}

export class TerrainView {
  readonly group = new THREE.Group();
  private ground: Layer;
  private trunks: Layer;
  private leaves: Layer;
  private water: Layer;
  /** The removed upper part of each cut column: it still blocks shots and driving. */
  private ghosts: THREE.InstancedMesh;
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
  private axis = new THREE.Vector3(WIND_Z, 0, -WIND_X);
  private scale = new THREE.Vector3();

  constructor(res: Res) {
    const make = (mat: THREE.Material): Layer => {
      const mesh = res.own(new THREE.InstancedMesh(res.box, mat, CELLS));
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.count = 0;
      this.group.add(mesh);
      return { mesh, slot: new Int16Array(CELLS).fill(-1), cell: new Int16Array(CELLS) };
    };
    const lit = res.own(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    this.ground = make(lit);
    this.trunks = make(lit);
    this.leaves = make(lit);
    this.water = make(res.own(new THREE.MeshLambertMaterial({
      color: 0x4a9be0, transparent: true, opacity: 0.6, depthWrite: false,
    })));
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
    this.cut.fill(0);
    this.ghosts.count = 0;
    for (const layer of this.layers()) {
      layer.mesh.count = 0;
      layer.slot.fill(-1);
    }
    for (let i = 0; i < CELLS; i++) this.setCell(t, i);
    this.flush();
  }

  update(t: Terrain, cells: number[]): void {
    for (const i of cells) if (i >= 0 && i < CELLS) this.setCell(t, i);
    this.flush();
    if (cells.some((i) => this.cut[i] === 1)) this.drawGhosts(t);
  }

  /**
   * Sways the leaf blocks about the top of their trunks, with a gust that now and then travels
   * across the map. Drawing only; works on whatever leaves are shown, at most 30 times a second.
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
      // Within -0.5 .. 1, so the reach of the block is bounded.
      const lean = Math.sin(t * 1.7 + x * 0.9 + z * 1.4 + noise(i) * 6) * 0.5 + gust * 0.5;
      const h = this.leafH[i];
      this.m.makeRotationAxis(this.axis, -lean * SWAY_TILT).scale(this.scale.set(1, h, 1));
      // Column 1 is the block's own up axis times its height: half of it leads to the centre.
      const e = this.m.elements;
      this.m.setPosition(
        x + lean * SWAY_SHIFT * WIND_X + e[4] / 2,
        this.leafBase[i] + e[5] / 2,
        z + lean * SWAY_SHIFT * WIND_Z + e[6] / 2,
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
    this.drawGhosts(t);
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
  private put(layer: Layer, i: number): void {
    const { mesh, slot, cell } = layer;
    let k = slot[i];
    if (k < 0) {
      k = mesh.count++;
      slot[i] = k;
      cell[k] = i;
    }
    mesh.setMatrixAt(k, this.m);
    mesh.setColorAt(k, this.color);
  }

  private place(
    layer: Layer, i: number,
    w: number, h: number, x: number, y: number, z: number, color: number, shade: number,
  ): void {
    this.m.makeScale(w, h, w).setPosition(x, y, z);
    this.color.setHex(color).multiplyScalar(shade);
    this.put(layer, i);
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
    cell[k] = cell[last];
    slot[cell[k]] = k;
  }

  private setCell(t: Terrain, i: number): void {
    const x = (i % MAP_W) + 0.5;
    const z = Math.floor(i / MAP_W) + 0.5;
    const cut = this.cut[i] === 1;
    const h = cut ? Math.min(t.height[i], this.cutLevel) : t.height[i];
    const kind = t.kind[i] as Block;
    this.kinds[i] = kind;
    const crater = t.crater[i] === 1;
    const n = noise(i);
    // Higher columns are lighter so height reads in the straight-down view.
    const shade = (0.9 + n * 0.16) * (1 + Math.max(-3, Math.min(h - 3, 8)) * 0.07);

    this.hide(this.trunks, i);
    this.hide(this.leaves, i);
    this.hide(this.water, i);

    let top = h;
    let color = COLORS[kind] ?? COLORS[Block.Stone];
    if (crater) color = n > 0.5 ? COLORS[Block.Scorched] : 0x4a3a2c;

    if (kind === Block.Leaf && cut) {
      color = COLORS[Block.Grass];
    } else if (kind === Block.Leaf && !crater) {
      top = Math.min(3, Math.max(h - 1, 0));
      color = COLORS[Block.Grass];
      // A shot is stopped by the whole column, so trunk and leaves fill the cell's width.
      const leafH = Math.min(LEAF_HEIGHT, h - top);
      const trunkH = h - top - leafH;
      if (trunkH > 0) {
        this.place(this.trunks, i, 1, trunkH, x, top + trunkH / 2, z, COLORS[Block.Wood], 0.8);
      }
      this.leafH[i] = leafH;
      this.leafBase[i] = h - leafH;
      this.place(this.leaves, i, 1, leafH, x, h - leafH / 2, z, COLORS[Block.Leaf], 0.85 + n * 0.3);
    } else if (kind === Block.Water && !crater) {
      top = Math.max(h - 0.6, 0.1);
      color = COLORS[Block.Sand];
      this.m.makeScale(1, 0.1, 1).setPosition(x, Math.max(h - 0.15, 0.25), z);
      this.color.setScalar(0.9 + n * 0.2);
      this.put(this.water, i);
    }

    if (top <= 0) this.hide(this.ground, i);
    else {
      const bed = kind === Block.Water && !crater ? 0.6 : shade;
      this.place(this.ground, i, 1, top, x, top / 2, z, color, bed);
    }
  }

  private flush(): void {
    for (const { mesh } of this.layers()) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
}
