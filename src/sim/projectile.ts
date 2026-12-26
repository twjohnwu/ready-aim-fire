import { Block, GRAVITY, MAP_D, MAP_W, MUZZLE_SPEED } from '../contract';
import type { MatchState, ProjectileState, ShellId, Side, SimEvent, Terrain, Vec3, VehicleState } from '../contract';
import { direction, launchPoint, MAX_STEP, scale, traceBeam } from './ballistics';
import { blastBuildings, rubbleRng } from './collapse';
import {
  applyDamage, BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE, blastVictims, damageBatch, dealDirect, igniteVehicle,
  isStopped, killChance, otherSide, reflectBeam, reflectsBeam,
} from './damage';
import type { Arena } from './damage';
import { hitPart } from './hit';
import type { PartHit } from './hit';
import { randInt } from './rng';
import { cellAt, digCrater, fellTrees, heightAt, inMap, isOpenGround, isSolid } from './terrain';
import type { Building } from './terrain';
import * as trig from './trig';
import { refreshVehicle } from './vehicle';

const DEG = Math.PI / 180;
const PELLET_YAW_SPREAD = 3 * DEG;
const PELLET_PITCH_SPREAD = 2 * DEG;
const PELLETS_MAX = 6;

export const BOMB_FUSE = 6;
const BOMB_TICK = 1 / 60;
const LANDING_SPEED_KEPT = 0.35;
const WALL_BOUNCE = -0.25;
const HULL_BOUNCE = -0.15;
const HULL_SLIDE = 3; // blocks / s, sideways off a vehicle it fell on
const ROLL_FRICTION = 3; // blocks / s^2
const BOMB_RADIUS = 0.3;

const FIREBALLS = 4;
/** In the air at once: every pellet of a throw can break up into fireballs. */
export const SHOTS_MAX = PELLETS_MAX * FIREBALLS;
const FIREBALL_SCATTER = 6;
const FIREBALL_TIME = 0.9;
const FIREBALL_REACH = 1.5;

/** What the contract's ProjectileState does not carry. */
interface Payload {
  damage: number;
  /** Sides that already got their burn stack from this throw; shared by all its pellets and fireballs. */
  ignited: Set<Side>;
  /** bomb1910 only. */
  track?: BombTrack;
}

type Moving = Pick<ProjectileState, 'pos' | 'vel'>;
type BombBody = Moving & Pick<ProjectileState, 'fuse' | 'rolling'>;

/** The 1910 shell moves in fixed ticks, so neither the frame rate nor the preview changes its path. */
interface BombTrack {
  body: BombBody;
  /** Position one tick before the body's. */
  from: Vec3;
}

/** What has to be kept besides the match's state to go on with the shots in the air. */
export interface ShotsRecord {
  nextId: number;
  /** The sides already set on fire, one list for each throw; a payload names its throw by index. */
  throws: Side[][];
  payloads: { id: number; damage: number; throw: number; track?: BombTrack }[];
}

/** Where the shots in the air will be if they hit no vehicle, counted in steps of `dt` from now on. */
export interface Forecast {
  dt: number;
  /** For each step until the last one is down, the places at which a vehicle in the way would be hit. */
  passes: Vec3[][];
  /** `radius` is that of the blast, 0 for a shell without one. */
  impacts: { step: number; pos: Vec3; radius: number }[];
}

const FORECAST_STEPS = 1200; // 20 s; no shot is in the air for half as long

export class Projectiles {
  private nextId = 1;
  private payloads = new Map<number, Payload>();

  /** The seed of the match is for draws that must not use up rolls of its generator. */
  constructor(
    private readonly arena: Arena, private readonly buildings: Building[], private readonly seed: number,
  ) {}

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

  save(): ShotsRecord {
    const throws = [...new Set([...this.payloads.values()].map((payload) => payload.ignited))];
    return {
      nextId: this.nextId,
      throws: throws.map((sides) => [...sides].sort()),
      payloads: [...this.payloads].map(([id, { damage, ignited, track }]) => ({
        id, damage, throw: throws.indexOf(ignited), ...(track && { track }),
      })),
    };
  }

