// The fountain show of Dubai: for one round a wall of water stands across the lake. Every shot that comes into it is lost, without
// going off; one on a high arc goes over it, and the beam passes, so that it is no part of the ground (isSolid() in terrain.ts).
import type { Terrain, Vec3 } from '../contract';
import type { Scheduled } from './barrage';

/** Blocks from the water to the top of the wall. */
export const FOUNTAIN_HEIGHT = 10;

/** Its cells, both ends included, and the height of its top. */
export type Wall = NonNullable<Terrain['fountain']>;

export interface ScheduledFountain extends Scheduled { wall: Wall }

/** Whether something is in the water here. Whether a shot comes into it on its way is for waterBefore() in splash.ts: it may only cut a corner. */
export const isInFountain = ({ fountain: wall }: Terrain, { x, y, z }: Vec3): boolean => (
  wall !== undefined && y < wall.top && x >= wall.x0 && x < wall.x1 + 1 && z >= wall.z0 && z < wall.z1 + 1
);
