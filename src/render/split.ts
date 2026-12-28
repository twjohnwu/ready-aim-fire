// The Rampart Runner comes apart and the bike rolls out of it. The rules have made the change
// already and wait: the runner shudders, at the 'split' cue its body flies off in burnt pieces, and
// the bike drops onto its wheels and rolls to where the rules have it. The pieces lie there for a
// while after the match goes on, then sink away; the blast leaves the usual scorched ground.
import * as THREE from 'three';
import type { Side, VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { GunShot } from './camera';
import type { Effects } from './effects';
import type { Glow } from './glow';
import type { Quality } from './quality';
import type { Res } from './res';
import { between, type Floor, groundBy, share } from './scene';
import { voxelModel } from './voxmodels';
import type { V3 } from './voxmodels/kit';

/** The effects the sequence borrows. */
export type SplitFx = Pick<Effects, 'explode' | 'spray' | 'haze' | 'dust'> & { glow: Pick<Glow, 'ember'> };

/** Seconds in which the hit that caused it is seen before the sequence begins. */
export const HIT_BEAT = 0.3;
/** The same after an instant kill, of which there is more to see; longer would bring the rooster's near the hold limit. */
export const KILL_BEAT = 0.5;
/** Seconds from the beginning to the cue, and until the match goes on. */
export const RELEASE_AT = 0.45;
export const SPLIT_SECONDS = 1.4;
/** Seconds after the cue at which the pieces begin to sink, and are gone. */
const SINK_AT = 3;
const GONE_AT = 3.8;

const FALL = 14; // blocks / s^2
/** How high in the body the bike sits, and how far behind its place. */
const LIFT = 0.55;
const BEHIND = 0.8;
const LAND_AT = RELEASE_AT + Math.sqrt((2 * LIFT) / FALL);
const BURNT = 0.45;
const SPARK = [0xffffff, 0xffe08a, 0xffa030];
const SMOKE = 0x2c2826;
const BODY_COLORS = VEHICLES.runner.parts.filter((p) => p.role === 'body' || p.role === 'turret').map((p) => p.color);
const SIDES: readonly Side[] = ['player', 'computer'];

/** What the runner breaks into: the throw of each piece in hull-local space, away from the bike's way. */
const THROWS = {
  nose: [2, 4.2, 0.8], left: [2.6, 3.2, -0.5], right: [-2.6, 3, -0.7], roof: [-1, 6, -1.8], rear: [0.3, 3.4, -2.6],
  turret: [-1.7, 6.4, -1.3], barrel: [1.5, 5.4, -1.2],
} satisfies Record<string, V3>;

/** One piece as built, about its own middle. `home` is that middle, relative to `pivot`. */
interface Shape {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** Scale of the mesh, for the plain boxes. */
  scale: V3;
  size: V3;
  home: V3;
  pivot: V3;
  attach: 'hull' | 'turret' | 'barrel';
  throw: V3;
}

interface Piece {
  mesh: THREE.Mesh;
  shape: Shape;
  start: THREE.Vector3;
  end: THREE.Vector3;
  rise: number;
  flight: number;
  base: THREE.Quaternion;
  axis: THREE.Vector3;
  angle: number;
  down: boolean;
}

interface Run {
  v: VehicleState;
  floor: Floor;
  /** Seconds since the beginning; below 0 while the hit is still shown. */
  t: number;
  group: THREE.Group;
  pieces: Piece[];
  /** Seconds until the next sparks or smoke. */
  next: number;
  landed: boolean;
}

/** Where on the hull a point is. */
function regionOf(x: number, y: number, z: number): keyof typeof THROWS {
  if (y > 1.15 && Math.abs(x) < 0.75) return 'roof';
  if (z > 0.9) return 'nose';
  if (z < -0.9) return 'rear';
  return x > 0 ? 'left' : 'right';
}

/** A wheel flies off to its own side. */
const wheelThrow = ([x, , z]: V3): V3 => [Math.sign(x) * 2.8, 2.6, Math.sign(z) * 0.7 - 0.4];

/** The voxel runner cut into panels, wheels and gun. */
function voxelShapes(res: Res): Shape[] {
  // The panels are hollow: their inside is seen as well.
  const material = res.own(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  const color = new THREE.Color();
  const middle = new THREE.Vector3();
  const size = new THREE.Vector3();
  return voxelModel('runner').flatMap(({ key, origin, positions, normals, colors, index }) => {
    const parts = new Map<string, number[]>();
    for (let i = 0; i < index.length; i += 3) {
      const mean = (axis: number) => (
        (positions[index[i] * 3 + axis] + positions[index[i + 1] * 3 + axis] + positions[index[i + 2] * 3 + axis]) / 3
      );
      const name = key === 'hull' ? regionOf(mean(0), mean(1), mean(2)) : String(key);
      let corners = parts.get(name);
      if (!corners) parts.set(name, (corners = []));
      corners.push(index[i], index[i + 1], index[i + 2]);
    }
    return [...parts].map(([name, corners]): Shape => {
      const pick = (from: Float32Array) => new Float32Array(corners.flatMap((c) => [from[c * 3], from[c * 3 + 1], from[c * 3 + 2]]));
      const paint = pick(colors);
      for (let i = 0; i < paint.length; i += 3) {
        color.setRGB(paint[i], paint[i + 1], paint[i + 2], THREE.SRGBColorSpace).multiplyScalar(BURNT).toArray(paint, i);
      }
      const geometry = res.own(new THREE.BufferGeometry());
      geometry.setAttribute('position', new THREE.BufferAttribute(pick(positions), 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(pick(normals), 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(paint, 3));
      geometry.computeBoundingBox();
      geometry.boundingBox!.getCenter(middle);
      geometry.boundingBox!.getSize(size);
      geometry.translate(-middle.x, -middle.y, -middle.z);
      return {
        geometry, material, scale: [1, 1, 1], size: size.toArray(), home: middle.toArray(), pivot: origin,
        attach: key === 'turret' || key === 'barrel' ? key : 'hull',
        throw: typeof key === 'number' ? wheelThrow(origin) : THROWS[name as keyof typeof THROWS],
      };
    });
  });
}

/** The hit boxes of the plain runner, one piece each. */
function boxShapes(res: Res): Shape[] {
  const { parts, pivot } = VEHICLES.runner;
  return parts.filter((p) => p.role !== 'deco').map((p): Shape => {
    const [x, y, z] = p.center;
    const at: V3 = p.attach === 'hull' ? [0, 0, 0] : pivot;
    const name = p.attach === 'hull' ? regionOf(x, y, z) : p.attach;
    return {
      geometry: res.box, material: res.solid(new THREE.Color(p.color).multiplyScalar(BURNT).getHex()),
      scale: p.size, size: p.size, home: [x - at[0], y - at[1], z - at[2]], pivot: at, attach: p.attach,
      throw: p.role === 'wheel' ? wheelThrow(p.center) : THROWS[name],
    };
  });
}

export class Split {
  /** Empty unless a runner is coming apart or its pieces still lie there. */
  readonly root = new THREE.Group();
  /** Told when a bike comes out, and of which sides one just has; a sequence that is cancelled does not tell. */
  onCue: ((cue: 'split', sides: readonly Side[]) => void) | null = null;
  /** Told when the hit has been seen and the sequence begins. */
  onBegin: (() => void) | null = null;
  private runs: Partial<Record<Side, Run>> = {};
  private shapes: Shape[] | null = null;
  private turn = new THREE.Quaternion();
  private at = new THREE.Vector3();

  constructor(private res: Res, private fx: SplitFx, private quality: Quality) {}

  private some(test: (run: Run) => boolean): boolean {
    return SIDES.some((side) => this.runs[side] !== undefined && test(this.runs[side]));
  }

  /** True until the bike stands where the rules have it: they wait. */
  get playing(): boolean {
    return this.some((run) => run.t < SPLIT_SECONDS);
  }

  /** True once the hit has been seen, for as long as the camera stays on it. */
  get onShow(): boolean {
    return this.some((run) => run.t >= 0 && run.t < SPLIT_SECONDS);
  }

  /** True until the last cue: a runner is still in one piece. */
  get awaits(): boolean {
    return this.some((run) => run.t < RELEASE_AT);
  }

  /** What the camera has to show: the wreck and the bike that leaves it, from ahead. */
  shot(side: Side): GunShot | null {
    const v = this.runs[side]?.v;
    return v ? { at: new THREE.Vector3(v.x, v.y + 1, v.z), radius: 3.2, yaw: v.heading + Math.PI, turn: 0.8 } : null;
  }

  /** The runner that was `v` comes apart as soon as its last hit has been seen, for `beat` seconds. */
  start(v: VehicleState, floor: Floor, beat = HIT_BEAT): void {
    this.drop(v.side);
    this.runs[v.side] = { v: { ...v }, floor, t: -beat, group: new THREE.Group(), pieces: [], next: 0, landed: false };
  }

  /** Takes everything away at once. */
  cancel(): void {
    for (const side of SIDES) this.drop(side);
  }

  private drop(side: Side): void {
    this.runs[side]?.group.removeFromParent();
    delete this.runs[side];
  }

  /** `dt` in real seconds. Returns the side whose sequence begins now, for the camera; null without one. */
  update(dt: number): Side | null {
    let begun: Side | null = null;
    const released: Side[] = [];
    for (const side of SIDES) {
      const run = this.runs[side];
      if (!run) continue;
      const before = run.t;
      run.t += dt;
      // Of two at once the player's is filmed.
      if (before < 0 && run.t >= 0) begun ??= side;
      if (run.t >= 0 && run.t < RELEASE_AT) this.strain(run, dt);
      if (before < RELEASE_AT && run.t >= RELEASE_AT) {
        this.burst(run);
        released.push(side);
      }
      if (run.t >= RELEASE_AT + GONE_AT) this.drop(side);
      else if (run.t >= RELEASE_AT) this.scatter(run, dt);
    }
    if (begun) this.onBegin?.();
    if (released.length > 0) this.onCue?.('split', released);
    return begun;
  }

  /** Adds to `out` how far this side's vehicle is drawn from where the rules have it. */
  shift(side: Side, out: THREE.Vector3): void {
    const run = this.runs[side];
    if (!run || run.t < 0 || run.t >= SPLIT_SECONDS) return;
    const { t, v } = run;
    if (t < RELEASE_AT) {
      const amp = 0.02 + 0.1 * (t / RELEASE_AT) ** 2;
      out.x += Math.sin(t * 95) * amp;
      out.y += Math.abs(Math.sin(t * 61)) * amp * 0.6;
      out.z += Math.cos(t * 83) * amp;
      return;
    }
    const s = t - RELEASE_AT;
    const bounce = share(t, LAND_AT, LAND_AT + 0.24);
    out.y += Math.max(0, LIFT - (FALL * s * s) / 2) + Math.sin(bounce * Math.PI) * 0.07;
    const behind = BEHIND * (1 - between(t, LAND_AT - 0.05, SPLIT_SECONDS - 0.05));
    out.x -= Math.sin(v.heading) * behind;
    out.z -= Math.cos(v.heading) * behind;
  }

  /** Sparks and smoke out of the seams while the body shudders. */
  private strain(run: Run, dt: number): void {
    run.next -= dt;
    if (run.next > 0) return;
    run.next = 0.05;
    const { v } = run;
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    for (let i = 0; i < (this.quality === 'high' ? 4 : 2); i++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const x = side * 0.8;
      const z = (Math.random() - 0.5) * 2.8;
      const out = side * (1.5 + Math.random() * 2);
      this.fx.glow.ember(
        v.x + x * cos + z * sin, v.y + 0.8 + Math.random() * 0.6, v.z - x * sin + z * cos,
        out * cos, 1.5 + Math.random() * 2, -out * sin, 0.3 + Math.random() * 0.2, 0.1, SPARK[i % SPARK.length], 9, false,
      );
    }
    this.fx.haze(v.x, v.y + 1.5, v.z, 0.3, SMOKE, 0.6, 0.6, 1);
  }

  /** The body flies apart. */
  private burst(run: Run): void {
    const { v, floor, group } = run;
    const high = this.quality === 'high';
    this.at.set(v.x, v.y + 1, v.z);
    this.fx.explode(this.at, 1, BODY_COLORS);
    this.fx.spray(this.at, high ? 34 : 12, 8, 0.12, SPARK, 0.45, 9);
    group.position.set(v.x, v.y, v.z);
    group.rotation.y = v.heading;
    this.shapes ??= high ? voxelShapes(this.res) : boxShapes(this.res);
    run.pieces = this.shapes.map((shape, i) => this.launch(shape, i, v, floor, group));
    this.root.add(group);
  }

  /** Works out one piece's flight, in hull-local space: up, over and flat onto the ground. */
  private launch(shape: Shape, i: number, v: VehicleState, floor: Floor, group: THREE.Group): Piece {
    const mesh = new THREE.Mesh(shape.geometry, shape.material);
    mesh.scale.set(...shape.scale);
    const base = new THREE.Quaternion();
    if (shape.attach !== 'hull') {
      base.setFromEuler(new THREE.Euler(shape.attach === 'barrel' ? -v.pitch : 0, v.yaw - v.heading, 0, 'YXZ'));
    }
    const start = new THREE.Vector3(...shape.home).applyQuaternion(base).add(new THREE.Vector3(...shape.pivot));
    // Quarter and half turns, so that it comes to lie on one of its faces.
    const roll = i % 2 === 0;
    const quarters = [1, 2, -1][i % 3];
    const half = (quarters === 2 ? shape.size[1] : shape.size[roll ? 0 : 2]) / 2;
    const [tx, rise, tz] = shape.throw.map((c) => c * (0.85 + Math.random() * 0.3));
    const flightTo = (rest: number) => (rise + Math.sqrt(Math.max(0, rise * rise + 2 * FALL * (start.y - rest)))) / FALL;
    const guess = flightTo(half);
    const end = new THREE.Vector3(start.x + tx * guess, half, start.z + tz * guess);
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    end.y += groundBy(v, floor, v.x + end.x * cos + end.z * sin, v.z - end.x * sin + end.z * cos) - v.y;
    group.add(mesh);
    return {
      mesh, shape, start, end, rise, flight: flightTo(end.y), base,
      axis: roll ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0), angle: (quarters * Math.PI) / 2, down: false,
    };
  }

  /** The pieces fly, lie smoking and sink; the bike's wheels throw up dust. */
  private scatter(run: Run, dt: number): void {
    const { v, t, pieces, group } = run;
    const s = t - RELEASE_AT;
    const sunk = share(s, SINK_AT, GONE_AT);
    for (const p of pieces) {
      const k = Math.min(1, s / p.flight);
      p.mesh.position.lerpVectors(p.start, p.end, k);
      if (k < 1) p.mesh.position.y = p.start.y + p.rise * s - (FALL * s * s) / 2;
      p.mesh.position.y -= sunk * 0.4;
      p.mesh.quaternion.setFromAxisAngle(p.axis, p.angle * k).multiply(this.turn.copy(p.base));
      p.mesh.scale.set(...p.shape.scale).multiplyScalar(Math.max(0.01, 1 - sunk));
      if (k < 1 || p.down) continue;
      p.down = true;
      group.updateMatrixWorld();
      p.mesh.getWorldPosition(this.at);
      this.fx.haze(this.at.x, this.at.y, this.at.z, 0.3, 0xbfae90, 0.5, 0.5, 0.4);
    }
    if (!run.landed && t >= LAND_AT) {
      run.landed = true;
      for (let i = 0; i < (this.quality === 'high' ? 6 : 3); i++) this.fx.dust(v.x, v.y + 0.15, v.z, 0.7);
    }
    run.next -= dt;
    if (run.next > 0 || sunk > 0) return;
    run.next = this.quality === 'high' ? 0.14 : 0.28;
    const p = pieces[Math.floor(Math.random() * pieces.length)];
    if (p.down) {
      p.mesh.getWorldPosition(this.at);
      this.fx.haze(this.at.x, this.at.y + 0.2, this.at.z, 0.24, SMOKE, 0.9, 0.6, 0.9);
    }
    if (t > LAND_AT && t < SPLIT_SECONDS - 0.1) {
      this.at.set(0, 0, 0);
      this.shift(v.side, this.at);
      this.fx.dust(v.x + this.at.x - Math.sin(v.heading), v.y + 0.15, v.z + this.at.z - Math.cos(v.heading), 0.25);
    }
  }
}