  /** `record` must be a copy of its own: the shots go on in it. */
  load({ nextId, throws, payloads }: ShotsRecord): void {
    const ignited = throws.map((sides) => new Set(sides));
    this.nextId = nextId;
    this.payloads = new Map(payloads.map((p) => [p.id, { damage: p.damage, ignited: ignited[p.throw], track: p.track }]));
  }

  /**
   * Flies the shots now in the air to their end in a copy of the match, `dt` at a time. The match stays as it
   * is, and none of its rolls are used or looked at: what a Molotov scatters where it breaks is left out.
   */
  forecast(dt: number): Forecast {
    const { state, world } = this.arena;
    const { height, kind, crater } = state.terrain;
    const terrain = { height: height.slice(), kind: kind.slice(), crater: crater.slice() };
    const gone = { x: -1000, hp: Infinity };
    const copy: MatchState = {
      ...state, terrain, projectiles: state.projectiles.map((p) => ({ ...p })),
      player: { ...state.player, ...gone }, computer: { ...state.computer, ...gone },
    };
    const result: Forecast = { dt, passes: [], impacts: [] };
    const emit = (event: SimEvent) => {
      if (event.type === 'impact') result.impacts.push({ step: result.passes.length - 1, pos: event.pos, radius: BLAST_RADIUS[event.shell] });
    };
    // Without the buildings: only the one 1910 shell can bring them down, and nothing flies after it.
    const flight = new Projectiles({ state: copy, world: { terrain, ground: world.ground }, rng: () => 0, emit }, [], this.seed);
    const shots = this.save();
    flight.load({
      ...shots,
      payloads: shots.payloads.map((p) => (p.track ? { ...p, track: { ...p.track, body: { ...p.track.body } } } : p)),
    });
    while (copy.projectiles.length > 0 && result.passes.length < FORECAST_STEPS) {
      result.passes.push(copy.projectiles.flatMap((p) => placesPassed(p, dt, terrain)));
      flight.step(dt);
      copy.projectiles = copy.projectiles.filter((p) => !p.fragment);
    }
    return result;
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
    if (end.hit === 'terrain') this.fell(end.pos, 0, end.pos);
    if (!part) return;
    if (reflected) reflectBeam(this.arena, shooter, target);
    else dealDirect(this.arena, target, part, { shell: 'beam', damage: BASE_DAMAGE.beam, proc: false, pos: end.pos });
  }

