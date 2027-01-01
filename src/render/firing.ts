// What a vehicle does when it fires. The older machines are loaded by a small crew first and let go
// at the 'released' cue: until then the game holds the rules and the shot is not drawn. The others
// fire at once and only recoil, the tanks with the whole hull. Every pose is a function of time alone,
// so a sequence can stop at any moment and leave the model at rest. The crew is drawn only while a
// sequence plays.
import * as THREE from 'three';
import type { Side, Vec3, VehicleId, VehicleState } from '../contract';
import { along, direction } from '../sim/ballistics';
import { VEHICLES } from '../sim/data';
import type { GunShot } from './camera';
import type { Effects } from './effects';
import type { Glow } from './glow';
import { voxelGeometry } from './projectiles';
import { pickQuality, type Quality } from './quality';
import type { Res } from './res';
import type { Floor } from './scene';
import type { VehicleView } from './vehicle';
import type { V3 } from './voxmodels/kit';
import { BOW } from './voxmodels/siege';
import { ARM, COARSE, crewArmsModel, crewModel, FINE, SHOULDER } from './voxmodels/squad';

/** The moment the shot leaves a machine that was being loaded. */
export type FireCue = 'released';

/** The effects a shot borrows. */
export type FireFx = Pick<Effects, 'haze' | 'jolt'> & { glow: Pick<Glow, 'bloom' | 'ember'> };

const LEATHER = 0x7d5a36;
const KHAKI = 0x7c7a4c;
const CREW_SCALE = 1.7;
/** Seconds in which the crew appears and goes. */
const CREW_FADE = 0.15;
const FLASH = [0xfff2a0, 0xffc23c, 0xff7a1e];
const SMOKE = 0xa8a49c;
const DUST = 0xbfae90;
/** Blocks by which the whole hull of a tank is thrown back as it fires. */
const KICK = { tiger2: 0.28, abrams: 0.24, runner: 0.2, quarryback: 0.28 };
/** Radians by which the hull tips for each block that it slides, and the farthest that it tips. */
const TIP = 0.4;
const MOST_TIP = THREE.MathUtils.degToRad(4);

/** Eased share of the way from time `a` to time `b`. */
const between = (t: number, a: number, b: number) => THREE.MathUtils.smoothstep(t, a, b);
const share = (t: number, a: number, b: number) => THREE.MathUtils.clamp((t - a) / (b - a), 0, 1);
/** Cranking: the way from 0 to 1 in `n` pulls with a short stop after each. */
function pulls(k: number, n: number): number {
  const i = Math.min(n - 1, Math.floor(k * n));
  return (i + between(k * n - i, 0, 0.7)) / n;
}
/** Recoil `s` seconds after the shot: back at once, home by `home`. */
const recoil = (s: number, home: number) => (s <= 0 ? 0 : s < 0.05 ? s / 0.05 : 1 - between(s, 0.05, home));

/** Seconds after the shot in which the hull of a tank rocks back and is at rest again. */
const ROCK_SECONDS = 0.4;
/** Its stiffness: the farthest back is 1 / ROCK seconds after the shot. */
const ROCK = 15;
/** From this time on what is left of the spring is taken out smoothly, so that it does not jump home at the end. */
const ROCK_HOME = 0.25;
/** A critically damped spring that was struck: 1 at its farthest, and home without swinging over. Frame times add up to a hair less than the whole. */
const spring = (s: number) => (
  s <= 0 || s >= ROCK_SECONDS - 1e-9 ? 0 : ROCK * s * Math.exp(1 - ROCK * s) * (1 - between(s, ROCK_HOME, ROCK_SECONDS))
);

interface Figure { group: THREE.Group; body: THREE.Mesh; arms: THREE.Mesh; at: THREE.Vector3 }
type Item = 'stone' | 'shell';

/** The sequence being played, as the poses see it. */
interface Playing {
  v: VehicleState;
  view: VehicleView;
  /** Which of the models of `view` it began with. */
  model: number;
  /** On low quality only the first of the act's crew is there. */
  crew: Figure[];
  /** What the crew carries. */
  item: THREE.Object3D | null;
}

