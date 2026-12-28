// The kit's models that stand for something of the rules: the bell tower and the windmill on the buildings that a map
// has given those names, barns, mills without sails and buses on those that its theme says are such, and the great Christmas
// tree on the cell of the big tree. The terrain draws bare ground under them. Each building goes by its stage as the picture has it; a fallen one is only what collapse.ts throws about.
import * as THREE from 'three';
import { Block, MAP_D, MAP_W, type MatchState, type Terrain } from '../contract';
import { landmarkStage, type LandmarkStage } from '../sim/landmark';
import { BUS } from '../sim/maps/london';
import { OPEN_GROUND } from '../sim/terrain';
import {
  barn, BUILDING_PRESETS, bellTower, KIT, type Model, object, type Part, placed, roadVehicle, stall, STALLS, VEHICLE_PRESETS,
  windmill,
} from './kit';
import type { Quality } from './quality';
import type { Res } from './res';
import { skin } from './skins';
import { groundUnder, type TerrainView } from './terrain';
import { THEMES } from './themes';
import type { Craft } from './themes/parts';

type Name = 'bell' | 'windmill' | 'barn' | 'mill' | 'bus' | 'cab' | 'supercar' | 'stall' | 'garbage'
  | 'fighterJet' | 'helicopter' | 'fighterJetWreck' | 'helicopterWreck';
const NAMES: readonly Name[] = ['bell', 'windmill'];
/** The footprint along x and z of what is stood only on just that: other columns of its kind stay as they are. */
const FOOTPRINT: Partial<Record<Name, readonly [number, number]>> = {
  cab: [3, 2], supercar: [3, 2], stall: [2, 1], garbage: [5, 2],
};
const LOW_THINGS: readonly Name[] = ['bus', 'cab', 'supercar', 'stall', 'garbage'];
/** A column this far above open ground is a building, as in buildings.ts. */
const MIN_STOREYS = 3;
/** A bus, a car or a stall is lower than a building. */
const LOW_STOREYS = 2;
/** A supercar fills so much of the height of its columns. */
const SPORTS = 0.75;
/** How much taller than the kit has them the aircraft stand, to fill their columns. */
const CRAFT_TALL = { fighterJet: 1.5, helicopter: 1.625 };
/** Burnt paint, of a wrecked aircraft. */
const BURNT = [skin(0x2f2a27, 1), skin(0x45403c, 1), skin(0x1e1b19, 1)];
/** The panel on the roof of a bus, which tells it from above. */
const BUS_ROOF = 0xf4f4ee;

/** Turns of the sails, radians a second. */
const SAIL_SPEED = 0.9;
/** Seconds the sails take to drop off and be gone. */
const SAIL_FALL = 1.2;
/** A damaged building is drawn darker by this. */
const DARKENED = 0xa8a8a8;
const CRACK = skin(0x17120f, 1);
/** How many turns the lights of the tree take. */
const TWINKLES = 3;

interface Landmark {
  name: Name;
  cells: readonly number[];
  /** Of the footprint as generated: its middle, its size, the ground under it and the height over that. */
  x: number;
  z: number;
  width: number;
  depth: number;
  foot: number;
  height: number;
  model: THREE.Group | null;
  craft?: Flown;
  /** What the model was built for: its stage and the cells that stand. */
  drawn: string;
  /** What each of `cells` was when the stage and what stands were last worked out: see touched(). */
  seen: Uint16Array;
  angle: number;
}

/** An aircraft as it lies: the way of it, and the height of each of its columns. */
interface Flown { of: Craft; flipX: boolean; flipZ: boolean; rise: ReadonlyMap<number, number> }

/** A building without a name that a model is stood on. */
interface Unnamed { name: Name; cells: number[]; craft?: Flown }

interface Tree { cell: number; model: THREE.Group; lights: THREE.MeshBasicMaterial[] }

const down = ({ kind, crater }: Terrain, cell: number) => kind[cell] === Block.Rubble || crater[cell] === 1;