  private launch(shooter: VehicleState, shell: ShellId): void {
    const { state, rng, emit } = this.arena;
    const from = launchPoint(shooter, state[otherSide(shooter.side)], state.terrain);
    const split = shooter.id === 'mangonel' && shell !== 'bomb1910';
    const count = split ? randInt(rng, 4, PELLETS_MAX) : 1;
    const ignited = new Set<Side>();
    const chance = killChance(shooter.id, shell);
    const bomb = shell === 'bomb1910';
    let anyProc = false;
    for (let i = 0; i < count; i++) {
      const yaw = shooter.yaw + (split ? (rng() * 2 - 1) * PELLET_YAW_SPREAD : 0);
      const pitch = shooter.pitch + (split ? (rng() * 2 - 1) * PELLET_PITCH_SPREAD : 0);
      const proc = chance > 0 && rng() < chance;
      anyProc ||= proc;
      const vel = scale(direction(yaw, pitch), MUZZLE_SPEED);
      this.add({
        owner: shooter.side, shell, pos: { ...from }, vel,
        proc, fuse: bomb ? BOMB_FUSE : 0, rolling: false, fragment: false,
      }, {
        damage: BASE_DAMAGE[shell] / count, ignited, track: bomb ? { body: newBomb(from, vel), from } : undefined,
      });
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
    this.fell(p.pos, BLAST_RADIUS[p.shell]);
    damageBatch(this.arena, () => {
      dealDirect(this.arena, target, part, { shell: p.shell, damage: payload.damage, proc: p.proc, pos: p.pos });
      this.blast(p, payload.damage, target);
    });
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
    this.fell(before, BLAST_RADIUS[p.shell], p.pos);
    damageBatch(this.arena, () => {
      for (const v of victims) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast');
    });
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
    // Only the large crater takes structures away.
    const { crater, fallen } = large
      ? blastBuildings(world, this.buildings, pos, [state.player, state.computer], rubbleRng(this.seed, state.turnNumber))
      : { crater: digCrater(world, pos.x, pos.z, false), fallen: [] };
    this.changed([...crater, ...fallen.flat()]);
    for (const cells of fallen) emit({ type: 'collapse', cells });
  }

  /** Brings down the trees in reach of an explosion, and one that the shot ended in at `struck`. */
  private fell(pos: Vec3, radius: number, struck: Vec3 | null = null): void {
    this.changed(fellTrees(this.arena.world, pos, radius, struck && cellAt(struck.x, struck.z)));
  }

  private changed(cells: number[]): void {
    const { state, emit } = this.arena;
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
      const x = clamp(from.x + trig.cos(angle) * distance, 0.1, MAP_W - 0.1);
      const z = clamp(from.z + trig.sin(angle) * distance, 0.1, MAP_D - 0.1);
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
    this.fell(pos, FIREBALL_REACH, p.pos);
    for (const v of blastVictims(state, p.owner, pos, FIREBALL_REACH, null)) this.ignite(v, payload);
  }

  private stepBomb(p: ProjectileState, dt: number): void {
    const { state } = this.arena;
    const track = this.payloads.get(p.id)?.track;
    if (!track) throw new Error(`projectile ${p.id} has no track`);
    const { body } = track;
    p.fuse = Math.max(0, p.fuse - dt);
    while (body.fuse > p.fuse + 1e-9) {
      track.from = body.pos;
      tickBomb(body, state[otherSide(p.owner)], state.terrain);
    }
    // The body is up to one tick ahead: show the point in between.
    const behind = Math.max(0, p.fuse - body.fuse) / BOMB_TICK;
    p.pos = {
      x: body.pos.x + (track.from.x - body.pos.x) * behind,
      y: body.pos.y + (track.from.y - body.pos.y) * behind,
      z: body.pos.z + (track.from.z - body.pos.z) * behind,
    };
    p.vel = body.vel;
    p.rolling = body.rolling;
    if (p.fuse <= 1e-9) this.explodeBomb(p);
  }

  private explodeBomb(p: ProjectileState): void {
    const { state, emit } = this.arena;
    const radius = BLAST_RADIUS.bomb1910;
    this.remove(p);
    emit({ type: 'impact', pos: p.pos, shell: p.shell, on: 'ground', radius });
    const victims = blastVictims(state, p.owner, p.pos, radius, null);
    if (p.pos.y - heightAt(state.terrain, p.pos.x, p.pos.z) <= radius) this.dig(p.pos, true);
    this.fell(p.pos, radius); // off the ground there is no crater to take them
    damageBatch(this.arena, () => {
      for (const v of victims) applyDamage(this.arena, v, BASE_DAMAGE.bomb1910 * BLAST_SHARE, 'blast');
    });
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Moves one collision step along the parabola and returns the time used. */
function moveInAir(p: Moving, limit: number): number {
  const speed = trig.hypot(p.vel.x, p.vel.y, p.vel.z);
  const h = Math.min(limit, MAX_STEP / (speed + 1));
  p.pos = {
    x: p.pos.x + p.vel.x * h,
    y: p.pos.y + p.vel.y * h - (GRAVITY * h * h) / 2,
    z: p.pos.z + p.vel.z * h,
  };
  p.vel = { x: p.vel.x, y: p.vel.y - GRAVITY * h, z: p.vel.z };
  return h;
}

/** Where a projectile is looked for in a vehicle during its next step: up to the first solid place, that included. */
function placesPassed(p: ProjectileState, dt: number, terrain: Terrain): Vec3[] {
  if (p.rolling) return [{ ...p.pos, y: p.pos.y + BOMB_RADIUS }];
  const body: Moving = { pos: p.pos, vel: p.vel };
  const places: Vec3[] = [];
  for (let left = dt; left > 1e-9;) {
    left -= moveInAir(body, left);
    places.push(body.pos);
    if (isSolid(terrain, body.pos.x, body.pos.y, body.pos.z)) break;
  }
  return places;
}

function newBomb(from: Vec3, vel: Vec3): BombBody {
  return { pos: { ...from }, vel: { ...vel }, fuse: BOMB_FUSE, rolling: false };
}

/** Where a 1910 shell will be on every tick until it explodes, if the target stays where it is. */
export function predictBomb(from: Vec3, vel: Vec3, target: VehicleState, terrain: Terrain): Vec3[] {
  const body = newBomb(from, vel);
  const path = [body.pos];
  while (body.fuse > 1e-9) {
    tickBomb(body, target, terrain);
    path.push(body.pos);
  }
  return path;
}

function tickBomb(b: BombBody, target: VehicleState, terrain: Terrain): void {
  let left = Math.min(BOMB_TICK, b.fuse);
  while (left > 1e-9) {
    const used = b.rolling ? rollBomb(b, left, target, terrain) : flyBomb(b, left, target, terrain);
    left -= used;
    b.fuse -= used;
  }
}

function flyBomb(b: BombBody, limit: number, target: VehicleState, terrain: Terrain): number {
  const before = b.pos;
  const used = moveInAir(b, limit);
  if (hitPart(target, b.pos)) {
    const away = trig.atan2(before.x - target.x, before.z - target.z);
    b.vel = scale(direction(away, 0), HULL_SLIDE);
    const aside = { x: before.x + b.vel.x * used, y: before.y, z: before.z + b.vel.z * used };
    b.pos = isSolid(terrain, aside.x, aside.y, aside.z) ? before : aside;
  } else if (isSolid(terrain, b.pos.x, b.pos.y, b.pos.z) || b.pos.y < 0) {
    // Off the map the ground is level 0.
    const top = heightAt(terrain, b.pos.x, b.pos.z);
    if (before.y >= top) {
      b.pos = { ...b.pos, y: top };
      b.rolling = true;
      b.vel = { x: b.vel.x * LANDING_SPEED_KEPT, y: 0, z: b.vel.z * LANDING_SPEED_KEPT };
    } else {
      b.pos = before;
      b.vel = { x: b.vel.x * WALL_BOUNCE, y: b.vel.y, z: b.vel.z * WALL_BOUNCE };
    }
  }
  return used;
}

function rollBomb(b: BombBody, limit: number, target: VehicleState, terrain: Terrain): number {
  const speed = trig.hypot(b.vel.x, b.vel.z);
  const used = Math.min(limit, MAX_STEP / Math.max(1, speed));
  if (speed === 0) return used;

  const x = b.pos.x + b.vel.x * used;
  const z = b.pos.z + b.vel.z * used;
  const top = heightAt(terrain, x, z);
  const touches = (px: number, pz: number) =>
    hitPart(target, { x: px, y: b.pos.y + BOMB_RADIUS, z: pz }) !== null;
  if (top > b.pos.y) {
    b.vel = scale(b.vel, WALL_BOUNCE);
  } else if (touches(x, z) && !touches(b.pos.x, b.pos.z)) {
    b.vel = scale(b.vel, HULL_BOUNCE);
  } else {
    b.pos = { x, y: top, z };
    const sinks = inMap(x, z) && terrain.kind[cellAt(x, z)] === Block.Water;
    b.vel = scale(b.vel, sinks ? 0 : Math.max(0, speed - ROLL_FRICTION * used) / speed);
  }
  return used;
}