interface Act {
  /** Seconds from the event to the release; 0 for a vehicle that fires at once. */
  windUp: number;
  /** Seconds from the release until everything is at rest. */
  settle: number;
  /** Size of the flash at the muzzle; none for what throws. */
  flash?: number;
  /** Dust off the ground when it lets go. */
  dust?: boolean;
  coat?: number;
  item?: Item;
  /** Where the crew stands: angle off the aim yaw towards +x, and distance from the middle. */
  crew?(v: VehicleState): [angle: number, distance: number][];
  /**
   * The view while it is loaded: height of the middle, radius of the ball that holds the machine, its
   * parts at full travel and the crew, and the turn of the camera off the aim yaw.
   */
  view?: [height: number, radius: number, turn: number];
  /** Poses the model and the crew, `t` seconds after the event and `s` after the release (below 0 before). */
  pose(p: Playing, t: number, s: number): void;
}

const tmp = new THREE.Vector3();
const goal = new THREE.Vector3();
const sheer = new THREE.Matrix4();

/** Where a figure's hands are. */
function hands(f: Figure, out: THREE.Vector3): THREE.Vector3 {
  f.group.updateMatrixWorld();
  return f.arms.localToWorld(out.set(0, 0, ARM + 0.06));
}

/** Moves the item from the figure's hands to `to` in a low arc; `k` is the share of the way. */
function hand(item: THREE.Object3D, f: Figure, to: THREE.Vector3, k: number): void {
  hands(f, item.position).lerp(to, k);
  item.position.y += Math.sin(k * Math.PI) * 0.35;
}

/** Turns the arms `up` radians above level. */
const reach = (f: Figure | undefined, up: number) => {
  if (f) f.arms.rotation.x = -up;
};
/** Bends a figure down by a share. */
const crouch = (f: Figure | undefined, k: number) => {
  if (!f) return;
  f.body.scale.y = 1 - 0.35 * k;
  f.arms.position.y = SHOULDER * f.body.scale.y;
};
/** Hauling on a crank. */
const crank = (f: Figure | undefined, t: number, busy: boolean) => {
  if (!f) return;
  reach(f, busy ? Math.sin(t * 17) * 0.8 : 0.1);
  crouch(f, busy ? 0.3 + 0.3 * Math.sin(t * 17) : 0);
};

/** Bends the ballista's bow and string: 1 is fully drawn, 0 slack. */
function bend(view: VehicleView, drawn: number): void {
  const slack = 0.55 * (1 - drawn);
  const nock = BOW.nock[2] + (1.7 - BOW.nock[2]) * (1 - drawn);
  for (const [side, name] of [[-1, 'Right'], [1, 'Left']] as const) {
    const bow = view.piece(`bow${name}`);
    const string = view.piece(`string${name}`);
    if (!bow || !string) continue;
    bow.rotation.y = -side * slack;
    // The tip, on its arc about the hinge.
    const dx = BOW.tip[0] - BOW.hinge[0];
    const dz = BOW.tip[2] - BOW.hinge[2];
    const x = side * (BOW.hinge[0] + dx * Math.cos(slack) - dz * Math.sin(slack));
    const z = BOW.hinge[2] + dx * Math.sin(slack) + dz * Math.cos(slack);
    // The string runs from the tip to the middle: a sheer takes its line at rest to the one now.
    const rest = [BOW.nock[0] - side * BOW.tip[0], BOW.nock[1] - BOW.tip[1], BOW.nock[2] - BOW.tip[2]];
    const off = [BOW.nock[0] - x - rest[0], 0, nock - z - rest[2]];
    const square = rest[0] ** 2 + rest[1] ** 2 + rest[2] ** 2;
    const cell = (row: number, col: number) => (row === col ? 1 : 0) + (off[row] * rest[col]) / square;
    sheer.set(
      cell(0, 0), cell(0, 1), cell(0, 2), x - side * BOW.tip[0],
      cell(1, 0), cell(1, 1), cell(1, 2), 0,
      cell(2, 0), cell(2, 1), cell(2, 2), z - BOW.tip[2],
      0, 0, 0, 1,
    );
    string.matrixAutoUpdate = false;
    string.matrix.copy(sheer);
    string.matrixWorldNeedsUpdate = true;
  }
}

/** Shows the load of a sling or bucket, growing in as it is put back after the shot. */
function showLoad(view: VehicleView, name: string, loaded: boolean, s: number, back: number, home: number): void {
  const load = view.piece(name);
  if (!load) return;
  const k = s < 0 ? Number(loaded) : between(s, back, home);
  load.visible = k > 0;
  load.scale.setScalar(Math.max(0.01, k));
}

/**
 * A gun on its own: the barrel slides back `far` blocks, and the turret rocks by `rock` radians. The whole hull of a tank
 * is thrown back `kick` blocks, away from where the gun points.
 */
