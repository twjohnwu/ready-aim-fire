// What the slow-motion scenes have in common: the cues they give, the events that wait for a cue, and
// the arithmetic of time, arcs and heights they are drawn with.
import * as THREE from 'three';
import { GRAVITY, MUZZLE_SPEED, type ProjectileState, type Side, type SimEvent, type VehicleId, type VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { StageView } from './camera';
import type { Effects } from './effects';
import type { Glow } from './glow';

/** The effects the scenes borrow. */
export type SceneFx = Pick<Effects, 'spray' | 'haze' | 'feather' | 'crash'>
  & { glow: Pick<Glow, 'bloom' | 'sprite' | 'ember'> };
/** Height of the drawn ground at a point. */
export type Floor = (x: number, z: number) => number;

/**
 * The moments of a scene the game is told of: the beam meets the barrier or is back, the rooster
 * bursts, another shell is shot down, a vehicle slips aside or the shot has missed it, an instant kill
 * takes effect, the bike comes out of the runner (split.ts), the shells of a salvo of the map strike or its
 * train reaches what it hits (mapscene.ts).
 */
export type SceneCue =
  | 'deflected' | 'returned' | 'burst' | 'downed' | 'slipped' | 'missed' | 'killed' | 'split' | 'landed' | 'passed';
/** The cues that show what the rules have already decided. */
export type ResultCue = Exclude<SceneCue, 'deflected' | 'slipped'>;
export const isResult = (cue: SceneCue): cue is ResultCue => cue !== 'deflected' && cue !== 'slipped';
/** When each cue of a scene happens, in slowed seconds, in order. */
export type Cues = readonly (readonly [number, SceneCue])[];

export interface Scene {
  readonly group: THREE.Group;
  /** The two sides the camera may look from. */
  readonly views: [StageView, StageView];
  /** Slowed seconds the scene lasts. */
  readonly length: number;
  readonly cues: Cues;
  /** Draws the scene `t` slowed seconds after its start. */
  draw(t: number): void;
  /** Frees what was made for this showing only, once it is over. */
  clear?(): void;
}

/** Where the first instant kill among these events begins: at the impact of its shot. -1 without one. */
export function killAt(events: readonly SimEvent[]): number {
  const kill = events.findIndex((e) => e.type === 'procEffect');
  if (kill < 0) return -1;
  const impact = events.slice(0, kill).map((e) => e.type).lastIndexOf('impact');
  return impact < 0 ? kill : impact;
}

/** The events of one step whose result a scene that began with them shows only at `cue`; for a 'split' see waiting.ts. */
export function heldUntil(cue: Exclude<ResultCue, 'split'>, events: readonly SimEvent[]): SimEvent[] {
  switch (cue) {
    case 'killed': {
      // Whatever follows the kill, up to the end of the match, would give it away.
      const at = killAt(events);
      return at < 0 ? [] : events.slice(at);
    }
    case 'burst':
    case 'downed':
      return events.filter((e) => e.type === 'blocked');
    case 'missed':
      return events.filter((e) => e.type === 'dodged');
    case 'returned':
      return events.filter((e) => (e.type === 'damage' && e.cause === 'reflect') || e.type === 'transform');
    case 'landed':
    case 'passed': {
      // What comes of a salvo or a train, and all that follows it in the step; a train comes after the salvos.
      const at = events.findIndex((e) => e.type === 'trainPassed' || (cue === 'landed' && e.type === 'salvoLanded'));
      return at < 0 ? [] : events.slice(at);
    }
  }
}

export const view = (): StageView => ({ at: new THREE.Vector3(), yaw: 0, back: 0, lift: 0 });
/** Share of the way from time `a` to time `b`, eased. */
export const between = (t: number, a: number, b: number) => THREE.MathUtils.smoothstep(t, a, b);
export const share = (t: number, a: number, b: number) => THREE.MathUtils.clamp((t - a) / (b - a), 0, 1);

/** The ground at a point, or the vehicle's own level next to a wall or a drop. */
export function groundBy(v: VehicleState, floor: Floor, x: number, z: number): number {
  const h = floor(x, z);
  return Math.abs(h - v.y) <= 1 ? h : v.y;
}

/** Height of a vehicle's turret roof above the ground. */
export function roof(id: VehicleId): number {
  const tops = VEHICLES[id].parts.filter((p) => p.role === 'turret').map((p) => p.center[1] + p.size[1] / 2);
  return Math.max(VEHICLES[id].pivot[1], ...tops);
}

/** A gun raised farther than this has its shot come down so near that the way to the side does not tell for how long it flew. */
const STEEP = 80 * THREE.MathUtils.DEG2RAD;

/** How long a shot had been in the air when the rules took it out of play. */
export function flownFor(shot: ProjectileState, shooter: VehicleState): number {
  const speed = Math.hypot(shot.vel.x, shot.vel.z);
  // Then it is told by how much slower it rises than as it left the gun.
  if (shooter.pitch > STEEP) return (Math.sqrt(Math.max(0, MUZZLE_SPEED ** 2 - speed ** 2)) - shot.vel.y) / GRAVITY;
  const gone = Math.hypot(shot.pos.x - shooter.x, shot.pos.z - shooter.z) - VEHICLES[shooter.id].muzzleLen * Math.cos(shooter.pitch);
  return gone / Math.max(speed, 1e-6);
}

/** The arc through `at` with the velocity `vel` there, `s` seconds after (or, below 0, before) that point. */
export function onArc(at: THREE.Vector3, vel: THREE.Vector3, s: number, out: THREE.Vector3): THREE.Vector3 {
  out.copy(at).addScaledVector(vel, s);
  out.y -= (GRAVITY * s * s) / 2;
  return out;
}
