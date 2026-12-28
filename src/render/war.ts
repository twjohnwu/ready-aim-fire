// The war-torn field, picture only: the kit's burnt-out wreck on every car and truck that the map has laid out, flames
// and smoke on some of them and on one or two ruins, and tracers far off (tracers.ts). The terrain draws bare ground
// under the wrecks, as under the landmarks of dressing.ts, and each goes by what the rules have left of its cells.
// Which of them burn follows from the ground of the map as laid out, so both phones have the same. No rule knows of a
// fire here: unlike burning ground, which is flat on an open cell, it sits on top of what it burns, under a column of smoke.
import * as THREE from 'three';
import { Block, MAP_W, type MatchState, type Terrain } from '../contract';
import { OPEN_GROUND } from '../sim/terrain';
import { hash } from './buildings';
import { cracks } from './dressing';
import { type Model, object, type Part, roadVehicle, VEHICLE_PRESETS } from './kit';
import type { Quality } from './quality';
import type { Res } from './res';
import { skin } from './skins';
import { type TerrainView, WIND_X, WIND_Z } from './terrain';
import type { War } from './themes/parts';
import { Tracers } from './tracers';

/** A damaged wreck is drawn darker by this. */
const DARKENED = 0x8c8c8c;
/** Burnt paint: faded rust, soot, and what is left of olive and grey. A wreck is patched with one of them. */
const RUST = [0x7a4a30, 0x5c5a3e, 0x565c64, 0x8a5a34].map((c) => skin(c, 1));
/** How high the walls of a ruin stand over open ground at least; the cover strewn about is lower. */
const WALL = 2;
/** How many ruins burn: this, or one more. */
const RUINS_ALIGHT = 1;
/** Cells of a burning object that have flames on them. */
const FIRES: Record<Quality, number> = { high: 2, low: 1 };
const MAX_BURNING = 8;
/** Smoke of one burning object: its puffs, the seconds each takes to rise, how high, and how far the wind takes it. */
const PUFFS = 7;
const RISE_SECONDS = 3.5;
const RISE = 5;
const DRIFT = 1.6;
const SMOKE = 0x3a3533;

interface Thing {
  /** As the map laid it out. */
  cells: readonly number[];
  /** Block of each of its cells: what stands there no longer is another kind, or a crater. */
  kind: Block;
  burns: boolean;
  /** The cells in the order in which flames take them. */
  hearths: readonly number[];
}

interface Wreck extends Thing {
  /** The middle of the footprint, how high it stands, and the model as it was at the start, about that middle. */
  x: number;
  z: number;
  height: number;
  parts: Part[];
  model: THREE.Group | null;
  /** What the model was built for: the cells that stand, and whether it is cracked. */
  drawn: number;
}

/** What a match of this ground has on it. */
interface Field {
  /** Kinds of the ground as laid out: a later state of the same match differs only where something was blown up. */
  ground: Uint8Array;
  /** A number of that ground, so of the seed of the map. */
  salt: number;
  wrecks: Wreck[];
  ruins: Thing[];
}

const stands = (t: Terrain, cell: number, kind: Block) => (
  t.kind[cell] === kind && !t.crater[cell] && t.height[cell] > OPEN_GROUND
);

export class WarView {
  readonly root = new THREE.Group();
  private field: Field | null = null;
  private burning: Thing[] = [];
  private tracers: Tracers;
  private flames: THREE.InstancedMesh[];
  private smoke: THREE.InstancedMesh;
  private dark: THREE.Material;
  private time = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private at = new THREE.Vector3();
  private size = new THREE.Vector3();

