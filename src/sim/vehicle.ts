import { Block, MAP_D, MAP_W } from '../contract';
import type { Side, Terrain, VehicleId, VehicleState } from '../contract';
import { VEHICLES } from './data';
import { cellAt, COMPUTER_SPAWN_X, heightAt, PLAYER_SPAWN_X, SPAWN_Z } from './terrain';

export const START_ENERGY = 100;
const TURN_RATE = 8; // radians per second
const DRIVE_STEP = 0.1; // blocks per collision check
const START_PITCH = (15 * Math.PI) / 180;

export function createVehicle(side: Side, id: VehicleId, terrain: Terrain): VehicleState {
  const def = VEHICLES[id];
  const x = side === 'player' ? PLAYER_SPAWN_X : COMPUTER_SPAWN_X;
  const facing = side === 'player' ? Math.PI / 2 : -Math.PI / 2;
  return {
    side, id, x, z: SPAWN_Z, y: heightAt(terrain, x, SPAWN_Z),
    heading: facing, yaw: facing, pitch: START_PITCH,
    hp: def.maxHp, maxHp: def.maxHp,
    energy: START_ENERGY, speed: def.speed,
    wheelsHit: new Array<boolean>(def.wheels).fill(false),
    burnStacks: 0, burnTurnsLeft: 0, brokenDown: false,
  };
}

/** Brings height and speed in line with the ground, craters and wheel hits. */
export function refreshVehicle(v: VehicleState, terrain: Terrain): void {
  const cell = cellAt(v.x, v.z);
  const lostWheels = v.wheelsHit.filter(Boolean).length;
  v.y = terrain.height[cell];
  v.speed = Math.max(1, VEHICLES[v.id].speed - lostWheels - (terrain.crater[cell] ? 2 : 0));
}

function distanceToCell(x: number, z: number, cx: number, cz: number): number {
  const dx = Math.max(cx - x, 0, x - cx - 1);
  const dz = Math.max(cz - z, 0, z - cz - 1);
  return Math.hypot(dx, dz);
}

function canStand(v: VehicleState, other: VehicleState, terrain: Terrain, x: number, z: number): boolean {
  const r = VEHICLES[v.id].radius;
  if (x < r || x > MAP_W - r || z < r || z > MAP_D - r) return false;

  const centre = cellAt(x, z);
  if (terrain.kind[centre] === Block.Water || terrain.height[centre] > v.y + 1) return false;

  const gap = Math.hypot(x - other.x, z - other.z);
  if (gap < r + VEHICLES[other.id].radius && gap < Math.hypot(v.x - other.x, v.z - other.z)) return false;

  const level = terrain.height[centre];
  for (let cz = Math.floor(z - r); cz <= Math.floor(z + r); cz++) {
    for (let cx = Math.floor(x - r); cx <= Math.floor(x + r); cx++) {
      const distance = distanceToCell(x, z, cx, cz);
      const cell = cz * MAP_W + cx;
      if (distance >= r || cell >= terrain.height.length) continue;
      // A slope may rise one block per block of distance under the front of the hull.
      const blocked = terrain.kind[cell] === Block.Water
        || terrain.height[cell] > level + 1 + Math.floor(distance);
      // Already touching (the ground changed under it): only moving closer is refused.
      if (blocked && distance < distanceToCell(v.x, v.z, cx, cz)) return false;
    }
  }
  return true;
}

function turnTowards(from: number, to: number, maxTurn: number): number {
  const diff = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return Math.abs(diff) <= maxTurn ? to : from + Math.sign(diff) * maxTurn;
}

/** Drives for dt seconds towards (dx, dz), sliding along obstacles. Returns the distance covered. */
export function drive(
  v: VehicleState, other: VehicleState, terrain: Terrain, dx: number, dz: number, dt: number,
): number {
  const length = Math.hypot(dx, dz);
  if (!Number.isFinite(length) || length < 1e-3 || v.brokenDown || v.energy <= 0) return 0;

  const ux = dx / length;
  const uz = dz / length;
  v.heading = turnTowards(v.heading, Math.atan2(ux, uz), TURN_RATE * dt);

  let timeLeft = dt * Math.min(1, length);
  let covered = 0;
  while (timeLeft > 1e-9 && v.energy > 0) {
    const step = Math.min(DRIVE_STEP, v.speed * timeLeft, v.energy);
    timeLeft -= step / v.speed;
    const target = [[ux, uz], [ux, 0], [0, uz]]
      .map(([sx, sz]) => [v.x + sx * step, v.z + sz * step])
      .find(([x, z]) => (x !== v.x || z !== v.z) && canStand(v, other, terrain, x, z));
    if (!target) break;
    const moved = Math.hypot(target[0] - v.x, target[1] - v.z);
    [v.x, v.z] = target;
    v.energy = v.energy - moved < 1e-9 ? 0 : v.energy - moved;
    covered += moved;
    refreshVehicle(v, terrain);
  }
  return covered;
}