const gun = (far: number, flash: number, rock = 0, kick = 0): Act => ({
  windUp: 0,
  settle: 0.6,
  flash,
  pose({ v, view }, _, s) {
    const back = recoil(s, 0.45);
    const tilt = -rock * Math.sin(share(s, 0, 0.6) * Math.PI * 2) * (1 - share(s, 0, 0.6));
    const barrel = view.piece('barrel')!;
    barrel.position.z = -far * back;
    barrel.rotation.x = tilt;
    view.piece('turret')!.rotation.x = tilt;
    if (kick === 0) return;
    const swung = spring(s);
    if (swung > 0) view.rock(v.yaw, kick * swung, Math.min(kick * TIP, MOST_TIP) * swung);
    else view.settle();
  },
});

const ACTS: Record<VehicleId, Act> = {
  ballista: {
    windUp: 1.25,
    view: [1.5, 2.7, 1.2],
    settle: 1.2,
    coat: LEATHER,
    crew: ({ id }) => [[2, VEHICLES[id].radius + 0.35], [-1.8, VEHICLES[id].radius + 0.35]],
    pose({ view, crew: [winder, loader] }, t, s) {
      let drawn: number;
      const hauling = s < 0 ? t > 0.2 && t < 0.92 : s > 0.45 && s < 1.05;
      if (s < 0) drawn = t < 0.18 ? 1 - between(t, 0, 0.18) : pulls(share(t, 0.2, 0.92), 6);
      else {
        // Snaps past slack, trembles, and is drawn again for the next shot.
        const loose = s < 0.03 ? 1 - s / 0.03 : -0.2 * Math.exp(-9 * (s - 0.03)) * Math.sin(50 * (s - 0.03));
        drawn = loose + (1 - loose) * between(s, 0.45, 1.05);
      }
      bend(view, drawn);
      const drum = view.piece('crank');
      if (drum) drum.rotation.x = THREE.MathUtils.clamp(drawn, 0, 1) * Math.PI * 4;
      view.piece('barrel')!.position.z = -0.08 * recoil(s, 0.3);
      // The bolt is laid into the groove from above.
      const laid = s < 0 ? between(t, 0.9, 1.08) : between(s, 1, 1.15);
      const bolt = view.piece('bolt');
      if (bolt) {
        bolt.visible = laid > 0;
        bolt.position.y = (1 - laid) * 0.5;
      }
      crank(winder, t, hauling);
      reach(loader, 0.3 + 0.9 * between(t, 0.7, 0.9) * (1 - between(t, 1, 1.15)));
    },
  },
  mangonel: {
    windUp: 1.35,
    view: [1.5, 2.7, 1.2],
    settle: 1.35,
    dust: true,
    coat: LEATHER,
    item: 'stone',
    crew: ({ id }) => [[-2.5, VEHICLES[id].radius + 0.4], [2.3, VEHICLES[id].radius + 0.35]],
    pose({ view, crew: [loader, winder], item }, t, s) {
      const SWING = 0.13;
      const TOP = 1.45; // against the padded crossbar
      let raised: number;
      if (s >= 0) raised = (TOP - 0.16 * Math.exp(-9 * s) * Math.abs(Math.sin(36 * s))) * (1 - between(s, 0.35, 1.2));
      else if (s > -SWING) raised = TOP * ((s + SWING) / SWING) ** 2;
      else raised = 0.5 * between(t, 0, 0.18) * (1 - pulls(share(t, 0.2, 0.75), 4));
      view.piece('arm')!.rotation.x = raised;
      showLoad(view, 'load', t > 1.02, s, 1.15, 1.3);
      if (item) {
        item.visible = t < 1.02;
        hand(item, loader, view.spot('arm', [0, 1.45, -1.7], goal), between(t, 0.8, 1.02));
      }
      reach(loader, 0.2 + 0.8 * between(t, 0.6, 0.85) * (1 - between(t, 1.05, 1.2)));
      crouch(loader, between(t, 1.05, 1.2) * (1 - between(s, 0.2, 0.5)));
      crank(winder, t, t > 0.2 && t < 0.75);
    },
  },
  trebuchet: {
    windUp: 1.4,
    view: [2.6, 3.9, 1.3],
    settle: 1.4,
    dust: true,
    coat: LEATHER,
    item: 'stone',
    crew: () => [[-2.75, 2.5], [2.2, 1.95]],
    pose({ v, view, crew: [loader, winder], item }, t, s) {
      const WHIP = 0.2;
      // How far the beam is turned over the top from where it rests, pointing along the aim.
      const loaded = Math.PI + 0.7 - v.pitch;
      const letGo = Math.max(0.05, Math.PI / 2 - 0.2 - v.pitch);
      const whip = share(s, -WHIP, 0);
      const calm = 1 - between(s, 0.9, 1.4);
      let over: number;
      if (s >= 0) {
        const past = Math.min(1, 0.35 + Math.max(0, v.pitch));
        over = Math.exp(-3 * s) * (letGo * Math.cos(9 * s) - past * Math.sin(9 * s)) * calm;
      } else if (whip > 0) over = loaded + (letGo - loaded) * whip * whip;
      else over = loaded * between(t, 0, 0.75);
      view.piece('barrel')!.rotation.x = -over;
      // The weight hangs from its axle, and the sling from the tip: it trails, then flies open.
      view.piece('weight')!.rotation.x = over + (s > 0 ? 0.3 * Math.exp(-2.5 * s) * Math.sin(8 * s) * calm : 0);
      const trail = s < 0 ? 1.6 * whip : 1.6 * Math.exp(-3.5 * s) * Math.cos(10 * s) * calm;
      view.piece('sling')!.rotation.x = over + trail;
      showLoad(view, 'load', t > 1.08, s, 1.2, 1.35);
      if (item) {
        item.visible = t < 1.08;
        hand(item, loader, view.spot('sling', [0, 2.4, 2.8], goal), between(t, 0.85, 1.08));
      }
      reach(loader, 0.1 - 0.5 * between(t, 0.8, 1));
      crouch(loader, between(t, 0.8, 1));
      crank(winder, t, t < 0.75);
    },
  },
  howitzer: {
    windUp: 1.2,
    view: [1.5, 2.9, -1.2],
    settle: 0.9,
    flash: 1.5,
    dust: true,
    coat: KHAKI,
    item: 'shell',
    crew: ({ id }) => [[-2.6, VEHICLES[id].radius + 0.35], [2, VEHICLES[id].radius + 0.4]],
    pose({ v, view, crew: [loader, chief], item }, t, s) {
      if (item) {
        // To the breech, then pushed in along the bore.
        item.visible = t < 0.9;
        hand(item, loader, view.spot('barrel', [0, 1.3, -1.05 + 0.6 * between(t, 0.68, 0.9)], goal), between(t, 0.35, 0.65));
        item.rotation.set(-v.pitch, v.yaw, 0);
      }
      const aside = between(t, 0.9, 1.1);
      loader.group.position.copy(loader.at).addScaledVector(tmp.set(loader.at.x - v.x, 0, loader.at.z - v.z), 0.35 * aside);
      // Hands to the ears.
      reach(loader, 0.5 + 0.9 * aside);
      crouch(loader, 0.7 * aside * (1 - between(s, 0.3, 0.6)));
      reach(chief, 1.5 * between(t, 0.8, 1) * (1 - between(s, -0.08, 0)));
      (view.piece('tube') ?? view.piece('barrel')!).position.z = -0.45 * recoil(s, 0.7);
    },
  },
  mortar: {
    windUp: 1.1,
    view: [1.1, 2.3, -1.2],
    settle: 0.8,
    flash: 1.1,
    dust: true,
    coat: KHAKI,
    item: 'shell',
    crew: ({ id, pitch }) => {
      const muzzle = VEHICLES[id].muzzleLen * Math.cos(pitch);
      return [[Math.atan2(0.75, muzzle), Math.max(VEHICLES[id].radius + 0.25, Math.hypot(0.75, muzzle))]];
    },
    pose({ v, view, crew: [loader], item }, t, s) {
      const [, y] = VEHICLES[v.id].pivot;
      if (item) {
        // Held over the muzzle, then let go into the tube.
        item.visible = t < 0.78;
        const fallen = share(t, 0.6, 0.78) ** 2;
        hand(item, loader, view.spot('barrel', [0, y, VEHICLES[v.id].muzzleLen + 0.4 - 0.9 * fallen], goal), between(t, 0.2, 0.45));
        item.rotation.set(-v.pitch, v.yaw, 0);
      }
      const ducked = between(t, 0.72, 0.95) * (1 - between(s, 0.35, 0.6));
      reach(loader, 0.3 + 0.9 * between(t, 0.15, 0.4));
      crouch(loader, ducked);
      view.piece('barrel')!.position.z = -0.16 * recoil(s, 0.4);
      view.piece('turret')!.position.y = -0.04 * recoil(s, 0.3);
    },
  },
  tiger2: gun(0.45, 1.5, 0.035, KICK.tiger2),
  abrams: gun(0.4, 1.4, 0.03, KICK.abrams),
  runner: gun(0.25, 1, 0, KICK.runner),
  runnerBike: gun(0.2, 0.8),
  quarryback: gun(0.4, 1.5, 0.035, KICK.quarryback),
};

