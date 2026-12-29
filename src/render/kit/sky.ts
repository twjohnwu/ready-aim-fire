// What moves in the sky around a map, in the picture only: Taipei's Ferris wheel turns and fireworks go up over its
// tall tower for the winner, others over Paris that come down on the field, and an airliner passes low over Hong Kong. Chance here is the picture's own, never the
// match's. All that is needed is built as the map is loaded, so that no frame allocates; none of it is in the registry.
import * as THREE from 'three';
import { MAP_W, type MapId, type Vec3 } from '../../contract';
import { OPEN_GROUND } from '../../sim/maps/builder';
import { middleOf } from '../../sim/terrain';
import type { Quality } from '../quality';
import type { Res } from '../res';
import { FLIGHT } from '../themes/hongkong';
import { ROCKETS } from '../themes/paris';
import { FIREWORKS, turningWheel } from '../themes/taipei';
import { type Part, Parts } from './model';
import { object } from './place';

/** Radians a second: a turn of the wheel takes most of a minute. */
const WHEEL_SPEED = 0.12;

/** How many rockets go up and how far apart, and how many sparks each bursts into. */
const SHOW: Record<Quality, { bursts: number; gap: number; sparks: number }> = {
  high: { bursts: 12, gap: 0.45, sparks: 80 },
  low: { bursts: 6, gap: 0.9, sparks: 28 },
};
/** Those that come down on the field: how many at once at most and how far apart, and how high over the ground they burst. */
const [SALVO, SALVO_GAP, BURST_HEIGHT] = [3, 0.2, 5];
/** Seconds a rocket climbs, and a spark lasts. */
const RISE = 0.6;
const LIFE = 1.6;
const DRAG = 1.6;
const FALL = 4;
const SPARK = 0.7;
const ROCKET = 0.5;

const [WHITE, BLUE, GLASS, GREY, DARK] = [0xeef1f4, 0x2f6fb0, 0x26333f, 0x9aa3ab, 0x33373c];

/** A passenger jet that looks along +x, its middle at the origin, of no airline. */
function airliner(): Part[] {
  const parts = new Parts();
  parts.box(-5.5, 5, -0.75, 0.75, -0.75, 0.75, WHITE);
  parts.box(5, 6, -0.625, 0.375, -0.5, 0.5, WHITE);
  parts.box(5.0625, 5.5, 0.375, 0.625, -0.5625, 0.5625, GLASS);
  parts.box(-6.75, -5.5, -0.25, 0.625, -0.375, 0.375, WHITE);
  parts.pair(-4.5, 4.25, 0, 0.25, 0.75, 0.8125, GLASS); // the windows
  // Wings and tailplane in steps that sweep back.
  for (let n = 0; n < 4; n++) {
    parts.pair(0.25 - n * 0.75, 2.25 - n, -0.375, -0.125, 0.75 + n * 1.5, 2.25 + n * 1.5, GREY);
  }
  parts.pair(0.25, 2, -1.125, -0.5, 1.75, 2.5, DARK); // engines
  for (let n = 0; n < 2; n++) parts.pair(-6.25 - n * 0.5, -5 - n * 0.75, 0.125, 0.3125, 0.375 + n, 1.375 + n, GREY);
  for (let n = 0; n < 3; n++) parts.box(-6 - n * 0.5, -4.5 - n * 0.75, 0.625 + n * 0.75, 1.375 + n * 0.75, -0.125, 0.125, BLUE);
  return parts.list;
}

class Fireworks {
  readonly mesh: THREE.InstancedMesh;
  private material: THREE.MeshBasicMaterial;
  private readonly at: Float32Array;
  private readonly speed: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly rocket: Uint8Array;
  private readonly targets: Float32Array;
  /** Seconds since the show began; -1 with none on. */
  private time = -1;
  private launched = 0;
  private burst = 0;
  /** Where the rockets of this show burst; without it, about the place from which they come. */
  private over: readonly Vec3[] | null = null;
  private next = 0;
  private m = new THREE.Matrix4();
  private colour = new THREE.Color();

