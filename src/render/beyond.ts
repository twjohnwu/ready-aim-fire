// The country outside the playable area, as the other views ask for it: how high it stands, where it
// is water, and where a shot that has left the map meets it. Drawing only; the rules end at the border.
import { type AimPreview, MAP_D, MAP_W, type Vec3 } from '../contract';

export interface Beyond {
  /** Height of what stands at a point off the map: the ground, the water, or a roof or crown on it. */
  top(x: number, z: number): number;
  wet(x: number, z: number): boolean;
  /** Colours of what a shot throws up there. */
  debris(x: number, z: number): readonly number[];
}

export function offMap(x: number, z: number): boolean {
  return x < 0 || z < 0 || x >= MAP_W || z >= MAP_D;
}

/** Blocks between a point and the playable area, along the axis on which it is farther out. */
export function outBy(x: number, z: number): number {
  return Math.max(-x, x - MAP_W, -z, z - MAP_D, 0);
}

const under = (beyond: Beyond, { x, y, z }: Vec3) => offMap(x, z) && y < beyond.top(x, z);

/** The last free point on the way from `a`, which is free, to `b`, which is inside something. */
export function meet(beyond: Beyond, a: Vec3, b: Vec3): Vec3 {
  const at = (k: number) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });
  let free = 0;
  let inside = 1;
  for (let i = 0; i < 12; i++) {
    const middle = (free + inside) / 2;
    if (under(beyond, at(middle))) inside = middle;
    else free = middle;
  }
  return at(free);
}

/** The aim line as the shot will be seen: off the map it ends on the ground there, or rolls along it. */
export function seenPreview(beyond: Beyond, preview: AimPreview): AimPreview {
  const { points } = preview;
  const first = points.findIndex((p) => under(beyond, p));
  if (first < 1) return preview;
  // Only a bomb goes on once the rules have it at level 0.
  const rolls = points.length > 1 && points[points.length - 2].y === 0;
  const seen = rolls ? points.map((p) => (under(beyond, p) ? { ...p, y: beyond.top(p.x, p.z) } : p))
    : [...points.slice(0, first), meet(beyond, points[first - 1], points[first])];
  return { ...preview, points: seen, landing: preview.landing && seen[seen.length - 1] };
}