export class Dressing {
  readonly root = new THREE.Group();
  private landmarks: Landmark[] = [];
  private tree: Tree | null = null;
  private shed: { model: THREE.Object3D; age: number; y: number } | null = null;
  private dark: THREE.Material;
  private twinkle: THREE.MeshBasicMaterial[];
  private time = 0;

  constructor(private res: Res, private quality: Quality) {
    this.root.name = 'landmarks';
    this.dark = res.own(new THREE.MeshLambertMaterial({ vertexColors: true, color: DARKENED }));
    this.twinkle = Array.from({ length: TWINKLES }, () => res.own(new THREE.MeshBasicMaterial({ vertexColors: true })));
  }

  /** Stands the models of a match; returns the cells that the terrain is to leave bare for them. */
  load(state: MatchState, bigTree: number | undefined): number[] {
    this.clear();
    const { terrain } = state;
    const bare: number[] = [];
    for (const name of NAMES) {
      const cells = state.landmarks?.[name];
      if (cells) bare.push(...this.stand(state, name, cells));
    }
    for (const { name, cells, craft } of unnamed(state)) bare.push(...this.stand(state, name, cells, craft));
    if (bigTree !== undefined && terrain.kind[bigTree] === Block.Leaf && !terrain.crater[bigTree]
      && terrain.height[bigTree] > OPEN_GROUND) {
      this.plant(bigTree, terrain);
      bare.push(bigTree);
    }
    return bare;
  }

  /** Stands the model of one building; returns the cells of it that are still up. */
  private stand(state: MatchState, name: Name, cells: readonly number[], craft?: Flown): readonly number[] {
    const { terrain } = state;
    const whole = cells.filter((cell) => !down(terrain, cell));
    if (whole.length === 0) return [];
    const xs = cells.map((cell) => cell % MAP_W);
    const zs = cells.map((cell) => Math.floor(cell / MAP_W));
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    const foot = Math.min(...whole.map((cell) => groundUnder(terrain, cell).height));
    const height = Math.max(...whole.map((cell) => terrain.height[cell])) - foot;
    if (height <= 0) return [];
    const one: Landmark = {
      name, cells, x: (x0 + x1 + 1) / 2, z: (z0 + z1 + 1) / 2, width: x1 - x0 + 1, depth: z1 - z0 + 1, foot, height,
      model: null, craft, drawn: '', seen: new Uint16Array(cells.length), angle: 0,
    };
    this.landmarks.push(one);
    this.draw(one, landmarkStage({ landmarks: { [name]: cells }, terrain, cracked: state.cracked }, name), whole);
    return whole;
  }

  clear(): void {
    this.settle();
    for (const one of this.landmarks) this.discard(one.model);
    this.landmarks = [];
    this.discard(this.tree?.model ?? null);
    this.tree = null;
  }

  /** What is falling off is gone at once. */
  settle(): void {
    this.discard(this.shed?.model ?? null);
    this.shed = null;
  }

  /** Once a frame, by the terrain as the picture has it. */
  update(shown: Terrain, view: Pick<TerrainView, 'isCut' | 'isCracked'>, dt: number): void {
    this.time += dt;
    const visible = (cells: readonly number[]) => !cells.some((cell) => view.isCut(cell % MAP_W, Math.floor(cell / MAP_W)));
    for (const one of this.landmarks) {
      const { name, cells } = one;
      if (touched(one, shown, view)) {
        const stage = landmarkStage({
          landmarks: { [name]: cells }, terrain: shown, cracked: cells.filter((cell) => view.isCracked(cell)),
        }, name);
        this.draw(one, stage, cells.filter((cell) => !down(shown, cell)));
      }
      if (!one.model) continue;
      const sails = one.model.getObjectByName('sails');
      if (sails && one.model.userData.stage === 'whole') one.angle += dt * SAIL_SPEED;
      if (sails) sails.rotation.x = one.angle;
      // Where its column is cut down for the camera, only the outline of the column is left of it.
      one.model.visible = visible(cells);
    }
    if (this.tree) {
      this.tree.model.visible = visible([this.tree.cell]);
      this.tree.lights.forEach((material, i) => (
        material.color.setScalar(0.75 + 0.25 * Math.sin(this.time * 5 + (i * Math.PI * 2) / TWINKLES))
      ));
    }
    const { shed } = this;
    if (!shed) return;
    shed.age += dt;
    shed.model.position.y = Math.max(OPEN_GROUND, shed.y - 6 * shed.age * shed.age);
    shed.model.rotation.z = Math.min(1.4, shed.age * 2);
    if (shed.age >= SAIL_FALL) this.settle();
  }

