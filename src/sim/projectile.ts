import { Block, GRAVITY, MAP_D, MAP_W, MUZZLE_SPEED } from '../contract';
import type { ProjectileState, ShellId, Side, Vec3, VehicleState } from '../contract';
import { direction, launchPoint, MAX_STEP, scale, traceBeam } from './ballistics';
import {
  applyDamage, BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE, blastVictims, dealDirect, igniteVehicle,
  isStopped, killChance, otherSide, reflectBeam, reflectsBeam,
} from './damage';
import type { Arena } from './damage';
import { hitPart } from './hit';
import type { PartHit } from './hit';
import { randInt } from './rng';
import { cellAt, digCrater, heightAt, inMap, isOpenGround, isSolid } from './terrain';
import { refreshVehicle } from './vehicle';

const DEG = Math.PI / 180;
const PELLET_YAW_SPREAD = 3 * DEG;
const PELLET_PITCH_SPREAD = 2 * DEG;

export const BOMB_FUSE = 6;
const LANDING_SPEED_KEPT = 0.35;
const WALL_BOUNCE = -0.25;
const HULL_BOUNCE = -0.15;
const HULL_SLIDE = 3; // blocks / s, sideways off a vehicle it fell on
const ROLL_FRICTION = 3; // blocks / s^2
const BOMB_RADIUS = 0.3;

const FIREBALLS = 4;
const FIREBALL_SCATTER = 6;
const FIREBALL_TIME = 0.9;
const FIREBALL_REACH = 1.5;

/** What the contract's ProjectileState does not carry. */
interface Payload {
  damage: number;
  /** Sides that already got their burn stack from this throw; shared by all its pellets and fireballs. */
  ignited: Set<Side>;
}

export class Projectiles {
  private nextId = 1;
  private payloads = new Map<number, Payload>();

  constructor(private readonly arena: Arena) {}

  fire(shooter: VehicleState, shell: ShellId): void {
    if (shell === 'beam') this.fireBeam(shooter);
    else this.launch(shooter, shell);
  }

  step(dt: number): void {
    const { state } = this.arena;
    for (const p of [...state.projectiles]) {
      if (state.phase === 'over') return;
      if (p.shell === 'bomb1910') this.stepBomb(p, dt);
      else this.stepShell(p, dt);
    }
  }

  private fireBeam(shooter: VehicleState): void {
    const { state, emit } = this.arena;
    const target = state[otherSide(shooter.side)];
    const from = launchPoint(shooter, target, state.terrain);
    const end = traceBeam(from, direction(shooter.yaw, shooter.pitch), state.terrain, target);
    const part = end.hit === 'vehicle' ? hitPart(target, end.pos) : null;
    const reflected = part !== null && reflectsBeam(target);
    emit({ type: 'fired', side: shooter.side, shell: 'beam', proc: false });
    emit({ type: 'beam', side: shooter.side, from, to: end.pos, result: reflected ? 'reflected' : end.hit });
    if (!part) return;
    if (reflected) reflectBeam(this.arena, shooter, target);
    else dealDirect(this.arena, target, part, { shell: 'beam', damage: BASE_DAMAGE.beam, proc: false, pos: end.pos });
  }

  private launch(shooter: VehicleState, shell: ShellId): void {
    const { state, rng, emit } = this.arena;
    const from = launchPoint(shooter, state[otherSide(shooter.side)], state.terrain);
    const split = shooter.id === 'mangonel' && shell !== 'bomb1910';
    const count = split ? randInt(rng, 4, 6) : 1;
    const ignited = new Set<Side>();
    const chance = killChance(shooter.id, shell);
    let anyProc = false;
    for (let i = 0; i < count; i++) {
      const yaw = shooter.yaw + (split ? (rng() * 2 - 1) * PELLET_YAW_SPREAD : 0);
      const pitch = shooter.pitch + (split ? (rng() * 2 - 1) * PELLET_PITCH_SPREAD : 0);
      const proc = chance > 0 && rng() < chance;
      anyProc ||= proc;
      this.add({
        owner: shooter.side, shell, pos: { ...from }, vel: scale(direction(yaw, pitch), MUZZLE_SPEED),
        proc, fuse: shell === 'bomb1910' ? BOMB_FUSE : 0, rolling: false, fragment: false,
      }, { damage: BASE_DAMAGE[shell] / count, ignited });
    }
    emit({ type: 'fired', side: shooter.side, shell, proc: anyProc });
  }

