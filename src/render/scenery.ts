// The small things that are driven through, drawn from the state: one instanced mesh for each of the kit's models that they have.
// One that breaks tips over where it was run down, or bursts into a few voxels, and is gone within half a second.
import * as THREE from 'three';
import { MAP_D, MAP_W, type MatchState, type Scenery, type SceneryCause, type SceneryKind, type Terrain } from '../contract';
import { SCENERY } from '../sim/kinds';
import { piecesOf } from '../sim/scenery';
import { middleOf } from '../sim/terrain';
import { hash } from './buildings';
import type { Effects } from './effects';
import { footOf, type Held } from './foot';
import { bounds, KIT, type KitName, type Model, object } from './kit';
import type { Quality } from './quality';
import type { Res } from './res';

export type SceneryFx = Pick<Effects, 'spray'>;

const CELLS = MAP_W * MAP_D;
const modelOf = (kind: SceneryKind) => SCENERY[kind].model as KitName;
/** The kinds that are laid in lines, a piece to a cell along x, and their models with an arm towards +x and one towards +z. */
const CORNERS: Partial<Record<SceneryKind, KitName>> = { fence: 'fenceCorner' };
const MODELS = [...new Set([...(Object.keys(SCENERY) as SceneryKind[]).map(modelOf), ...Object.values(CORNERS)])];
/** Seconds a knocked-over piece takes to tip, and to be gone. */
const TIP = 0.3;
const GONE = 0.45;
/** Height and width a bush is drawn at, in blocks and in shares of its model, to hide the lower half of a vehicle in it. */
const BUSH_HEIGHT = 1.2;
const BUSH_WIDTH = 1.3;
const BURNT = [0x2c241f, 0xff8a1e];

const UP = new THREE.Vector3(0, 1, 0);

interface Piece { kind: SceneryKind; model: KitName; yaw: number }

interface Fall { piece: Piece; cell: number; age: number }

type Shown = Pick<MatchState, 'scenery' | 'obstacles' | 'terrain'>;
/** A match has one and the same object for the player from its beginning to its end, through every repair. */
type Loaded = Shown & Pick<MatchState, 'player'>;

/** The colours of a model, to burst into. */
const coloursOf = ({ parts }: Model): number[] => [...new Set(parts.map(({ side: { rgba } }) => (
  ((rgba & 255) << 16) | (rgba & 0xff00) | ((rgba >> 16) & 255)
)))];

/** How a piece stands: in line with those of its kind beside it, or with a yaw of its own, so that no field looks ruled. */
function poseOf(kind: SceneryKind, cell: number, kinds: ReadonlyMap<number, SceneryKind>): Piece {
  const model = modelOf(kind);
  const corner = CORNERS[kind];
  if (!corner) return { kind, model, yaw: ((hash(cell) % 360) * Math.PI) / 180 };
  const x = cell % MAP_W;
  const [east, west] = [x < MAP_W - 1 && kinds.get(cell + 1) === kind, x > 0 && kinds.get(cell - 1) === kind];
  const [south, north] = [kinds.get(cell + MAP_W) === kind, kinds.get(cell - MAP_W) === kind];
  if (east !== west && south !== north) {
    return { kind, model: corner, yaw: ((east ? (south ? 0 : 1) : south ? 3 : 2) * Math.PI) / 2 };
  }
  return { kind, model, yaw: (south || north) && !(east && west) ? Math.PI / 2 : 0 };
}

export class SceneryView {
  readonly root = new THREE.Group();
  private meshes = new Map<KitName, THREE.InstancedMesh>();
  private scales = new Map<KitName, THREE.Vector3>();
  private debris = new Map<KitName, number[]>();
  /** The pieces that stand, by their cells. */
  private standing = new Map<number, Piece>();
  /** How each piece of this match was stood up, also those that are gone: a repair may bring one back. */
  private poses = new Map<number, Piece>();
  private player: Loaded['player'] | null = null;
  private falling: Fall[] = [];
  private held: Held = new Map();
  private terrain: Terrain | null = null;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private tilt = new THREE.Quaternion();
  private at = new THREE.Vector3();
  private axis = new THREE.Vector3();