  constructor(private res: Res, private show: (typeof SHOW)[Quality], private kind: typeof FIREWORKS = FIREWORKS) {
    const { bursts, gap, sparks } = show;
    const size = Math.min(bursts, Math.ceil(LIFE / gap) + 1) * (sparks + 1);
    this.material = res.own(new THREE.MeshBasicMaterial({ fog: false }));
    this.mesh = res.own(new THREE.InstancedMesh(res.box, this.material, size));
    this.mesh.name = 'fireworks';
    this.mesh.frustumCulled = false; // instances change after the bounds are cached
    this.mesh.visible = false;
    this.at = new Float32Array(size * 3);
    this.speed = new Float32Array(size * 3);
    this.age = new Float32Array(size);
    this.life = new Float32Array(size);
    this.rocket = new Uint8Array(size);
    this.targets = new Float32Array(bursts * 3);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < size; i++) {
      this.mesh.setMatrixAt(i, this.m);
      this.mesh.setColorAt(i, this.colour); // the first one makes the buffer
    }
  }

  start(over: readonly Vec3[] | null = null): void {
    this.over = over;
    this.time = 0;
    this.launched = this.burst = 0;
    this.life.fill(0);
    this.mesh.visible = true;
  }

  update(dt: number): void {
    if (this.time < 0) return;
    this.time += dt;
    const { gap } = this.show;
    const bursts = Math.min(this.show.bursts, this.over?.length ?? Infinity);
    while (this.launched < bursts && this.time >= this.launched * gap) this.launch(this.launched++);
    while (this.burst < this.launched && this.time >= this.burst * gap + RISE) this.explode(this.burst++);
    const { at, speed, age, life, rocket, m } = this;
    const keep = Math.exp(-DRAG * dt);
    let alive = 0;
    for (let i = 0; i < age.length; i++) {
      let size = 0;
      if (life[i] > 0) {
        age[i] += dt;
        if (age[i] >= life[i]) life[i] = 0;
        else {
          alive++;
          if (!rocket[i]) {
            speed[i * 3] *= keep;
            speed[i * 3 + 1] = speed[i * 3 + 1] * keep - FALL * dt;
            speed[i * 3 + 2] *= keep;
          }
          for (let k = i * 3; k < i * 3 + 3; k++) at[k] += speed[k] * dt;
          size = rocket[i] ? ROCKET : SPARK * (1 - (age[i] / life[i]) ** 2);
        }
      }
      m.makeScale(size, size, size).setPosition(at[i * 3], at[i * 3 + 1], at[i * 3 + 2]);
      this.mesh.setMatrixAt(i, m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (alive === 0 && this.burst === bursts) {
      this.time = -1;
      this.mesh.visible = false;
    }
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.res.release(this.mesh);
    this.res.release(this.material);
  }

  private launch(n: number): void {
    const { x, y, z } = this.kind.from;
    const to = this.targets;
    const over = this.over?.[n];
    to[n * 3] = over?.x ?? x + (Math.random() - 0.5) * 18;
    to[n * 3 + 1] = over?.y ?? y + 6 + Math.random() * 14;
    to[n * 3 + 2] = over?.z ?? z + (Math.random() - 0.5) * 8;
    this.spawn(x, y, z, (to[n * 3] - x) / RISE, (to[n * 3 + 1] - y) / RISE, (to[n * 3 + 2] - z) / RISE, RISE, 0xffe2a0, 1);
  }

  private explode(n: number): void {
    const { colours } = this.kind;
    const colour = colours[Math.floor(Math.random() * colours.length)];
    const [x, y, z] = [this.targets[n * 3], this.targets[n * 3 + 1], this.targets[n * 3 + 2]];
    for (let i = 0; i < this.show.sparks; i++) {
      // Even over a ball.
      const up = Math.random() * 2 - 1;
      const round = Math.random() * Math.PI * 2;
      const flat = Math.sqrt(1 - up * up);
      const v = 10 + Math.random() * 3;
      this.spawn(x, y, z, Math.cos(round) * flat * v, up * v, Math.sin(round) * flat * v, LIFE * (0.7 + Math.random() * 0.3), colour, 0);
    }
  }

  private spawn(
    x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, colour: number, rocket: number,
  ): void {
    const i = this.next;
    this.next = (i + 1) % this.age.length;
    this.at[i * 3] = x;
    this.at[i * 3 + 1] = y;
    this.at[i * 3 + 2] = z;
    this.speed[i * 3] = vx;
    this.speed[i * 3 + 1] = vy;
    this.speed[i * 3 + 2] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.rocket[i] = rocket;
    this.mesh.setColorAt(i, this.colour.setHex(colour));
    this.mesh.instanceColor!.needsUpdate = true;
  }
}

export class SkyShow {
  readonly root = new THREE.Group();
  private wheel: THREE.Group | null = null;
  private cabins: THREE.Object3D[] = [];
  private fireworks: Fireworks | null = null;
  private salvo: Fireworks | null = null;
  private plane: THREE.Group | null = null;
  /** Seconds until the airliner sets out again, and which way it flies: 1 towards +x. */
  private wait = 0;
  private way = 1;
  /** Hears the airliner set out on a pass. */
  onPass: (() => void) | null = null;

  constructor(private res: Res, private quality: Quality) {
    this.root.name = 'skyShow';
  }

  /** Frees what the last map had and builds what this one has. */
  load(map: MapId): void {
    this.clear();
    if (map === 'taipei') {
      this.raiseWheel();
      this.fireworks = new Fireworks(this.res, SHOW[this.quality]);
      this.root.add(this.fireworks.mesh);
    } else if (map === 'paris') {
      this.salvo = new Fireworks(this.res, { bursts: SALVO, gap: SALVO_GAP, sparks: SHOW[this.quality].sparks }, ROCKETS);
      this.salvo.mesh.name = 'rockets';
      this.root.add(this.salvo.mesh);
    } else if (map === 'hongkong') {
      this.plane = object(this.res, { parts: airliner() });
      this.plane.name = 'airliner';
      this.plane.visible = false;
      this.root.add(this.plane);
      this.wait = nextPass();
    }
  }

  /** The match is over: fireworks, where the map has them. */
  celebrate(): void {
    this.fireworks?.start();
  }

  /** Fireworks of the map go up and burst over these cells, on a map that has them. */
  launch(cells: readonly number[]): void {
    this.salvo?.start(cells.map((cell) => ({ ...middleOf(cell), y: OPEN_GROUND + BURST_HEIGHT })));
  }

  /** Once a frame, by real time. */
  update(dt: number): void {
    const { wheel, cabins, plane } = this;
    if (wheel) {
      wheel.rotation.x = (wheel.rotation.x + dt * WHEEL_SPEED) % (Math.PI * 2);
      // The cabins hang: turned back by as much.
      for (let i = 0; i < cabins.length; i++) cabins[i].rotation.x = -wheel.rotation.x;
    }
    this.fireworks?.update(dt);
    this.salvo?.update(dt);
    if (plane) this.fly(plane, dt);
  }

  private fly(plane: THREE.Group, dt: number): void {
    const { past, speed, y, z } = FLIGHT;
    this.wait -= dt;
    if (plane.visible) {
      plane.position.x += this.way * speed * dt;
      if (plane.position.x > MAP_W + past || plane.position.x < -past) plane.visible = false;
    } else if (this.wait <= 0) {
      this.way = Math.random() < 0.5 ? 1 : -1;
      this.wait = nextPass();
      plane.position.set(this.way > 0 ? -past : MAP_W + past, y, z);
      plane.rotation.y = this.way > 0 ? 0 : Math.PI;
      plane.visible = true;
      this.onPass?.();
    }
  }

  private raiseWheel(): void {
    const { hub, parts, cabins } = turningWheel(this.quality === 'high');
    const wheel = object(this.res, { parts });
    wheel.name = 'ferrisWheel';
    wheel.position.set(hub.x, hub.y, hub.z);
    // One cabin about its own middle, and a copy of it at each place.
    const [one] = cabins;
    const [w, h, d] = [(one.x1 - one.x0) / 2, (one.y1 - one.y0) / 2, (one.z1 - one.z0) / 2];
    const model = object(this.res, { parts: [{ ...one, x0: -w, x1: w, y0: -h, y1: h, z0: -d, z1: d }] });
    this.cabins = cabins.map((p) => {
      const cabin = model.clone();
      cabin.name = 'cabin';
      cabin.position.set((p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2, (p.z0 + p.z1) / 2);
      wheel.add(cabin);
      return cabin;
    });
    this.root.add(wheel);
    this.wheel = wheel;
  }

  /** Frees what the map has. */
  clear(): void {
    this.fireworks?.dispose();
    this.salvo?.dispose();
    const shapes = new Set<THREE.BufferGeometry>(); // the cabins share one
    this.root.traverse((o) => void (o instanceof THREE.Mesh && shapes.add(o.geometry)));
    for (const shape of shapes) this.res.release(shape);
    this.root.clear();
    this.wheel = this.plane = this.fireworks = this.salvo = null;
    this.cabins = [];
  }
}

function nextPass(): number {
  const [least, most] = FLIGHT.every;
  return least + Math.random() * (most - least);
}