  private add(p: Omit<ProjectileState, 'id'>, payload: Payload): void {
    const id = this.nextId++;
    this.arena.state.projectiles.push({ id, ...p });
    this.payloads.set(id, payload);
  }

  /** Takes the projectile out of play and hands back its payload. */
  private remove(p: ProjectileState): Payload {
    const { projectiles } = this.arena.state;
    projectiles.splice(projectiles.indexOf(p), 1);
    const payload = this.payloads.get(p.id);
    if (!payload) throw new Error(`projectile ${p.id} has no payload`);
    this.payloads.delete(p.id);
    return payload;
  }

  private stepShell(p: ProjectileState, dt: number): void {
    const { state } = this.arena;
    const target = state[otherSide(p.owner)];
    let left = dt;
    while (left > 1e-9) {
      const before = { ...p.pos };
      left -= moveInAir(p, left);
      const part = p.fragment ? null : hitPart(target, p.pos);
      if (part) return this.hitVehicle(p, target, part, before);
      if (isSolid(state.terrain, p.pos.x, p.pos.y, p.pos.z)) {
        return p.fragment ? this.landFireball(p, before) : this.hitTerrain(p, before);
      }
      if (p.pos.y < 0) {
        this.remove(p);
        return;
      }
    }
  }

  private hitVehicle(p: ProjectileState, target: VehicleState, part: PartHit, before: Vec3): void {
    const payload = this.remove(p);
    if (isStopped(this.arena, target, p.shell)) return;
    this.arena.emit({ type: 'impact', pos: p.pos, shell: p.shell, on: 'vehicle', radius: BLAST_RADIUS[p.shell] });
    dealDirect(this.arena, target, part, { shell: p.shell, damage: payload.damage, proc: p.proc, pos: p.pos });
    this.blast(p, payload.damage, target);
    if (p.shell === 'molotov') {
      this.ignite(target, payload);
      this.shatter(p, before, payload);
    }
  }

  private hitTerrain(p: ProjectileState, before: Vec3): void {
    const { state, world, emit } = this.arena;
    const payload = this.remove(p);
    emit({ type: 'impact', pos: before, shell: p.shell, on: 'ground', radius: BLAST_RADIUS[p.shell] });
    const victims = blastVictims(state, p.owner, before, BLAST_RADIUS[p.shell], null);
    const digs = p.shell === 'shell' || p.shell === 'boulder';
    if (digs && isOpenGround(world, p.pos.x, p.pos.z)) this.dig(p.pos, false);
    for (const v of victims) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast');
    if (p.shell === 'molotov') this.shatter(p, before, payload);
  }

  private blast(p: ProjectileState, damage: number, directlyHit: VehicleState | null): void {
    const { state } = this.arena;
    for (const v of blastVictims(state, p.owner, p.pos, BLAST_RADIUS[p.shell], directlyHit)) {
      applyDamage(this.arena, v, damage * BLAST_SHARE, 'blast');
    }
  }

  private dig(pos: Vec3, large: boolean): void {
    const { state, world, emit } = this.arena;
    const cells = digCrater(world, pos.x, pos.z, large);
    if (cells.length === 0) return;
    refreshVehicle(state.player, state.terrain);
    refreshVehicle(state.computer, state.terrain);
    emit({ type: 'terrainChanged', cells });
  }

  private ignite(v: VehicleState, payload: Payload): void {
    if (payload.ignited.has(v.side)) return;
    payload.ignited.add(v.side);
    igniteVehicle(this.arena, v);
  }

  private shatter(p: ProjectileState, from: Vec3, payload: Payload): void {
    const { state, rng } = this.arena;
    if (state.phase === 'over') return;
    for (let i = 0; i < FIREBALLS; i++) {
      const angle = rng() * Math.PI * 2;
      const distance = FIREBALL_SCATTER * Math.sqrt(rng());
      const x = clamp(from.x + Math.cos(angle) * distance, 0.1, MAP_W - 0.1);
      const z = clamp(from.z + Math.sin(angle) * distance, 0.1, MAP_D - 0.1);
      const rise = heightAt(state.terrain, x, z) - from.y;
      this.add({
        owner: p.owner, shell: 'molotov', pos: { ...from },
        vel: {
          x: (x - from.x) / FIREBALL_TIME,
          y: rise / FIREBALL_TIME + (GRAVITY * FIREBALL_TIME) / 2,
          z: (z - from.z) / FIREBALL_TIME,
        },
        proc: false, fuse: 0, rolling: false, fragment: true,
      }, payload);
    }
  }

