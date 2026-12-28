import { Block, GRAVITY, MAP_D, MAP_W, MUZZLE_SPEED } from '../contract';
import type {
  MatchState, Obstacle, ProjectileState, Salvo, SceneryCause, ShellId, Side, SimEvent, Span, Terrain, TrainRun, Vec3, VehicleId, VehicleState,
} from '../contract';
import {
  direction, gunPivot, isAtTop, launchPoint, MAX_STEP, moveInAir, scale, TICK, traceBeam, traceShot, traceSword,
  traceSwords,
} from './ballistics';
import type { Moving, SwordTrace } from './ballistics';
import { boatCells, strikeBoat } from './boat';
import { placeOf } from './barrage';
import { douseGround, igniteOnGround, isBurning, lightGround } from './burning';
import { crackedCells, pointsTaken, rubbleRng, SHELL_POINTS, standingCells, strikeBuildings } from './collapse';
import {
  applyDamage, BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE, blastVictims, damageBatch, dealDirect, drown, igniteVehicle,
  isBlocked, isDodged, isStopped, killChance, otherSide, reflectBeam, reflectsBeam, shock,
} from './damage';
import type { Arena } from './damage';
import { VEHICLES } from './data';
import { raisedSpans } from './drawbridge';
import { breakFuel, fuelAt, fuelInBlast, fuelUnder, fuelUnderTree, takeFuel } from './fuel';
import { hitPart } from './hit';
import type { PartHit } from './hit';
import {
  breakInBlast, breakMet, breakObstacle, breakOnCells, firstMet, hitBefore, standObstacle, touchedBy, trample,
} from './obstacles';
import type { Field, Met } from './obstacles';
import { randInt } from './rng';
import { breakScenery, driveThrough, piecesOf, sceneryInBlast } from './scenery';
import { bankFor, isDeep, pointsLeft, sink, strikeSpans } from './span';
import {
  cellAt, digCrater, fellTrees, heightAt, inMap, isOpenGround, isSolid, LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS,
  middleOf, SMALL_CRATER_RADIUS,
} from './terrain';
import type { Building, Spot } from './terrain';
import { cellsOf, isOnTrack, placeAlong, pushedTo } from './train';
import type { Track } from './train';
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
/** In the air at once of one throw: every pellet of a throw can break up into fireballs, which are more than the swords of one. */
export const SHOTS_MAX = PELLETS_MAX * FIREBALLS;
const FIREBALL_SCATTER = 6;
const FIREBALL_TIME = 0.9;
const FIREBALL_REACH = 1.5;

/** What the contract's ProjectileState does not carry. */
interface Payload {
  damage: number;
  /**
   * Sides this throw is done with: they got their burn stack from a Molotov, or their roll against the shock of
   * Mjölnir. Shared by all its pellets and fireballs. A fuel tank that broke is done with a side as a bottle is.
   */
  affected: Set<Side>;
  /** A fireball of the fuel tank that lay on this cell, and of no throw. */
  fuel?: number;
  /** Of such a fireball: the side whose shot broke the tank, or another one that did; none when the map did. */
  by?: Side;
  /**
   * The buildings this throw has reached, by their place in the generated list, and the spans and the boat, by theirs were
   * they at the end of that list. Shared by all its pellets.
   */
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
  /** The buildings each throw has reached, and after them the spans and the boat, one list for each throw. */
  struck: number[][];
  /** The fuel tanks that have fireballs in the air: where each lay, and the sides that it has set on fire. */
  fuel: { cell: number; lit: Side[] }[];
  /** The sides that a fuel tank has set on fire since the turn began. */
  fuelLit: Side[];
  /** The sides that burning ground has set on fire since the fires of this turn have burnt. */
  groundLit: Side[];
  /** Each is of a throw, or of the fuel tank from the cell `fuel`. */
  payloads: { id: number; damage: number; throw?: number; fuel?: number; by?: Side; missed?: boolean; whole?: boolean; track?: BombTrack }[];
}