/** Seconds from the `fired` event to the release, for each vehicle. */
export const windUpOf = (id: VehicleId): number => ACTS[id].windUp;
/** Seconds from the release until the vehicle is at rest again. */
export const settleOf = (id: VehicleId): number => ACTS[id].settle;

const MAX_CREW = 2;
/** Seconds after the release that a loaded machine stays in view, and any other gun after its shot. */
export const RELEASE_BEAT = 0.25;
export const RECOIL_BEAT = 0.2;

export class Firing {
  /** Empty unless a crew is at work. */
  readonly root = new THREE.Group();
  /** Told when a shot that was being loaded leaves; a sequence that is cancelled does not tell. */
  onCue: ((cue: FireCue) => void) | null = null;
  private playing: (Playing & { act: Act }) | null = null;
  /** Seconds since the `fired` event. */
  private t = 0;
  private figures: Figure[] = [];
  private shapes = new Map<number, [THREE.BufferGeometry, THREE.BufferGeometry]>();
  private items: Record<Item, THREE.Group>;

  constructor(private res: Res, private fx: FireFx, private quality: Quality = pickQuality()) {
    for (let i = 0; i < (quality === 'high' ? MAX_CREW : 1); i++) {
      const body = new THREE.Mesh(res.box, res.voxel());
      const arms = new THREE.Mesh(res.box, res.voxel());
      this.figures.push({ group: new THREE.Group().add(body, arms), body, arms, at: new THREE.Vector3() });
    }
    const stone = new THREE.Group();
    res.cube(stone, res.solid(0x8d8577), 0.36, 0.3, 0.34);
    res.cube(stone, res.solid(0x6f675b), 0.24, 0.24, 0.24, 0.1, 0.1, -0.08);
    const shell = new THREE.Group();
    res.cube(shell, res.solid(0xc7a13a), 0.2, 0.2, 0.26, 0, 0, -0.12);
    res.cube(shell, res.solid(0x3f444c), 0.18, 0.18, 0.2, 0, 0, 0.11);
    res.cube(shell, res.solid(0x596069), 0.1, 0.1, 0.12, 0, 0, 0.25);
    shell.rotation.order = 'YXZ';
    this.items = { stone, shell };
  }

