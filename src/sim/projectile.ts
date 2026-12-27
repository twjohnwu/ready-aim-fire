import { Block, GRAVITY, MAP_D, MAP_W, MUZZLE_SPEED } from '../contract';
import type {
  MatchState, Obstacle, ProjectileState, ShellId, Side, SimEvent, Terrain, Vec3, VehicleId, VehicleState,
} from '../contract';
import {
  direction, gunPivot, isAtTop, launchPoint, MAX_STEP, moveInAir, scale, TICK, traceBeam, traceShot, traceSword,
  traceSwords,
} from './ballistics';
import type { Moving, SwordTrace } from './ballistics';
import { crackedCells, pointsTaken, rubbleRng, standingCells, strikeBuildings } from './collapse';
import {
  applyDamage, BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE, blastVictims, damageBatch, dealDirect, igniteVehicle,
  isBlocked, isDodged, isStopped, killChance, otherSide, reflectBeam, reflectsBeam, shock,
} from './damage';
import type { Arena } from './damage';
import { VEHICLES } from './data';
import { hitPart } from './hit';
import type { PartHit } from './hit';
import {
  breakInBlast, breakMet, breakObstacle, breakOnCells, firstMet, hitBefore, standObstacle,
} from './obstacles';
import type { Field, Met } from './obstacles';
import { randInt } from './rng';
import {
  cellAt, digCrater, fellTrees, heightAt, inMap, isOpenGround, isSolid, LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS,
  SMALL_CRATER_RADIUS,
} from './terrain';
import type { Building } from './terrain';
import * as trig from './trig';
import { refreshVehicle } from './vehicle';

const DEG = Math.PI / 180;
const PELLET_YAW_SPREAD = 3 * DEG;
const PELLET_PITCH_SPREAD = 2 * DEG;
export const PELLETS_MIN = 4;
export const PELLETS_MAX = 6;

export const BOMB_FUSE = 6;
const LANDING_SPEED_KEPT = 0.35;
const WALL_BOUNCE = -0.25;
const HULL_BOUNCE = -0.15;
const HULL_SLIDE = 3; // blocks / s, sideways off a vehicle it fell on
const ROLL_FRICTION = 3; // blocks / s^2
const BOMB_RADIUS = 0.3;
const EDGE = 1e-6; // blocks to either side of a place on the edge of a cell, more than rounding can move it

const SWORDS = 5;
const MANGONEL_SWORDS = 3; // from each of its swords: the middle one, left and right
/** On flat ground the outer swords come down this far from the middle one. */
const CROSS_REACH = 2;
/** The least fall reckoned with in aiming them, so that a low split does not fling them away. */
const CROSS_DROP_MIN = 1;

export const FIREBALLS = 4;
/** In the air at once: every pellet of a throw can break up into fireballs, which are more than the swords of one. */
export const SHOTS_MAX = PELLETS_MAX * FIREBALLS;
const FIREBALL_SCATTER = 6;
const FIREBALL_TIME = 0.9;
const FIREBALL_REACH = 1.5;

/** What the contract's ProjectileState does not carry. */
interface Payload {
  damage: number;
  /**
   * Sides this throw is done with: they got their burn stack from a Molotov, or their roll against the shock of
   * Mjölnir. Shared by all its pellets and fireballs.
   */
  affected: Set<Side>;
  /** The buildings this throw has reached, by their place in the generated list. Shared by all its pellets. */
  struck: Set<number>;
  /** Mjölnir only: it was dodged and flies on, past that vehicle. */
  missed?: boolean;
  /** Flying sword only: it has yet to split. */
  whole?: boolean;
  /** bomb1910 only. */
  track?: BombTrack;
}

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
  /** The sides each throw is done with, one list for each; a payload names its throw by index. */
  throws: Side[][];
  /** The buildings each throw has reached, one list for each throw. */
  struck: number[][];
  payloads: { id: number; damage: number; throw: number; missed?: boolean; whole?: boolean; track?: BombTrack }[];
}

/** One look for a vehicle at the end of a collision step, and the standing sword that was met on the way there. */
export interface Pass { id: number; pos: Vec3; met: Met | null }

/** The terrain at one moment of a forecast, after all that has come down before; the same object until it changes. */
export interface Foreseen { land: Terrain }