/** What a shell that comes down needs besides its place to do what it does there. */
interface Burst {
  /** By this side goes the order of those in the blast. */
  owner: Side;
  /** Taken off each building in reach, but for those in `reached`, which the same throw has struck before. */
  points: number;
  reached: Set<number>;
  /** What it struck: that cell decides whether it digs. */
  under: Spot;
  /** Where a tree that it struck stands. */
  tree: Vec3 | null;
  barrage?: string;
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
  /** The cells over deep water of each span that falls in a step: who is there then drowns. */
  falls: { step: number; cells: number[] }[];
}

const FORECAST_STEPS = 1200; // 20 s; no shot is in the air for half as long

export class Projectiles {
  private nextId = 1;
  private payloads = new Map<number, Payload>();
  private fuelLit = new Set<Side>();
  private groundLit = new Set<Side>();
  /** Set in a forecast, which takes the vehicles out of the way of the shots: where they are for the rubble. */
  private parked: readonly VehicleState[] | null = null;
  /** Whose doing what now comes down is; nobody's when the map has sent it. Only within one call. */
  private by: Side | null = null;
  /** The vehicles whose ground has gone, each with the cells of the obstacles that it was against before. Only within one call. */
  private dropped = new Map<Side, readonly number[]>();
  /** The spans that have no points left and have yet to fall. Only within one call. */
  private falling: Span[] = [];
  /** Bombs go off in this step, and nobody has won before the last of them has. Only within one call. */
  private volley = false;

  /**
   * The seed of the match is for draws that must not use up rolls of its generator. `look` is told of every look for
   * a vehicle as it is made: among the swords that the shots before it in the same step have left standing.
   */
  constructor(
    private readonly arena: Arena, private readonly buildings: Building[], private readonly seed: number,
    private readonly look: (pass: Pass) => void = () => {},
  ) {}

  fire(shooter: VehicleState, shell: ShellId): void {
    this.by = shooter.side;
    if (shell === 'beam') this.fireBeam(shooter);
    else this.launch(shooter, shell);
    this.landDropped();
  }

  /** All the bombs of a Mangonel go off in the same step: each does what it does, in their order, and then the winner is told. */
  step(dt: number): void {
    if (!this.arena.state.projectiles.some((p) => p.shell === 'bomb1910' && isSpent(p.fuse - dt))) return this.stepAll(dt);
    this.volley = true;
    damageBatch(this.arena, () => this.stepAll(dt));
    this.volley = false;
  }

  private stepAll(dt: number): void {
    const { state } = this.arena;
    for (const p of [...state.projectiles]) {
      if (this.isDecided() && !(this.volley && p.shell === 'bomb1910')) continue;
      this.by = p.fuel === undefined ? p.owner : this.payloads.get(p.id)?.by ?? null;
      if (p.shell === 'bomb1910') this.stepBomb(p, dt);
      else this.stepShell(p, dt);
      this.landDropped();
    }
  }

  /** Whether nothing but the bombs of a volley can do anything more: the match is over, or will be with the last of them. */
  private isDecided(): boolean {
    const { phase, player, computer } = this.arena.state;
    return phase === 'over' || (this.volley && (player.hp === 0 || computer.hp === 0));
  }

  /** What it knows of the turn before is over. */
  beginTurn(): void {
    this.fuelLit.clear();
    this.groundLit.clear();
  }

  /**
   * The shells of a salvo of the map come down, one after the other: each does what a Shell does that strikes the ground
   * there, and is of no side. For the buildings all are one throw. Nobody has won until the caller's batch is over.
   */
  land({ barrage, cells }: Salvo): void {
    const { state, world, emit } = this.arena;
    const reached = new Set<number>();
    this.by = null;
    emit({ type: 'salvoLanded', barrage, cells: [...cells] });
    for (const cell of cells) {
      const at = placeOf(world, cell);
      const { victims, fuel } = this.burst('shell', at, {
        owner: state.turn, points: SHELL_POINTS, reached, under: at, tree: at, barrage,
      });
      for (const v of victims) if (v.hp > 0) applyDamage(this.arena, v, BASE_DAMAGE.shell * BLAST_SHARE, 'salvo');
      this.scatterFuel([...fuel, ...this.dropSpans()]);
      this.landDropped();
    }
  }

