// What the scene's list of parts holds (index.ts): each is loaded, updated and cleared in the order of that list.
import type * as THREE from 'three';
import type { MatchState } from '../contract';
import type { Track } from '../sim/train';
import type { Held } from './foot';

/** One frame, as the parts are told of it. */
export interface Frame {
  /** The match with its vehicles as they are drawn. */
  drawn: MatchState;
  /** The match as the rules have it, on the ground of the picture; null while a shot or a scene still holds back what came of it. */
  settled: MatchState | null;
  /** The shot being loaded is a beam, and the state already has its result. */
  secret: boolean;
  /** Seconds of the match since the last frame, and the sum of them: slower while a scene plays. */
  slow: number;
  time: number;
  /** Seconds of the player's own. */
  dt: number;
  camera: THREE.Camera;
  /** Canvas height in CSS pixels. */
  viewHeight: number;
  /** A scene or a close look has the camera. */
  filming: boolean;
  /** The player looks along the barrel, and no hit is being shown. */
  barrel: boolean;
}

export interface Part {
  /** What it has in the scene; none if it draws by the effects alone. */
  readonly root?: THREE.Object3D;
  /** A new match, or one taken over, on the ground of the picture. `held`: what lies or stands on a deck. */
  load?(state: MatchState, tracks: readonly Track[], held: Held): void;
  /** Once a frame, between the glow's begin() and end(). */
  update(frame: Frame): void;
  /** A match is about to be loaded, the first one too: nothing of before stays. */
  clear(): void;
}
