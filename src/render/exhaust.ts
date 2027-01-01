// The exhaust of the Tiger II: a grey puff from its pipes as it sets out, a line of puffs while it drives, and a pale
// breath from each while it stands. What it makes as it drives stays off the hull and is nearly clear until well behind
// it. All of it goes into the effects' pool of puffs, at places of its own there, and none
// of it into that of the glow. Nothing is allocated per frame.
import * as THREE from 'three';
import type { Side, VehicleId, VehicleState } from '../contract';
import { isStormy } from '../sim/sandstorm';
import { MAX_WAFTS, type Effects } from './effects';
import type { Frame, Part } from './part';
import type { Quality } from './quality';
import type { VehicleView } from './vehicle';
import type { V3 } from './voxmodels/kit';

/** The mouths of its two pipes, in hull-local space (voxmodels/tanks.ts, and the boxes in src/sim/data.ts). */
const PIPES: readonly V3[] = [[-0.5, 1.55, -1.97], [0.5, 1.55, -1.97]];
const SMOKER: VehicleId = 'tiger2';
/** Puffs as it sets out. */
const START: Record<Quality, number> = { high: 8, low: 2 };
/** Blocks driven between two puffs of the trail: so there are more of them the faster it is. */
const TRAIL_EVERY: Record<Quality, number> = { high: 0.75, low: 0.9 };
/** Seconds between two breaths of warm air, each from both pipes. */
const SHIMMER_EVERY: Record<Quality, number> = { high: 0.5, low: 1 };
/** Size, peak opacity, seconds of life and blocks per second upwards and to the rear of such a breath. */
const BREATH = { size: 0.4, strength: 0.52, life: 1.1, rise: 0.9, back: 0.2, sway: 0.2 };
/** After so many seconds on the spot it sets out anew. */
const PARKED = 0.4;
/** Blocks per second of a puff of driving: upwards, and away from the hull to the rear and to the side of its pipe. */
const RISE = 1;
const BACK = 0.6;
const BACK_MORE = 0.3;
const SPREAD = 0.6;
const SPREAD_MORE = 0.4;
/**
 * Seconds in which such a puff comes to its full opacity: by then the slowest is 0.84 blocks behind the pipes, which are
 * at the rear edge of the hull, and at 0.3 blocks it has about an eighth of it, even of a tank that has stopped.
 */
const THICKEN = 1.4;
/**
 * Seconds of life of such a puff, and as many more at most. With the spacing of the trail this keeps a tank at its full
 * speed within its places: the start and 16 more.
 */
const LIFE = 1.7;
const LIFE_MORE = 0.2;
/** Size and full opacity of a puff of the start and of the trail. */
const BURST = { size: 0.34, strength: 0.57 };
const TRAIL = { size: 0.32, strength: 0.5 };
/** A mid grey, which shows on sand, and a light one, which shows on dirt and in the ruts. */
const SMOKE = [0x74746f, 0xc4c4c0];
const WARM = 0xd6d6d2;
const SIDES: readonly Side[] = ['player', 'computer'];

interface Engine {
  /** Where it was in the last frame, and the energy that it had left. */
  x: number; z: number; energy: number;
  /** It may have something in the air. */
  known: boolean;
  /** It is a tank that runs, in a match that goes on, as far as the picture has told. */
  runs: boolean;
  /** Seconds on the spot, and blocks driven and seconds since the last puff. */
  still: number; driven: number; idle: number;
  /** The pipe whose turn it is. */
  pipe: number;
  /** It last drove against the way that its hull points. */
  astern: boolean;
}

const newEngine = (): Engine => ({ x: 0, z: 0, energy: 0, known: false, runs: false, still: PARKED, driven: 0, idle: 0, pipe: 0, astern: false });

export class Exhaust implements Part {
  private engines: Record<Side, Engine>;
  private at = new THREE.Vector3();

  constructor(private fx: Pick<Effects, 'waft' | 'clearWafts'>, private views: Record<Side, VehicleView>, private quality: Quality) {
    this.engines = { player: newEngine(), computer: newEngine() };
  }

  clear(): void {
    for (const side of SIDES) {
      this.stop(side);
      Object.assign(this.engines[side], newEngine());
    }
  }

  /** After the vehicles, whose pipes it comes from. */
  update({ drawn, secret, slow, time }: Frame): void {
    const isStorm = isStormy(drawn); // the smoke would show where the opponent is
    for (const side of SIDES) {
      const v = drawn[side];
      const engine = this.engines[side];
      // What a beam that is being loaded will do is in `drawn` already, and not to be seen yet.
      if (!secret) engine.runs = v.id === SMOKER && v.hp > 0 && !v.brokenDown && drawn.phase !== 'over';
      if (isStorm || !engine.runs || !this.views[side].root.visible) this.stop(side);
      // By its own power: what pushes, drops or carries it takes none of its energy, and a dodge is not in its move.
      else this.run(v, !secret && drawn.phase === 'move' && drawn.turn === side && v.energy < engine.energy, slow, time);
    }
  }

