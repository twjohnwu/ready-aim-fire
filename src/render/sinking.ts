// A vehicle that has drowned goes down through the water, as a boat does that is sunk (drawbridge.ts); the wreck of any other
// stays where it is.
import * as THREE from 'three';
import type { MatchState, Side, VehicleState } from '../contract';
import { isDrowned } from '../sim/span';

const SECONDS = 2.2;
/** More than the tallest vehicle is high above the bed. */
const DEPTH = 5;
const LEAN = 0.25; // rad, bows down as it goes

/** Lowers a model that stands at `v`, `since` seconds after it began to sink, and turns it about that place, bows down. */
export function goDown(root: THREE.Object3D, v: { x: number; y: number; z: number; heading: number }, since: number): void {
  const share = Math.min(1, since / SECONDS);
  const [sin, cos] = [Math.sin(v.heading), Math.cos(v.heading)];
  root.quaternion.setFromAxisAngle(axis.set(cos, 0, -sin), LEAN * Math.min(1, share * 2));
  const turned = at.set(v.x, v.y, v.z).applyQuaternion(root.quaternion);
  root.position.x += v.x - turned.x;
  root.position.y += v.y - turned.y - DEPTH * share * share;
  root.position.z += v.z - turned.z;
}
const axis = new THREE.Vector3();
const at = new THREE.Vector3();

export const isUnder = (since: number): boolean => since >= SECONDS;

export class Sinking {
  /** How long each has been going down; null for one that is not. */
  private since: Record<Side, number | null> = { player: null, computer: null };

  load(state: MatchState): void {
    for (const side of ['player', 'computer'] as const) this.since[side] = isDrowned(state, state[side]) ? SECONDS : null;
  }

  begin(side: Side): void {
    this.since[side] ??= 0;
  }

  /** Of a match that is over: every wreck that is on water by now goes down, that of the winner too. */
  takeWrecks(state: MatchState): void {
    for (const side of ['player', 'computer'] as const) if (isDrowned(state, state[side])) this.begin(side);
  }

  has(side: Side): boolean {
    return this.since[side] !== null;
  }

  update(dt: number): void {
    for (const side of ['player', 'computer'] as const) if (this.since[side] !== null) this.since[side] += dt;
  }

  /** The vehicle as it is drawn: under water nothing burns or smokes. */
  seen(v: VehicleState): VehicleState {
    return this.has(v.side) ? { ...v, hp: v.maxHp, burnStacks: 0 } : v;
  }

  /** Lowers the root of its model, and turns it about the vehicle, wherever that is. */
  shift(v: VehicleState, root: THREE.Object3D): void {
    const since = this.since[v.side];
    root.rotation.set(0, 0, 0);
    if (since !== null) goDown(root, v, since);
  }
}
