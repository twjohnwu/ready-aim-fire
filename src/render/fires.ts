// Fires that burn for a while, on the ground and on the vehicles: whatever sets one starts it here. Their flames go into
// the glow mesh. The ground that the rules have burning is drawn by the hazards, the Molotov's own fire by the vehicle.
import type { Side, Vec3, VehicleState } from '../contract';
import type { Glow } from './glow';
import type { Frame, Part } from './part';

export const SITES_PER_VEHICLE = 3;
/** On the ground at once; the oldest gives way. */
export const MAX_FIRES = 32;
const FLAME = [0xffc23c, 0xff7a1e, 0xffe060, 0xff4a12];

interface Fire { x: number; y: number; z: number; left: number }

const unlit = (n: number): Fire[] => Array.from({ length: n }, () => ({ x: 0, y: 0, z: 0, left: 0 }));
const lit = (n: number, { left }: Fire) => n + (left > 0 ? 1 : 0);

export class Fires implements Part {
  /** In the vehicle's hull-local space. */
  private sites: Record<Side, Fire[]> = { player: unlit(SITES_PER_VEHICLE), computer: unlit(SITES_PER_VEHICLE) };
  private nextSite: Record<Side, number> = { player: 0, computer: 0 };
  private fires = unlit(MAX_FIRES);
  private nextFire = 0;

  constructor(private glow: Pick<Glow, 'cube'>) {}

  /** Burning places now, on both vehicles and on the ground. */
  get live(): number {
    return [...this.sites.player, ...this.sites.computer, ...this.fires].reduce(lit, 0);
  }

  clear(): void {
    this.clearSide('player');
    this.clearSide('computer');
    for (const f of this.fires) f.left = 0;
  }

  clearSide(side: Side): void {
    for (const s of this.sites[side]) s.left = 0;
  }

  /** A small fire on the ground at `at`. */
  start(at: Vec3, seconds: number): void {
    const f = this.fires[this.nextFire++ % MAX_FIRES];
    f.x = at.x;
    f.y = at.y;
    f.z = at.z;
    f.left = seconds;
  }

  /** One on vehicle `v`, at world point `at`: it goes where the vehicle goes. */
  startOn(v: VehicleState, at: Vec3, seconds: number): void {
    const s = this.sites[v.side][this.nextSite[v.side]++ % SITES_PER_VEHICLE];
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    const dx = at.x - v.x;
    const dz = at.z - v.z;
    s.x = dx * cos - dz * sin;
    s.y = at.y - v.y;
    s.z = dx * sin + dz * cos;
    s.left = seconds;
  }

  /** Those on the ground. */
  update({ secret, slow, time }: Frame): void {
    if (secret) return;
    for (let i = 0; i < MAX_FIRES; i++) {
      const f = this.fires[i];
      if (f.left <= 0) continue;
      f.left -= slow;
      this.flame(f.x, f.y + 0.1, f.z, 0.26, 3, time, i, Math.min(1, f.left));
    }
  }

  /** Those on vehicle `v`; `hidden`: they burn down unseen. */
  updateOn(v: VehicleState, dt: number, time: number, hidden: boolean): void {
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    const sites = this.sites[v.side];
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      if (s.left <= 0) continue;
      s.left -= dt;
      if (hidden) continue;
      this.flame(
        v.x + s.x * cos + s.z * sin, v.y + s.y, v.z - s.x * sin + s.z * cos,
        0.34, 6, time, i, Math.min(1, s.left),
      );
    }
  }

  /** Flickering cubes that rise from a point, for this frame only. */
  flame(
    x: number, y: number, z: number, size: number, n: number, time: number, seed: number, strength: number,
  ): void {
    for (let i = 0; i < n; i++) {
      const cycle = (time * (1.7 + (i % 3) * 0.3) + i * 0.37 + seed * 0.23) % 1;
      const a = i * 2.4 + seed;
      const spread = size * (0.3 + (i % 3) * 0.45) * (1 - cycle * 0.5);
      this.glow.cube(
        x + Math.sin(a) * spread, y + cycle * size * 3.2, z + Math.cos(a) * spread,
        size * (1 - cycle) + 0.05, FLAME[(i + seed) % FLAME.length], strength * (1 - cycle * 0.4),
        time * 3 + i,
      );
    }
  }
}