  /** Also what it has blown out is gone at once. */
  private stop(side: Side): void {
    const engine = this.engines[side];
    if (!engine.known) return;
    this.fx.clearWafts(SIDES.indexOf(side));
    engine.known = false;
    engine.still = PARKED;
    engine.energy = engine.driven = engine.idle = 0;
    engine.astern = false;
  }

  /** `v` is the vehicle as it is drawn; `driving`: it has come from where it was by its own power. */
  private run(v: VehicleState, driving: boolean, dt: number, time: number): void {
    const engine = this.engines[v.side];
    const dx = v.x - engine.x;
    const dz = v.z - engine.z;
    engine.x = v.x;
    engine.z = v.z;
    engine.energy = v.energy;
    engine.known = true;
    if (dt === 0) return;
    if (!driving) {
      engine.still += dt;
      if (engine.still >= PARKED) this.shimmer(engine, v, dt, time);
      return;
    }
    const moved = Math.hypot(dx, dz);
    // Blocks per second for each block of the move; a frame may hold more than its own share of steps.
    const pace = moved > 0 ? Math.min(v.speed / moved, 1 / dt) : 0;
    const astern = dx * Math.sin(v.heading) + dz * Math.cos(v.heading) < 0;
    // As it backs up, what it blew out going ahead would be in the hull.
    if (astern && !engine.astern) this.fx.clearWafts(SIDES.indexOf(v.side));
    engine.astern = astern;
    if (engine.still >= PARKED) {
      for (let i = 0; i < START[this.quality]; i++) this.smoke(engine, v, dx, dz, 1, pace, BURST);
      engine.driven = 0;
    }
    engine.still = engine.idle = 0;
    engine.driven += moved;
    const every = TRAIL_EVERY[this.quality];
    const puffs = Math.min(Math.floor(engine.driven / every), MAX_WAFTS - START[this.quality]);
    engine.driven %= every;
    for (let i = 0; i < puffs; i++) this.smoke(engine, v, dx, dz, i / puffs, pace, TRAIL);
  }

  /** The mouth of the next pipe. */
  private mouth(engine: Engine, side: Side): THREE.Vector3 {
    engine.pipe = 1 - engine.pipe;
    return this.views[side].onHull(PIPES[engine.pipe], this.at);
  }

  /**
   * One puff, up and away from the hull of a tank that has moved by (`dx`, `dz`), `ago` of that move before its end.
   * It is never sent forwards; of a tank that backs up it goes to the rear as fast as that, and faster.
   */
  private smoke(engine: Engine, v: VehicleState, dx: number, dz: number, ago: number, pace: number, kind: typeof BURST): void {
    const { x, y, z } = this.mouth(engine, v.side);
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    const along = dx * sin + dz * cos;
    // Where the pipe was, but never ahead of where it is now.
    const behind = Math.abs(along) * ago;
    const back = Math.max(0, -along * pace) + BACK + Math.random() * BACK_MORE;
    // Each pipe sends to its own side.
    const side = Math.sign(PIPES[engine.pipe][0]) * (SPREAD + Math.random() * SPREAD_MORE);
    this.fx.waft(
      SIDES.indexOf(v.side), x - (dx - along * sin) * ago - sin * behind, y, z - (dz - along * cos) * ago - cos * behind,
      cos * side - sin * back, RISE * (0.8 + Math.random() * 0.4), -sin * side - cos * back,
      kind.size * (0.8 + Math.random() * 0.4), SMOKE[(Math.random() * SMOKE.length) | 0], LIFE + Math.random() * LIFE_MORE, kind.strength,
      THICKEN,
    );
  }

  /** Warm air: a small pale puff from each pipe, and each breath of them sways another way. */
  private shimmer(engine: Engine, v: VehicleState, dt: number, time: number): void {
    engine.idle += dt;
    if (engine.idle < SHIMMER_EVERY[this.quality] - 1e-9) return; // frame times add up to a hair less
    engine.idle = 0;
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    const sway = Math.sin(time * 5) * BREATH.sway;
    for (let i = 0; i < PIPES.length; i++) {
      const { x, y, z } = this.mouth(engine, v.side);
      this.fx.waft(
        SIDES.indexOf(v.side), x, y, z, cos * sway - sin * BREATH.back, BREATH.rise, -sin * sway - cos * BREATH.back,
        BREATH.size, WARM, BREATH.life, BREATH.strength,
      );
    }
  }
}
