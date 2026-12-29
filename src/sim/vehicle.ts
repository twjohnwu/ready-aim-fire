import { Block, MAP_D, MAP_W } from '../contract';
import type { Side, Terrain, VehicleId, VehicleState } from '../contract';
import { VEHICLES } from './data';
import { isApart, isBarred, isTooLow, levelAt } from './deck';
import { cellAt, heightAt, startsOf } from './terrain';
import * as trig from './trig';

export const START_ENERGY = 100;
/** Shield soldiers: they can throw a beam back. */
export const HAS_SHIELD: ReadonlySet<VehicleId> = new Set<VehicleId>(['ballista', 'mangonel', 'trebuchet']);
const TURN_RATE = 8; // radians per second
const DRIVE_STEP = 0.1; // blocks per collision check
const START_PITCH = (15 * Math.PI) / 180;
// Effects of damaged wheel or track zones, by where the zone sits on the hull.
export const DRIFT_PER_ZONE = (12 * Math.PI) / 180;
export const MAX_DRIFT = (24 * Math.PI) / 180;
export const FRONT_TURN_FACTOR = 0.6; // per damaged front zone
export const REAR_COST_FACTOR = 1.25; // per damaged rear zone
export const WHEEL_SLOWDOWN = 1; // speed lost per damaged zone
const END_SPREAD = 0.5; // zones closer together than this in z have no front or rear
/** Speed lost while the vehicle stands in a crater. */
export const CRATER_SLOWDOWN = 2;
export const MIN_SPEED = 1;

export interface WheelZone {
  side: 'left' | 'right' | null;
  end: 'front' | 'rear' | null;
}

/** Forward is +z and the driver's right is -x (yaw 0 looks along +z, y up), so left is +x. */
export function wheelZone(id: VehicleId, index: number): WheelZone {
  const zones = VEHICLES[id].parts.filter((part) => part.role === 'wheel');
  const zs = zones.map((part) => part.center[2]);
  const part = zones.find((zone) => zone.wheel === index);
  if (!part) return { side: null, end: null };
  const [x, , z] = part.center;
  const hasEnds = Math.max(...zs) - Math.min(...zs) > END_SPREAD;
  return {
    side: x > 0 ? 'left' : x < 0 ? 'right' : null,
    end: !hasEnds ? null : z > 0 ? 'front' : z < 0 ? 'rear' : null,
  };
}

/** The damaged zones, each with the index of its wheel. */
function lostZones(v: VehicleState): (WheelZone & { wheel: number })[] {
  return v.wheelsHit.flatMap((hit, wheel) => (hit ? [{ wheel, ...wheelZone(v.id, wheel) }] : []));
}

/** drift is added to the travel yaw (positive is to the left). */
function wheelEffects(v: VehicleState): { drift: number; turnRate: number; energyPerBlock: number } {
  const lost = lostZones(v);
  const count = (test: (zone: WheelZone) => boolean) => lost.filter(test).length;
  const pull = count((zone) => zone.side === 'left') - count((zone) => zone.side === 'right');
  return {
    drift: Math.max(-MAX_DRIFT, Math.min(MAX_DRIFT, pull * DRIFT_PER_ZONE)),
    turnRate: TURN_RATE * trig.power(FRONT_TURN_FACTOR, count((zone) => zone.end === 'front')),
    energyPerBlock: trig.power(REAR_COST_FACTOR, count((zone) => zone.end === 'rear')),
  };
}

/** At its side's start, facing the other one. */
export function createVehicle(side: Side, id: VehicleId, terrain: Terrain, starts = startsOf({})): VehicleState {
  const def = VEHICLES[id];
  const { x, z } = starts[side];
  const foe = starts[side === 'player' ? 'computer' : 'player'];
  const facing = trig.atan2(foe.x - x, foe.z - z);
  return {
    side, id, x, z, y: heightAt(terrain, x, z),
    heading: facing, yaw: facing, pitch: START_PITCH,
    hp: def.maxHp, maxHp: def.maxHp,
    energy: START_ENERGY, speed: def.speed,
    wheelsHit: new Array<boolean>(def.wheels).fill(false),
    burnStacks: 0, burnTurnsLeft: 0, brokenDown: false, pushed: false, paralysis: null,
    shieldTurns: HAS_SHIELD.has(id) ? 0 : null,
  };
}