  /** The standing tree of this cell, which whoever takes it moves and frees; null when there is none. */
  takeTree(cell: number): THREE.Object3D | null {
    if (this.tree?.cell !== cell) return null;
    const { model } = this.tree;
    this.tree = null;
    this.root.remove(model);
    model.visible = true;
    // Its geometry is the taker's from now on.
    for (const child of model.children as THREE.Mesh[]) {
      const shared = child.geometry;
      child.geometry = shared.clone();
      this.res.release(shared);
    }
    return model;
  }

  private plant(cell: number, terrain: Terrain): void {
    const fine = this.quality === 'high';
    const { parts } = KIT.christmasTree.build(fine);
    // Only the high setting has the lights apart, to twinkle.
    const lit = (p: Part) => fine && (p.tag === 'light' || p.tag === 'star');
    const model = object(this.res, { parts: parts.filter((p) => !lit(p)) });
    const lights = parts.filter(lit);
    const used: THREE.MeshBasicMaterial[] = [];
    this.twinkle.forEach((material, n) => {
      const some = lights.filter((_, i) => i % TWINKLES === n);
      if (some.length === 0) return;
      const mesh = object(this.res, { parts: some }).children[0] as THREE.Mesh;
      mesh.material = material;
      model.add(mesh);
      used.push(material);
    });
    model.name = 'bigTree';
    const foot = Math.min(OPEN_GROUND, terrain.height[cell] - 1);
    model.position.set((cell % MAP_W) + 0.5, foot, Math.floor(cell / MAP_W) + 0.5);
    // One whose column is taller than the model is drawn as much larger: shots are stopped up to the top of it.
    model.scale.setScalar(Math.max(1, (terrain.height[cell] - foot) / KIT.christmasTree.size[1]));
    this.root.add(model);
    this.tree = { cell, model, lights: used };
  }

  /** Builds the model anew when the stage or what stands has changed. */
  private draw(one: Landmark, stage: LandmarkStage | null, standing: readonly number[]): void {
    const drawn = `${stage} ${standing.join()}`;
    if (drawn === one.drawn) return;
    const old = one.model;
    one.drawn = drawn;
    const gone = stage === null || stage === 'fallen' || standing.length === 0;
    // The sails drop off as the mill loses a part of itself before the eyes of the player.
    const sails = old?.getObjectByName('sails');
    if (sails && !gone && stage === 'bitten') this.drop(old!, sails);
    this.discard(old);
    one.model = null;
    if (gone) return;
    const group = object(this.res, this.modelOf(one, stage, standing));
    if (stage !== 'whole') group.traverse((o) => void (o instanceof THREE.Mesh && (o.material = this.dark)));
    group.name = one.name;
    group.userData.stage = stage;
    group.position.set(one.x, one.foot, one.z);
    this.root.add(group);
    one.model = group;
  }

