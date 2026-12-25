// What a hit leaves burning: flames where a vehicle was struck, smoke and flame on a badly damaged
// vehicle, and small fires in a fresh crater. Flames go into the glow mesh, smoke into the effects'
// puffs. The Molotov's own fire is drawn by the vehicle and is left alone here.
import { MAP_W, type Side, type Terrain, type Vec3, type VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { Effects } from './effects';

const HIT_FIRE_SECONDS = 4;
const CRATER_FIRE_SECONDS = 3;
export const SITES_PER_VEHICLE = 3;
export const MAX_CRATER_FIRES = 32;
/** A large crater burns in this many places at most. */
const PER_CRATER = 14;
const SMOKE_EVERY = 0.16;
const FLAME = [0xffc23c, 0xff7a1e, 0xffe060, 0xff4a12];

/** A burning spot in the vehicle's hull-local space. */
interface Site { x: number; y: number; z: number; left: number }
interface Fire { x: number; y: number; z: number; left: number }

export class Aftermath {
  private sites: Record<Side, Site[]> = { player: [], computer: [] };
  private nextSite: Record<Side, number> = { player: 0, computer: 0 };
  private fires: Fire[] = [];
  private nextFire = 0;
  private smokeIn = 0;

  constructor(private fx: Effects) {
    for (const list of [this.sites.player, this.sites.computer]) {
      for (let i = 0; i < SITES_PER_VEHICLE; i++) list.push({ x: 0, y: 0, z: 0, left: 0 });
    }
    for (let i = 0; i < MAX_CRATER_FIRES; i++) this.fires.push({ x: 0, y: 0, z: 0, left: 0 });
  }

  /** Burning places now, on both vehicles and in craters. */
  get live(): number {
    const lit = (n: number, s: { left: number }) => n + (s.left > 0 ? 1 : 0);
    return this.sites.player.reduce(lit, 0) + this.sites.computer.reduce(lit, 0) + this.fires.reduce(lit, 0);
  }

  clear(): void {
    this.clearSide('player');
    this.clearSide('computer');
    for (const f of this.fires) f.left = 0;
    this.smokeIn = 0;
  }

  clearSide(side: Side): void {
    for (const s of this.sites[side]) s.left = 0;
  }

  /** Vehicle `v` was struck at world point `at`: it burns there for a while. */
  hit(v: VehicleState, at: Vec3): void {
    const s = this.sites[v.side][this.nextSite[v.side]++ % SITES_PER_VEHICLE];
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    const dx = at.x - v.x;
    const dz = at.z - v.z;
    s.x = dx * cos - dz * sin;
    s.y = at.y - v.y;
    s.z = dx * sin + dz * cos;
    s.left = HIT_FIRE_SECONDS;
  }

  /** Sets small fires on the crater cells among the changed ones. */
  crater(t: Terrain, cells: number[]): void {
    const stride = Math.max(1, Math.ceil(cells.length / PER_CRATER));
    for (let n = 0; n < cells.length; n += stride) {
      const i = cells[n];
      if (t.crater[i] !== 1) continue;
      const f = this.fires[this.nextFire++ % MAX_CRATER_FIRES];
      f.x = (i % MAP_W) + 0.3 + Math.random() * 0.4;
      f.z = Math.floor(i / MAP_W) + 0.3 + Math.random() * 0.4;
      f.y = t.height[i];
      f.left = CRATER_FIRE_SECONDS * (0.75 + Math.random() * 0.25);
    }
  }

  update(player: VehicleState, computer: VehicleState, dt: number, time: number): void {
    this.smokeIn -= dt;
    const smoke = this.smokeIn <= 0;
    if (smoke) this.smokeIn = SMOKE_EVERY;
    this.burn(player, dt, time, smoke);
    this.burn(computer, dt, time, smoke);
    for (let i = 0; i < MAX_CRATER_FIRES; i++) {
      const f = this.fires[i];
      if (f.left <= 0) continue;
      f.left -= dt;
      this.flame(f.x, f.y + 0.1, f.z, 0.26, 3, time, i, Math.min(1, f.left));
    }
  }

  private burn(v: VehicleState, dt: number, time: number, smoke: boolean): void {
    const molotov = v.burnStacks > 0;
    const sin = Math.sin(v.heading);
    const cos = Math.cos(v.heading);
    const sites = this.sites[v.side];
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      if (s.left <= 0) continue;
      s.left -= dt;
      if (molotov) continue;
      this.flame(
        v.x + s.x * cos + s.z * sin, v.y + s.y, v.z - s.x * sin + s.z * cos,
        0.34, 6, time, i, Math.min(1, s.left),
      );
    }
    const share = v.hp / v.maxHp;
    if (share >= 0.5) return;
    // Off the turret, a little behind the middle.
    const top = v.y + VEHICLES[v.id].pivot[1] + 0.35;
    const x = v.x - sin * 0.5;
    const z = v.z - cos * 0.5;
    if (smoke) this.fx.haze(x, top + 0.2, z, 0.24, 0x8a8682, 1.4, 0.7, 1.1);
    if (share < 0.25 && !molotov) this.flame(x, top, z, 0.24, 4, time, 7, 1);
  }

  /** Flickering cubes that rise from a point. */
  private flame(
    x: number, y: number, z: number, size: number, n: number, time: number, seed: number, strength: number,
  ): void {
    for (let i = 0; i < n; i++) {
      const cycle = (time * (1.7 + (i % 3) * 0.3) + i * 0.37 + seed * 0.23) % 1;
      const a = i * 2.4 + seed;
      const spread = size * (0.3 + (i % 3) * 0.45) * (1 - cycle * 0.5);
      this.fx.glow.cube(
        x + Math.sin(a) * spread, y + cycle * size * 3.2, z + Math.cos(a) * spread,
        size * (1 - cycle) + 0.05, FLAME[(i + seed) % FLAME.length], strength * (1 - cycle * 0.4),
        time * 3 + i,
      );
    }
  }
}