/** Where the shots in the air will be if they hit no vehicle, counted in steps of `dt` from now on. */
export interface Forecast {
  dt: number;
  /** The ground of the map, which stays. */
  ground: Uint8Array;
  /** For each step the terrain at its beginning, on which the vehicles drive in it. */
  lands: Terrain[];
  /** For each step until the last one is down, the places at which a vehicle in the way would be hit. */
  passes: (Pass & Foreseen)[][];
  /** `radius` is that of the blast, 0 for a shell without one. It hurts those in reach before it changes the terrain. */
  impacts: ({ step: number; pos: Vec3; radius: number } & Foreseen)[];
}

const FORECAST_STEPS = 1200; // 20 s; no shot is in the air for half as long

export class Projectiles {
  private nextId = 1;
  private payloads = new Map<number, Payload>();
  /** Set in a forecast, which takes the vehicles out of the way of the shots: where they are for the rubble. */
  private parked: readonly VehicleState[] | null = null;

  /**
   * The seed of the match is for draws that must not use up rolls of its generator. `look` is told of every look for
   * a vehicle as it is made: among the swords that the shots before it in the same step have left standing.
   */
  constructor(
    private readonly arena: Arena, private readonly buildings: Building[], private readonly seed: number,
    private readonly look: (pass: Pass) => void = () => {},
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
    const throws = [...new Set([...this.payloads.values()].map((payload) => payload.affected))];
    const struckBy = new Map([...this.payloads.values()].map((payload) => [payload.affected, payload.struck]));
    return {
      nextId: this.nextId,
      throws: throws.map((sides) => [...sides].sort()),
      struck: throws.map((sides) => [...struckBy.get(sides)!].sort((a, b) => a - b)),
      payloads: [...this.payloads].map(([id, { damage, affected, missed, whole, track }]) => ({
        id, damage, throw: throws.indexOf(affected), ...(missed && { missed }), ...(whole && { whole }),
        ...(track && { track }),
      })),
    };
  }

  /** `record` must be a copy of its own: the shots go on in it. */
  load({ nextId, throws, struck, payloads }: ShotsRecord): void {
    const affected = throws.map((sides) => new Set(sides));
    const hit = struck.map((places) => new Set(places));
    this.nextId = nextId;
    this.payloads = new Map(payloads.map((p) => [p.id, {
      damage: p.damage, affected: affected[p.throw], struck: hit[p.throw], missed: p.missed, whole: p.whole, track: p.track,
    }]));
  }