  private modelOf(one: Landmark, stage: LandmarkStage, standing: readonly number[]): Model {
    const { name, width, depth, height } = one;
    const fine = this.quality === 'high';
    const footprint = { width, depth, height };
    if (one.craft) return flown(one, one.craft, stage, standing, fine);
    // Those of the far half look back at the middle of the map.
    const far = one.x > MAP_W / 2;
    const car = (preset: typeof VEHICLE_PRESETS.cab | typeof VEHICLE_PRESETS.supercar | typeof VEHICLE_PRESETS.garbageTruck, high: number) => (
      facing(roadVehicle({ ...preset, length: width, width: depth, height: high }, fine), far)
    );
    // A stall turns its counter to the middle of the map, across z.
    const counter = (): Model => ({
      parts: placed(stall({ ...STALLS.nightMarketStall, depth, width, height }, fine).parts, 0, 0, 0, one.z > MAP_D / 2 ? 1 : 3),
    });
    const model = name === 'cab' ? car(VEHICLE_PRESETS.cab, height)
      : name === 'supercar' ? car(VEHICLE_PRESETS.supercar, height * SPORTS)
        : name === 'garbage' ? car(VEHICLE_PRESETS.garbageTruck, height)
          : name === 'stall' ? counter()
            : name === 'bell' ? bellTower({ ...BUILDING_PRESETS.bellTower, ...footprint }, fine)
      : name === 'barn' ? facing(barn({ ...BUILDING_PRESETS.barn, ...footprint }, fine), one.x > MAP_W / 2)
        : name === 'mill' ? sailless(windmill({ ...BUILDING_PRESETS.windmill, ...footprint }, fine))
          : name === 'bus' ? roadVehicle({ ...VEHICLE_PRESETS.bus, length: width, width: depth, height, hatch: BUS_ROOF }, fine)
            : windmill({
              ...BUILDING_PRESETS.windmill, ...footprint, sail: Math.min(BUILDING_PRESETS.windmill.sail, height - 1.75),
            }, fine);
    if (stage === 'whole') return model;
    // A bus or a car fills its footprint almost to the sides.
    const parts = [...model.parts, ...cracks(width, depth, height, name === 'bell' ? 0.125 : LOW_THINGS.includes(name) ? 0.0625 : 0.25)];
    if (stage === 'cracked') return { ...model, parts };
    // Bitten: the tower has lost its top, and either stands only on the columns that the rules have left.
    const roof = name === 'bell' ? height - 2 : height;
    return { parts: clip(parts, one, standing, () => roof) };
  }

  /** Lets the sails of this mill fall, as a thing of their own. */
  private drop(mill: THREE.Group, sails: THREE.Object3D): void {
    this.settle();
    mill.remove(sails);
    sails.name = 'sailsFalling';
    sails.position.add(mill.position);
    this.root.add(sails);
    this.shed = { model: sails, age: 0, y: sails.position.y };
  }

  private discard(model: THREE.Object3D | null): void {
    if (!model) return;
    model.removeFromParent();
    model.traverse((o) => void (o instanceof THREE.Mesh && this.res.release(o.geometry)));
  }
}

/**
 * Whether damage or a change of the terrain has come to a cell of this one since it was last asked, as it always has the
 * first time. Nothing is allocated: it runs every frame for every model.
 */
function touched({ cells, seen }: Landmark, { kind, crater }: Terrain, view: Pick<TerrainView, 'isCracked'>): boolean {
  let changed = false;
  for (let n = 0; n < cells.length; n++) {
    const cell = cells[n];
    // Never 0, which is what `seen` starts with.
    const now = 1 + kind[cell] * 4 + crater[cell] * 2 + (view.isCracked(cell) ? 1 : 0);
    if (seen[n] === now) continue;
    seen[n] = now;
    changed = true;
  }
  return changed;
}

/** The parts as far as they lie over these cells, and no higher over the ground of the model than `top` says of each. */
function clip(parts: readonly Part[], one: Pick<Landmark, 'x' | 'z'>, cells: readonly number[], top: (cell: number) => number): Part[] {
  return parts.flatMap((p) => cells.flatMap((cell) => {
    const x = (cell % MAP_W) - one.x;
    const z = Math.floor(cell / MAP_W) - one.z;
    const piece: Part = {
      ...p, x0: Math.max(p.x0, x), x1: Math.min(p.x1, x + 1), z0: Math.max(p.z0, z), z1: Math.min(p.z1, z + 1),
      y1: Math.min(p.y1, top(cell)),
    };
    return piece.x1 > piece.x0 && piece.z1 > piece.z0 && piece.y1 > piece.y0 ? [piece] : [];
  }));
}