  constructor(res: Res, private fx: SceneryFx, private quality: Quality) {
    this.root.name = 'scenery';
    for (const name of MODELS) {
      const model = KIT[name].build(quality === 'high');
      // One geometry for all that look the same, however many pieces there are.
      const { geometry } = object(res, model).children[0] as THREE.Mesh;
      const mesh = res.own(new THREE.InstancedMesh(geometry, res.voxel(), CELLS));
      mesh.name = name;
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.count = 0;
      this.meshes.set(name, mesh);
      this.debris.set(name, coloursOf(model));
      const { min, max } = bounds(model);
      this.scales.set(name, name === 'bush'
        ? new THREE.Vector3(BUSH_WIDTH, BUSH_HEIGHT / (max.y - min.y), BUSH_WIDTH) : new THREE.Vector3(1, 1, 1));
      this.root.add(mesh);
    }
  }

  /** A new match, or the same one after a repair, in which all stand as they did. `held`: those that are on a deck. */
  load(state: Loaded, held: Held = new Map()): void {
    this.held = held;
    this.terrain = state.terrain;
    if (state.player !== this.player) this.poses.clear();
    this.player = state.player;
    this.stand(piecesOf(state));
    this.falling = [];
    this.draw();
  }

  /** Takes over what the rules now have; only what differs is written. */
  sync(state: Shown): void {
    this.terrain = state.terrain;
    const pieces = piecesOf(state);
    if (pieces.length === this.standing.size && pieces.every(({ cell, kind }) => this.standing.get(cell)?.kind === kind)) return;
    this.stand(pieces);
    this.draw();
  }

  /** One that is there already stays as it stands, also when those beside it have gone. */
  private stand(pieces: readonly Scenery[]): void {
    const kinds = new Map(pieces.map(({ cell, kind }) => [cell, kind]));
    this.standing = new Map(pieces.map(({ cell, kind }) => {
      const old = this.poses.get(cell);
      return [cell, old?.kind === kind ? old : poseOf(kind, cell, kinds)];
    }));
    for (const [cell, piece] of this.standing) this.poses.set(cell, piece);
  }

  /** The terrain of these has changed: the pieces stand on it as it is now. */
  dug(terrain: Terrain): void {
    this.terrain = terrain;
    this.draw();
  }

  broke(cell: number, _kind: SceneryKind, cause: SceneryCause): void {
    const piece = this.standing.get(cell);
    if (!piece) return;
    this.standing.delete(cell);
    const runOver = cause === 'vehicle' || cause === 'train';
    // Low quality has no debris: all tip over there.
    if (runOver || this.quality === 'low') this.falling.push({ piece, cell, age: 0 });
    else if (this.terrain) {
      const { x, z } = middleOf(cell);
      const y = this.footOf(this.terrain, cell) + 0.5;
      this.fx.spray({ x, y, z }, 7, 2.5, 0.16, cause === 'fire' ? BURNT : this.debris.get(piece.model)!, 0.35, 9);
    }
    this.draw();
  }

  private footOf(terrain: Terrain, cell: number): number {
    return this.held.get(cell) ?? footOf(terrain, cell);
  }

  /** What is falling is gone at once. */
  settle(): void {
    if (this.falling.length === 0) return;
    this.falling = [];
    this.draw();
  }

  animate(dt: number): void {
    if (this.falling.length === 0) return;
    for (const one of this.falling) one.age += dt;
    this.falling = this.falling.filter(({ age }) => age < GONE);
    this.draw();
  }

  private draw(): void {
    for (const mesh of this.meshes.values()) mesh.count = 0;
    for (const [cell, piece] of this.standing) this.place(piece, cell, 0);
    for (const { piece, cell, age } of this.falling) this.place(piece, cell, age);
    for (const mesh of this.meshes.values()) mesh.instanceMatrix.needsUpdate = true;
  }

  /** Writes one piece; `age` is how long it has been falling, 0 while it stands. */
  private place({ model, yaw }: Piece, cell: number, age: number): void {
    const mesh = this.meshes.get(model)!;
    if (!this.terrain || mesh.count === CELLS) return;
    const { x, z } = middleOf(cell);
    this.q.setFromAxisAngle(UP, yaw);
    const share = Math.min(1, age / TIP);
    if (share > 0) {
      const way = hash(cell + 77) % 360;
      this.q.premultiply(this.tilt.setFromAxisAngle(this.axis.set(Math.sin(way), 0, Math.cos(way)), share * share * 1.5));
    }
    const left = age <= TIP ? 1 : 1 - (age - TIP) / (GONE - TIP);
    this.at.set(x, this.footOf(this.terrain, cell), z);
    this.m.compose(this.at, this.q, this.axis.copy(this.scales.get(model)!).multiplyScalar(left));
    mesh.setMatrixAt(mesh.count++, this.m);
  }
}
