// The views that the player can have, each one an entry of VIEWS: what it frames, and what goes with it. The rest of the
// renderer asks the entry and never which view it is. A view from above looks at the whole map with a parallel camera; any
// other has an eye of its own. camera.ts blends between any two of them.
import * as THREE from 'three';
import { PITCH_MAX, type MatchState, type ViewMode } from '../contract';
import { VEHICLES } from '../sim/data';

const rad = THREE.MathUtils.degToRad;
const MIN_AIM_LOOK = rad(2);
/** However high the barrel points, the aim camera looks up no more than this. */
const MAX_LOOK_UP = rad(10);
/** Angle of the gun pivot below the view axis: keeps the barrel at the bottom of the screen. */
const PIVOT_DROP = rad(24);
/** How far past the player's vehicle the view is kept clear in the aim and watch framings. */
const CLEAR_AHEAD = 5;

export interface Pose { pos: THREE.Vector3; yaw: number; pitch: number }

/** What a framing may ask of the camera rig. */
export interface Stand {
  /** How much further back an upright screen stands; 1 on any other. */
  readonly reach: number;
  /** How much further down the aim camera of an upright screen looks. */
  readonly tilt: number;
  /** The smoothed middle of the player's shots, and the yaw that they were fired at. */
  readonly focus: Readonly<THREE.Vector3>;
  readonly followYaw: number;
  /** Drawn height of the column that a camera there would be over. */
  topAt(state: MatchState, x: number, z: number): number;
}

export interface Framing {
  /** Writes into `goal` where the eye is to be and which way it looks. */
  place(goal: Pose, state: MatchState, stand: Stand): void;
  /** Writes into `at` what terrain must not hide from the eye, which now looks along `yaw`. */
  clear(at: THREE.Vector3, state: MatchState, stand: Stand, yaw: number): void;
}

/**
 * What an eye frames while nothing is filmed. aim: in the player's turn. follow: while the player's shot is in the air, and
 * shortly after. watch: in the computer's turn. Going from one framing to another is blended, unless they are the same object.
 */
export type Frames = Readonly<Record<'aim' | 'follow' | 'watch', Readonly<Framing>>>;

export interface View {
  /** What its eye frames; null for the parallel camera high above the whole map. */
  readonly eye: Frames | null;
  /** What goes off shakes the picture also while an aim line is up. */
  readonly shakesInAim: boolean;
  /** The camera cuts to a close look at a vehicle that is struck. */
  readonly closeLook: boolean;
  /** An arrow marks the computer's vehicle. */
  readonly arrow: boolean;
}

/** Keeps the player's vehicle clear, and a little past it along `yaw`. */
function clearOwn(at: THREE.Vector3, { player }: MatchState, yaw: number): void {
  at.set(player.x + Math.sin(yaw) * CLEAR_AHEAD, player.y, player.z + Math.cos(yaw) * CLEAR_AHEAD);
}

/** Behind and above the player's gun, along the aim yaw. */
const behindGun: Framing = {
  place(goal, state, stand) {
    const { player } = state;
    const def = VEHICLES[player.id];
    const back = (def.muzzleLen * 1.2 + 4.5) * stand.reach;
    const pivot = player.y + def.pivot[1];
    const raise = THREE.MathUtils.clamp(player.pitch / PITCH_MAX, 0, 1);
    const wanted = Math.min(MAX_LOOK_UP, THREE.MathUtils.lerp(MIN_AIM_LOOK, MAX_LOOK_UP, raise));
    const x = player.x - Math.sin(player.yaw) * back;
    const z = player.z - Math.cos(player.yaw) * back;
    const y = Math.max(pivot + back * Math.tan(PIVOT_DROP - wanted), stand.topAt(state, x, z) + 1.2);
    goal.pos.set(x, y, z);
    goal.yaw = player.yaw;
    // Tilts down further if a wall pushed the camera up, so the barrel stays on screen.
    goal.pitch = Math.min(wanted, PIVOT_DROP - Math.atan2(y - pivot, back)) - stand.tilt;
  },
  clear: (at, state) => clearOwn(at, state, state.player.yaw),
};

/** Behind and above the player's shot, looking at it. */
const behindShot: Framing = {
  place(goal, state, stand) {
    const { focus, followYaw } = stand;
    const back = 9 * stand.reach;
    const x = focus.x - Math.sin(followYaw) * back;
    const z = focus.z - Math.cos(followYaw) * back;
    const y = Math.max(focus.y + 4.5 * stand.reach, stand.topAt(state, x, z) + 1.5);
    goal.pos.set(x, y, z);
    goal.yaw = followYaw;
    goal.pitch = Math.atan2(focus.y - y, back);
  },
  clear: (at, _, { focus }) => void at.copy(focus),
};

/** Behind and above the player's vehicle, facing the computer's; independent of the barrel. */
const towardsFoe: Framing = {
  place(goal, state, stand) {
    const { player, computer } = state;
    const back = 10 * stand.reach;
    const yaw = Math.atan2(computer.x - player.x, computer.z - player.z);
    const x = player.x - Math.sin(yaw) * back;
    const z = player.z - Math.cos(yaw) * back;
    const y = Math.max(player.y + 6 * stand.reach, stand.topAt(state, x, z) + 1.5);
    goal.pos.set(x, y, z);
    goal.yaw = yaw;
    goal.pitch = Math.min(rad(-14), rad(13) - Math.atan2(y - player.y - 1, back));
  },
  // The computer is far off and marked by its arrow: only the own vehicle is cleared.
  clear: (at, state, _, yaw) => clearOwn(at, state, yaw),
};

/** Those of the barrel view. A scene filmed from above comes and goes by them too, until another view has had an eye. */
export const BARREL_FRAMES: Frames = { aim: behindGun, follow: behindShot, watch: towardsFoe };

export const VIEWS: Readonly<Record<ViewMode, View>> = {
  top: { eye: null, shakesInAim: false, closeLook: false, arrow: false },
  barrel: { eye: BARREL_FRAMES, shakesInAim: true, closeLook: true, arrow: true },
};