/**
 * The aircraft of the kit over the columns of one, its nose along z. A wreck is burnt black and, like one that has lost a
 * part, is only as much as its columns hold: the wing that is gone and the fins and masts that are down are cut off.
 */
function flown(one: Landmark, { of, flipX, flipZ, rise }: Flown, stage: LandmarkStage, standing: readonly number[], fine: boolean): Model {
  const { size: [long, , wide], build } = KIT[of.model];
  const [sx, sz, sy] = [one.depth / long, one.width / wide, CRAFT_TALL[of.model]];
  const [mx, mz] = [flipX ? -1 : 1, flipZ ? -1 : 1];
  const span = (a: number, b: number) => [Math.min(a, b), Math.max(a, b)];
  let parts = build(fine).parts.map((p, i): Part => {
    const [x0, x1] = span(mx * p.z0 * sz, mx * p.z1 * sz);
    const [z0, z1] = span(mz * p.x0 * sx, mz * p.x1 * sx);
    const burnt = of.wreck && p.y0 > 0 ? { side: BURNT[i % 3], roof: BURNT[i % 3] } : {};
    return { ...p, x0, x1, y0: p.y0 * sy, y1: p.y1 * sy, z0, z1, ...burnt };
  });
  if (of.wreck || stage === 'bitten') parts = clip(parts, one, standing, (cell) => rise.get(cell)!);
  return { parts };
}

/** The aircraft whose first cell is this one, whichever way it lies; null when none of the theme has its columns here. */
function craftAt(
  { terrain: { kind, height, crater } }: MatchState, list: readonly Craft[], first: number, seen: ReadonlySet<number>,
): Unnamed | null {
  for (const of of list) {
    if (kind[first] !== of.kind) continue;
    for (const [flipX, flipZ] of [[false, false], [false, true], [true, false], [true, true]]) {
      const columns = new Map<string, number>(); // a later entry goes over an earlier one
      const [right, nose] = [Math.max(...of.shape.map(([, x1]) => x1)), Math.max(...of.shape.map(([, , row]) => row))];
      for (const [x0, x1, row, up] of of.shape) {
        for (let x = x0; x <= x1; x++) columns.set(`${flipX ? right - x : x},${flipZ ? nose - row : row}`, up);
      }
      const places = [...columns].map(([at, up]) => [...at.split(',').map(Number), up])
        .sort(([ax, az], [bx, bz]) => az - bz || ax - bx);
      const left = (first % MAP_W) - places[0][0];
      const rise = new Map<number, number>();
      const fits = places.every(([dx, dz, up]) => {
        const x = left + dx;
        const cell = first + (dz - places[0][1]) * MAP_W + (dx - places[0][0]);
        rise.set(cell, up);
        return x >= 0 && x < MAP_W && !seen.has(cell) && kind[cell] === of.kind && !crater[cell]
          && height[cell] === OPEN_GROUND + up;
      });
      if (!fits) continue;
      const name: Name = of.wreck ? `${of.model}Wreck` : of.model;
      return { name, cells: [...rise.keys()], craft: { of, flipX, flipZ, rise } };
    }
  }
  return null;
}

/**
 * The buildings without a name that the theme of the map stands models for: aircraft by their shape, and else connected columns
 * of one kind and height.
 */
