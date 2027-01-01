// What a map has in wait, drawn from the state: the rails of its tracks and the lights beside them, the fuel tanks
// that lie on the ground, the marks of the salvos that are on their way, and the ground that burns. None of it is
// decoration: low quality has all of it, with fewer flames to a cell.
import * as THREE from 'three';
import { MAP_D, MAP_W, type MatchState, type RunKind, type Terrain, type Vec3 } from '../contract';
import { FUEL_MAX } from '../sim/fuel';
import { OPEN_GROUND } from '../sim/maps/builder';
import { middleOf } from '../sim/terrain';
import type { Track } from '../sim/train';
import type { Effects } from './effects';
import { footOf, type Held } from './foot';
import type { Glow } from './glow';
import { WarningMarks } from './markers';
import type { Frame, Part } from './part';
import type { Quality } from './quality';
import type { Res } from './res';

export type HazardFx = Pick<Effects, 'haze'> & { glow: Pick<Glow, 'sprite'> };

const CELLS = MAP_W * MAP_D;
const MAX_RAILS = 2048;
const RED = 0xff2418;
/** Blocks between two warning lights along a track, and their height over the ground. */
const LAMP_EVERY = 7;
const LAMP_HEIGHT = 2.2;
const MAX_LAMPS = 64;
/**
 * The colour of the lights, on and off, and whether its rails are laid here: those of the tram are in the ground of the map
 * (Block.Rail), and scooters come as the traffic light turns green.
 */
const LIGHTS: Record<RunKind, { on: number; off: number; rails: boolean }> = {
  train: { on: RED, off: 0x4a1512, rails: true },
  tram: { on: RED, off: 0x4a1512, rails: false },
  scooters: { on: 0x2cff6a, off: 0x0f4a22, rails: false },
};
/** Blinks a second. */
const BLINK = 2.5;
export const FLAMES: Record<Quality, number> = { high: 4, low: 2 };
/** Seconds between two puffs of smoke off the burning ground. */
const SMOKE_EVERY: Record<Quality, number> = { high: 0.14, low: 0.45 };

const UP = new THREE.Quaternion();

const jitter = (cell: number, n: number) => (((cell * 73 + n * 151) % 97) / 97) - 0.5;

/** A red can on its side, a yellow band round it and its spout at one end, each with its middle and its size; unlit, to be seen in any weather. */
export const TANK = [
  [0xe0241c, [0, 0.19, 0], [0.8, 0.36, 0.54]],
  [0xffd21c, [0.08, 0.2, 0], [0.22, 0.4, 0.58]],
  [0x2b2b2e, [-0.47, 0.24, 0], [0.16, 0.18, 0.2]],
] as const;

export class Hazards implements Part {
  readonly root = new THREE.Group();
  private rails: THREE.InstancedMesh;
  private sleepers: THREE.InstancedMesh;
  private tanks: { mesh: THREE.InstancedMesh; offset: Vec3; size: Vec3 }[];
  private posts: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh[];
  private flames: THREE.InstancedMesh[];
  private marks: WarningMarks;
  private held: Held = new Map();
  private tracks: readonly Track[] = [];
  private terrain: Terrain | null = null;
  private fuel: number[] = [];
  private marked: number[] = [];
  private burning: number[] = [];
  /** The id of the track that a train is announced for. */
  private warned = '';
  private light = LIGHTS.train;
  private lampsAt: Vec3[] = [];
  private smokeIn = 0;
  private m = new THREE.Matrix4();
  private at = new THREE.Vector3();
  private size = new THREE.Vector3();

  /** `topOver`: the top of what the picture has over a cell, and 0 for nothing; a salvo comes down on that. */
  constructor(private res: Res, private fx: HazardFx, private quality: Quality, private topOver: (cell: number) => number = () => 0) {
    const make = (material: THREE.Material, max: number, shape: THREE.BufferGeometry = res.box) => {
      const mesh = res.own(new THREE.InstancedMesh(shape, material, max));
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.count = 0;
      this.root.add(mesh);
      return mesh;
    };
    this.rails = make(res.solid(0xaab4c0), MAX_RAILS);
    this.sleepers = make(res.solid(0x5a4030), MAX_RAILS);
    this.tanks = TANK.map(([color, [x, y, z], [w, h, d]]) => ({
      mesh: make(res.flat(color), FUEL_MAX), offset: { x, y, z }, size: { x: w, y: h, z: d },
    }));
    this.posts = make(res.solid(0x33363b), MAX_LAMPS);
    this.lamps = [make(res.own(new THREE.MeshBasicMaterial({ color: RED })), MAX_LAMPS / 2),
      make(res.own(new THREE.MeshBasicMaterial({ color: RED })), MAX_LAMPS / 2)];
    const cone = res.own(new THREE.ConeGeometry(0.5, 1, 5).translate(0, 0.5, 0));
    this.flames = [0xff5a12, 0xffc830].map((color) => make(res.flat(color), CELLS * FLAMES.high / 2, cone));
    this.marks = new WarningMarks(res, this.root);
  }

