// What a map does by itself, played out before it is shown: the shells of a salvo come down from the sky, and a
// train runs over its track. The rules have decided it all already and wait: the events from the salvo or the train
// on are shown as the shells strike, and as the train reaches what it hits, which is what the two cues say.
import * as THREE from 'three';
import { MAP_D, MAP_W, type MatchState, type RunKind, type Side, type SimEvent, type VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import { OPEN_GROUND } from '../sim/maps/builder';
import { placeAlong, RUNS, type Track } from '../sim/train';
import { voxelGeometry } from './projectiles';
import type { Res } from './res';
import { buildRun, RUN_LENGTH } from './runs';
import { heldUntil, type SceneFx, share } from './scene';
import { ammoFrames } from './voxmodels/ammo';

export type MapStage = 'salvo' | 'fireworks' | RunKind; // fireworks are drawn by the sky (kit/sky.ts)

/** Seconds before the first of the two begins, in which the camera rises to the top view. */
export const LEAD = 0.35;
/** Seconds the shells take to come down, and what is seen of their blasts before a train comes. */
export const FALL_SECONDS = 0.85;
const AFTER_FALL = 0.3;
/** Seconds in which a train crosses the field, from off one edge to off the other. */
export const PASS_SECONDS = 1.5;
/** Height from which a shell comes, and its size next to one that is shot. */
const DROP = 26;
const SHELL_SCALE = 1.6;
const MAX_SHELLS = 64;
/** A locomotive and its wagons, and the gap between two, in blocks along the track. */
export const WAGONS = 4;
const CAR = 4.2;
const GAP = 0.5;
export const TRAIN_LENGTH = (WAGONS + 1) * (CAR + GAP);
/** From the front to the end of all that runs on a track. */
const LENGTHS: Record<RunKind, number> = { train: TRAIN_LENGTH, ...RUN_LENGTH };
/** How far off the field the train starts. */
const RUN_UP = 2;

/** Point down, for a model that points along +z. */
const DOWN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

interface Push { from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number } }

interface Pass {
  track: Track;
  direction: 1 | -1;
  /** How far along the track from the edge it comes in at the first vehicle is that it reaches. */
  meets: number;
  pushed: Partial<Record<Side, Push>>;
}

export class MapScene {
  onCue: (cue: 'landed' | 'passed') => void = () => {};
  /** Told as each of the two is first seen. */
  onBegin: (stage: MapStage) => void = () => {};
  private t = 0;
  /** The shells have yet to strike. */
  private salvo = false;
  private pass: Pass | null = null;
  /** Seconds after the start at which the train comes in, and at which the whole is over. */
  private trainAt = 0;
  private length = 0;
  private stage: MapStage | null = null;
  private comes: 'salvo' | 'fireworks' = 'salvo';
  /** The two things of the picture that are its own; of the kinds of runs the one that comes is seen. */
  readonly shells: THREE.InstancedMesh;
  readonly train = new THREE.Group();
  private readonly kinds: Record<RunKind, THREE.Group>;
  private places: { x: number; y: number; z: number }[] = [];
  /** From where each of them falls, null straight from the sky. */
  private starts: ({ x: number; y: number; z: number } | null)[] = [];
  /** Tells that of the shell of this barrage that strikes there: some are dropped by a helicopter. */
  dropsFrom: (place: { x: number; y: number; z: number }, barrage: string) => { x: number; y: number; z: number } | null = () => null;
  /** A train that has reached what it hits: it and the vehicles it pushed go on to the end of the pass. */
  private after: Pass | null = null;
  private at = new THREE.Vector3();
  private size = new THREE.Vector3(SHELL_SCALE, SHELL_SCALE, SHELL_SCALE);
  private m = new THREE.Matrix4();

  constructor(res: Res, private fx: SceneFx) {
    this.shells = res.own(new THREE.InstancedMesh(res.own(voxelGeometry(ammoFrames('shell')[0])), res.voxel(), MAX_SHELLS));
    this.shells.frustumCulled = false; // instances change after the bounds are cached
    this.shells.count = 0;
    this.kinds = { train: new THREE.Group(), tram: buildRun(res, 'tram'), scooters: buildRun(res, 'scooters') };
    buildTrain(res, this.kinds.train);
    this.train.add(...Object.values(this.kinds));
    this.train.visible = false;
  }

  get playing(): boolean {
    return this.salvo || this.pass !== null || this.t < this.length;
  }

  /** The cue that the game has yet to be given; null when there is none. */
  get awaits(): 'landed' | 'passed' | null {
    return this.salvo ? 'landed' : this.pass ? 'passed' : null;
  }