  /**
   * A train runs over the whole track at once, after nothing that could stop it. It hurts and pushes the vehicles in the order
   * in which it reaches them, which is before it breaks what else stands or lies on the track: a tree there is still in the
   * way of one that is pushed, and a tank its to take. Nobody has won until the caller's batch is over.
   */
  runOver({ direction }: TrainRun, track: Track): void {
    const { state, world, emit } = this.arena;
    this.by = null;
    emit({ type: 'trainPassed', track: track.id, direction });
    const met = [state.player, state.computer].filter((v) => v.hp > 0 && isOnTrack(track, v))
      .sort((a, b) => direction * (placeAlong(track, a) - placeAlong(track, b)));
    for (const v of met) {
      applyDamage(this.arena, v, BASE_DAMAGE.shell, 'train');
      if (v.hp > 0) this.push(v, track, direction);
    }
    const cells = cellsOf(track, direction);
    breakOnCells(this.arena, cells, 'train');
    breakScenery(this.arena, cells, 'train', null);
    this.changed(cells.flatMap((cell) => fellTrees(world, placeOf(world, cell), 0, cell)));
    this.scatterFuel(breakFuel(this.arena, cells));
    this.dropped.clear(); // a train costs nobody a wheel
  }

  /** It stays where it is, and may drive, when there is no place for it farther on. */
  private push(v: VehicleState, track: Track, direction: TrainRun['direction']): void {
    const { state, world, emit } = this.arena;
    const to = pushedTo(world, v, state[otherSide(v.side)], track, direction);
    if (!to) return;
    const from = { x: v.x, y: v.y, z: v.z };
    Object.assign(v, to, { pushed: true });
    refreshVehicle(v, state.terrain);
    emit({ type: 'pushed', side: v.side, from, to: { x: v.x, y: v.y, z: v.z } });
    driveThrough(this.arena, v, from, null); // as a sword, a hazard beside the track is left standing
    takeFuel(this.arena, v, [from, to]);
    this.stopOn(v);
  }

  /** A vehicle has come to the end of its way: on burning ground it catches fire as from a fireball that lands on it. */
  stopOn(v: VehicleState): void {
    if (this.arena.state.phase !== 'over' && igniteOnGround(this.arena, v)) this.groundLit.add(v.side);
  }

  save(): ShotsRecord {
    const all = [...this.payloads.values()];
    const thrown = all.filter(({ fuel }) => fuel === undefined);
    const throws = [...new Set(thrown.map((payload) => payload.affected))];
    const struckBy = new Map(thrown.map((payload) => [payload.affected, payload.struck]));
    const litBy = new Map(all.flatMap(({ fuel, affected }) => (fuel === undefined ? [] : [[fuel, affected] as const])));
    return {
      nextId: this.nextId,
      throws: throws.map((sides) => [...sides].sort()),
      struck: throws.map((sides) => [...struckBy.get(sides)!].sort((a, b) => a - b)),
      fuel: [...litBy].map(([cell, sides]) => ({ cell, lit: [...sides].sort() })),
      fuelLit: [...this.fuelLit].sort(),
      groundLit: [...this.groundLit].sort(),
      payloads: [...this.payloads].map(([id, { damage, affected, fuel, by, missed, whole, track }]) => ({
        id, damage, ...(fuel === undefined ? { throw: throws.indexOf(affected) } : { fuel }),
        ...(by && { by }), ...(missed && { missed }), ...(whole && { whole }), ...(track && { track }),
      })),
    };
  }