/** The input that makes the vehicle travel along this yaw although its damaged side pulls. */
export function steerFor(v: VehicleState, yaw: number): { x: number; z: number } {
  const { drift } = wheelEffects(v);
  return { x: trig.sin(yaw - drift), z: trig.cos(yaw - drift) };
}

function craterSlowdown(v: VehicleState, terrain: Terrain): number {
  return v.deck === undefined && terrain.crater[cellAt(v.x, v.z)] ? CRATER_SLOWDOWN : 0;
}

function speedOf(v: VehicleState, terrain: Terrain): number {
  const lostWheels = v.wheelsHit.filter(Boolean).length;
  return Math.max(MIN_SPEED, VEHICLES[v.id].speed - lostWheels * WHEEL_SLOWDOWN - craterSlowdown(v, terrain));
}

/** Brings height and speed in line with the ground or the deck that it is on, craters and wheel hits. */
export function refreshVehicle(v: VehicleState, terrain: Terrain): void {
  const { y, deck } = levelAt(terrain, cellAt(v.x, v.z), v);
  v.y = y;
  if (deck === undefined) delete v.deck; // and not a value of its own: a match without decks is told apart by nothing
  else v.deck = deck;
  v.speed = speedOf(v, terrain);
}

/** Puts it on the ground of this place, off any deck, whatever height it comes from, and also where a deck hangs over that. */
export function setDown(v: VehicleState, terrain: Terrain, { x, z }: { x: number; z: number }): void {
  delete v.deck;
  Object.assign(v, { x, z, y: heightAt(terrain, x, z) });
  refreshVehicle(v, terrain);
}

/** How a vehicle moves as it now stands, for what is shown of it. */
export interface Movement {
  speed: number;
  /** The speed with nothing lost and on level ground. */
  baseSpeed: number;
  lost: (WheelZone & { wheel: number })[];
  /** 1: pulls to the left, -1: to the right, 0: straight. */
  pull: number;
  /** Share of the full turn rate. */
  turnFactor: number;
  /** Energy spent per block. */
  energyFactor: number;
  /** What the crater it stands in takes off the speed (the floor of MIN_SPEED aside), 0 outside one. */
  craterSlowdown: number;
}

export function movementOf(v: VehicleState, terrain: Terrain): Movement {
  const { drift, turnRate, energyPerBlock } = wheelEffects(v);
  return {
    speed: speedOf(v, terrain),
    baseSpeed: VEHICLES[v.id].speed,
    lost: lostZones(v),
    pull: Math.sign(drift),
    turnFactor: turnRate / TURN_RATE,
    energyFactor: energyPerBlock,
    craterSlowdown: craterSlowdown(v, terrain),
  };
}

export function distanceToCell(x: number, z: number, cx: number, cz: number): number {
  const dx = Math.max(cx - x, 0, x - cx - 1);
  const dz = Math.max(cz - z, 0, z - cz - 1);
  return trig.hypot(dx, dz);
}

/** Whether any of its hull is over one of these cells. */
export const isHullOver = ({ id, x, z }: Pick<VehicleState, 'id' | 'x' | 'z'>, cells: readonly number[]): boolean => (
  cells.some((cell) => distanceToCell(x, z, cell % MAP_W, Math.floor(cell / MAP_W)) < VEHICLES[id].radius)
);