  /**
   * Begins with the salvo and the train among these events, if there are any; `state` is as the rules have left it. Returns
   * the cue at which each event is seen, null for those before both.
   */
  begin(events: readonly SimEvent[], state: MatchState, tracks: readonly Track[]): ('landed' | 'passed' | null)[] {
    const held = heldUntil('landed', events);
    if (held.length === 0) return events.map(() => null);
    const passed = heldUntil('passed', held);
    const landing = held.slice(0, held.length - passed.length);
    this.t = 0;
    this.stage = null;
    const first = passed[0];
    const track = first?.type === 'trainPassed' ? tracks.find(({ id }) => id === first.track) : undefined;
    this.after = null;
    this.pass = first?.type === 'trainPassed' && track
      ? { track, direction: first.direction, ...meeting(passed, state, track, first.direction) } : null;
    this.salvo = landing.length > 0 || !this.pass; // a train on a track that the map does not have is not drawn
    // Where the rules have them go off: by now there are craters.
    this.comes = landing[0]?.type === 'salvoLanded' && landing[0].fires ? 'fireworks' : 'salvo';
    const shells = landing.flatMap((e) => (e.type === 'impact' && e.barrage !== undefined ? [{ pos: e.pos, barrage: e.barrage }] : []));
    this.places = shells.map(({ pos }) => pos);
    this.starts = shells.map(({ pos, barrage }) => this.dropsFrom(pos, barrage));
    this.trainAt = LEAD + (this.salvo ? FALL_SECONDS + AFTER_FALL : 0);
    this.length = this.pass ? this.trainAt + PASS_SECONDS : LEAD + FALL_SECONDS + AFTER_FALL;
    return events.map((_, i) => (
      i < events.length - held.length ? null : this.pass && i >= events.length - passed.length ? 'passed' : 'landed'
    ));
  }

  /** Moves on by `dt` and draws. */
  update(dt: number): void {
    if (!this.playing) return;
    this.t += dt;
    if (this.salvo) {
      if (this.stage === null && this.t > 0) {
        this.stage = this.comes;
        this.onBegin(this.comes);
      }
      const down = share(this.t, LEAD, LEAD + FALL_SECONDS);
      this.drop(this.t < LEAD ? 0 : down);
      if (down >= 1) {
        this.salvo = false;
        this.shells.count = 0;
        this.onCue('landed');
      }
    }
    if (this.pass && this.t >= this.trainAt && !this.salvo) {
      const kind = this.pass.track.kind ?? 'train';
      if (this.stage !== kind) {
        this.stage = kind;
        this.onBegin(kind);
      }
      const along = this.run(this.pass);
      if (along >= this.pass.meets || this.t >= this.length) {
        this.after = this.pass;
        this.pass = null;
        this.onCue('passed');
      }
    } else if (this.after) this.run(this.after);
    if (this.t >= this.length && !this.salvo && !this.pass) {
      this.after = null;
      this.train.visible = false;
    }
  }

  /** Where a vehicle that has been pushed is by now: it moves in step with the train. */
  slide(v: VehicleState): VehicleState {
    const push = this.after?.pushed[v.side];
    if (!this.after || !push) return v;
    const { track: { along }, direction: sign } = this.after;
    const [from, to] = [push.from[along], push.to[along]];
    if (from === to) return v; // a tram had no way to shove it
    const at = sign * Math.min(sign * to, Math.max(sign * from, sign * this.nose(this.after) + VEHICLES[v.id].radius));
    return { ...v, [along]: at, y: push.from.y + (push.to.y - push.from.y) * share(at, from, to) };
  }

  /** Ends it at once. */
  cancel(): void {
    this.salvo = false;
    this.pass = this.after = null;
    this.length = this.t = 0;
    this.shells.count = 0;
    this.train.visible = false;
  }

  /** The shells, `down` of their way from the sky. */
  private drop(down: number): void {
    const n = down > 0 ? Math.min(MAX_SHELLS, this.places.length) : 0;
    for (let i = 0; i < n; i++) {
      const place = this.places[i];
      const start = this.starts[i] ?? { x: place.x, y: place.y + DROP, z: place.z };
      const x = start.x + (place.x - start.x) * down;
      const z = start.z + (place.z - start.z) * down;
      const height = place.y + (start.y - place.y) * (1 - down * down);
      this.shells.setMatrixAt(i, this.m.compose(this.at.set(x, height, z), DOWN, this.size));
      this.fx.glow.sprite(x, height + 0.4, z, 1.8, 0xffc23c, 0.8);
      this.fx.haze(x, height + 1, z, 0.25, 0xbdb8b0, 0.4, 0.5, 0.2);
    }
    this.shells.count = n;
    this.shells.instanceMatrix.needsUpdate = true;
  }

  /** Where the front of the train is, as a coordinate along its track. */
  private nose(pass: Pass): number {
    const length = pass.track.along === 'x' ? MAP_W : MAP_D;
    const run = share(this.t, this.trainAt, this.trainAt + PASS_SECONDS) * (length + LENGTHS[pass.track.kind ?? 'train'] + 2 * RUN_UP) - RUN_UP;
    return pass.direction > 0 ? run : length - run;
  }