  private landFireball(p: ProjectileState, pos: Vec3): void {
    const { state, emit } = this.arena;
    const payload = this.remove(p);
    emit({ type: 'impact', pos, shell: 'molotov', on: 'ground', radius: FIREBALL_REACH });
    for (const v of blastVictims(state, p.owner, pos, FIREBALL_REACH, null)) this.ignite(v, payload);
  }

  private stepBomb(p: ProjectileState, dt: number): void {
    let left = dt;
    while (left > 1e-9) {
      const before = { ...p.pos };
      const used = Math.min(p.rolling ? this.roll(p, left) : this.flyBomb(p, left, before), left);
      left -= used;
      p.fuse -= used;
      if (p.fuse <= 1e-9) return this.explodeBomb(p);
      if (p.pos.y < 0) {
        this.remove(p);
        return;
      }
    }
  }

  private flyBomb(p: ProjectileState, limit: number, before: Vec3): number {
    const { state } = this.arena;
    const target = state[otherSide(p.owner)];
    const used = moveInAir(p, Math.min(limit, p.fuse));
    if (hitPart(target, p.pos)) {
      const away = Math.atan2(before.x - target.x, before.z - target.z);
      p.vel = scale(direction(away, 0), HULL_SLIDE);
      const aside = { x: before.x + p.vel.x * used, y: before.y, z: before.z + p.vel.z * used };
      p.pos = isSolid(state.terrain, aside.x, aside.y, aside.z) ? before : aside;
    } else if (isSolid(state.terrain, p.pos.x, p.pos.y, p.pos.z)) {
      const top = heightAt(state.terrain, p.pos.x, p.pos.z);
      if (before.y >= top) {
        p.pos.y = top;
        p.rolling = true;
        p.vel = { x: p.vel.x * LANDING_SPEED_KEPT, y: 0, z: p.vel.z * LANDING_SPEED_KEPT };
      } else {
        p.pos = before;
        p.vel = { x: p.vel.x * WALL_BOUNCE, y: p.vel.y, z: p.vel.z * WALL_BOUNCE };
      }
    }
    return used;
  }

  private roll(p: ProjectileState, limit: number): number {
    const { state } = this.arena;
    const target = state[otherSide(p.owner)];
    const speed = Math.hypot(p.vel.x, p.vel.z);
    const used = Math.min(limit, p.fuse, MAX_STEP / Math.max(1, speed));
    if (speed === 0) return used;

    const x = p.pos.x + p.vel.x * used;
    const z = p.pos.z + p.vel.z * used;
    const top = heightAt(state.terrain, x, z);
    const touches = (px: number, pz: number) =>
      hitPart(target, { x: px, y: p.pos.y + BOMB_RADIUS, z: pz }) !== null;
    if (!inMap(x, z)) {
      p.vel = { x: 0, y: 0, z: 0 };
    } else if (top > p.pos.y) {
      p.vel = scale(p.vel, WALL_BOUNCE);
    } else if (touches(x, z) && !touches(p.pos.x, p.pos.z)) {
      p.vel = scale(p.vel, HULL_BOUNCE);
    } else {
      p.pos = { x, y: top, z };
      const sinks = state.terrain.kind[cellAt(x, z)] === Block.Water;
      p.vel = scale(p.vel, sinks ? 0 : Math.max(0, speed - ROLL_FRICTION * used) / speed);
    }
    return used;
  }

  private explodeBomb(p: ProjectileState): void {
    const { state, emit } = this.arena;
    const radius = BLAST_RADIUS.bomb1910;
    this.remove(p);
    emit({ type: 'impact', pos: p.pos, shell: p.shell, on: 'ground', radius });
    const victims = blastVictims(state, p.owner, p.pos, radius, null);
    if (p.pos.y - heightAt(state.terrain, p.pos.x, p.pos.z) <= radius) this.dig(p.pos, true);
    for (const v of victims) applyDamage(this.arena, v, BASE_DAMAGE.bomb1910 * BLAST_SHARE, 'blast');
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Moves one collision step along the parabola and returns the time used. */
function moveInAir(p: ProjectileState, limit: number): number {
  const speed = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
  const h = Math.min(limit, MAX_STEP / (speed + 1));
  p.pos = {
    x: p.pos.x + p.vel.x * h,
    y: p.pos.y + p.vel.y * h - (GRAVITY * h * h) / 2,
    z: p.pos.z + p.vel.z * h,
  };
  p.vel = { x: p.vel.x, y: p.vel.y - GRAVITY * h, z: p.vel.z };
  return h;
}