  /** True until the shot has left the machine: the rules wait and the shot is not drawn. */
  get windingUp(): boolean {
    return this.playing !== null && this.t < this.playing.act.windUp;
  }

  /** True until the release has been seen: the camera stays on the machine. */
  get onShow(): boolean {
    return this.playing !== null && this.playing.act.windUp > 0 && this.t < this.playing.act.windUp + RELEASE_BEAT;
  }

  /** True while a gun that fired at once has just recoiled: the camera does not leave it yet. */
  get recoiling(): boolean {
    return this.playing !== null && this.playing.act.windUp === 0 && this.t < RECOIL_BEAT;
  }

  /** What the camera has to show of a machine that is being loaded; null for the others. */
  get shot(): GunShot | null {
    const view = this.playing?.act.view;
    if (!this.playing || !view) return null;
    const { x, y, z, yaw } = this.playing.v;
    return { at: new THREE.Vector3(x, y + view[0], z), radius: view[1], yaw, turn: view[2] };
  }

  /** `v` has fired: plays its sequence on `view`, in place of any other. */
  start(v: VehicleState, view: VehicleView, floor: Floor): void {
    this.cancel();
    const act = ACTS[v.id];
    this.t = 0;
    const crew = this.muster(act, v, floor);
    const item = act.item ? this.items[act.item] : null;
    if (item) this.root.add(item);
    this.playing = { act, v, view, model: view.model, crew, item };
    if (act.windUp === 0) this.release(this.playing);
  }

  /** Ends the sequence at once, or only one of this `side`: the model is at rest and the crew gone. */
  cancel(side?: Side): void {
    if (side && this.playing?.v.side !== side) return;
    this.playing?.view.rest();
    this.playing = null;
    this.root.clear();
  }

