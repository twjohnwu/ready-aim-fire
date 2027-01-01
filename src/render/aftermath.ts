// What a hit leaves burning: flames where a vehicle was struck, smoke and flame on a badly damaged
// vehicle, and small fires in a fresh crater. The fires themselves are in fires.ts; smoke goes into the
// effects' puffs. The Molotov's own fire is drawn by the vehicle and is left alone here.
import { MAP_W, type Side, type Terrain, type Vec3, type VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { Effects } from './effects';
import type { Fires } from './fires';

const HIT_FIRE_SECONDS = 4;
const CRATER_FIRE_SECONDS = 3;
/** A large crater burns in this many places at most. */
const PER_CRATER = 14;
const SMOKE_EVERY = 0.16;

export class Aftermath {
  private smokeIn = 0;

  constructor(private fx: Pick<Effects, 'haze'>, private fires: Fires) {}

  clear(): void {
    this.smokeIn = 0;
  }

  /** Vehicle `v` was struck at world point `at`: it burns there for a while. */
  hit(v: VehicleState, at: Vec3): void {
    this.fires.startOn(v, at, HIT_FIRE_SECONDS);
  }

  /** Nothing burns on this vehicle any more. */
  clearSide(side: Side): void {
    this.fires.clearSide(side);
  }

  /** Sets small fires on the crater cells among the changed ones. */
  crater(t: Terrain, cells: number[]): void {
    const stride = Math.max(1, Math.ceil(cells.length / PER_CRATER));
    for (let n = 0; n < cells.length; n += stride) {
      const i = cells[n];
      if (t.crater[i] !== 1) continue;
      const x = (i % MAP_W) + 0.3 + Math.random() * 0.4;
      const z = Math.floor(i / MAP_W) + 0.3 + Math.random() * 0.4;
      this.fires.start({ x, y: t.height[i], z }, CRATER_FIRE_SECONDS * (0.75 + Math.random() * 0.25));
    }
  }

  update(player: VehicleState, computer: VehicleState, dt: number, time: number): void {
    this.smokeIn -= dt;
    const smoke = this.smokeIn <= 0;
    if (smoke) this.smokeIn = SMOKE_EVERY;
    this.burn(player, dt, time, smoke);
    this.burn(computer, dt, time, smoke);
  }

  private burn(v: VehicleState, dt: number, time: number, smoke: boolean): void {
    const molotov = v.burnStacks > 0;
    this.fires.updateOn(v, dt, time, molotov);
    const share = v.hp / v.maxHp;
    if (share >= 0.5) return;
    // Off the turret, a little behind the middle.
    const top = v.y + VEHICLES[v.id].pivot[1] + 0.35;
    const x = v.x - Math.sin(v.heading) * 0.5;
    const z = v.z - Math.cos(v.heading) * 0.5;
    if (smoke) this.fx.haze(x, top + 0.2, z, 0.24, 0x8a8682, 1.4, 0.7, 1.1);
    if (share < 0.25 && !molotov) this.fires.flame(x, top, z, 0.24, 4, time, 7, 1);
  }
}
