// What both drawings of the terrain share: colours, the cut-down of tall columns in front of the
// barrel camera and their see-through ghosts, lane marks, and the heights other views ask for.
// boxes.ts draws one box per cell (low quality), voxels.ts quarter-block voxels (high quality).
import * as THREE from 'three';
import { Block, MAP_D, MAP_W, type MapObject, type Terrain, type Vec3, type VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import { OPEN_GROUND } from '../sim/terrain';
import { Buildings, Layout, Style } from './buildings';
import { footOf } from './foot';
import type { Look } from './looks';
import { terrainTop } from './projectiles';
import type { Res } from './res';

export const CELLS = MAP_W * MAP_D;
/** Columns this close to the barrel camera, or to its line of sight, are in the way (blocks). */
export const NEAR_CAMERA = 3;
const SIGHT_HALF_WIDTH = 2;
/** Opacity of the outline left where a column is drawn cut down. */
export const GHOST_OPACITY = 0.18;

export const RUBBLE_COLORS = [0x6d5a48, 0x4a3d33, 0x8b8f94, 0x2c241f];

export const COLORS: Record<Block, number> = {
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
  [Block.Rubble]: 0x8d847a,
};

/** Colours of the debris thrown out of a column, by the kind at its top. */
export const DEBRIS_OF: readonly (readonly number[])[] = Object.values(COLORS).map((color, kind) => {
  if (kind === Block.Grass) return [color, COLORS[Block.Dirt], COLORS[Block.Dirt]];
  if (kind === Block.Leaf) return [color, color, COLORS[Block.Wood]];
  if (kind === Block.Water) return [0x4a9be0, 0x9fd0f5, 0xffffff];
  return [color, new THREE.Color(color).multiplyScalar(0.7).getHex()];
});

/** Crowns are moved this often. */
export const SWAY_STEP = 1 / 30;
/** The way the wind blows, as a unit vector in x and z. */
export const WIND_X = 0.8;
export const WIND_Z = 0.6;
/** Largest movement of the top of a crown; lower parts move in proportion to their height. */
export const SWAY_REACH = 0.11;

/** Fixed per-cell noise in [0, 1), so a rebuilt cell keeps its shade. */
export function noise(i: number): number {
  return ((Math.imul(i + 1, 2654435761) >>> 8) % 1000) / 1000;
}

/**
 * The ground of a cell under what stands there, for a cell whose column a model stands for: the foot of the column, and
 * the kind of a cell beside it that is at that height.
 */
export function groundUnder(t: Terrain, i: number): { height: number; kind: Block } {
  const foot = footOf(t, i);
  const height = foot < t.height[i] ? foot : Math.min(t.height[i], OPEN_GROUND);
  const x = i % MAP_W;
  for (let far = 1; far < MAP_W; far++) {
    for (const j of [x >= far ? i - far : -1, x + far < MAP_W ? i + far : -1, i - far * MAP_W, i + far * MAP_W]) {
      if (j < 0 || j >= CELLS || t.height[j] !== height) continue;
      const kind = t.kind[j] as Block;
      if (kind !== Block.Water && kind !== Block.Leaf) return { height, kind };
    }
  }
  return { height, kind: Block.Concrete };
}

export abstract class TerrainView {
  readonly group = new THREE.Group();
  /** The height of what floats over the water at a place, as a ferry does; null where nothing does. */
  afloat: (x: number, z: number) => number | null = () => null;
  /** What it is made of there, for what a blast throws up: a ferry is of wood. */
  afloatKind: (x: number, z: number) => Block = () => Block.Wood;
  /** True where the surface is voxels, so marks on the ground follow it voxel by voxel. */
  abstract readonly fine: boolean;
  readonly buildings = new Buildings();
  protected layout = new Layout();
  /** Where the 1910 shells on the ground lie. */
  bombs: readonly Vec3[] = [];
  /** The removed upper part of each cut column: it still blocks shots and driving. */
  private ghosts: THREE.InstancedMesh;
  /** 1 on a road cell that carries a lane dash: 1 along x, 2 along z. */
  protected lane = new Uint8Array(CELLS);
  protected m = new THREE.Matrix4();
  protected color = new THREE.Color();
  /** 1 where the column is drawn cut down to `cutLevel`; `want` is this frame's answer. */
  protected cut = new Uint8Array(CELLS);
  private want = new Uint8Array(CELLS);
  /** 1 on a cell of a building with cracks. */
  protected cracked = new Uint8Array(CELLS);
  /** 1 on a cell whose column is not drawn: a model of dressing.ts stands for it, until the column changes. */
  protected bare = new Uint8Array(CELLS);
  /** 1 on a cell of deep water, also where a bridge is over it. */
  protected deep = new Uint8Array(CELLS);
  protected cutLevel = 0;
  /** Cells whose cut state changed in this frame. */
  private changed: number[] = [];
  /** Kind each cell is drawn as; still the old one while the events of a crater are handled. */
  protected kinds = new Uint8Array(CELLS);

  constructor(res: Res) {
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

  load(
    t: Terrain, look?: Look, cracked: readonly number[] = [], bare: readonly number[] = [], deep: readonly number[] = [],
    objects?: readonly MapObject[],
  ): void {
    this.layout.load(t, objects);
    this.bare.fill(0);
    for (const i of bare) this.bare[i] = 1;
    this.tellBuildings(t, look);
    this.markLanes(t);
    this.cut.fill(0);
    this.cracked.fill(0);
    for (const i of cracked) this.cracked[i] = 1;
    this.deep.fill(0);
    for (const i of deep) this.deep[i] = 1;
    this.ghosts.count = 0;
    this.kinds.set(t.kind);
    this.build(t);
  }

  /** The columns of these cells changed. */
  update(t: Terrain, cells: number[]): void {
    for (const i of cells) this.cracked[i] = this.bare[i] = 0; // what stood there came down
    const other = this.layout.follow(t);
    if (other.length > 0) {
      this.tellBuildings(t, this.buildings.look);
      this.tell(t);
    }
    // A street that has become narrower, or wider again, has its middle elsewhere, as after a repair.
    if (cells.some((i) => (this.kinds[i] === Block.Road) !== (t.kind[i] === Block.Road))) other.push(...this.markLanes(t));
    this.redraw(t, other.length > 0 ? [...new Set([...cells, ...other])] : cells, true);
    if (cells.some((i) => this.cut[i] === 1)) this.drawGhosts(t);
  }

  /** By the layout as it is now; nothing is hung on a cell that a model stands for. */
  private tellBuildings(t: Terrain, look?: Look): void {
    this.buildings.load(t, look, this.layout);
    for (let i = 0; i < CELLS; i++) if (this.bare[i] === 1) this.buildings.style[i] = Style.None;
  }

  /** A model stands from now on for the columns of these cells, until they change. */
  leave(t: Terrain, cells: readonly number[]): void {
    for (const i of cells) {
      this.bare[i] = 1;
      this.buildings.style[i] = Style.None;
    }
    this.redraw(t, cells, true);
  }

  /** The building on these cells was damaged: it is drawn with cracks from now on. */
  crack(t: Terrain, cells: readonly number[]): void {
    for (const i of cells) this.cracked[i] = 1;
    this.redraw(t, cells, false);
  }

  /** Whether the building on this cell is drawn with cracks. */
  isCracked(i: number): boolean {
    return this.cracked[i] === 1;
  }

  /**
   * Runs `draw` with the terrain of a bare cell as the ground under its column, and as it was again after. It writes into
   * `t`, which therefore is the picture's own copy and never the match's: the two phones of a match run the same rules.
   */
  protected asGround(t: Terrain, i: number, draw: () => void): void {
    if (this.bare[i] !== 1) return draw();
    const under = groundUnder(t, i);
    const [height, kind] = [t.height[i], t.kind[i]];
    t.height[i] = under.height;
    t.kind[i] = under.kind;
    try {
      draw();
    } finally {
      t.height[i] = height;
      t.kind[i] = kind;
    }
  }

  /** Draws a new map, with nothing cut. */
  protected abstract build(t: Terrain): void;

  /** Tells all else than the buildings by the layout as it is now; they have been told already. */
  protected abstract tell(t: Terrain): void;

  /** Draws these cells again: their columns changed (`dug`), or only how they are drawn: cut or whole, with cracks. */
  protected abstract redraw(t: Terrain, cells: readonly number[], dug: boolean): void;

  /** Moves the crowns in the wind, and does whatever drawing is still owed. */
  abstract animate(t: Terrain, dt: number): void;

  /** Height of the drawn surface at a point as if nothing were cut; -1 where none can carry a mark. */
  abstract surface(t: Terrain, x: number, z: number): number;

  /**
   * A model of the tree on a cell, `height` being the top of its column: upright, its foot at the
   * origin. Whoever takes it frees its geometry, unless that is the shared box.
   */
  abstract tree(i: number, height: number): THREE.Object3D;

  /** True where the ground is water. */
  wet(x: number, z: number): boolean {
    return this.kinds[this.cellAt(x, z)] === Block.Water;
  }

  /** Debris colours for a blast at a point: of the column there, or of the wall it struck. */
  debrisAt(t: Terrain, x: number, y: number, z: number): readonly number[] {
    if (this.afloat(x, z) !== null) return DEBRIS_OF[this.afloatKind(x, z)];
    let i = this.cellAt(x, z);
    if (t.height[i] < y - 0.6) {
      for (let n = 0; n < 4; n++) {
        const side = this.cellAt(x + (n === 0 ? 0.7 : n === 1 ? -0.7 : 0), z + (n === 2 ? 0.7 : n === 3 ? -0.7 : 0));
        if (t.height[side] > y) i = side;
      }
    }
    return DEBRIS_OF[this.kinds[i]] ?? DEBRIS_OF[Block.Stone];
  }

  protected cellAt(x: number, z: number): number {
    const cx = Math.max(0, Math.min(MAP_W - 1, Math.floor(x)));
    const cz = Math.max(0, Math.min(MAP_D - 1, Math.floor(z)));
    return cz * MAP_W + cx;
  }

  isCut(x: number, z: number): boolean {
    return this.cut[this.cellAt(x, z)] === 1;
  }

  /** Height the column at a point is drawn at right now. */
  shownTop(t: Terrain, x: number, z: number): number {
    const deck = this.afloat(x, z);
    if (deck !== null) return deck;
    const drawn = this.surface(t, x, z);
    const h = drawn < 0 ? terrainTop(t, x, z) : drawn;
    return this.isCut(x, z) ? Math.min(h, this.cutLevel) : h;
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
   * others; a null eye restores all. Only the drawing changes, and only for
   * cells whose state did.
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
    const { changed } = this;
    changed.length = 0;
    for (let i = 0; i < CELLS; i++) {
      if (want[i] === cut[i] && !(moved && want[i])) continue;
      cut[i] = want[i];
      changed.push(i);
    }
    if (changed.length === 0) return;
    this.redraw(t, changed, false);
    this.drawGhosts(t);
  }

  /** Lane dashes go down the middle of a street 3 to 9 cells wide, along its long way. Returns the cells on which that has changed. */
  private markLanes(t: Terrain): number[] {
    const before = this.lane.slice();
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
    return [...before.keys()].filter((i) => before[i] !== this.lane[i]);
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
    // The ground a vehicle stands on or a shell lies on stays, or it would float.
    return h > level + 1 && !this.carries(player, cx, cz, h) && !this.carries(computer, cx, cz, h)
      && !this.bombs.some((bomb) => this.holds(bomb, cx, cz, h));
  }

  private carries(v: VehicleState, cx: number, cz: number, h: number): boolean {
    return h <= v.y && Math.hypot(cx + 0.5 - v.x, cz + 0.5 - v.z) <= VEHICLES[v.id].radius;
  }

  /** Of the cell under its middle; on the edge of two, the rules let the higher one hold it, so of both. */
  private holds({ x, y, z }: Vec3, cx: number, cz: number, h: number): boolean {
    return h <= y && Math.abs(cx + 0.5 - x) <= 0.5 + 1e-6 && Math.abs(cz + 0.5 - z) <= 0.5 + 1e-6;
  }
}