  constructor(private res: Res, private quality: Quality) {
    this.root.name = 'war';
    this.dark = res.own(new THREE.MeshLambertMaterial({ vertexColors: true, color: DARKENED }));
    const make = (name: string, shape: THREE.BufferGeometry, material: THREE.Material, max: number) => {
      const mesh = res.own(new THREE.InstancedMesh(shape, material, max));
      mesh.name = name;
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.count = 0;
      this.root.add(mesh);
      return mesh;
    };
    // The flames are those of the burning ground in hazards.ts, smaller.
    const cone = res.own(new THREE.ConeGeometry(0.5, 1, 5).translate(0, 0.5, 0));
    this.flames = [['objectFlames', 0xff5a12], ['objectFlameHearts', 0xffc830]].map(
      ([name, color]) => make(name as string, cone, res.flat(color as number), MAX_BURNING * FIRES.high),
    );
    this.smoke = make('objectSmoke', res.box, res.own(new THREE.MeshBasicMaterial({
      color: SMOKE, transparent: true, opacity: 0.55, depthWrite: false,
    })), MAX_BURNING * PUFFS);
    this.tracers = new Tracers(res);
    this.root.add(this.tracers.mesh);
  }

  /** Stands the wrecks of a match, or of a repair of it; returns the cells that the terrain is to leave bare for them. */
  load(state: MatchState, war: War | undefined): number[] {
    const { terrain } = state;
    const same = this.field?.ground.every((kind, i) => (
      terrain.kind[i] === kind || terrain.kind[i] === Block.Rubble || terrain.kind[i] === Block.Scorched
    ));
    for (const wreck of this.field?.wrecks ?? []) this.discard(wreck);
    // Of the same match what was laid out is kept: what has come down since could no longer be told.
    if (!war) this.field = null;
    else if (!same) this.field = this.survey(state, war.alight);
    this.burning = this.field ? [...this.field.wrecks, ...this.field.ruins].filter((one) => one.burns) : [];
    this.time = 0;
    for (const mesh of [...this.flames, this.smoke]) mesh.count = 0;
    this.tracers.load(war?.tracers ?? [], this.field?.salt ?? 0);
    const bare: number[] = [];
    for (const wreck of this.field?.wrecks ?? []) {
      wreck.drawn = -1;
      bare.push(...wreck.cells.filter((cell) => stands(terrain, cell, wreck.kind)));
    }
    return bare;
  }

  /** Once a frame, by the terrain as the picture has it. */
  update(shown: Terrain, view: Pick<TerrainView, 'isCut' | 'isCracked'>, dt: number): void {
    this.time += dt;
    this.tracers.update(dt);
    if (!this.field) return;
    for (const wreck of this.field.wrecks) {
      this.draw(wreck, shown, view);
      if (wreck.model) wreck.model.visible = !this.cut(wreck, shown, view);
    }
    this.burn(shown, view);
  }

  /** True where a column of it that stands is cut down for the camera. */
  private cut({ cells, kind }: Thing, t: Terrain, view: Pick<TerrainView, 'isCut'>): boolean {
    for (const cell of cells) if (stands(t, cell, kind) && view.isCut(cell % MAP_W, Math.floor(cell / MAP_W))) return true;
    return false;
  }