  update(dt: number): void {
    const now = this.playing;
    if (!now) return;
    if (now.model !== now.view.model) return this.cancel(); // what stands there now has not fired
    const { act } = now;
    const loading = this.windingUp;
    this.t += dt;
    const s = this.t - act.windUp;
    if (s >= act.settle) this.cancel();
    else {
      const there = between(this.t, 0, CREW_FADE) * (1 - between(s, act.settle - CREW_FADE, act.settle));
      for (const f of now.crew) f.group.scale.setScalar(CREW_SCALE * Math.max(0.01, there));
      act.pose(now, this.t, s);
    }
    if (!loading || s < 0) return;
    this.release(now);
    this.onCue?.('released');
  }

  /** Puts the act's crew in place, facing the machine. */
  private muster(act: Act, v: VehicleState, floor: Floor): Figure[] {
    const posts = act.crew?.(v) ?? [];
    const crew = this.figures.slice(0, posts.length);
    crew.forEach((f, i) => {
      const [angle, distance] = posts[i];
      const post = (a: number) => {
        const x = v.x + Math.sin(v.yaw + a) * distance;
        const z = v.z + Math.cos(v.yaw + a) * distance;
        return { x, z, y: floor(x, z) };
      };
      // Across from the post when a wall or a hole is there; at the machine's own level failing that.
      const level = (p: Vec3) => Math.abs(p.y - v.y) <= 1;
      const spot = [post(angle), post(-angle)].find(level) ?? { ...post(angle), y: v.y };
      f.at.set(spot.x, spot.y, spot.z);
      const [body, arms] = this.shapesFor(act.coat ?? KHAKI);
      f.body.geometry = body;
      f.arms.geometry = arms;
      f.group.position.copy(f.at);
      f.group.rotation.y = Math.atan2(v.x - spot.x, v.z - spot.z);
      reach(f, 0);
      crouch(f, 0);
      this.root.add(f.group);
    });
    return crew;
  }

  private shapesFor(coat: number): [THREE.BufferGeometry, THREE.BufferGeometry] {
    let shapes = this.shapes.get(coat);
    if (!shapes) {
      const voxel = this.quality === 'high' ? FINE : COARSE;
      shapes = [
        this.res.own(voxelGeometry(crewModel(voxel, coat))),
        this.res.own(voxelGeometry(crewArmsModel(voxel, coat))),
      ];
      this.shapes.set(coat, shapes);
    }
    return shapes;
  }

  /** Flash and smoke at the muzzle, and dust around the machine. */
  private release({ act, v }: Playing & { act: Act }): void {
    const high = this.quality === 'high';
    const def = VEHICLES[v.id];
    const dir = direction(v.yaw, v.pitch);
    const muzzle = along({ x: v.x, y: v.y + def.pivot[1], z: v.z }, dir, def.muzzleLen);
    const jitter = () => Math.random() - 0.5;
    if (act.flash) {
      const size = act.flash;
      this.fx.glow.bloom(muzzle.x, muzzle.y, muzzle.z, 2.4 * size);
      this.fx.jolt(0.03 * size);
      for (let i = 0; i < (high ? 14 : 5); i++) {
        const speed = (4 + Math.random() * 9) * size;
        this.fx.glow.ember(
          muzzle.x, muzzle.y, muzzle.z,
          (dir.x + jitter() * 0.6) * speed, (dir.y + jitter() * 0.6) * speed, (dir.z + jitter() * 0.6) * speed,
          0.12 + Math.random() * 0.16, 0.2 * size, FLASH[i % FLASH.length], 2, false,
        );
      }
      const puffs = high ? 9 : 3;
      for (let i = 0; i < puffs; i++) {
        const p = along(muzzle, dir, (i / puffs) * 1.4 * size);
        this.fx.haze(p.x, p.y, p.z, (0.3 + Math.random() * 0.2) * size, SMOKE, 0.7 + Math.random() * 0.5, 0.6, 0.6);
      }
    }
    if (!act.dust) return;
    const puffs = high ? 10 : 4;
    for (let i = 0; i < puffs; i++) {
      const a = (i / puffs) * Math.PI * 2;
      const r = def.radius * (0.8 + Math.random() * 0.5);
      this.fx.haze(v.x + Math.sin(a) * r, v.y + 0.15, v.z + Math.cos(a) * r, 0.26, DUST, 0.6, 0.5, 0.35);
    }
  }
}