export function canStand(v: VehicleState, other: VehicleState, terrain: Terrain, walls: readonly number[], x: number, z: number): boolean {
  const r = VEHICLES[v.id].radius;
  if (x < r || x > MAP_W - r || z < r || z > MAP_D - r) return false;

  const centre = cellAt(x, z);
  const { y: level, deck } = levelAt(terrain, centre, v);
  if (terrain.kind[centre] === Block.Water || walls.includes(centre) || level > v.y + 1) return false;
  if (v.deck !== undefined && level < v.y - 1) return false; // there is a rail

  const gap = trig.hypot(x - other.x, z - other.z);
  if (gap < r + VEHICLES[other.id].radius && gap < trig.hypot(v.x - other.x, v.z - other.z) && !isApart({ y: level, deck }, other)) return false;

  const { height, kind, roof } = terrain;
  for (let cz = Math.floor(z - r); cz <= Math.floor(z + r); cz++) {
    for (let cx = Math.floor(x - r); cx <= Math.floor(x + r); cx++) {
      const cell = cz * MAP_W + cx;
      if (cell >= height.length) continue;
      // As flat as where it stands, and with nothing over it: so are most, and none of those is in its way.
      if (height[cell] === level && kind[cell] !== Block.Water && walls.length === 0 && (roof === undefined || roof.top[cell] === 0)) continue;
      const distance = distanceToCell(x, z, cx, cz);
      if (distance >= r) continue;
      // A slope may rise one block per block of distance under the front of the hull.
      const rise = 1 + Math.floor(distance);
      const blocked = terrain.kind[cell] === Block.Water || walls.includes(cell) || isBarred(terrain, cell, level, rise, deck !== undefined);
      const isTight = isTooLow(terrain, cell, level, rise);
      if (isTight && !isTooLow(terrain, cell, v.y, rise)) return false; // it had room where it was, and would climb out of that
      // Already touching (the ground changed under it): only moving closer is refused.
      if ((blocked || isTight) && distance < distanceToCell(v.x, v.z, cx, cz)) return false;
    }
  }
  return true;
}

function turnTowards(from: number, to: number, maxTurn: number): number {
  const diff = trig.atan2(trig.sin(to - from), trig.cos(to - from));
  return Math.abs(diff) <= maxTurn ? to : from + Math.sign(diff) * maxTurn;
}

/**
 * Drives for dt seconds towards (dx, dz), sliding along obstacles. Returns the distance covered; adds to `way` each place
 * that it has gone straight to. It climbs none of the `walls`, cells of upright halves of a drawbridge, however low they are.
 * With any of its hull over `deck`, the cells of a ferry, it spends no energy; it stops as soon as it has come over that.
 */
export function drive(
  v: VehicleState, other: VehicleState, terrain: Terrain, dx: number, dz: number, dt: number,
  way?: { x: number; z: number }[], walls: readonly number[] = [], deck: readonly number[] = [],
): number {
  const length = trig.hypot(dx, dz);
  if (!Number.isFinite(length) || length < 1e-3 || v.brokenDown || v.paralysis === 'paralysed') return 0;
  let isFree = isHullOver(v, deck);
  if (v.energy <= 0 && !isFree) return 0;

  // A damaged side pulls the travel direction that way, and the hull follows it.
  const { drift, turnRate, energyPerBlock } = wheelEffects(v);
  const ux = (dx * trig.cos(drift) + dz * trig.sin(drift)) / length;
  const uz = (dz * trig.cos(drift) - dx * trig.sin(drift)) / length;
  v.heading = turnTowards(v.heading, trig.atan2(ux, uz), turnRate * dt);

  let timeLeft = dt * Math.min(1, length);
  let covered = 0;
  while (timeLeft > 1e-9 && (isFree || v.energy > 0)) {
    const step = Math.min(DRIVE_STEP, v.speed * timeLeft, isFree ? Infinity : v.energy / energyPerBlock);
    timeLeft -= step / v.speed;
    const target = [[ux, uz], [ux, 0], [0, uz]]
      .map(([sx, sz]) => [v.x + sx * step, v.z + sz * step])
      .find(([x, z]) => (x !== v.x || z !== v.z) && canStand(v, other, terrain, walls, x, z));
    if (!target) break;
    const moved = trig.hypot(target[0] - v.x, target[1] - v.z);
    [v.x, v.z] = target;
    way?.push({ x: v.x, z: v.z });
    const spent = isFree ? 0 : moved * energyPerBlock;
    v.energy = v.energy - spent < 1e-9 ? 0 : v.energy - spent;
    covered += moved;
    refreshVehicle(v, terrain);
    const isOver = isHullOver(v, deck);
    if (isOver && !isFree) break;
    isFree = isOver;
  }
  return covered;
}
