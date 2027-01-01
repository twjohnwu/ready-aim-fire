// The helicopters of a map: the kit's model with a rotor of its own that turns, hovering where the rules have one, on its way to its next
// place, or falling, and the wreck that is left of it. In the rules a wreck is columns of the terrain; the picture has flat rubble there
// instead, for as long as it stands, and the model on it.
import * as THREE from 'three';
import { Block, MAP_D, MAP_W } from '../contract';
import type { MatchState, SimEvent, Terrain, Vec3 } from '../contract';
import { cellsOfWreck, HOVER, standingWrecks, WRECK_POINTS } from '../sim/helicopters';
import { middleOf, OPEN_GROUND as GROUND } from '../sim/terrain';
import type { Effects } from './effects';
import { AIRCRAFT, helicopter, object } from './kit';
import { type Model, Parts } from './kit/model';
import type { Res } from './res';

/** Seconds that one takes to fly to its place, and to come down once it is hit. */
export const FLY_SECONDS = 1.4;
export const FALL_SECONDS = 0.7;
/** It comes in from beyond the nearer long edge of the field, and from so much higher up. */
const OUTSIDE = 10;
const CLIMB = 5;
/** Turns of the great rotor in a second, slow enough for its blades to be seen, and how far one sways up and down. */
const SPIN = 2.7;
const SWAY = 0.12;
const SWAY_SECONDS = 2.6;
/** Where the great rotor sits on its mast; all of the kit's model from this height up turns. */
const HUB = { x: 0.25, y: 1.75, z: 0 };
/** Scorched paint and rust, darker with each point that a wreck has lost, and the smoke over it: not the black of the burnt planes. */
const BURNT = [0xc0662a, 0x9a4c1e, 0x74381a];
/** The blades that broke off, which lie flat over the wreck's place. */
const BLADE = 0xc8b48a;
/** The disc that a turning rotor seems to be, and the shadow of what hovers. */
const DISC = 0xdff2ff;
const DISC_RADIUS = 2.375;
const SHADOW_RADIUS = 1.75;
/** The shadow falls so far aside, as of a low sun: straight under it, it would be hidden from high above. */
export const SHADOW_ASIDE = 1.75;
/** So far over the ground that neither is in the other. */
const SHADOW_UP = 0.03;
const SOOT = 0x26282a;
const SMOKE = 0x3a3533;
const SMOKE_SECONDS = 0.35;
const DEBRIS = [AIRCRAFT.helicopter.body, AIRCRAFT.helicopter.dark, 0xff8a1e];
/** Its nose points along +z, and that of the model along +x. */
const TURN = -Math.PI / 2;

type Change = Extract<SimEvent, { type: 'terrainChanged' }>;

interface Flyer {
  cell: number;
  model: THREE.Group;
  rotor: THREE.Object3D;
  shadow: THREE.Mesh;
  /** From where it flies here, and since when; null while it hovers. */
  way: { from: Vec3; since: number } | null;
}

/** One that has been hit: until it is down its wreck is not seen. */
interface Fall { model: THREE.Group; rotor: THREE.Object3D; shadow: THREE.Mesh; from: Vec3; to: Vec3; since: number; wreck: THREE.Group | null }

const ease = (k: number) => k * k * (3 - 2 * k);
const over = (cell: number): Vec3 => ({ ...middleOf(cell), y: HOVER });
const isUnder = (part: { y0: number; y1: number }) => part.y0 < HUB.y || part.y1 > HUB.y + 0.0625;

/** Two blades of the great rotor, broken and askew, over what is left. */
function brokenBlades(): Model {
  const parts = new Parts();
  parts.box(-2.25, -0.25, 1.5, 1.625, -0.1875, 0.0625, BLADE, BLADE, 'blade');
  parts.box(0.25, 2, 1.25, 1.375, 0.0625, 0.3125, BLADE, BLADE, 'blade');
  parts.box(-0.125, 0.125, 1.375, 1.5, 0.375, 2.25, BLADE, BLADE, 'blade');
  parts.box(0.0625, 0.3125, 0.0625, 0.1875, -2.375, -1, BLADE, BLADE, 'blade');
  return { parts: parts.list };
}

