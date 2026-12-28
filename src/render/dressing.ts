// The kit's models that stand for something of the rules: the bell tower and the windmill on the buildings that a map
// has given those names, barns, mills without sails and buses on those that its theme says are such, and the great Christmas
// tree on the cell of the big tree. The terrain draws bare ground under them. Each building goes by its stage as the picture has it; a fallen one is only what collapse.ts throws about.
import * as THREE from 'three';
import { Block, MAP_W, type MatchState, type Terrain } from '../contract';
import { landmarkStage, type LandmarkStage } from '../sim/landmark';
import { BUS } from '../sim/maps/london';
import { OPEN_GROUND } from '../sim/terrain';
import {
  barn, BUILDING_PRESETS, bellTower, KIT, type Model, object, type Part, roadVehicle, VEHICLE_PRESETS, windmill,
} from './kit';
import type { Quality } from './quality';
import type { Res } from './res';
import { skin } from './skins';
import { groundUnder, type TerrainView } from './terrain';
import { THEMES } from './themes';

type Name = 'bell' | 'windmill' | 'barn' | 'mill' | 'bus';
const NAMES: readonly Name[] = ['bell', 'windmill'];
/** A column this far above open ground is a building, as in buildings.ts. */
const MIN_STOREYS = 3;
/** A bus is lower than a building. */
const BUS_STOREYS = 2;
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
  /** What the model was built for: its stage and the cells that stand. */
  drawn: string;
  angle: number;
}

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
    for (const { name, cells } of unnamed(state)) bare.push(...this.stand(state, name, cells));
    if (bigTree !== undefined && terrain.kind[bigTree] === Block.Leaf && !terrain.crater[bigTree]
      && terrain.height[bigTree] > OPEN_GROUND) {
      this.plant(bigTree, terrain);
      bare.push(bigTree);
    }
    return bare;
  }

  /** Stands the model of one building; returns the cells of it that are still up. */
  private stand(state: MatchState, name: Name, cells: readonly number[]): readonly number[] {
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
      model: null, drawn: '', angle: 0,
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
      const stage = landmarkStage({
        landmarks: { [name]: cells }, terrain: shown, cracked: cells.filter((cell) => view.isCracked(cell)),
      }, name);
      this.draw(one, stage, cells.filter((cell) => !down(shown, cell)));
      if (!one.model) continue;
      const sails = one.model.getObjectByName('sails');
      if (sails && stage === 'whole') one.angle += dt * SAIL_SPEED;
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
    const model = name === 'bell' ? bellTower({ ...BUILDING_PRESETS.bellTower, ...footprint }, fine)
      : name === 'barn' ? facing(barn({ ...BUILDING_PRESETS.barn, ...footprint }, fine), one.x > MAP_W / 2)
        : name === 'mill' ? sailless(windmill({ ...BUILDING_PRESETS.windmill, ...footprint }, fine))
          : name === 'bus' ? roadVehicle({ ...VEHICLE_PRESETS.bus, length: width, width: depth, height, hatch: BUS_ROOF }, fine)
            : windmill({
              ...BUILDING_PRESETS.windmill, ...footprint, sail: Math.min(BUILDING_PRESETS.windmill.sail, height - 1.75),
            }, fine);
    if (stage === 'whole') return model;
    // A bus fills its footprint almost to the sides.
    const parts = [...model.parts, ...cracks(width, depth, height, name === 'bell' ? 0.125 : name === 'bus' ? 0.0625 : 0.25)];
    if (stage === 'cracked') return { ...model, parts };
    // Bitten: the tower has lost its top, and either stands only on the columns that the rules have left.
    const roof = name === 'bell' ? height - 2 : height;
    const clipped = parts.flatMap((p) => standing.flatMap((cell) => {
      const x = (cell % MAP_W) - one.x;
      const z = Math.floor(cell / MAP_W) - one.z;
      const piece: Part = {
        ...p, x0: Math.max(p.x0, x), x1: Math.min(p.x1, x + 1), z0: Math.max(p.z0, z), z1: Math.min(p.z1, z + 1),
        y1: Math.min(p.y1, roof),
      };
      return piece.x1 > piece.x0 && piece.z1 > piece.z0 && piece.y1 > piece.y0 ? [piece] : [];
    }));
    return { parts: clipped };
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

/** The buildings without a name that the theme of the map stands models for: connected columns of one kind and height. */
function unnamed({ map, terrain: { kind, height, crater }, landmarks }: MatchState): { name: Name; cells: number[] }[] {
  const stands = THEMES[map].stands;
  if (!stands) return [];
  const seen = new Set(Object.values(landmarks ?? {}).flat());
  const found: { name: Name; cells: number[] }[] = [];
  for (let i = 0; i < kind.length; i++) {
    const name = stands[kind[i] as Block];
    const storeys = name === 'bus' ? BUS_STOREYS : MIN_STOREYS;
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
    if (name === 'bus') found.push(...buses(cells).map((one) => ({ name, cells: one })));
    else found.push({ name, cells });
  }
  return found;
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
