// The armour that halves a direct hit, made visible: a cover of iron-grey blocks around the vehicle
// flashes up, a shine runs over it from the bow to the stern, and it fades. The match does not wait for it.
import * as THREE from 'three';
import type { Side, VehicleId } from '../contract';
import { VEHICLES } from '../sim/data';
import { FadeMesh } from './fade';
import type { Quality } from './quality';
import type { Res } from './res';
import { between, roof } from './scene';
import type { VehicleView } from './vehicle';

/** Seconds from the hit until the cover is gone. */
export const PLATING_SECONDS = 0.9;
const UP_AT = 0.07;
const FADE_AT = 0.5;
/** When the shine sets out, and when it has left the cover. */
const SHINE_AT = 0.05;
const SHINE_END = 0.75;
/** Width of the shine, as a share of the cover's length. */
const SHINE = 0.13;
const OPACITY = 0.42;
const IRON = new THREE.Color(0x6b727a);
const GLEAM = new THREE.Color(0xf6faff);

/** Edge of one block of the cover, and how much of it is filled. */
const BLOCK: Record<Quality, number> = { high: 0.4, low: 0.8 };
const FILLED = 0.88;
/** Room between the vehicle and its cover. */
const ROOM = 0.35;
const SIDES: readonly Side[] = ['player', 'computer'];

interface Cover {
  fade: FadeMesh;
  /** Where each block is on the way of the shine, from 0 to 1. */
  along: number[];
  /** Seconds since the hit. */
  age: number;
}

/** The middles of the blocks of a rounded box, open below, around the hull and turret. */
function blocks(id: VehicleId, edge: number): THREE.Vector3[] {
  const hull = VEHICLES[id].parts.filter((p) => p.attach === 'hull');
  const reach = (axis: 0 | 2) => ROOM + Math.max(...hull.map((p) => Math.abs(p.center[axis]) + p.size[axis] / 2));
  const [rx, ry, rz] = [reach(0), roof(id) + ROOM, reach(2)];
  const inside = (x: number, y: number, z: number) => (x / rx) ** 4 + (y / ry) ** 4 + (z / rz) ** 4 <= 1;
  const list: THREE.Vector3[] = [];
  const [nx, ny, nz] = [rx, ry, rz].map((r) => Math.ceil(r / edge));
  for (let i = -nx; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      for (let k = -nz; k < nz; k++) {
        const [x, y, z] = [i, j, k].map((n) => (n + 0.5) * edge);
        const walled = inside(x - edge, y, z) && inside(x + edge, y, z) && inside(x, y + edge, z)
          && inside(x, y, z - edge) && inside(x, y, z + edge);
        if (inside(x, y, z) && !walled) list.push(new THREE.Vector3(x, y, z));
      }
    }
  }
  return list;
}

export class Plating {
  /** Empty unless a cover shows. */
  readonly root = new THREE.Group();
  /** The covers built so far; each side has its own. */
  private built = new Map<string, Cover>();
  private shown: Partial<Record<Side, Cover>> = {};
  private color = new THREE.Color();

  constructor(private res: Res, private quality: Quality) {}

  /** The armour of this side's vehicle has halved a hit. */
  flash(side: Side, id: VehicleId): void {
    const key = side + id;
    let cover = this.built.get(key);
    if (!cover) this.built.set(key, (cover = this.build(id)));
    // The next pellet of a volley sends the shine out anew over a cover that is already up.
    const up = this.shown[side] === cover;
    this.drop(side);
    cover.age = up ? Math.min(cover.age, UP_AT) : 0;
    this.shown[side] = cover;
    this.root.add(cover.fade.mesh);
  }

  private build(id: VehicleId): Cover {
    const edge = BLOCK[this.quality];
    const at = blocks(id, edge);
    const fade = new FadeMesh(this.res, new THREE.BoxGeometry(edge * FILLED, edge * FILLED, edge * FILLED), at.length);
    const m = new THREE.Matrix4();
    at.forEach((p, i) => fade.place(i, m.makeTranslation(p.x, p.y, p.z)));
    // From the bow to the stern, and a little ahead at the top.
    const way = at.map((p) => p.y * 0.5 - p.z);
    const from = Math.min(...way);
    const length = Math.max(...way) - from;
    return { fade, along: way.map((w) => (w - from) / length), age: 0 };
  }

  /** `dt` in slowed seconds; after the vehicles, which the covers go along with. */
  update(vehicles: Record<Side, VehicleView>, dt: number): void {
    for (const side of SIDES) {
      const cover = this.shown[side];
      if (!cover) continue;
      if (cover.age >= PLATING_SECONDS) {
        this.drop(side);
        continue;
      }
      const { fade, along, age } = cover;
      vehicles[side].carry(fade.mesh);
      const seen = between(age, 0, UP_AT) * (1 - between(age, FADE_AT, PLATING_SECONDS));
      const middle = -SHINE + ((age - SHINE_AT) / (SHINE_END - SHINE_AT)) * (1 + 2 * SHINE);
      const flash = Math.max(0, 1 - age / 0.16) * 0.6;
      along.forEach((a, i) => {
        const shine = Math.max(flash, Math.exp(-(((a - middle) / SHINE) ** 2) * 3));
        fade.tint(i, this.color.lerpColors(IRON, GLEAM, shine));
        fade.opacity(i, seen * (OPACITY + (0.95 - OPACITY) * shine));
      });
      fade.commit(along.length);
      cover.age += dt;
    }
  }

  private drop(side: Side): void {
    this.shown[side]?.fade.mesh.removeFromParent();
    delete this.shown[side];
  }

  /** Takes every cover away at once. */
  clear(): void {
    for (const side of SIDES) this.drop(side);
  }
}