  private burn(t: Terrain, view: Pick<TerrainView, 'isCut'>): void {
    const smoky = this.quality === 'high';
    let flames = 0;
    let puffs = 0;
    for (const one of this.burning) {
      if (this.cut(one, t, view)) continue;
      let lit = 0;
      for (const cell of one.hearths) {
        if (lit === FIRES[this.quality]) break;
        if (!stands(t, cell, one.kind)) continue;
        const x = (cell % MAP_W) + 0.5;
        const z = Math.floor(cell / MAP_W) + 0.5;
        const y = t.height[cell] - 0.1;
        const flicker = 0.75 + 0.25 * Math.sin(this.time * 11 + cell);
        this.at.set(x, y, z);
        this.flames[0].setMatrixAt(flames, this.m.compose(this.at, this.q, this.size.set(0.6, 0.8 * flicker, 0.6)));
        this.at.z += 0.12;
        this.flames[1].setMatrixAt(flames++, this.m.compose(this.at, this.q, this.size.set(0.32, 0.55 * (1.6 - flicker), 0.32)));
        if (lit++ > 0 || !smoky) continue;
        for (let n = 0; n < PUFFS; n++) {
          const share = (this.time / RISE_SECONDS + n / PUFFS + (cell % 13) / 13) % 1;
          // Wider as it rises, and gone at the top.
          const size = (0.3 + 0.9 * share) * Math.min(1, (1 - share) * 4);
          this.at.set(x + WIND_X * DRIFT * share * share, y + 0.6 + RISE * share, z + WIND_Z * DRIFT * share * share);
          this.smoke.setMatrixAt(puffs++, this.m.compose(this.at, this.q, this.size.setScalar(size)));
        }
      }
    }
    for (const mesh of this.flames) {
      mesh.count = flames;
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.smoke.count = puffs;
    this.smoke.instanceMatrix.needsUpdate = true;
  }

  /** The wrecks and ruins of a match that is whole, and which of them burn. */
  private survey({ terrain, landmarks }: MatchState, alight = RUINS_ALIGHT): Field {
    const { height, kind } = terrain;
    const ground = kind.slice();
    const salt = ground.reduce((n, k) => Math.imul(n ^ k, 16777619), 0) >>> 0;
    const named = new Set(Object.values(landmarks ?? {}).flat());
    const wrecks: Wreck[] = [];
    const ruins: Thing[] = [];
    const seen = new Set<number>();
    for (let first = 0; first < height.length; first++) {
      const of = kind[first] as Block;
      const metal = of === Block.Metal;
      if (!metal && of !== Block.Brick && of !== Block.Concrete) continue;
      const part = (cell: number) => stands(terrain, cell, of) && !named.has(cell) && !seen.has(cell)
        // A wreck is of one height, the walls of a ruin are not.
        && (metal ? height[cell] === height[first] : height[cell] >= OPEN_GROUND + WALL);
      if (!part(first)) continue;
      const cells = [first];
      seen.add(first);
      for (let n = 0; n < cells.length; n++) {
        const x = cells[n] % MAP_W;
        for (const next of [x > 0 ? cells[n] - 1 : -1, x < MAP_W - 1 ? cells[n] + 1 : -1, cells[n] - MAP_W, cells[n] + MAP_W]) {
          if (next < 0 || next >= height.length || !part(next)) continue;
          seen.add(next);
          cells.push(next);
        }
      }
      if (metal) {
        const wreck = this.wreck(cells, height[first] - OPEN_GROUND);
        if (wreck) wrecks.push(wreck);
      } else {
        const hearths = [...cells].sort((a, b) => height[b] - height[a] || a - b);
        ruins.push({ cells, kind: of, burns: false, hearths });
      }
    }
    const light = (all: Thing[], count: number) => {
      const order = [...all].sort((a, b) => hash(salt ^ a.cells[0]) - hash(salt ^ b.cells[0]));
      for (const one of order.slice(0, count)) one.burns = true;
    };
    light(wrecks, Math.round(wrecks.length / 3));
    light(ruins, alight + (hash(salt) & 1));
    return { ground, salt, wrecks, ruins };
  }

  /** A car of 3 by 2 cells and 2 high or a truck of 6 by 2 and 3 high; null for other cover of metal, such as a container. */
  private wreck(cells: number[], height: number): Wreck | null {
    const xs = cells.map((cell) => cell % MAP_W);
    const zs = cells.map((cell) => Math.floor(cell / MAP_W));
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    const [width, depth] = [x1 - x0 + 1, z1 - z0 + 1];
    const long = Math.max(width, depth);
    const truck = long === 6;
    if (cells.length !== long * 2 || Math.min(width, depth) !== 2 || height !== (truck ? 3 : 2) || (!truck && long !== 3)) {
      return null;
    }
    const [x, z] = [(x0 + x1 + 1) / 2, (z0 + z1 + 1) / 2];
    const seed = hash(cells[0]);
    const preset = truck ? { ...VEHICLE_PRESETS.truck, burnt: true } : VEHICLE_PRESETS.wreck;
    const model = roadVehicle({ ...preset, length: long, height }, this.quality === 'high');
    const rust = RUST[seed % RUST.length];
    // Every third part or so shows its rust; the tyres, which stand on the ground, stay black.
    const patched = model.parts.map((p, i) => (p.y0 > 0 && hash(seed + i) % 3 === 0 ? { ...p, side: rust, roof: rust } : p));
    // Quarter turns, so that the parts stay boxes along the cells: the front may look either way along the length.
    const turn = (width > depth ? 0 : 1) + 2 * ((seed >>> 8) & 1);
    const parts = patched.map((p): Part => {
      let { x0: a, x1: b, z0: c, z1: d } = p;
      for (let n = 0; n < turn; n++) [a, b, c, d] = [-d, -c, a, b];
      return { ...p, x0: a, x1: b, z0: c, z1: d };
    });
    // The cells in the middle of the length first: there the roof or the load is, not the bonnet.
    const off = (cell: number) => Math.hypot((cell % MAP_W) + 0.5 - x, Math.floor(cell / MAP_W) + 0.5 - z);
    const hearths = [...cells].sort((a, b) => off(a) - off(b) || a - b);
    return { cells, kind: Block.Metal, burns: false, hearths, x, z, height, parts, model: null, drawn: -1 };
  }

  /** Builds the model anew when what stands of the wreck has changed, or it has been cracked. */
  private draw(one: Wreck, t: Terrain, view: Pick<TerrainView, 'isCracked'>): void {
    let drawn = 0;
    let cracked = false;
    for (let n = 0; n < one.cells.length; n++) {
      const cell = one.cells[n];
      if (!stands(t, cell, one.kind)) continue;
      drawn |= 1 << n;
      cracked ||= view.isCracked(cell);
    }
    if (cracked) drawn |= 1 << one.cells.length;
    if (drawn === one.drawn) return;
    this.discard(one);
    one.drawn = drawn;
    const standing = one.cells.filter((cell) => stands(t, cell, one.kind));
    if (standing.length === 0) return;
    const stage = standing.length < one.cells.length ? 'bitten' : cracked ? 'cracked' : 'whole';
    const group = object(this.res, this.modelOf(one, standing, stage !== 'whole'));
    if (stage !== 'whole') (group.children[0] as THREE.Mesh).material = this.dark;
    group.name = 'wreck';
    group.userData = { stage, cells: one.cells };
    group.position.set(one.x, t.height[standing[0]] - one.height, one.z);
    this.root.add(group);
    one.model = group;
  }

  /** The wreck, broken if it is damaged: with cracks, and only as far as its columns still stand. */
  private modelOf(one: Wreck, standing: readonly number[], broken: boolean): Model {
    if (!broken) return { parts: one.parts };
    const xs = one.cells.map((cell) => cell % MAP_W);
    const width = Math.max(...xs) - Math.min(...xs) + 1;
    const parts = [...one.parts, ...cracks(width, one.cells.length / width, one.height, 0.0625)];
    if (standing.length === one.cells.length) return { parts };
    return {
      parts: parts.flatMap((p) => standing.flatMap((cell) => {
        const x = (cell % MAP_W) - one.x;
        const z = Math.floor(cell / MAP_W) - one.z;
        const piece: Part = { ...p, x0: Math.max(p.x0, x), x1: Math.min(p.x1, x + 1), z0: Math.max(p.z0, z), z1: Math.min(p.z1, z + 1) };
        return piece.x1 > piece.x0 && piece.z1 > piece.z0 ? [piece] : [];
      })),
    };
  }

  private discard(one: Wreck): void {
    const { model } = one;
    if (!model) return;
    one.model = null;
    model.removeFromParent();
    this.res.release((model.children[0] as THREE.Mesh).geometry);
  }
}