  /** A new match, or one taken over: its rails are laid, and the rest is drawn as `state` has it. `held`: the tanks that are on a deck. */
  load(state: MatchState, tracks: readonly Track[], held: Held = new Map()): void {
    this.clear();
    this.held = held;
    this.tracks = tracks;
    this.terrain = state.terrain;
    this.lay(state.terrain);
    this.sync(state);
  }

  clear(): void {
    this.held = new Map();
    this.tracks = [];
    this.terrain = null;
    this.fuel = [];
    this.marked = [];
    this.burning = [];
    this.warned = '';
    this.lampsAt = [];
    this.smokeIn = 0;
    for (const mesh of this.tanks) mesh.mesh.count = 0;
    for (const mesh of [this.rails, this.sleepers, this.posts, ...this.lamps, ...this.flames]) mesh.count = 0;
    this.marks.clear();
  }

  update({ drawn, settled, secret, time, dt }: Frame): void {
    // Neither a beam still being loaded nor a scene takes a tank or a mark away early, or puts one there.
    if (settled) this.sync(settled);
    if (!secret) this.fires(drawn.burning);
    this.animate(time, dt);
  }

  /** Takes over what the rules now have; only what differs is written. */
  sync({ terrain, fuel, salvos, trains, burning }: Pick<MatchState, 'terrain' | 'fuel' | 'salvos' | 'trains' | 'burning'>): void {
    this.terrain = terrain;
    if (fuel.join() !== this.fuel.join()) {
      this.fuel = [...fuel];
      this.drawTanks(terrain);
    }
    const marked = [...new Set(salvos.filter((s) => !s.hidden && !s.fires).flatMap((s) => s.cells))];
    if (marked.join() !== this.marked.join()) this.mark(marked);
    const run = trains.find((t) => !t.hidden);
    if ((run?.track ?? '') !== this.warned) this.warn(run?.track ?? '');
    this.fires(burning);
  }

  /** Of the ground that is alight only these cells are seen to be. */
  fires(burning: MatchState['burning']): void {
    this.burning = burning.map(({ cell }) => cell);
  }

  /** The terrain of these has changed: the rails and tanks lie on it as it is now. */
  dug(terrain: Terrain): void {
    this.terrain = terrain;
    this.lay(terrain);
    this.drawTanks(terrain);
    this.mark(this.marked);
  }

  /** Something that hung over the ground no longer does. */
  remark(): void {
    this.mark(this.marked);
  }

  /** A tank is gone, taken or broken, though the rest is not yet drawn anew. */
  drop(cell: number): void {
    this.fuel = this.fuel.filter((other) => other !== cell);
    if (this.terrain) this.drawTanks(this.terrain);
  }

  /** The shells have struck these cells. */
  landed(cells: readonly number[]): void {
    this.mark(this.marked.filter((cell) => !cells.includes(cell)));
  }

  /** Once a frame, between the glow's begin() and end(). */
  animate(time: number, dt: number): void {
    this.marks.animate(time);
    // The two rows of lights take turns.
    const lit = Math.floor(time * BLINK * 2) % 2;
    this.lamps.forEach((mesh, i) => (mesh.material as THREE.MeshBasicMaterial).color.setHex(i === lit ? this.light.on : this.light.off));
    this.lampsAt.forEach((p, i) => {
      if (i % 2 === lit) this.fx.glow.sprite(p.x, p.y, p.z, 2.6, this.light.on, 0.8);
    });
    this.burn(time, dt);
  }

  private lay(terrain: Terrain): void {
    let n = 0;
    let slept = 0;
    for (const { along, lanes: [first, last], kind = 'train' } of this.tracks) {
      if (!LIGHTS[kind].rails) continue;
      const length = along === 'x' ? MAP_W : MAP_D;
      const middle = (first + last + 1) / 2;
      const gauge = Math.min(1.7, (last - first + 1) * 0.55);
      const lane = Math.floor(middle);
      for (let a = 0; a < length && n + 2 <= MAX_RAILS; a++) {
        const cell = along === 'x' ? lane * MAP_W + a : a * MAP_W + lane;
        const y = Math.min(terrain.height[cell], OPEN_GROUND) + 0.04;
        const put = (mesh: THREE.InstancedMesh, i: number, at: number, side: number, lift: number, long: number, wide: number, high: number) => {
          const [x, z] = along === 'x' ? [at, middle + side] : [middle + side, at];
          this.size.set(along === 'x' ? long : wide, high, along === 'x' ? wide : long);
          mesh.setMatrixAt(i, this.m.compose(this.at.set(x, y + lift, z), UP, this.size));
        };
        for (const side of [-gauge / 2, gauge / 2]) put(this.rails, n++, a + 0.5, side, 0.1, 1, 0.16, 0.12);
        for (const at of [a + 0.25, a + 0.75]) put(this.sleepers, slept++, at, 0, 0.02, 0.24, gauge + 0.7, 0.08);
      }
    }
    this.rails.count = n;
    this.sleepers.count = slept;
    this.rails.instanceMatrix.needsUpdate = this.sleepers.instanceMatrix.needsUpdate = true;
  }