export class HelicopterView {
  readonly root = new THREE.Group();
  /** On the ground under each that is in the air. */
  readonly shadows = new THREE.Group();
  private flat: { geometry: THREE.CircleGeometry; rim: THREE.RingGeometry; disc: THREE.Material; edge: THREE.Material; shadow: THREE.Material } | null = null;
  private flyers: Flyer[] = [];
  private falls: Fall[] = [];
  /** The wrecks that stand, by their first cell, and all of their cells. */
  private wrecks = new Map<number, THREE.Group>();
  private standing = new Set<number>();
  /** The place of the helicopter that has dropped the bomb for this cell, and the barrage that it is a shell of. */
  private dropped = new Map<number, { from: number; barrage: string }>();
  /** Made with the first match that has any, and shared by all of them. */
  private kit: { whole: THREE.Group; rotor: THREE.Group; burnt: THREE.Group[]; blades: THREE.Group } | null = null;
  private time = 0;
  private smoked = 0;

  /** `still`: motion is to be reduced, so everything is at its place at once and no rotor turns. `floor`: the height of a cell as the picture has it by now. */
  constructor(
    private res: Res, private fx: Pick<Effects, 'explode' | 'haze' | 'jolt'>, private still: () => boolean = () => false,
    private floor: (cell: number) => number | undefined = () => GROUND,
  ) {
    this.root.name = 'helicopters';
    this.shadows.name = 'shadows';
  }

  /** Frees the models; there are none until the next match. */
  clear(): void {
    this.root.clear();
    this.shadows.clear();
    this.flyers = [];
    this.falls = [];
    this.wrecks.clear();
    this.standing.clear();
    this.dropped.clear();
    if (!this.kit) return;
    for (const model of [this.kit.whole, this.kit.rotor, this.kit.blades, ...this.kit.burnt]) {
      model.traverse((node) => {
        if (node instanceof THREE.Mesh) this.res.release(node.geometry as THREE.BufferGeometry);
      });
    }
    this.kit = null;
  }

  /** A new match, or one taken over; returns the terrain as the picture has it, from what that has of it with the wrecks in it. */
  load(state: Pick<MatchState, 'helicopters' | 'salvos'>, terrain: Terrain): Terrain {
    this.clear();
    const { helicopters } = state;
    if (!helicopters) return terrain;
    const { parts } = helicopter(AIRCRAFT.helicopter);
    this.kit = {
      whole: object(this.res, { parts: parts.filter(isUnder) }),
      rotor: object(this.res, { parts: parts.filter((part) => !isUnder(part)).map((part) => ({ ...part, x0: part.x0 - HUB.x, x1: part.x1 - HUB.x, y0: 0, y1: part.y1 - HUB.y })) }),
      burnt: BURNT.map((body) => object(this.res, { parts: helicopter({ body, dark: SOOT }).parts.filter(isUnder) })),
      blades: object(this.res, brokenBlades()),
    };
    for (const { cell } of helicopters.up) this.add(cell, null);
    for (const wreck of helicopters.wrecks) if (wreck.lost < WRECK_POINTS && wreck.at !== null) this.lay(wreck.at, cellsOfWreck(wreck), wreck.lost);
    this.sync(state);
    const cells = standingWrecks(state);
    if (cells.length === 0) return terrain;
    const [height, kind] = [terrain.height.slice(), terrain.kind.slice()];
    for (const cell of cells) [height[cell], kind[cell]] = [GROUND, Block.Rubble];
    return { ...terrain, height, kind };
  }

  /** This change as it is seen: with flat rubble where a wreck stands. */
  seen(change: Change): Change {
    if (!change.cells.some((cell, i) => this.standing.has(cell) && change.height[i] > GROUND)) return change;
    const seen = { ...change, height: [...change.height], kind: [...change.kind] };
    change.cells.forEach((cell, i) => {
      if (this.standing.has(cell) && change.height[i] > GROUND) [seen.height[i], seen.kind[i]] = [GROUND, Block.Rubble];
    });
    return seen;
  }