  /** `record` must be a copy of its own: the shots go on in it. The projectiles that it is about are in the state already. */
  load({ nextId, throws, struck, fuel, fuelLit, groundLit, payloads }: ShotsRecord): void {
    const affected = throws.map((sides) => new Set(sides));
    const hit = struck.map((places) => new Set(places));
    const litBy = new Map(fuel.map(({ cell, lit }) => [cell, new Set(lit)]));
    this.nextId = nextId;
    this.fuelLit = new Set(fuelLit);
    this.groundLit = new Set(groundLit);
    this.payloads = new Map(payloads.map((p) => [p.id, p.fuel === undefined ? {
      damage: p.damage, affected: affected[p.throw!], struck: hit[p.throw!], missed: p.missed, whole: p.whole, track: p.track,
    } : { damage: p.damage, affected: litBy.get(p.fuel)!, struck: new Set(), fuel: p.fuel, by: p.by }]));
    for (const p of this.arena.state.projectiles) {
      const from = this.payloads.get(p.id)?.fuel;
      if (from !== undefined) p.fuel = from;
    }
  }

  /**
   * Flies the shots now in the air to their end in a copy of the match, `dt` at a time. The match stays as it
   * is, and none of its rolls are used or looked at: what a Molotov or a fuel tank scatters where it breaks is left out,
   * and so is what is in the air of that already.
   * The computer dodges by this what does damage, and nothing else: that a hammer's shock is not in it, and is not
   * dodged, is meant so by the owner of the game.
   */
  forecast(dt: number): Forecast {
    const { state, world } = this.arena;
    const terrain = copyOf(state.terrain);
    const gone = { x: -1000, hp: Infinity };
    const copy: MatchState = {
      ...state, terrain, projectiles: state.projectiles.filter((p) => !p.fragment).map((p) => ({ ...p })), obstacles: [...state.obstacles],
      salvos: [...state.salvos], trains: [...state.trains], fuel: [...state.fuel], burning: [...state.burning],
      scenery: [...state.scenery], ...(state.spans && { spans: state.spans.map((span) => ({ ...span })) }),
      ...(state.passage && { passage: { ...state.passage } }),
      player: { ...state.player, ...gone }, computer: { ...state.computer, ...gone },
    };
    const result: Forecast = { dt, ground: world.ground, lands: [], passes: [], impacts: [], falls: [] };
    let land: Terrain | null = state.terrain;
    const now = (): Terrain => (land ??= copyOf(terrain));
    const emit = (event: SimEvent) => {
      if (event.type === 'terrainChanged') land = null;
      if (event.type === 'spanFell') {
        const cells = event.cells.filter((cell) => isDeep(state, middleOf(cell)));
        if (cells.length > 0) result.falls.push({ step: result.passes.length - 1, cells });
      }
      if (event.type !== 'impact') return;
      result.impacts.push({ step: result.passes.length - 1, pos: event.pos, radius: BLAST_RADIUS[event.shell], land: now() });
    };
    const flight = new Projectiles(
      { state: copy, world: { ...world, terrain, spans: copy.spans }, rng: () => 0, emit },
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
    breakMet(this.arena, gunPivot(shooter), from, 'beam', 0, this.by);
    breakMet(this.arena, from, end.pos, 'beam', 0, this.by);
    if (end.hit === 'terrain') this.fell(end.pos, 0, end.pos);
    const struck = end.hit === 'none' ? [] : cellsAt(end.pos);
    breakScenery(this.arena, struck, 'beam', this.by);
    const fuel = breakFuel(this.arena, [...fuelUnder(state, from, end.pos), ...struck]); // it may end on the edge of that cell
    if (reflected) reflectBeam(this.arena, shooter, target);
    else if (part) dealDirect(this.arena, target, part, { shell: 'beam', damage: BASE_DAMAGE.beam, proc: false, pos: end.pos });
    this.scatterFuel(fuel);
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
    const reached = this.lyingAt(p.pos, BLAST_RADIUS[p.shell], p.pos);
    const fuel = breakFuel(this.arena, reached.fuel); // it digs nothing here
    if (breaksBuildings(p.shell)) this.breakGround(p.pos, SMALL_CRATER_RADIUS, this.pointsOf(p), payload.struck, false);
    this.fell(p.pos, BLAST_RADIUS[p.shell]);
    breakInBlast(this.arena, p.pos, BLAST_RADIUS[p.shell], this.by);
    breakScenery(this.arena, reached.scenery, reached.cause, this.by);
    let sunk: number[] = [];
    this.hurt(() => {
      dealDirect(this.arena, target, part, { shell: p.shell, damage: payload.damage, proc: p.proc, pos: p.pos });
      for (const v of victims) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast');
      if (p.shell === 'mjolnir') shock(this.arena, p.owner, p.pos, payload.affected);
      sunk = this.dropSpans();
    });
    if (p.shell === 'molotov') {
      this.ignite(target, payload);
      this.shatter(p.owner, before, payload);
    }
    this.scatterFuel([...fuel, ...sunk]);
  }

  private strike(p: ProjectileState, { obstacle, pos }: Met): void {
    breakObstacle(this.arena, obstacle, 'shot', this.by);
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
    const payload = this.remove(p);
    // A sword that breaks another is spent. Looked at before the tree that it struck is felled: a sword does not
    // stand where one was.
    const stands = p.shell === 'sword' && !struck && holdsSword(this.arena.world, p.pos) ? cellAt(p.pos.x, p.pos.z) : null;
    const { victims, fuel } = this.burst(p.shell, at, {
      owner: p.owner, points: this.pointsOf(p), reached: payload.struck,
      under: struck ? middleOf(struck.cell) : p.pos, tree: struck ? null : p.pos,
    });
    let sunk: number[] = [];
    this.hurt(() => {
      for (const v of victims) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast');
      sunk = this.dropSpans();
    });
    if (p.shell === 'molotov') this.shatter(p.owner, at, payload);
    if (p.shell === 'mjolnir') shock(this.arena, p.owner, at, payload.affected);
    if (stands !== null) standObstacle(this.arena, 'sword', stands);
    this.scatterFuel([...fuel, ...sunk]);
  }

  /**
   * A shell goes off at `at`, on something else than a vehicle. Returns those in its blast, for the caller to hurt, and
   * the fuel tanks that it broke, to scatter after that.
   */
  private burst(
    shell: ShellId, at: Vec3, { owner, points, reached, under, tree, barrage }: Burst,
  ): { victims: VehicleState[]; fuel: number[] } {
    const { state, world, emit } = this.arena;
    const radius = BLAST_RADIUS[shell];
    emit({ type: 'impact', pos: at, shell, on: 'ground', radius, ...(barrage !== undefined && { barrage }) });
    const victims = blastVictims(state, owner, at, radius, null);
    const lying = this.lyingAt(at, radius, under); // before the ground is dug away
    const dug = breaksBuildings(shell) && !isWater(world, under.x, under.z)
      ? this.breakGround(at, SMALL_CRATER_RADIUS, points, reached, isOpenGround(world, under.x, under.z)) : [];
    this.fell(at, radius, tree);
    breakInBlast(this.arena, at, radius, this.by);
    breakScenery(this.arena, lying.scenery, lying.cause, this.by);
    breakScenery(this.arena, dug, 'crater', this.by);
    return { victims, fuel: this.breakFuelOf(lying.fuel, dug) };
  }

  /**
   * The cells on which a shot that goes off at `at` breaks a fuel tank or a piece of scenery: those in its blast, or without
   * one the cell that it has struck, on the ground as on a vehicle.
   */
  private lyingAt(at: Vec3, radius: number, under: Spot): { fuel: number[]; scenery: number[]; cause: SceneryCause } {
    const { state, world } = this.arena;
    if (radius > 0) {
      return { fuel: fuelInBlast(world, state.fuel, at, radius), scenery: sceneryInBlast(world, piecesOf(state), at, radius), cause: 'blast' };
    }
    return { fuel: cellsAt(under), scenery: cellsAt(under), cause: 'shot' };
  }

  private pointsOf({ owner, shell }: ProjectileState): number {
    return pointsTaken(this.arena.state[owner].id, shell);
  }

  /**
   * Digs the open ground around an explosion at `at`, where it `digs`, and then damages the buildings and the spans in
   * reach. Returns the cells of the crater. A span with no points left stands until dropSpans(), after the damage of the blast.
   */
  private breakGround(at: Vec3, radius: number, points: number, reached: Set<number>, digs = true): number[] {
    const { state, world, emit } = this.arena;
    const spare = new Set([...standingCells(world, this.buildings), ...boatCells(state)]);
    const crater = digs ? digCrater(world, at.x, at.z, radius === LARGE_CRATER_RADIUS, radius, spare) : [];
    const { cracked, bitten, fallen } = strikeBuildings(
      world, this.buildings, at, radius, points, reached, this.vehicles(),
      rubbleRng(this.seed, state.turnNumber),
    );
    const gone = [...crater, ...bitten.flatMap(({ cells }) => cells)];
    breakOnCells(this.arena, gone, 'crater', this.by);
    breakScenery(this.arena, [...bitten.flatMap(({ cells }) => cells), ...fallen.flat()], 'rubble', this.by);
    state.cracked = crackedCells(world, this.buildings);
    this.changed([...gone, ...fallen.flat()]);
    for (const cells of fallen) emit({ type: 'collapse', cells });
    for (const { cells, left } of bitten) emit({ type: 'buildingBitten', cells, left });
    for (const cells of cracked) emit({ type: 'buildingHit', cells });
    const spans = world.spans ?? [];
    for (const span of strikeSpans(spans, this.buildings.length, at, radius, points, reached, raisedSpans(state))) {
      if (pointsLeft(span) === 0) this.falling.push(span);
      else emit({ type: 'spanHit', cells: [...span.cells], left: pointsLeft(span) });
    }
    strikeBoat(this.arena, this.buildings.length + spans.length, at, radius, points, reached);
    return crater;
  }

  /**
   * The spans that this blast has left no points come down, all of them before anybody drops: the opponent of the side whose
   * turn it is first. Returns the fuel tanks that broke on them, as over a crater. Nobody has won until the caller's batch is over.
   */
  private dropSpans(): number[] {
    if (this.falling.length === 0) return [];
    const { state, world, emit } = this.arena;
    const spans = this.falling.splice(0);
    const cells = spans.flatMap((span) => span.cells);
    breakOnCells(this.arena, cells, 'crater', this.by);
    breakScenery(this.arena, cells, 'crater', this.by);
    const fuel = breakFuel(this.arena, state.fuel.filter((cell) => cells.includes(cell)));
    sink(world, spans);
    state.cracked = crackedCells(world, this.buildings);
    this.changed(cells);
    for (const span of spans) emit({ type: 'spanFell', cells: [...span.cells] });
    for (const v of [state[otherSide(state.turn)], state[state.turn]]) {
      if (v.hp > 0 && inMap(v.x, v.z) && cells.includes(cellAt(v.x, v.z))) this.leaveWater(v);
    }
    return fuel;
  }

  /** A vehicle that has lost the deck under it: it drowns, or comes ashore from water that is not deep, unhurt. */
  private leaveWater(v: VehicleState): void {
    const { state, world, emit } = this.arena;
    const isFree = (spot: Spot) => !isBurning(state, spot) && touchedBy(state, { ...v, ...spot, y: heightAt(state.terrain, spot.x, spot.z) }).length === 0;
    const to = isDeep(state, v) ? null : bankFor(world, v, state[otherSide(v.side)], isFree);
    this.dropped.delete(v.side);
    if (!to) return drown(this.arena, v);
    const from = { x: v.x, y: v.y, z: v.z };
    Object.assign(v, to);
    refreshVehicle(v, state.terrain);
    emit({ type: 'ashore', side: v.side, from, to: { x: v.x, y: v.y, z: v.z } });
    driveThrough(this.arena, v, to, null);
    takeFuel(this.arena, v, [to, to]);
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
    for (const v of [state.player, state.computer]) {
      const before = { ...v };
      refreshVehicle(v, state.terrain);
      if (v.y < before.y && !this.dropped.has(v.side)) this.dropped.set(v.side, touchedBy(state, before));
    }
    const { height, kind, crater } = state.terrain;
    emit({
      type: 'terrainChanged', cells,
      height: cells.map((cell) => height[cell]), kind: cells.map((cell) => kind[cell]), crater: cells.map((cell) => crater[cell]),
    });
    douseGround(this.arena);
  }

  /** The damage of a shot. When it decides the match, who is left has come down before the winner is told: nothing follows that. */
  private hurt(deal: () => void): void {
    const { state } = this.arena;
    damageBatch(this.arena, () => {
      deal();
      if (state.player.hp === 0 || state.computer.hp === 0) this.landDropped();
    });
  }

  /**
   * The last thing that a shot does: a vehicle that it has let down against a standing sword or a hazard, which it has left
   * standing, breaks that and loses the wheel or track that came against it, as if it had driven there; but the doing is the
   * shot's, not the vehicle's. What the vehicle was against before is spared: a train has pushed it there.
   */
  private landDropped(): void {
    if (this.dropped.size === 0) return; // asked for every shot at every step
    const { state } = this.arena;
    for (const v of [state.player, state.computer]) {
      const against = this.dropped.get(v.side);
      if (against && v.hp > 0 && state.phase !== 'over') trample(this.arena, v, 'crater', this.by, against);
    }
    this.dropped.clear();
  }

  private ignite(v: VehicleState, payload: Payload): void {
    if (payload.affected.has(v.side)) return;
    payload.affected.add(v.side);
    if (payload.fuel !== undefined) this.fuelLit.add(v.side);
    igniteVehicle(payload.fuel !== undefined && !payload.by ? this.ofOthers() : this.arena, v);
  }

  /** The arena for a fire that is not the doing of the side on turn: the event says so. */
  private ofOthers(): Arena {
    const { arena } = this;
    return { ...arena, emit: (e) => arena.emit(e.type === 'burn' ? { ...e, by: null } : e) };
  }

  /** Breaks the fuel tanks that a blast has reached, or whose ground it has dug away. */
  private breakFuelOf(reached: readonly number[], dug: readonly number[]): number[] {
    return breakFuel(this.arena, this.arena.state.fuel.filter((cell) => reached.includes(cell) || dug.includes(cell)));
  }

  /**
   * What the fuel tanks that broke throw around them, and those that the big tree has fallen onto by now: each as much as a
   * bottle that breaks there, and after all else that the shot does, so that its own rolls are the same without them. Every
   * tank breaks once, so a chain of them ends.
   */
  private scatterFuel(cells: readonly number[]): void {
    const { state, world } = this.arena;
    const crushed = breakFuel(this.arena, fuelUnderTree(world, state.fuel));
    for (const cell of [...cells, ...crushed]) {
      breakScenery(this.arena, [cell], 'blast', this.by);
      this.shatter(state.turn, fuelAt(world, cell), { damage: 0, affected: new Set(), struck: new Set(), fuel: cell, ...(this.by && { by: this.by }) });
    }
  }

  private shatter(owner: Side, from: Vec3, payload: Payload): void {
    const { state, rng } = this.arena;
    if (this.isDecided()) return;
    for (let i = 0; i < FIREBALLS; i++) {
      const angle = rng() * Math.PI * 2;
      const distance = FIREBALL_SCATTER * Math.sqrt(rng());
      const x = clamp(from.x + trig.cos(angle) * distance, 0.1, MAP_W - 0.1);
      const z = clamp(from.z + trig.sin(angle) * distance, 0.1, MAP_D - 0.1);
      const rise = heightAt(state.terrain, x, z) - from.y;
      this.add({
        owner, shell: 'molotov', pos: { ...from },
        vel: {
          x: (x - from.x) / FIREBALL_TIME,
          y: rise / FIREBALL_TIME + (GRAVITY * FIREBALL_TIME) / 2,
          z: (z - from.z) / FIREBALL_TIME,
        },
        proc: false, fuse: 0, rolling: false, fragment: true, ...(payload.fuel !== undefined && { fuel: payload.fuel }),
      }, payload);
    }
  }

  private landFireball(p: ProjectileState, pos: Vec3, struck: Obstacle | null): void {
    const { state, world, emit } = this.arena;
    const payload = this.remove(p);
    emit({ type: 'impact', pos, shell: 'molotov', on: 'ground', radius: FIREBALL_REACH });
    const under = cellsAt(struck ? middleOf(struck.cell) : p.pos);
    for (const cell of under) lightGround(this.arena, cell, this.by); // before a tree there is felled: that was no grass
    const reachedScenery = [...sceneryInBlast(world, piecesOf(state), pos, FIREBALL_REACH), ...under];
    this.fell(pos, FIREBALL_REACH, struck ? null : p.pos);
    breakScenery(this.arena, reachedScenery, 'blast', this.by);
    const fuel = breakFuel(this.arena, under);
    for (const v of blastVictims(state, p.owner, pos, FIREBALL_REACH, null)) this.ignite(v, payload);
    this.scatterFuel(fuel);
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
    if (isSpent(p.fuse)) this.explodeBomb(p);
  }

  private explodeBomb(p: ProjectileState): void {
    const { state, world, emit } = this.arena;
    const radius = BLAST_RADIUS.bomb1910;
    // The bombs of a Mangonel hurt as far, but dig less.
    const crater = state[p.owner].id === 'mangonel' ? MEDIUM_CRATER_RADIUS : LARGE_CRATER_RADIUS;
    const payload = this.remove(p);
    emit({ type: 'impact', pos: p.pos, shell: p.shell, on: 'ground', radius });
    const victims = blastVictims(state, p.owner, p.pos, radius, null);
    const reachedFuel = fuelInBlast(world, state.fuel, p.pos, radius);
    const reachedScenery = sceneryInBlast(world, piecesOf(state), p.pos, radius);
    const dug = p.pos.y - heightAt(state.terrain, p.pos.x, p.pos.z) <= crater
      ? this.breakGround(p.pos, crater, this.pointsOf(p), payload.struck) : [];
    this.fell(p.pos, crater); // off the ground there is no crater to take them
    breakInBlast(this.arena, p.pos, radius, this.by);
    breakScenery(this.arena, reachedScenery, 'blast', this.by);
    breakScenery(this.arena, dug, 'crater', this.by);
    const fuel = this.breakFuelOf(reachedFuel, dug);
    let sunk: number[] = [];
    this.hurt(() => {
      // One before it in the same volley may have made a wreck of it.
      for (const v of victims) if (v.hp > 0) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast');
      sunk = this.dropSpans();
    });
    this.scatterFuel([...fuel, ...sunk]);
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
  const { terrain, obstacles, salvos, trains, fuel, burning, scenery } = state;
  if (obstacles.length === 0 && !ground) {
    const middle = traceSword(from, vel, terrain, target, obstacles);
    const { split } = middle;
    if (!split) return [middle];
    return [middle, ...armsOf(id, split, terrain).map((arm) => traceShot(split.pos, arm, terrain, target))];
  }
  const land = ground ? { ...terrain, height: terrain.height.slice(), kind: terrain.kind.slice() } : terrain;
  const copy: MatchState = {
    ...state, terrain: land, obstacles: [...obstacles], salvos: [...salvos], trains: [...trains], fuel: [...fuel],
    burning: [...burning], scenery: [...scenery],
  };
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

/** The cell of a place, in a list; none off the map. */
const cellsAt = ({ x, z }: Pick<Vec3, 'x' | 'z'>): number[] => (inMap(x, z) ? [cellAt(x, z)] : []);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Whether a 1910 shell with so much of its fuse left goes off. */
const isSpent = (fuse: number): boolean => fuse <= 1e-9;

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
    if (b.rolling && arena) breakMet(arena, rollingCentre(before ?? b.pos), rollingCentre(b.pos), 'shot', BOMB_RADIUS, otherSide(target.side));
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
  if (arena) breakObstacle(arena, met.obstacle, 'shot', otherSide(target.side));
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