  /** Draws the train; returns how far its front has come from the edge it comes in at. */
  private run(pass: Pass): number {
    const { track: { along, lanes: [first, last], kind = 'train' }, direction } = pass;
    const nose = this.nose(pass);
    const middle = (first + last + 1) / 2;
    this.train.visible = true;
    for (const [of, model] of Object.entries(this.kinds)) model.visible = of === kind;
    if (along === 'x') this.train.position.set(nose, OPEN_GROUND, middle);
    else this.train.position.set(middle, OPEN_GROUND, nose);
    this.train.rotation.y = (along === 'x' ? Math.PI / 2 : 0) + (direction > 0 ? 0 : Math.PI);
    this.train.scale.x = kind === 'train' ? Math.min(1, (last - first + 1) / 3) : 1;
    const at = this.train.position;
    if (kind === 'train') this.fx.haze(at.x, at.y + 3.4, at.z, 0.8, 0x8c8884, 0.9, 0.7, 1.4);
    if (kind === 'scooters') this.fx.haze(at.x, at.y + 0.4, at.z, 0.5, 0x9a9a9a, 0.6, 0.5, 0.4);
    return direction > 0 ? nose : (along === 'x' ? MAP_W : MAP_D) - nose;
  }
}

/** Where the train first meets a vehicle, or the middle of the field, and where it pushes whom. */
function meeting(
  events: readonly SimEvent[], state: MatchState, track: Track, direction: 1 | -1,
): { meets: number; pushed: Pass['pushed'] } {
  const length = track.along === 'x' ? MAP_W : MAP_D;
  const fromEdge = (place: number) => (direction > 0 ? place : length - place);
  const pushed: Pass['pushed'] = {};
  const met: number[] = [];
  for (const e of events) {
    if (e.type === 'pushed') {
      pushed[e.side] = { from: e.from, to: e.to };
      met.push(fromEdge(e.from[track.along]) - VEHICLES[state[e.side].id].radius);
    }
  }
  for (const e of events) {
    if (e.type === 'damage' && e.cause in RUNS && !pushed[e.side]) {
      met.push(fromEdge(placeAlong(track, state[e.side])) - VEHICLES[state[e.side].id].radius);
    }
  }
  return { meets: met.length > 0 ? Math.min(...met) : length / 2, pushed };
}

/** A blocky engine and its wagons, the front at the origin and the rest behind it, along -z. */
function buildTrain(res: Res, parent: THREE.Group): void {
  const black = res.solid(0x232528);
  const red = res.solid(0x9c2f27);
  const brass = res.solid(0xd9a53a);
  const glass = res.flat(0xffe9a0);
  const roof = res.solid(0x3c3f45);
  const wagons = [0x3f6b4a, 0x2f5578, 0x8a5a30, 0x6c6f75].map((c) => res.solid(c));
  const box = (material: THREE.Material, w: number, h: number, l: number, x: number, y: number, z: number) => (
    res.cube(parent, material, w, h, l, x, y, z)
  );
  const wheels = (back: number) => {
    for (const z of [back - 0.7, back - CAR + 0.7]) {
      for (const x of [-1, 1]) box(black, 0.3, 0.7, 0.9, x, 0.45, z);
    }
  };
  // The engine: cowcatcher, boiler, chimney and cab.
  box(brass, 2.4, 0.4, 0.4, 0, 0.5, -0.2);
  box(black, 2.4, 0.4, CAR, 0, 0.9, -CAR / 2);
  box(black, 1.6, 1.4, 2.6, 0, 1.8, -1.6);
  box(brass, 1.7, 0.2, 0.3, 0, 2.55, -1.1);
  box(black, 0.6, 1, 0.6, 0, 3, -0.9);
  box(red, 2.3, 2, 1.4, 0, 2.1, -3.4);
  box(roof, 2.5, 0.25, 1.6, 0, 3.2, -3.4);
  box(glass, 2.34, 0.6, 0.6, 0, 2.6, -3.4);
  wheels(0);
  for (let i = 0; i < WAGONS; i++) {
    const back = -(i + 1) * (CAR + GAP);
    const z = back - CAR / 2;
    box(black, 2.3, 0.3, CAR, 0, 0.9, z);
    box(wagons[i % wagons.length], 2.3, 1.7, CAR - 0.3, 0, 1.9, z);
    box(roof, 2.4, 0.2, CAR - 0.2, 0, 2.85, z);
    box(glass, 2.34, 0.45, CAR - 1.4, 0, 2.25, z);
    box(black, 0.3, 0.2, GAP, 0, 0.9, back + GAP / 2);
    wheels(back);
  }
}