  /** True when this has been about a helicopter or a wreck, so that nobody else is to show it. `state`: after all that has happened, which may be more than this. */
  handle(e: SimEvent, { helicopters }: Pick<MatchState, 'helicopters'>): boolean {
    switch (e.type) {
      case 'helicopterArrived': {
        const { x, z } = middleOf(e.cell);
        const from = { x, y: HOVER + CLIMB, z: z < MAP_D / 2 ? -OUTSIDE : MAP_D + OUTSIDE };
        const one = this.flyers.find(({ cell }) => cell === e.cell); // a match is loaded with the one that its first turn has brought, and tells of it after that
        if (one) this.comeFrom(one, from);
        else this.add(e.cell, from);
        return true;
      }
      case 'helicopterMoved': {
        const one = this.flyers.find(({ cell }) => cell === e.from);
        if (!one) return true;
        const { x, y, z } = one.model.position;
        one.cell = e.to;
        this.comeFrom(one, { x, y, z });
        return true;
      }
      case 'helicopterDown':
        this.down(e.from, e.at, e.cells);
        return true;
      case 'buildingHit': {
        const wreck = this.wrecks.get(e.cells[0]);
        if (!wreck) return false;
        this.burn(wreck, helicopters?.wrecks.find((one) => cellsOfWreck(one)[0] === e.cells[0])?.lost ?? 1);
        return true;
      }
      case 'collapse': {
        const wreck = this.wrecks.get(e.cells[0]);
        if (!wreck) return false;
        const { x, y, z } = wreck.position;
        this.wrecks.delete(e.cells[0]);
        for (const cell of e.cells) this.standing.delete(cell);
        wreck.removeFromParent();
        this.falls = this.falls.filter((fall) => {
          if (fall.wreck !== wreck) return true;
          fall.model.removeFromParent();
          fall.shadow.removeFromParent();
          return false;
        });
        this.fx.explode({ x, y: y + 0.6, z }, 1.5, DEBRIS);
        return true;
      }
      default:
        return false;
    }
  }

  /** What each is about to drop, once all that has happened is seen. */
  sync({ helicopters, salvos }: Pick<MatchState, 'helicopters' | 'salvos'>): void {
    this.dropped.clear();
    for (const { cell, bomb } of helicopters?.up ?? []) {
      const salvo = bomb === null ? undefined : salvos.find(({ aimed, cells }) => !aimed && cells.includes(bomb));
      if (bomb !== null && salvo) this.dropped.set(bomb, { from: cell, barrage: salvo.barrage });
    }
  }

  /** From where the shell of this barrage falls that comes down at this place; null when no helicopter has dropped that. */
  dropsFrom({ x, z }: Vec3, barrage: string): Vec3 | null {
    const drop = this.dropped.get(Math.floor(z) * MAP_W + Math.floor(x));
    return drop?.barrage === barrage ? over(drop.from) : null;
  }

  update(dt: number): void {
    if (this.flyers.length + this.falls.length + this.wrecks.size === 0) return;
    const still = this.still();
    this.time += dt;
    for (const one of this.flyers) {
      if (one.way && (still || (one.way.since += dt) >= FLY_SECONDS)) one.way = null;
      if (!still) one.rotor.rotation.y = this.time * SPIN * 2 * Math.PI;
      this.pose(one, !still);
    }
    this.falls = this.falls.filter((fall) => this.drop(fall, still ? FALL_SECONDS : dt));
    this.smoked += dt;
    if (still || this.smoked < SMOKE_SECONDS) return;
    this.smoked = 0;
    for (const wreck of this.wrecks.values()) {
      if (wreck.visible) this.fx.haze(wreck.position.x, wreck.position.y + 1.4, wreck.position.z, 0.5, SMOKE, 1.6, 0.5, 1.2);
    }
  }

  private add(cell: number, from: Vec3 | null): void {
    if (!this.kit) return;
    const model = this.kit.whole.clone();
    const rotor = this.kit.rotor.clone();
    rotor.position.set(HUB.x, HUB.y, HUB.z);
    this.flat ??= {
      geometry: this.res.own(new THREE.CircleGeometry(1, 12).rotateX(-Math.PI / 2)),
      rim: this.res.own(new THREE.RingGeometry(0.86, 1, 24, 1, 0, Math.PI * 1.5).rotateX(-Math.PI / 2)), // open, so that it is seen to turn
      edge: this.res.own(new THREE.MeshBasicMaterial({ color: DISC, opacity: 0.8, transparent: true, depthWrite: false, side: THREE.DoubleSide })),
      disc: this.res.own(new THREE.MeshBasicMaterial({ color: DISC, opacity: 0.28, transparent: true, depthWrite: false, side: THREE.DoubleSide })),
      shadow: this.res.own(new THREE.MeshBasicMaterial({ color: 0x000000, opacity: 0.45, transparent: true, depthWrite: false })),
    };
    const disc = new THREE.Mesh(this.flat.geometry, this.flat.disc);
    disc.name = 'disc';
    disc.scale.setScalar(DISC_RADIUS);
    disc.add(new THREE.Mesh(this.flat.rim, this.flat.edge));
    rotor.add(disc);
    const shadow = new THREE.Mesh(this.flat.geometry, this.flat.shadow);
    shadow.name = 'shadow';
    shadow.scale.setScalar(SHADOW_RADIUS);
    this.shadows.add(shadow);
    model.add(rotor);
    model.rotation.y = TURN;
    this.root.add(model);
    const one: Flyer = { cell, model, rotor, shadow, way: null };
    this.flyers.push(one);
    this.comeFrom(one, from);
  }