  private drawTanks(terrain: Terrain): void {
    const n = Math.min(FUEL_MAX, this.fuel.length);
    for (const { mesh, offset, size } of this.tanks) {
      for (let i = 0; i < n; i++) {
        const { x, z } = middleOf(this.fuel[i]);
        const y = this.held.get(this.fuel[i]) ?? footOf(terrain, this.fuel[i]);
        this.at.set(x + offset.x, y + offset.y, z + offset.z);
        mesh.setMatrixAt(i, this.m.compose(this.at, UP, this.size.set(size.x, size.y, size.z)));
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** On each of these cells, where it goes off: on what hangs there, or under what stands there. */
  private mark(cells: number[]): void {
    this.marked = cells;
    this.marks.put(cells, (cell) => this.topOver(cell) || (this.terrain ? footOf(this.terrain, cell) : OPEN_GROUND));
  }

  /** Lights on both sides of the track of this id; none for ''. */
  private warn(id: string): void {
    this.warned = id;
    this.lampsAt = [];
    const track = this.tracks.find((t) => t.id === id);
    let n = 0;
    const count = [0, 0];
    if (track) {
      const { along, lanes: [first, last], kind = 'train' } = track;
      this.light = LIGHTS[kind];
      for (let a = 1; a < (along === 'x' ? MAP_W : MAP_D) && n < MAX_LAMPS; a += LAMP_EVERY) {
        for (const across of [first + 0.1, last + 0.9]) {
          const [x, z] = along === 'x' ? [a + 0.5, across] : [across, a + 0.5];
          const row = this.lampsAt.length % 2;
          this.lampsAt.push({ x, y: OPEN_GROUND + LAMP_HEIGHT, z });
          this.posts.setMatrixAt(n++, this.m.compose(
            this.at.set(x, OPEN_GROUND + LAMP_HEIGHT / 2, z), UP, this.size.set(0.2, LAMP_HEIGHT, 0.2),
          ));
          this.lamps[row].setMatrixAt(count[row]++, this.m.compose(
            this.at.set(x, OPEN_GROUND + LAMP_HEIGHT, z), UP, this.size.setScalar(0.75),
          ));
        }
      }
    }
    this.posts.count = n;
    this.lamps.forEach((mesh, i) => {
      mesh.count = count[i];
      mesh.instanceMatrix.needsUpdate = true;
    });
    this.posts.instanceMatrix.needsUpdate = true;
  }

  private burn(time: number, dt: number): void {
    const { terrain, burning } = this;
    const each = FLAMES[this.quality] / 2;
    let n = 0;
    for (const cell of terrain ? burning : []) {
      const x = (cell % MAP_W) + 0.5;
      const z = Math.floor(cell / MAP_W) + 0.5;
      const y = terrain!.height[cell];
      for (let k = 0; k < each; k++, n++) {
        const flicker = 0.75 + 0.25 * Math.sin(time * 11 + cell + k * 2.3);
        this.at.set(x + jitter(cell, k) * 0.7, y, z + jitter(cell, k + 7) * 0.7);
        this.flames[0].setMatrixAt(n, this.m.compose(this.at, UP, this.size.set(0.55, 1 * flicker, 0.55)));
        this.at.x += jitter(cell, k + 3) * 0.3;
        this.at.z += 0.12;
        this.flames[1].setMatrixAt(n, this.m.compose(this.at, UP, this.size.set(0.3, 0.7 * (1.6 - flicker), 0.3)));
      }
    }
    for (const mesh of this.flames) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (n === 0) return;
    this.smokeIn -= dt;
    if (this.smokeIn > 0) return;
    this.smokeIn = SMOKE_EVERY[this.quality];
    const cell = burning[Math.floor(Math.random() * burning.length)];
    this.fx.haze((cell % MAP_W) + 0.5, terrain!.height[cell] + 1.1, Math.floor(cell / MAP_W) + 0.5, 0.45, 0x4a4542, 1.4, 0.6, 1);
  }
}
