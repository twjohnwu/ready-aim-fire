// What hangs over the ground, or lies there, as one model of the kit, and comes down in stages. Each stage takes parts of the model
// away or moves it: a row of POSES for each model says how. The rules know only the boxes of cells that it fits.
import * as THREE from 'three';
import { type Drop, MAP_W, type Slab, type Terrain } from '../contract';
import type { Effects } from './effects';
import { KIT, type KitName, object } from './kit';
import type { Part } from './kit/model';
import type { Res } from './res';
import { groundUnder } from './terrain';

/** How it is after so many stages: without the parts with these tags, and turned so far about its middle, the bow down. */
interface Pose { without: readonly string[]; pitch: number }

const WHOLE: Pose = { without: [], pitch: 0 };
const POSES: Partial<Record<KitName, readonly Pose[]>> = {
  hangingShip: [
    WHOLE,
    { without: ['cargo', 'hanger fore'], pitch: -0.09 },
    { without: ['cargo', 'hanger fore', 'hanger aft'], pitch: 0 },
  ],
};
/** Parts that fall by themselves as they go. */
const LOOSE = 'cargo';
/** The room of the body of each model, without what holds it: that is what the cells of the slab are for. */
const BODY: Partial<Record<KitName, readonly [number, number, number]>> = { hangingShip: [14, 4, 5] };
const bodyOf = (name: KitName) => BODY[name] ?? KIT[name].size;

const TILT_SECONDS = 0.5;
const FALL_SECONDS = 0.8;
const JOLT = 0.3;
const CLOUDS = 14;

export type HungFx = Pick<Effects, 'haze' | 'jolt'>;
type Box = Pick<Slab, 'cells' | 'bottom' | 'top' | 'kind'>;

/** Of an object as it moves: its height, how high it is drawn, and how it is turned. */
interface Place { y: number; tall: number; pitch: number }

export const isKit = (name: string | undefined): name is KitName => name !== undefined && name in KIT;

export class Hung {
  readonly root = new THREE.Group();
  /** Its own, as each fades alone. */
  readonly material: THREE.MeshLambertMaterial;
  private body: THREE.Group;
  private loose: { model: THREE.Group; from: number; to: number } | null = null;
  private from: Place;
  private to: Place;
  private age = 0;
  private seconds = 0;
  private isFall = false;
  /** Nothing is left of the model once it has come down: the columns of the terrain are what lies there. */
  private isLast = false;