function unnamed(state: MatchState): Unnamed[] {
  const { map, terrain: { kind, height, crater }, landmarks } = state;
  const { stands, craft } = THEMES[map];
  const seen = new Set(Object.values(landmarks ?? {}).flat());
  const found: Unnamed[] = [];
  // One list entry after the other, so that no smaller shape is taken out of a larger one.
  for (const one of craft ?? []) {
    for (let i = 0; i < kind.length; i++) {
      const at = seen.has(i) ? null : craftAt(state, [one], i, seen);
      if (!at) continue;
      for (const cell of at.cells) seen.add(cell);
      found.push(at);
    }
  }
  if (!stands) return found;
  for (let i = 0; i < kind.length; i++) {
    const name = stands[kind[i] as Block];
    const storeys = name && LOW_THINGS.includes(name) ? LOW_STOREYS : MIN_STOREYS;
    if (!name || seen.has(i) || crater[i] === 1 || height[i] < OPEN_GROUND + storeys) continue;
    const cells = [i];
    seen.add(i);
    for (let n = 0; n < cells.length; n++) {
      const at = cells[n];
      const x = at % MAP_W;
      for (const j of [x > 0 ? at - 1 : -1, x < MAP_W - 1 ? at + 1 : -1, at - MAP_W, at + MAP_W]) {
        if (j < 0 || j >= kind.length || seen.has(j) || crater[j] === 1 || kind[j] !== kind[i] || height[j] !== height[i]) continue;
        seen.add(j);
        cells.push(j);
      }
    }
    const size = FOOTPRINT[name];
    if (name === 'bus') found.push(...buses(cells).map((one) => ({ name, cells: one })));
    else if (!size || fills(cells, ...size)) found.push({ name, cells });
  }
  return found;
}

/** Whether the cells are a rectangle of just this size. */
function fills(cells: readonly number[], wide: number, deep: number): boolean {
  const [xs, zs] = [cells.map((cell) => cell % MAP_W), cells.map((cell) => Math.floor(cell / MAP_W))];
  return cells.length === wide * deep && Math.max(...xs) - Math.min(...xs) === wide - 1 && Math.max(...zs) - Math.min(...zs) === deep - 1;
}

/** Buses that touch are one run of columns: cut into footprints of a bus, each from the first cell that is left. */
function buses(cells: readonly number[]): number[][] {
  const left = new Set([...cells].sort((a, b) => a - b));
  const found: number[][] = [];
  for (const first of left) {
    const one: number[] = [];
    for (let dz = 0; dz < BUS.wide; dz++) {
      for (let dx = 0; dx < BUS.long && (first % MAP_W) + dx < MAP_W; dx++) {
        const cell = first + dz * MAP_W + dx;
        if (left.delete(cell)) one.push(cell);
      }
    }
    found.push(one);
  }
  return found;
}

/** The model with its front, at +x, turned to -x when `back`: a barn's door looks in towards the middle of the map. */
function facing(model: Model, back: boolean): Model {
  return back ? { ...model, parts: model.parts.map((p) => ({ ...p, x0: -p.x1, x1: -p.x0 })) } : model;
}

/** The tower of a windmill alone, without its sails and the axle that would carry them. */
function sailless({ parts, stops, sails }: Model): Model {
  return { parts: parts.filter((p) => !(p.x0 === 0 && p.x1 === sails!.hub.x)), stops };
}

/** A dark jagged line up each of the four walls, `inset` from the sides of the footprint. */
export function cracks(width: number, depth: number, height: number, inset: number): Part[] {
  const parts: Part[] = [];
  const add = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
    parts.push({ x0, x1, y0, y1, z0, z1, side: CRACK, roof: CRACK, tag: 'crack' });
  };
  const [w, d] = [width / 2 - inset, depth / 2 - inset];
  for (let y = 0.25, n = 0; y + 0.625 < height * 0.6; y += 0.5, n++) {
    const off = ((n % 3) - 1) * 0.1875;
    for (const s of [-1, 1]) {
      add(s * w - 0.0625, s * w + 0.0625, y, y + 0.625, off * s - 0.0625, off * s + 0.0625);
      add(off - 0.0625, off + 0.0625, y, y + 0.625, s * d - 0.0625, s * d + 0.0625);
    }
  }
  return parts;
}