  /**
   * Flies the shots now in the air to their end in a copy of the match, `dt` at a time. The match stays as it
   * is, and none of its rolls are used or looked at: what a Molotov scatters where it breaks is left out.
   * The computer dodges by this what does damage, and nothing else: that a hammer's shock is not in it, and is not
   * dodged, is meant so by the owner of the game.
   */
  forecast(dt: number): Forecast {
    const { state, world } = this.arena;
    const terrain = copyOf(state.terrain);
    const gone = { x: -1000, hp: Infinity };
    const copy: MatchState = {
      ...state, terrain, projectiles: state.projectiles.map((p) => ({ ...p })), obstacles: [...state.obstacles],
      player: { ...state.player, ...gone }, computer: { ...state.computer, ...gone },
    };
    const result: Forecast = { dt, ground: world.ground, lands: [], passes: [], impacts: [] };
    let land: Terrain | null = state.terrain;
    const now = (): Terrain => (land ??= copyOf(terrain));
    const emit = (event: SimEvent) => {
      if (event.type === 'terrainChanged') land = null;
      if (event.type !== 'impact') return;
      result.impacts.push({ step: result.passes.length - 1, pos: event.pos, radius: BLAST_RADIUS[event.shell], land: now() });
    };
    const flight = new Projectiles(
      { state: copy, world: { terrain, ground: world.ground }, rng: () => 0, emit },
      this.buildings.map((building) => ({ ...building })), this.seed,
      (pass) => result.passes[result.passes.length - 1].push({ ...pass, land: now() }),
    );
    flight.parked = [state.player, state.computer];
    const shots = this.save();
    flight.load({
      ...shots,
      payloads: shots.payloads.map((p) => (p.track ? { ...p, track: { ...p.track, body: { ...p.track.body } } } : p)),
    });
    while (copy.projectiles.length > 0 && result.passes.length < FORECAST_STEPS) {
      result.passes.push([]);
      result.lands.push(now());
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
    // What the barrel reaches into, then what stands on the line.
    breakMet(this.arena, gunPivot(shooter), from, 'beam');
    breakMet(this.arena, from, end.pos, 'beam');
    if (end.hit === 'terrain') this.fell(end.pos, 0, end.pos);
    if (!part) return;
    if (reflected) reflectBeam(this.arena, shooter, target);
    else dealDirect(this.arena, target, part, { shell: 'beam', damage: BASE_DAMAGE.beam, proc: false, pos: end.pos });
  }

  private launch(shooter: VehicleState, shell: ShellId): void {
    const { state, rng, emit } = this.arena;
    const from = launchPoint(shooter, state[otherSide(shooter.side)], state.terrain, state.obstacles);
    const split = shooter.id === 'mangonel'; // every shell it throws; a sword splits again on its way
    const count = split ? randInt(rng, PELLETS_MIN, PELLETS_MAX) : 1;
    const affected = new Set<Side>();
    const struck = new Set<number>();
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
        damage: BASE_DAMAGE[shell] / count, affected, struck, whole: shell === 'sword',
        track: bomb ? { body: newBomb(from, vel), from } : undefined,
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
    const payload = this.payloads.get(p.id)!;
    let left = dt;
    while (left > 1e-9) {
      if (payload.whole && isAtTop(p)) this.split(p, payload);
      const before = { ...p.pos };
      left -= moveInAir(p, left, payload.whole);
      const met = firstMet(state, before, p.pos);
      const harmless = p.fragment || payload.missed;
      if (!harmless) this.look({ id: p.id, pos: p.pos, met });
      const part = harmless ? null : hitBefore(met, target, p.pos);
      if (part) {
        // A dodged hammer is not gone: it flies on and shocks where it comes down.
        if (p.shell !== 'mjolnir' || !isDodged(this.arena, target)) return this.hitVehicle(p, target, part, before);
        payload.missed = true;
      }
      // A shot that meets a standing sword breaks it, and goes on as if the ground were there.
      // Meeting one comes before the ground under the end of the step: a post stands on the ground of its own cell.
      if (met) return this.strike(p, met);
      if (isSolid(state.terrain, p.pos.x, p.pos.y, p.pos.z)) return this.hitGround(p, before, null);
      if (p.pos.y < 0) {
        this.remove(p);
        return;
      }
    }
  }

  /** One sword keeps the path; the others are aimed to come down around it. */
  private split(p: ProjectileState, payload: Payload): void {
    const { state, emit } = this.arena;
    const { id } = state[p.owner];
    payload.whole = false;
    payload.damage /= swordsFrom(id);
    emit({ type: 'split', pos: { ...p.pos } });
    for (const vel of armsOf(id, p, state.terrain)) {
      this.add({
        owner: p.owner, shell: p.shell, pos: { ...p.pos }, vel,
        proc: false, fuse: 0, rolling: false, fragment: false,
      }, { damage: payload.damage, affected: payload.affected, struck: payload.struck });
    }
  }

  private hitVehicle(p: ProjectileState, target: VehicleState, part: PartHit, before: Vec3): void {
    const payload = this.remove(p);
    // The hammer's dodge has been rolled already.
    const stopped = p.shell === 'mjolnir' ? isBlocked : isStopped;
    if (stopped(this.arena, target, p.shell)) return;
    this.arena.emit({ type: 'impact', pos: p.pos, shell: p.shell, on: 'vehicle', radius: BLAST_RADIUS[p.shell] });
    const victims = blastVictims(this.arena.state, p.owner, p.pos, BLAST_RADIUS[p.shell], target);
    if (breaksBuildings(p.shell)) this.breakGround(p, p.pos, SMALL_CRATER_RADIUS, payload, false);
    this.fell(p.pos, BLAST_RADIUS[p.shell]);
    breakInBlast(this.arena, p.pos, BLAST_RADIUS[p.shell]);
    damageBatch(this.arena, () => {
      dealDirect(this.arena, target, part, { shell: p.shell, damage: payload.damage, proc: p.proc, pos: p.pos });
      for (const v of victims) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast');
      if (p.shell === 'mjolnir') shock(this.arena, p.owner, p.pos, payload.affected);
    });
    if (p.shell === 'molotov') {
      this.ignite(target, payload);
      this.shatter(p, before, payload);
    }
  }

  private strike(p: ProjectileState, { obstacle, pos }: Met): void {
    breakObstacle(this.arena, obstacle, 'shot');
    p.pos = pos;
    this.hitGround(p, pos, obstacle);
  }

  private hitGround(p: ProjectileState, before: Vec3, struck: Obstacle | null): void {
    if (p.fragment) this.landFireball(p, before, struck);
    else this.hitTerrain(p, before, struck);
  }

  /**
   * It comes down at `at`, the last place before what stopped it: everything it does around it is reckoned from there.
   * Only which cell it ran into is told by where it is now, inside of that. `struck`: the standing sword that ended it,
   * not the ground. The place is then on the edge of its cell.
   */
  private hitTerrain(p: ProjectileState, at: Vec3, struck: Obstacle | null): void {
    const { state, world, emit } = this.arena;
    const payload = this.remove(p);
    emit({ type: 'impact', pos: at, shell: p.shell, on: 'ground', radius: BLAST_RADIUS[p.shell] });
    const victims = blastVictims(state, p.owner, at, BLAST_RADIUS[p.shell], null);
    const under = struck ? middleOf(struck.cell) : p.pos;
    if (breaksBuildings(p.shell) && !isWater(world, under.x, under.z)) {
      this.breakGround(p, at, SMALL_CRATER_RADIUS, payload, isOpenGround(world, under.x, under.z));
    }
    // A sword that breaks another is spent. Looked at before the tree that it struck is felled: a sword does not
    // stand where one was.
    const stands = p.shell === 'sword' && !struck && holdsSword(world, p.pos) ? cellAt(p.pos.x, p.pos.z) : null;
    this.fell(at, BLAST_RADIUS[p.shell], struck ? null : p.pos);
    breakInBlast(this.arena, at, BLAST_RADIUS[p.shell]);
    damageBatch(this.arena, () => {
      for (const v of victims) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast');
    });
    if (p.shell === 'molotov') this.shatter(p, at, payload);
    if (p.shell === 'mjolnir') shock(this.arena, p.owner, at, payload.affected);
    if (stands !== null) standObstacle(this.arena, 'sword', stands);
  }

  /** Digs the open ground around an explosion at `at`, where it `digs`, and then damages the buildings in reach. */
  private breakGround(p: ProjectileState, at: Vec3, radius: number, { struck }: Payload, digs = true): void {
    const { state, world, emit } = this.arena;
    const spare = new Set(standingCells(world, this.buildings));
    const crater = digs ? digCrater(world, at.x, at.z, radius === LARGE_CRATER_RADIUS, radius, spare) : [];
    const { cracked, bitten, fallen } = strikeBuildings(
      world, this.buildings, at, radius, pointsTaken(state[p.owner].id, p.shell), struck, this.vehicles(),
      rubbleRng(this.seed, state.turnNumber),
    );
    const gone = [...crater, ...bitten.flatMap(({ cells }) => cells)];
    breakOnCells(this.arena, gone);
    state.cracked = crackedCells(world, this.buildings);
    this.changed([...gone, ...fallen.flat()]);
    for (const cells of fallen) emit({ type: 'collapse', cells });
    for (const { cells, left } of bitten) emit({ type: 'buildingBitten', cells, left });
    for (const cells of cracked) emit({ type: 'buildingHit', cells });
  }

  private vehicles(): readonly VehicleState[] {
    const { player, computer } = this.arena.state;
    return this.parked ?? [player, computer];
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
    const { height, kind, crater } = state.terrain;
    emit({
      type: 'terrainChanged', cells,
      height: cells.map((cell) => height[cell]), kind: cells.map((cell) => kind[cell]), crater: cells.map((cell) => crater[cell]),
    });
  }

  private ignite(v: VehicleState, payload: Payload): void {
    if (payload.affected.has(v.side)) return;
    payload.affected.add(v.side);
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

  private landFireball(p: ProjectileState, pos: Vec3, struck: Obstacle | null): void {
    const { state, emit } = this.arena;
    const payload = this.remove(p);
    emit({ type: 'impact', pos, shell: 'molotov', on: 'ground', radius: FIREBALL_REACH });
    this.fell(pos, FIREBALL_REACH, struck ? null : p.pos);
    for (const v of blastVictims(state, p.owner, pos, FIREBALL_REACH, null)) this.ignite(v, payload);
  }

  private stepBomb(p: ProjectileState, dt: number): void {
    const { state } = this.arena;
    const track = this.payloads.get(p.id)?.track;
    if (!track) throw new Error(`projectile ${p.id} has no track`);
    const { body } = track;
    if (body.rolling) settle(body, state.terrain);
    const look = (pos: Vec3, met: Met | null) => this.look({ id: p.id, pos, met });
    if (p.rolling) look(rollingCentre(p.pos), null); // so slow that once a step will do
    p.fuse = Math.max(0, p.fuse - dt);
    while (body.fuse > p.fuse + 1e-9) {
      track.from = body.pos;
      tickBomb(body, state[otherSide(p.owner)], state, this.arena, look);
    }
    // The body is up to one tick ahead: show the point in between.
    const behind = Math.max(0, p.fuse - body.fuse) / TICK;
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
    // The bombs of a Mangonel hurt as far, but dig less.
    const crater = state[p.owner].id === 'mangonel' ? MEDIUM_CRATER_RADIUS : LARGE_CRATER_RADIUS;
    const payload = this.remove(p);
    emit({ type: 'impact', pos: p.pos, shell: p.shell, on: 'ground', radius });
    const victims = blastVictims(state, p.owner, p.pos, radius, null);
    if (p.pos.y - heightAt(state.terrain, p.pos.x, p.pos.z) <= crater) this.breakGround(p, p.pos, crater, payload);
    this.fell(p.pos, crater); // off the ground there is no crater to take them
    breakInBlast(this.arena, p.pos, radius);
    damageBatch(this.arena, () => {
      for (const v of victims) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast');
    });
  }
}

/** A shot in the air: a fireball, a flying sword that has yet to split, or any other. */
export interface Piece { fragment: boolean; whole: boolean; damage: number }

/**
 * Whether these can be what one throw of this shell has in the air. Some of it may have come down already, so there
 * may be fewer, but what is there shares the damage of the shell among as many as were thrown.
 */
export function isOneThrow(id: VehicleId, shell: ShellId, pieces: readonly Piece[]): boolean {
  if (shell === 'beam') return false; // it is not in the air at all
  // What one that was thrown becomes: a sword the swords that it splits into, a bottle its fireballs.
  const parts = shell === 'sword' ? swordsFrom(id) : shell === 'molotov' ? FIREBALLS : 1;
  const isPart = ({ fragment, whole }: Piece) => (shell === 'sword' ? !whole : fragment);
  const inAir = pieces.reduce((sum, piece) => sum + (isPart(piece) ? 1 : parts), 0);
  const [least, most] = countsOf(id);
  for (let count = least; count <= most; count++) {
    const share = BASE_DAMAGE[shell] / count;
    const split = shell === 'sword' ? share / parts : share; // divided in the order of the rules, so the same digits
    if (inAir <= count * parts && pieces.every((piece) => piece.damage === (isPart(piece) ? split : share))) return true;
  }
  return false;
}

/**
 * How many a throw had of a shell that does not come apart, by the damage that each of them carries; 0 when no throw
 * shares it out like that.
 */
export function thrownWith(id: VehicleId, shell: ShellId, damage: number): number {
  const [least, most] = countsOf(id);
  for (let count = least; count <= most; count++) if (damage === BASE_DAMAGE[shell] / count) return count;
  return 0;
}

const countsOf = (id: VehicleId): readonly [least: number, most: number] => (
  id === 'mangonel' ? [PELLETS_MIN, PELLETS_MAX] : [1, 1]
);

/**
 * Whether a pellet of the shell or boulder that this Mangonel has thrown can have come down within `radius` of one of
 * these cells. All fly straight on from the gun, spread to the sides, and none has flown for longer than those that are
 * still in the air.
 */
export function mayHaveReached(
  shooter: VehicleState, inAir: readonly ProjectileState[], cells: readonly number[], radius: number,
): boolean {
  const flown = Math.min(...inAir.map(({ pos, vel }) => trig.hypot(pos.x - shooter.x, pos.z - shooter.z) / trig.hypot(vel.x, vel.z)));
  const fastest = MUZZLE_SPEED * trig.cos(Math.max(0, Math.abs(shooter.pitch) - PELLET_PITCH_SPREAD));
  const farthest = VEHICLES[shooter.id].muzzleLen + fastest * flown + radius + EDGE;
  const [ahead, aside] = [trig.cos(PELLET_YAW_SPREAD), trig.sin(PELLET_YAW_SPREAD)];
  return cells.some((cell) => {
    const { x, z } = middleOf(cell);
    const [dx, dz] = [x - shooter.x, z - shooter.z];
    const away = trig.hypot(dx, dz);
    if (away > farthest) return false;
    const along = dx * trig.sin(shooter.yaw) + dz * trig.cos(shooter.yaw);
    const across = Math.abs(dx * trig.cos(shooter.yaw) - dz * trig.sin(shooter.yaw));
    // From the nearer edge of the spread, or from the gun when that is nearer still.
    const off = along * ahead + across * aside > 0 ? across * ahead - along * aside : away;
    return off <= radius + EDGE;
  });
}

/** How many swords one becomes as it splits. */
export const swordsFrom = (id: VehicleId): number => (id === 'mangonel' ? MANGONEL_SWORDS : SWORDS);

/** The velocities of the swords that leave the one that splits here: of a Mangonel's, those to the left and right. */
export function armsOf(id: VehicleId, p: Moving, terrain: Terrain): Vec3[] {
  return crossOf(p, terrain).slice(-(swordsFrom(id) - 1));
}

/**
 * The velocities of the four swords around the one that splits here: ahead, behind, left and right. They are aimed
 * by the fall to where that one comes down, not to what is under it now: that may be a roof that they all pass.
 */
function crossOf({ pos, vel }: Moving, terrain: Terrain): Vec3[] {
  const end = traceShot(pos, vel, terrain, null).pos;
  // The ground there; against a wall, the height at which it strikes.
  const level = Math.min(heightAt(terrain, end.x, end.z), end.y + MAX_STEP);
  const drop = Math.max(CROSS_DROP_MIN, pos.y - level);
  const fall = (vel.y + Math.sqrt(vel.y * vel.y + 2 * GRAVITY * drop)) / GRAVITY;
  const extra = CROSS_REACH / fall;
  const yaw = trig.atan2(vel.x, vel.z);
  const [sin, cos] = [trig.sin(yaw), trig.cos(yaw)];
  return [[sin, cos], [-sin, -cos], [cos, -sin], [-cos, sin]]
    .map(([x, z]) => ({ x: vel.x + x * extra, y: vel.y, z: vel.z + z * extra }));
}

/**
 * What becomes of all the swords of one that is thrown, the middle one first: only that one when it does not split.
 * Among standing swords they break those they meet, as in the match but in a copy. With the `ground` of the map they
 * also stand where they come down and fell the trees they strike; without it they only break.
 */
export function traceThrow(
  id: VehicleId, from: Vec3, vel: Vec3, target: VehicleState, state: MatchState, ground: Uint8Array | null = null,
): SwordTrace[] {
  const { terrain, obstacles } = state;
  if (obstacles.length === 0 && !ground) {
    const middle = traceSword(from, vel, terrain, target, obstacles);
    const { split } = middle;
    if (!split) return [middle];
    return [middle, ...armsOf(id, split, terrain).map((arm) => traceShot(split.pos, arm, terrain, target))];
  }
  const land = ground ? { ...terrain, height: terrain.height.slice(), kind: terrain.kind.slice() } : terrain;
  const copy: MatchState = { ...state, terrain: land, obstacles: [...obstacles] };
  const stage = { state: copy, emit: () => {} };
  return traceSwords(from, vel, target, copy, {
    arms: (split) => armsOf(id, split, land),
    down: (pos, met) => {
      if (met) return breakObstacle(stage, met.obstacle, 'shot');
      if (!ground) return;
      const world = { terrain: land, ground };
      const stands = holdsSword(world, pos);
      const cell = cellAt(pos.x, pos.z);
      fellTrees(world, pos, BLAST_RADIUS.sword, cell);
      if (stands) standObstacle(stage, 'sword', cell);
    },
  });
}

/** Whether this shell damages the buildings around the place where it explodes; the 1910 shell has rules of its own. */
const breaksBuildings = (shell: ShellId): boolean => shell === 'shell' || shell === 'boulder';

/** Water takes a shot that comes down in it: it digs nothing and damages no building. */
function isWater({ terrain }: Arena['world'], x: number, z: number): boolean {
  return inMap(x, z) && terrain.kind[cellAt(x, z)] === Block.Water;
}

/** Whether a sword that came down here stays: on open ground or rubble, not on a structure, a tree or water. */
export function holdsSword(world: Arena['world'], { x, z }: Pick<Vec3, 'x' | 'z'>): boolean {
  if (!inMap(x, z)) return false;
  return isOpenGround(world, x, z) || world.terrain.kind[cellAt(x, z)] === Block.Rubble;
}

const copyOf = ({ height, kind, crater }: Terrain): Terrain => (
  { height: height.slice(), kind: kind.slice(), crater: crater.slice() }
);

const middleOf = (cell: number) => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function newBomb(from: Vec3, vel: Vec3): BombBody {
  return { pos: { ...from }, vel: { ...vel }, fuse: BOMB_FUSE, rolling: false };
}

/** Where a 1910 shell will be on every tick until it explodes, if the target stays where it is. */
export function predictBomb(
  from: Vec3, vel: Vec3, target: VehicleState, terrain: Terrain, obstacles: readonly Obstacle[] = [],
): Vec3[] {
  const body = newBomb(from, vel);
  const path = [body.pos];
  while (body.fuse > 1e-9) {
    tickBomb(body, target, { terrain, obstacles }, null);
    path.push(body.pos);
  }
  return path;
}

/** Told of every look for a vehicle in the air, as `Projectiles` is. */
type BombLook = (pos: Vec3, met: Met | null) => void;

/** With an arena, of whose state `field` is a part, it breaks the swords that it meets; a prediction has none. */
function tickBomb(b: BombBody, target: VehicleState, field: Field, arena: Arena | null, look?: BombLook): void {
  let left = Math.min(TICK, b.fuse);
  while (left > 1e-9) {
    const before = b.rolling ? b.pos : null;
    const used = b.rolling ? rollBomb(b, left, target, field.terrain) : flyBomb(b, left, target, field, arena, look);
    left -= used;
    b.fuse -= used;
    // Rolling, it breaks what it touches and rolls on.
    if (b.rolling && arena) breakMet(arena, rollingCentre(before ?? b.pos), rollingCentre(b.pos), 'shot', BOMB_RADIUS);
  }
}

const rollingCentre = ({ x, y, z }: Vec3): Vec3 => ({ x, y: y + BOMB_RADIUS, z });

/** One collision step; a sword met on it is where the shell comes down, and the step ends there. */
function flyBomb(
  b: BombBody, limit: number, target: VehicleState, field: Field, arena: Arena | null, look?: BombLook,
): number {
  const { terrain } = field;
  const before = b.pos;
  const used = moveInAir(b, limit);
  let met = firstMet(field, before, b.pos);
  look?.(b.pos, met);
  if (hitBefore(met, target, b.pos)) {
    const away = trig.atan2(before.x - target.x, before.z - target.z);
    b.vel = scale(direction(away, 0), HULL_SLIDE);
    const aside = { x: before.x + b.vel.x * used, y: before.y, z: before.z + b.vel.z * used };
    b.pos = isSolid(terrain, aside.x, aside.y, aside.z) ? before : aside;
    met = firstMet(field, before, b.pos);
  } else if (!met && (isSolid(terrain, b.pos.x, b.pos.y, b.pos.z) || b.pos.y < 0)) {
    // Off the map the ground is level 0.
    const top = heightAt(terrain, b.pos.x, b.pos.z);
    if (before.y >= top) {
      comeDown(b, top);
    } else {
      b.pos = before;
      b.vel = { x: b.vel.x * WALL_BOUNCE, y: b.vel.y, z: b.vel.z * WALL_BOUNCE };
    }
  }
  if (!met) return used;
  if (arena) breakObstacle(arena, met.obstacle, 'shot');
  b.pos = met.pos;
  comeDown(b, terrain.height[met.obstacle.cell]); // the place is on its edge, which may be read as the next cell
  return used * met.share;
}

/** The 1910 shell lands and starts to roll. */
function comeDown(b: BombBody, top: number): void {
  b.pos = { ...b.pos, y: top };
  b.rolling = true;
  b.vel = { x: b.vel.x * LANDING_SPEED_KEPT, y: 0, z: b.vel.z * LANDING_SPEED_KEPT };
}

/**
 * Lets a 1910 shell on the ground down to what is under it now: another one may have taken away what it lay on. Beside
 * a standing sword it lies on the edge of two cells, and the higher one holds it.
 */
function settle(b: BombBody, terrain: Terrain): void {
  const { x, y, z } = b.pos;
  const top = Math.max(...[-EDGE, EDGE].flatMap((dx) => [-EDGE, EDGE].map((dz) => heightAt(terrain, x + dx, z + dz))));
  if (top < y) b.pos = { x, y: top, z };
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