  constructor(private res: Res, private name: KitName, readonly drop: Drop, public slab: Box, public stage: number, private fine: boolean) {
    this.material = res.own(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true }));
    this.root.name = 'hung';
    this.from = this.to = this.placeOf(slab);
    this.body = this.build((part) => !this.pose.without.includes(part.tag ?? ''));
    this.show(this.to);
  }

  /** The columns as which it lies there; null when a hull has kept it from standing there, so that only flat rubble is left. */
  static lying({ wreck }: Drop, t: Terrain): Box | null {
    if (!wreck) return null;
    const { cells, top } = wreck;
    if (!cells.every((cell) => t.height[cell] === top)) return null;
    return { cells, bottom: groundUnder(t, cells[0]).height, top, kind: t.kind[cells[0]] };
  }

  get moving(): boolean {
    return this.age < this.seconds;
  }

  /** Whether it can be taken out of the picture. */
  get done(): boolean {
    return this.isLast && !this.moving;
  }

  /** One more stage has come, after which it hangs as it did, or lies there as `lying`, null for as columns. */
  advance(stage: number, lying: Box | null | undefined, still: boolean): void {
    this.settle();
    const { without } = this.pose;
    this.stage = stage;
    this.isFall = lying !== undefined;
    this.isLast = lying === null;
    const last = this.slab;
    if (lying) this.slab = lying;
    const isGone = (part: Part) => !without.includes(part.tag ?? '') && this.pose.without.includes(part.tag ?? '');
    if (KIT[this.name].build(this.fine).parts.some((part) => part.tag === LOOSE && isGone(part))) {
      this.loose = { model: this.build((part) => part.tag === LOOSE), from: last.bottom, to: last.bottom - (last.top - last.bottom) * 2 };
    }
    this.clear(this.body);
    this.body = this.build((part) => !this.pose.without.includes(part.tag ?? ''));
    this.from = this.to;
    this.to = lying === null ? { ...this.from, y: last.bottom - (last.top - last.bottom), pitch: 0 } : this.placeOf(this.slab);
    this.age = 0;
    this.seconds = this.isFall ? FALL_SECONDS : TILT_SECONDS;
    if (still) this.settle();
    else this.show(this.from);
  }

  update(dt: number, fx?: HungFx): void {
    if (!this.moving) return;
    this.age += dt;
    if (!this.moving) {
      this.settle();
      if (this.isFall) this.land(fx);
      return;
    }
    const share = (this.age / this.seconds) ** 2; // as anything falls
    const between = (a: number, b: number) => a + (b - a) * share;
    this.show({ y: between(this.from.y, this.to.y), tall: between(this.from.tall, this.to.tall), pitch: between(this.from.pitch, this.to.pitch) });
    if (this.loose) this.loose.model.position.y = between(this.loose.from, this.loose.to);
  }

  /** Everything is where it comes to rest. */
  settle(): void {
    this.age = this.seconds = 0;
    if (this.loose) this.clear(this.loose.model);
    this.loose = null;
    this.show(this.to);
  }

  discard(): void {
    if (this.loose) this.clear(this.loose.model);
    this.clear(this.body);
    this.root.removeFromParent();
    this.res.release(this.material);
  }

  private get pose(): Pose {
    return POSES[this.name]?.[this.stage] ?? WHOLE;
  }

  private placeOf({ bottom, top }: Box): Place {
    return { y: bottom, tall: (top - bottom) / bodyOf(this.name)[1], pitch: this.pose.pitch };
  }

  private show({ y, tall, pitch }: Place): void {
    this.body.position.y = y;
    this.body.scale.y = tall;
    this.body.rotation.z = pitch;
  }

  /** The parts that are asked for, as long and as wide as the cells: the model looks along the longer way of them. */
  private build(has: (part: Part) => boolean): THREE.Group {
    const { cells, bottom } = this.slab;
    const [xs, zs] = [cells.map((cell) => cell % MAP_W), cells.map((cell) => Math.floor(cell / MAP_W))];
    const [x0, z0] = [Math.min(...xs), Math.min(...zs)];
    const [w, d] = [Math.max(...xs) + 1 - x0, Math.max(...zs) + 1 - z0];
    const [length, , width] = bodyOf(this.name);
    const model = object(this.res, { parts: KIT[this.name].build(this.fine).parts.filter(has) });
    model.traverse((node) => void (node instanceof THREE.Mesh && (node.material = this.material)));
    model.scale.set(Math.max(w, d) / length, this.to.tall, Math.min(w, d) / width);
    model.position.y = bottom;
    this.root.position.set(x0 + w / 2, 0, z0 + d / 2);
    this.root.rotation.y = w >= d ? 0 : Math.PI / 2;
    this.root.add(model);
    return model;
  }

  private clear(model: THREE.Group): void {
    model.removeFromParent();
    model.traverse((node) => void (node instanceof THREE.Mesh && this.res.release(node.geometry as THREE.BufferGeometry)));
  }

  private land(fx?: HungFx): void {
    if (!fx) return;
    const { x, z } = this.root.position; // the middle of its cells
    fx.jolt(JOLT, 'small', { x, y: Math.max(this.to.y, 0), z });
    const { cells } = this.drop;
    const stride = Math.ceil(cells.length / CLOUDS);
    for (let i = 0; i < cells.length; i += stride) {
      fx.haze((cells[i] % MAP_W) + 0.5, Math.max(this.to.y, 0) + 0.4, Math.floor(cells[i] / MAP_W) + 0.5, 0.9, 0x9c9388, 1.2, 0.6, 0.9);
    }
  }
}