  /** Has it fly to its place from there, or be at that at once. */
  private comeFrom(one: Flyer, from: Vec3 | null): void {
    one.way = from && !this.still() ? { from, since: 0 } : null;
    this.pose(one);
  }

  /** A model of the wreck, whose middle is at this cell. */
  private lay(at: number, cells: readonly number[], lost: number): THREE.Group {
    const wreck = new THREE.Group();
    const { x, z } = middleOf(at);
    wreck.position.set(x, GROUND, z);
    wreck.rotation.set(0, TURN, 0);
    this.burn(wreck, lost);
    this.root.add(wreck);
    this.wrecks.set(cells[0], wreck);
    for (const cell of cells) this.standing.add(cell);
    return wreck;
  }

  private burn(wreck: THREE.Group, lost: number): void {
    if (!this.kit) return;
    wreck.clear();
    const model = this.kit.burnt[Math.min(lost, BURNT.length - 1)].clone();
    model.rotation.x = 0.14 * (lost + 1); // it leans over, and more with each hit
    wreck.add(model, this.kit.blades.clone());
  }

  private down(from: number, at: number | null, cells: readonly number[]): void {
    const i = this.flyers.findIndex(({ cell }) => cell === from);
    const wreck = at === null ? null : this.lay(at, cells, 0);
    if (i < 0) return;
    const [{ model, rotor, shadow }] = this.flyers.splice(i, 1);
    rotor.getObjectByName('disc')?.removeFromParent();
    const { x, y, z } = model.position;
    if (wreck) wreck.visible = false;
    const ends = middleOf(at ?? from);
    const fall: Fall = { model, rotor, shadow, from: { x, y, z }, to: { ...ends, y: GROUND }, since: 0, wreck };
    if (this.drop(fall, this.still() ? FALL_SECONDS : 0)) this.falls.push(fall);
  }

  /** Moves one on that falls; false once it is down. */
  private drop(fall: Fall, dt: number): boolean {
    const { model, rotor, shadow, from, to, wreck } = fall;
    fall.since += dt;
    const k = Math.min(1, fall.since / FALL_SECONDS);
    if (k >= 1) {
      model.removeFromParent();
      shadow.removeFromParent();
      if (wreck) wreck.visible = true;
      this.fx.explode({ x: to.x, y: to.y + 0.8, z: to.z }, 2, DEBRIS);
      this.fx.jolt(0.09, 'heavy', to);
      return false;
    }
    model.position.set(from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k * k, from.z + (to.z - from.z) * k);
    model.rotation.set(0.5 * k, TURN + 4 * k * k, 0);
    rotor.rotation.y += dt * SPIN * Math.PI;
    this.cast(shadow, model);
    this.fx.haze(model.position.x, model.position.y + 1.2, model.position.z, 0.6, SMOKE, 0.8, 0.7, 0.6);
    return true;
  }

  private pose({ cell, model, shadow, way }: Flyer, sways = false): void {
    const { x, y, z } = over(cell);
    const left = way ? 1 - ease(Math.min(1, way.since / FLY_SECONDS)) : 0;
    const by = way ? { x: way.from.x - x, y: way.from.y - y, z: way.from.z - z } : { x: 0, y: 0, z: 0 };
    const sway = sways ? SWAY * Math.sin((this.time / SWAY_SECONDS + (cell % 7) / 7) * 2 * Math.PI) : 0;
    model.position.set(x + by.x * left, y + by.y * left + sway * (1 - left), z + by.z * left);
    this.cast(shadow, model);
  }

  /** Lays the shadow aside of what casts it, on the ground that is there. */
  private cast(shadow: THREE.Mesh, { position }: THREE.Group): void {
    const [x, z] = [position.x + SHADOW_ASIDE, position.z + SHADOW_ASIDE];
    const onMap = x >= 0 && x < MAP_W && z >= 0 && z < MAP_D;
    const floor = onMap ? this.floor(Math.floor(z) * MAP_W + Math.floor(x)) : undefined;
    shadow.position.set(x, (floor ?? GROUND) + SHADOW_UP, z);
  }
}
