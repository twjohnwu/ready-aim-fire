import { Block, GRAVITY, MAP_D, MAP_W, MUZZLE_SPEED } from '../contract';
import type {
  Barges, FallPart, MatchState, Obstacle, ProjectileState, Salvo, SceneryCause, ShellId, Side, SimEvent, Span, Terrain, TrainRun, Vec3, VehicleId, VehicleState,
} from '../contract';
import {
  direction, gunPivot, isAtTop, launchPoint, MAX_STEP, MAX_TIME, moveInAir, scale, slabBefore, TICK, traceBeam, traceShot, traceSword,
  traceSwords,
} from './ballistics';
import type { Air, Moving, SwordTrace } from './ballistics';
import { bargeCells, strikeStacks } from './barges';
import { boatCells, strikeBoat } from './boat';
import { placeOf } from './barrage';
import { douseGround, igniteOnGround, isBurning, lightGround } from './burning';
import { crackedCells, crush, fallOnto, isHeldDown, isUnderHull, pointsTaken, rise, rubbleRng, SHELL_POINTS, standingCells, strikeBuildings } from './collapse';
import {
  applyDamage, BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE, blastVictims, causeOfFire, damageBatch, dealDirect, drown, igniteVehicle,
  isBlocked, isDodged, isOnFire, isStopped, killChance, otherSide, reflectBeam, reflectsBeam, shock,
} from './damage';
import type { Arena, Cause, Fires } from './damage';
import { VEHICLES } from './data';
import { carriedBy, dormantsOf, hangingOf, isDue, isFinal, isHarmedBy, isNeverHeld, isUp, leftUntil, stageOf, stagesOf, strandedBy } from './drops';
import { FALL_DAMAGE, isHeldUp, isLevelWith, isOnDeck } from './deck';
import { raisedSpans, raisedWalls } from './drawbridge';
import { isInFountain } from './fountain';
import { breakFuel, fuelAt, fuelInBeam, fuelInBlast, fuelUnderTree, mayFallOn, takeFuel } from './fuel';
import { clearOver, firstContact, lightersOf } from './contact';
import type { BombField } from './contact';
import { helicopterOn, restsUnder, shootDown, standingWrecks, strikeWrecks, WRECK_TOP } from './helicopters';
import type { InAir, Rest } from './helicopters';
import { hitPart, hullEntry } from './hit';
import type { PartHit } from './hit';
import { burstHydrants, douse, dry, firstJet, isInJet, jetBefore, openJets, runJets, underStrike } from './hydrants';
import {
  breakInBlast, breakMet, breakObstacle, breakOnCells, firstMet, hitBefore, standObstacle, touchedBy, trample,
} from './obstacles';
import type { Field, Met } from './obstacles';
import { HAZARD_HEIGHT } from './kinds';
import { mulberry32, randInt } from './rng';
import type { Rng, SeededRng } from './rng';
import { blastReaches, firstSlab, hasRoom, isSheltered, renewRoof, topBelow } from './roof';
import type { Touch } from './roof';
import { breakScenery, driveThrough, piecesOf, sceneryInBlast } from './scenery';
import { startsInWater, waterBefore } from './splash';
import { bankFor, isDeep, landFrom, mayBeSetDown, pointsLeft, sink, strikeSpans } from './span';
import {
  cellAt, digCrater, fellTrees, heightAt, inMap, isOpenGround, isSolid, LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS,
  middleOf, SMALL_CRATER_RADIUS, withinBlast,
} from './terrain';
import type { Building, Spot } from './terrain';
import { cellsOf, isOnTrack, kindIn, placeAlong, pushedTo, rulesOf, shovedTo } from './train';
import type { Track } from './train';
import * as trig from './trig';
import { refreshVehicle, setDown } from './vehicle';

const DEG = Math.PI / 180;
export const PELLET_YAW_SPREAD = 3 * DEG;
export const PELLET_PITCH_SPREAD = 2 * DEG;
export const PELLETS_MIN = 4;
export const PELLETS_MAX = 6;

/** Seconds from the first thing that a 1910 shell touches, the ground, anything on it or over it, or either vehicle, until it goes off. Before that its fuse does not burn. */
export const BOMB_FUSE = 3;
const LANDING_SPEED_KEPT = 0.35;
export const WALL_BOUNCE = -0.25;
const HULL_BOUNCE = -0.15;
export const HULL_SLIDE = 3; // blocks / s, sideways off a vehicle it fell on
const ROLL_FRICTION = 3; // blocks / s^2
const BOMB_RADIUS = 0.3;
/** The way of a vehicle that is pushed is looked at by steps of so many blocks at most, for what lies on it. */
const PUSH_STEP = 0.1;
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
export const FIREBALL_SCATTER = 6;
export const FIREBALL_TIME = 0.9;
export const FIREBALL_REACH = 1.5;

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
   * The buildings this throw has reached, by their place in the generated list, and the spans, the boat, the stacks on barges and the
   * wrecks of helicopters, by theirs were they at the end of that list, in this order. Shared by all its pellets.
   */
  struck: Set<number>;
  /** Mjölnir only: it was dodged and flies on, past that vehicle. */
  missed?: boolean;
  /** Flying sword only: it has yet to split. */
  whole?: boolean;
  /** bomb1910 only. */
  track?: BombTrack;
}

/** `lit`: it has touched something, and its fuse burns from then on, whether it rolls or is in the air. */
type BombBody = Moving & Pick<ProjectileState, 'fuse' | 'rolling'> & { lit?: true };

/** The 1910 shell moves in fixed ticks, so neither the frame rate nor the preview changes its path. */
interface BombTrack {
  body: BombBody;
  /** Position one tick before the body's. */
  from: Vec3;
  /** How many seconds the body is ahead of what is shown: no more than one tick. Less than none right before a helicopter: that tick is yet to be made. */
  ahead: number;
}

/** What has to be kept besides the match's state to go on with the shots in the air. */
export interface ShotsRecord {
  nextId: number;
  /** The sides each throw is done with, one list for each; a payload names its throw by index. */
  throws: Side[][];
  /** The buildings each throw has reached, and after them the spans, the boat and the stacks on barges, one list for each throw. */
  struck: number[][];
  /** The fuel tanks that have fireballs in the air: where each lay, and the sides that it has set on fire. */
  fuel: { cell: number; lit: Side[] }[];
  /** The sides that a fuel tank has set on fire since the turn began. */
  fuelLit: Side[];
  /** The sides that burning ground has set on fire since the fires of this turn have burnt. */
  groundLit: Side[];
  /** Who has lit each side that isOnFire(), first of all that did; left out when none is. */
  fires?: Fires;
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
  /** What it struck: that cell decides whether it digs. Null when it was a slab over one. */
  under: Spot | null;
  /** What that slab is of. */
  slab?: Block;
  /** The cell of that slab, or of what it struck on the ground; none in the air. */
  on?: number;
  /** Where a tree that it struck stands. */
  tree: Vec3 | null;
  barrage?: string;
}

/** One look for a vehicle at the end of a collision step, and the standing sword or the slab that was met on the way there. */
export interface Pass { id: number; pos: Vec3; met: Pick<Met, 'pos'> | null }

/** The terrain at one moment of a forecast, after all that has come down before; the same object until it changes. */
export interface Foreseen { land: Terrain }

/** Where the shots in the air will be if they hit no vehicle, but for a 1910 shell, which none stops and either throws back, counted in steps of `dt` from now on. */
export interface Forecast {
  dt: number;
  /** The ground of the map, which stays. */
  ground: Uint8Array;
  /** For each step the terrain at its beginning, on which the vehicles drive in it. */
  lands: Terrain[];
  /** And what they leave, with the points that every slab then has. */
  after: Terrain;
  /** For each step until the last one is down, the places at which a vehicle in the way would be hit. */
  passes: (Pass & Foreseen)[][];
  /**
   * `radius` is that of the blast, 0 for a shell without one. It hurts those in reach before it changes the terrain, unless it
   * brings down a slab: then that has fallen in its `land`.
   */
  impacts: ({ step: number; pos: Vec3; radius: number; barrage?: string } & Foreseen)[];
  /**
   * What falls in a step, each piece as in Fall: a roof, or the cells over deep water of a span. Who is under it then, at the height
   * that its `land` has there, is lost. `harm`: it is a stage that does no more damage than that. `deck`: it was the deck of the building
   * with this place in the list, and who was on it has come to the ground for FALL_DAMAGE. `lands`: some of it kills whose hull is in its way: see
   * isLandedOn(). `from`: it is a helicopter that hovered over this cell, without parts, and crushedBy() tells whom it falls on. `staged`: it
   * comes down in stages.
   */
  falls: ({ step: number; parts: readonly FallPart[]; harm?: number; deck?: number; lands?: true; from?: number; staged?: true } & Foreseen)[];
  /** The stages whose dormant buildings rise or not by where the hull of the computer then is, in their order. */
  rises: Rising[];
  /** The wrecks of helicopters that come down while more is in the air, and so on ground that still counts, in their order. */
  wrecks: Wrecking[];
  /** The first step in which a 1910 shell is thrown back by the vehicle that it was not thrown by; none when it never is. */
  bounced?: number;
}

/** In this step the one that hovered over `from` came down, and its wreck was reckoned to lie `at` this place, or nowhere; `rest` tells where it does for a hull. */
export interface Wrecking extends Lie { step: number; from: number }

/** On which cell the middle of each wreck lies, by the cell over which the helicopter hovered; null when it leaves none. */
export type Laid = ReadonlyMap<number, Lie>;
interface Lie { at: number | null; rest(computer: VehicleState): number | null }

/**
 * What rises with one stage in this step, or what the computer, reckoned to be over some of it, `held` down: all of its buildings, which have
 * these cells. `building`: the place in the list of the first of them.
 */
export interface Rising { step: number; building: number; cells: readonly number[]; held: boolean }

const FORECAST_STEPS = 1200; // 20 s; the highest arc and the fuse of a 1910 shell after it take less than 14

export class Projectiles {
  private nextId = 1;
  private payloads = new Map<number, Payload>();
  private fuelLit = new Set<Side>();
  private groundLit = new Set<Side>();
  /** Set in a forecast, which takes the vehicles out of the way of the shots: where they are, for the rubble and for what falls. */
  private parked: readonly VehicleState[] | null = null;
  /** Set in a forecast: a 1910 shell passes the vehicle that it was not thrown by, as if that had driven off. */
  private isPassed = false;
  /** Told in a forecast that this vehicle has thrown one back. */
  private onBounce: (() => void) | null = null;
  /** Whether a hull keeps the dormant buildings of a stage from rising now, where any can: see isNeverHeld(). A forecast has an answer of its own. */
  private isHeld = (rising: readonly Building[], lost: readonly VehicleState[]): boolean => (
    isHeldDown(this.vehicles().filter((v) => !lost.includes(v)), { cells: rising.flatMap((building) => building.cells) })
  );
  /** Where the wreck of a helicopter comes to lie, by the ground at that moment. A forecast has an answer of its own. */
  private restOf = (_from: number, rest: Rest): number | null => rest(this.vehicles());
  /** Whose doing what now comes down is; nobody's when the map has sent it. Only within one call. */
  private by: Side | null = null;
  /** The vehicles whose ground has gone, each with the cells of the obstacles that it was against before. Only within one call. */
  private dropped = new Map<Side, readonly number[]>();
  /** The spans that have no points left and have yet to fall. Only within one call. */
  private falling: Span[] = [];
  /** The same for the buildings that are slabs, or have a stage due. */
  private loose: Building[] = [];
  /** The fuel tanks that came down with what the last blast has brought down: it does nothing to them. */
  private droppedFuel: readonly number[] = [];
  /**
   * Bombs go off in this step, or shots are in the air that can bring down a slab: nobody has won before the last of them has
   * done what it does in it. Only within one call.
   */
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

  /**
   * The bombs of a Mangonel that go off in the same step do so together: each does what it does, in their order, and then the winner is
   * told. So it is with its shells while a slab hangs: one may crush the one side, and the next one the other.
   */
  step(dt: number): void {
    const { projectiles, terrain: { roof }, barges } = this.arena.state;
    const hangs = roof !== undefined && roof.slabs.length > 0;
    if (!projectiles.some((p) => (p.shell === 'bomb1910' ? barges !== undefined || isSpent(p.fuse - dt) : hangs && this.isOfVolley(p)))) return this.stepAll(dt);
    this.volley = true;
    damageBatch(this.arena, () => this.stepAll(dt));
    this.volley = false;
  }

  private stepAll(dt: number): void {
    const { state } = this.arena;
    for (const p of [...state.projectiles]) {
      if (this.isDecided() && !(this.volley && this.isOfVolley(p))) continue;
      this.by = p.fuel === undefined ? p.owner : this.payloads.get(p.id)?.by ?? null;
      if (p.shell === 'bomb1910') this.stepBomb(p, dt);
      else this.stepShell(p, dt);
      this.landDropped();
    }
  }

  /** Whether it can bring something down on somebody: a shell or a bomb, and where the next stage of something asks for no more, any shot. */
  private isOfVolley({ shell, fragment }: ProjectileState): boolean {
    return shell === 'bomb1910' || breaksBuildings(shell) || (!fragment && this.buildings.some((building) => building.drop?.[stageOf(building)]?.any));
  }

  /** Whether nothing but the shots of a volley can do anything more: the match is over, or will be with the last of them. */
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
      const slab = slabUnder(state.terrain, at);
      const { victims, fuel } = this.burst('shell', at, {
        owner: state.turn, points: SHELL_POINTS, reached, under: slab === undefined ? at : null, slab, tree: at, barrage,
      });
      for (const v of victims) if (v.hp > 0) applyDamage(this.arena, v, BASE_DAMAGE.shell * BLAST_SHARE, 'salvo', this.cause);
      this.scatterFuel([...fuel, ...this.dropSpans()]);
      this.landDropped();
    }
  }

  /**
   * A train runs over the whole track at once, after nothing that could stop it. It hurts and pushes the vehicles in the order
   * in which it reaches them, which is before it breaks what else stands or lies on the track: a tree there is still in the
   * way of one that is pushed, and a tank its to take. Nobody has won until the caller's batch is over. Other kinds of runs do
   * as much of this as RUNS has them do. What hangs over the track is out of reach of all of them.
   */
  runOver({ direction }: TrainRun, track: Track): void {
    const { state, world, emit } = this.arena;
    this.by = null;
    const { damage, pushes, breaks } = rulesOf(track);
    emit({ type: 'trainPassed', track: track.id, direction, ...kindIn(track) });
    const met = [state.player, state.computer].filter((v) => v.hp > 0 && isOnTrack(track, v))
      .sort((a, b) => direction * (placeAlong(track, a) - placeAlong(track, b)));
    for (const v of met) {
      applyDamage(this.arena, v, damage, track.kind ?? 'train', this.cause);
      if (v.hp <= 0) continue;
      if (pushes === 'clear') this.push(v, track, direction);
      if (pushes === 'shove') this.shove(v, track, direction);
    }
    if (!breaks) return;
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
    v.pushed = true;
    setDown(v, state.terrain, to);
    emit({ type: 'pushed', side: v.side, from, to: { x: v.x, y: v.y, z: v.z } });
    this.comeTo(v, from);
  }

  /** It may not drive, however little way there is for it, and stays on the level that it is on. */
  private shove(v: VehicleState, track: Track, direction: TrainRun['direction']): void {
    const { state, world, emit } = this.arena;
    const { x, z } = shovedTo(world, v, state[otherSide(v.side)], track, direction, raisedWalls(state));
    const from = { x: v.x, y: v.y, z: v.z };
    v.pushed = true;
    Object.assign(v, { x, z });
    refreshVehicle(v, state.terrain);
    emit({ type: 'pushed', side: v.side, from, to: { x, y: v.y, z } });
    if (x !== from.x || z !== from.z) this.comeTo(v, from);
  }

  /** What there is for one that has been pushed from there: it goes through what lies on the way, and stops. */
  private comeTo(v: VehicleState, from: Vec3): void {
    const to = { x: v.x, z: v.z };
    driveThrough(this.arena, v, from, null); // as a sword, a hazard beside the track is left standing
    const steps = Math.ceil(trig.hypot(to.x - from.x, to.z - from.z) / PUSH_STEP);
    const way = Array.from({ length: steps }, (_, i) => ({ x: from.x + ((to.x - from.x) * i) / steps, z: from.z + ((to.z - from.z) * i) / steps }));
    takeFuel(this.arena, v, [...way, to], from); // on each level that it comes over
    this.passJets(v, [from, to]);
    this.stopOn(v);
    this.passJets();
  }

  /** A vehicle has come to the end of its way: on burning ground it catches fire as from a fireball that lands on it. */
  stopOn(v: VehicleState): void {
    if (this.arena.state.phase !== 'over' && igniteOnGround(this.arena, v)) this.groundLit.add(v.side);
  }

  /** As a turn begins: see runJets(). */
  runJets(): void {
    this.putOut(runJets(this.arena));
  }

  /** A vehicle has moved: beside a jet, anywhere on its `way` when that is told, it is put out. */
  passJets(v?: VehicleState, way: readonly Spot[] = []): void {
    this.putOut(douse(this.arena, v && { v, way }));
  }

  /** The hydrants on these cells burst. */
  private open(cells: readonly number[]): void {
    this.putOut(burstHydrants(this.arena, cells));
  }

  /** The fires of these sides are out: nothing of this turn has set them alight any more, and all of it may do so again. */
  private putOut(sides: readonly Side[]): void {
    for (const side of sides) {
      this.fuelLit.delete(side);
      this.groundLit.delete(side);
      for (const { id, shell } of this.arena.state.projectiles) if (shell === 'molotov') this.payloads.get(id)?.affected.delete(side);
    }
  }

  save(): ShotsRecord {
    const all = [...this.payloads.values()];
    const thrown = all.filter(({ fuel }) => fuel === undefined);
    const throws = [...new Set(thrown.map((payload) => payload.affected))];
    const struckBy = new Map(thrown.map((payload) => [payload.affected, payload.struck]));
    const { arena } = this;
    const burning = (['player', 'computer'] as const).filter((side) => isOnFire(arena.state[side]));
    const litBy = new Map(all.flatMap(({ fuel, affected }) => (fuel === undefined ? [] : [[fuel, affected] as const])));
    return {
      nextId: this.nextId,
      throws: throws.map((sides) => [...sides].sort()),
      struck: throws.map((sides) => [...struckBy.get(sides)!].sort((a, b) => a - b)),
      fuel: [...litBy].map(([cell, sides]) => ({ cell, lit: [...sides].sort() })),
      fuelLit: [...this.fuelLit].sort(),
      groundLit: [...this.groundLit].sort(),
      ...(burning.length > 0 && { fires: Object.fromEntries(burning.map((side) => [side, causeOfFire(arena, side)])) }),
      payloads: [...this.payloads].map(([id, { damage, affected, fuel, by, missed, whole, track }]) => ({
        id, damage, ...(fuel === undefined ? { throw: throws.indexOf(affected) } : { fuel }),
        ...(by && { by }), ...(missed && { missed }), ...(whole && { whole }), ...(track && { track }),
      })),
    };
  }

  /** `record` must be a copy of its own: the shots go on in it. The projectiles that it is about are in the state already. */
  load({ nextId, throws, struck, fuel, fuelLit, groundLit, fires, payloads }: ShotsRecord): void {
    this.arena.fires = { ...fires };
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
   * What a stage lets stand is for the hulls to decide that are there at that moment. The player stays where it is; the computer
   * keeps down those that are `held`, by the Rising.building of each, or when that is left out those under it where it is now: also when it is
   * lost to that stage, as it is asked for places where it would not be, and nothing after that counts for it. Both are as the shots before have left
   * them: hurt by what falls, the player by the blasts too, and as high as the ground then is. Where a wreck comes to lie is for them to
   * decide as well: that is by the `wrecks` that are told, and for any other one by where the computer is now. Up to the first one of `rises` or
   * of `wrecks` for which that turns out otherwise, two forecasts are the same.
   * A 1910 shell is thrown back by the vehicles as they stand. `at`: the computer stands there instead, or, for null, is in the way of none.
   */
  forecast(dt: number, held?: ReadonlySet<number>, wrecks?: Laid, at: VehicleState | null = this.arena.state.computer): Forecast {
    const { player, computer } = this.arena.state;
    return this.flyAhead(dt, [{ ...player }, { ...(at ?? computer) }], at === null, { held, wrecks });
  }

  /**
   * The same of a throw that this side has yet to make, at these angles: it is the very one that comes of the next rolls, which are left as they are. By those it
   * also has in it what is scattered, of that throw as of what is in the air already: a fireball breaks what a later shell would have met.
   * `isPassed`: the other vehicle has driven out of its way. Null when it cannot be told what those rolls will be.
   */
  rehearse(side: Side, shell: ShellId, aim: Pick<VehicleState, 'yaw' | 'pitch'>, dt: number, isPassed = false): Forecast | null {
    const { state: { player, computer }, rng } = this.arena;
    const { state } = rng as SeededRng;
    if (state === undefined) return null;
    const dice = mulberry32(state);
    const parked = [player, computer].map((v) => ({ ...v, ...(v.side === side && { yaw: aim.yaw, pitch: aim.pitch }) }));
    return this.flyAhead(dt, parked, isPassed, {}, (flight) => flight.launch(parked.find((v) => v.side === side)!, shell), dice);
  }

  /**
   * What the shells of these salvos, which are on their way and come with the same turn, do as they come down, one after the other: each strikes what those before
   * it have left, of its own salvo as of the others. All of it is in one step, on what is there now. `held`: see forecast().
   */
  foretell(salvos: readonly Salvo[], held?: ReadonlySet<number>): Forecast {
    const { terrain, player, computer } = this.arena.state;
    const told = this.flyAhead(TICK, [{ ...player }, { ...computer }], false, { held }, (flight) => {
      for (const salvo of salvos) {
        flight.arena.state.turnNumber = salvo.lands; // by which the rubble falls as it does then
        flight.land(salvo);
      }
    });
    return { ...told, lands: [terrain], passes: [[]] };
  }

  /**
   * Flies a copy on, with the vehicles `parked` where they are to be, once it has been told to `begin` with something, by the rolls of `dice`: without them,
   * what a shot scatters as it comes down is left out. `held`, `wrecks`: see forecast().
   */
  private flyAhead(
    dt: number, parked: VehicleState[], isPassed: boolean, { held, wrecks }: { held?: ReadonlySet<number>; wrecks?: Laid },
    begin: (flight: Projectiles) => void = () => {}, dice?: Rng,
  ): Forecast {
    const { state, world } = this.arena;
    const terrain = copyOf(state.terrain);
    const gone = { x: -1000, hp: Infinity };
    const copy: MatchState = {
      ...state, terrain, projectiles: state.projectiles.filter((p) => dice || !p.fragment).map((p) => ({ ...p })), obstacles: [...state.obstacles],
      salvos: [...state.salvos], trains: [...state.trains], fuel: [...state.fuel], burning: [...state.burning],
      scenery: [...state.scenery], ...(state.spans && { spans: state.spans.map((span) => ({ ...span })) }),
      ...(state.passage && { passage: { ...state.passage } }),
      player: { ...state.player, ...gone }, computer: { ...state.computer, ...gone },
    };
    const result: Forecast = { dt, ground: world.ground, lands: [], after: terrain, passes: [], impacts: [], falls: [], rises: [], wrecks: [] };
    let land: Terrain | null = state.terrain;
    const now = (): Terrain => (land ??= copyOf(terrain));
    const step = () => Math.max(0, result.passes.length - 1);
    const emit = (event: SimEvent) => {
      if (event.type === 'terrainChanged' || event.type === 'hydrantBurst') land = null;
      if (event.type === 'spanFell') {
        const cells = event.cells.filter((cell) => isDeep(state, middleOf(cell)));
        if (cells.length > 0) result.falls.push({ step: step(), parts: [{ cells, bottom: Infinity }], land: now() });
      }
      if (event.type === 'slabFell') {
        land = null; // nothing hangs there any more, also where the ground is as it was
        const { cells, bottom, stage, deckOf, rides } = event;
        if (stage === undefined && !rides) {
          result.falls.push({ step: step(), parts: [{ cells, bottom }], ...(deckOf !== undefined && { deck: deckOf }), land: now() });
        }
        result.impacts.at(-1)!.land = now(); // that blast has brought it down, and hurts those whom it reaches after that
      }
      if (event.type === 'helicopterDown') {
        result.falls.push({ step: step(), parts: [], from: event.from, harm: BASE_DAMAGE.shell, land: now() });
      }
      if (event.type === 'dropStage') {
        land = null; // and something else may be due there
        const { harm, parts } = event;
        const lands = isFinal(event);
        if (harm > 0) result.falls.push({ step: step(), parts, ...(harm < Infinity && { harm }), ...(lands && { lands }), staged: true, land: now() });
        result.impacts.at(-1)!.land = now();
      }
      if (event.type !== 'impact') return;
      const { pos, shell, barrage } = event;
      result.impacts.push({ step: step(), pos, radius: BLAST_RADIUS[shell], ...(barrage !== undefined && { barrage }), land: now() });
    };
    const flight = new Projectiles(
      { state: copy, world: { ...world, terrain, spans: copy.spans }, rng: dice ?? (() => 0), emit },
      this.buildings.map((building) => ({ ...building })), this.seed,
      (pass) => result.passes[result.passes.length - 1].push({ ...pass, land: now() }),
    );
    flight.parked = parked; // as they are at that moment
    flight.isPassed = isPassed;
    flight.onBounce = () => (result.bounced ??= result.passes.length - 1);
    flight.isHeld = (rising, lost) => {
      const cells = rising.flatMap((one) => one.cells);
      if (isHeldDown(parked.slice(0, 1).filter((v) => !lost.includes(v)), { cells })) return true;
      const building = flight.buildings.indexOf(rising[0]);
      const isUnderIt = held ? held.has(building) : isHeldDown(parked.slice(1), { cells });
      result.rises.push({ step: step(), building, cells, held: isUnderIt });
      return isUnderIt;
    };
    flight.restOf = (from, rest) => {
      if (copy.projectiles.every((p) => p.fragment)) return rest(parked); // it was the last one: nobody is asked where it is from now on
      let lie = wrecks?.get(from); // told from the forecast that this one is like up to now
      if (!lie) {
        const then = restsUnder({ ...world, terrain: copyOf(terrain) }, copy.helicopters!.wrecks, from); // the ground goes on to change
        const player = { ...parked[0] };
        let last = { v: parked[1], at: then(parked) }; // each place is mostly asked about twice
        lie = {
          at: last.at,
          rest(v) {
            if (v.x !== last.v.x || v.z !== last.v.z || v.y !== last.v.y) last = { v: { ...v }, at: then([player, v]) };
            return last.at;
          },
        };
      }
      result.wrecks.push({ step: step(), from, at: lie.at, rest: lie.rest });
      return lie.at;
    };
    const shots = this.save();
    flight.load({
      ...shots,
      payloads: shots.payloads.map((p) => (p.track ? { ...p, track: { ...p.track, body: { ...p.track.body } } } : p)),
    });
    begin(flight);
    while (copy.projectiles.some((p) => !p.fragment) && result.passes.length < FORECAST_STEPS) {
      result.passes.push([]);
      result.lands.push(now());
      flight.step(dt);
      if (!dice) copy.projectiles = copy.projectiles.filter((p) => !p.fragment);
    }
    return result;
  }

  private fireBeam(shooter: VehicleState): void {
    const { state, emit } = this.arena;
    const target = state[otherSide(shooter.side)];
    const from = launchPoint(shooter, target, dry(state.terrain));
    const end = traceBeam(from, direction(shooter.yaw, shooter.pitch), state.terrain, target, state);
    const hovering = end.over;
    const part = end.hit === 'vehicle' ? hitPart(target, end.pos) : null;
    const reflected = part !== null && reflectsBeam(target);
    emit({ type: 'fired', side: shooter.side, shell: 'beam', proc: false });
    emit({ type: 'beam', side: shooter.side, from, to: end.pos, result: reflected ? 'reflected' : end.hit, ...(end.slab && { slab: end.slab.kind }) });
    // What the barrel reaches into, then what stands on the line.
    breakMet(this.arena, gunPivot(shooter), from, 'beam', 0, this.by);
    breakMet(this.arena, from, end.pos, 'beam', 0, this.by);
    if (end.hit === 'terrain' && !end.slab) this.fell(end.pos, 0, end.pos);
    const struck = end.hit === 'none' || end.slab ? [] : cellsAt(end.pos).filter((cell) => isLevelWith(state.terrain, cell, end.pos.y));
    this.open(underStrike(state.terrain, struck, end.pos));
    breakScenery(this.arena, struck, 'beam', this.by);
    const fuel = breakFuel(this.arena, [...fuelInBeam(state, from, end.pos), ...struck]); // it may end on the edge of that cell
    if (reflected) reflectBeam(this.arena, shooter, target);
    else if (part) dealDirect(this.arena, target, part, { shell: 'beam', damage: BASE_DAMAGE.beam, proc: false, pos: end.pos, by: this.cause });
    if (end.hit === 'terrain') this.hurt(() => { // a place on the edge of a cell is in that which it struck
      this.touch(end.slab?.cell ?? cellAt(end.pos.x, end.pos.z), end.slab !== undefined, new Set());
      fuel.push(...this.dropSlabs() ?? []);
    });
    if (hovering) this.hurt(() => this.bringDown(hovering));
    this.scatterFuel(fuel);
  }

  private launch(shooter: VehicleState, shell: ShellId): void {
    const { state, rng, emit } = this.arena;
    const from = launchPoint(shooter, this.other(shooter.side), state.terrain, state.obstacles);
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
        track: bomb ? { body: newBomb(from, vel), from, ahead: 0 } : undefined,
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
      if (startsInWater(state.terrain, p.pos)) return this.lose(p, { ...p.pos }, true);
      if (payload.whole && isAtTop(p)) {
        const jet = firstJet(state.terrain, p.pos, p.pos); // it is lost in that before it splits
        if (jet) return this.lose(p, jet.pos);
        this.split(p, payload);
      }
      const before = { ...p.pos };
      const { vel } = p;
      const used = moveInAir(p, left, payload.whole);
      left -= used;
      const hovering = p.fragment ? null : helicopterOn(state, before, p.pos, { vel, used });
      if (hovering) return this.hitHelicopter(p, hovering);
      const post = firstMet(state, before, p.pos);
      const over = slabBefore(post, state.terrain, before, vel, used);
      const splash = waterBefore(over ?? post, state.terrain, before, vel, used, GRAVITY);
      if (splash?.onGround) p.pos = splash.pos;
      const [water, slab] = splash?.onGround ? [null, null] : [splash, over];
      const met = slab || splash ? null : post;
      const jet = jetBefore(water ?? slab ?? met, state.terrain, before, p.pos);
      const harmless = p.fragment || payload.missed;
      if (!harmless) this.look({ id: p.id, pos: p.pos, met: jet ?? water ?? slab ?? met });
      const part = harmless ? null : hitBefore(jet ?? water ?? slab ?? met, target, p.pos);
      if (part) {
        // A dodged hammer is not gone: it flies on and shocks where it comes down.
        if (p.shell !== 'mjolnir' || !isDodged(this.arena, target)) return this.hitVehicle(p, target, part, before);
        payload.missed = true;
      }
      if (jet) return this.lose(p, jet.pos);
      if (water) return this.lose(p, water.pos, true);
      if (slab) return this.hitSlab(p, slab);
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

  /** It has come into the jet of a hydrant, or into the water of a `fountain`. */
  private lose(p: ProjectileState, pos: Vec3, fountain = false): void {
    this.remove(p);
    this.arena.emit({ type: 'shotLost', pos, shell: p.shell, fragment: p.fragment, ...(fountain && { fountain }) });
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
    if (target.hp > 0 && stopped(this.arena, target, p.shell)) { // one before it in the same volley may have made a wreck of it
      // The vehicle is spared, and not a hydrant under it: nobody can foretell whether a shot is stopped.
      if (BLAST_RADIUS[p.shell] === 0) this.open(this.lyingAt(p.pos, 0, p.pos).hydrants);
      return;
    }
    this.arena.emit({ type: 'impact', pos: p.pos, shell: p.shell, on: 'vehicle', radius: BLAST_RADIUS[p.shell], struck: target.side, vehicle: target.id, by: this.cause });
    const radius = BLAST_RADIUS[p.shell];
    let victims = blastVictims(this.arena.state, p.owner, p.pos, radius, target);
    const riders = onDecks(victims);
    let reached = this.lyingAt(p.pos, radius, p.pos);
    const fuel = breakFuel(this.arena, reached.fuel); // it digs nothing here
    if (breaksBuildings(p.shell)) this.breakGround(p.pos, SMALL_CRATER_RADIUS, this.pointsOf(p), payload.struck, false);
    let sunk: number[] = [];
    this.hurt(() => {
      const { id } = target;
      const crushed = this.dropSlabs();
      // What it has struck is no more once the slab has crushed that: the bike that may be left is only in the blast.
      const isStruck = target.hp > 0 && target.id === id;
      if (crushed) { // a slab that is down keeps it from nobody
        victims = withThose(blastVictims(this.arena.state, p.owner, p.pos, radius, isStruck ? target : null), riders);
        reached = this.lyingAt(p.pos, radius, p.pos);
        fuel.push(...crushed, ...this.breakFuelOf(reached.fuel, []));
      }
      this.fell(p.pos, radius);
      breakInBlast(this.arena, p.pos, radius, this.by);
      breakScenery(this.arena, reached.scenery, reached.cause, this.by);
      this.open(reached.hydrants);
      if (isStruck) dealDirect(this.arena, target, part, { shell: p.shell, damage: payload.damage, proc: p.proc, pos: p.pos, by: this.cause });
      for (const v of victims) if (v.hp > 0) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast', this.cause);
      if (p.shell === 'mjolnir') shock(this.arena, p.owner, p.pos, payload.affected);
      sunk = this.dropSpans();
    });
    if (p.shell === 'molotov') {
      this.ignite(target, payload);
      this.shatter(p.owner, before, payload);
    }
    this.scatterFuel([...fuel, ...sunk]);
  }

  /**
   * Any shot brings a helicopter down, and is spent on it: that is too high up for its blast to reach anybody or anything on the ground. Only
   * what it scatters, or the shock of the hammer, goes on from there. Fireballs fly past. A 1910 shell does not go off: there is no impact of it to
   * tell of, just that the helicopter comes down.
   */
  private hitHelicopter(p: ProjectileState, hovering: InAir): void {
    const payload = this.remove(p);
    const { pos } = hovering;
    p.pos = pos;
    if (p.shell !== 'bomb1910') this.arena.emit({ type: 'impact', pos, shell: p.shell, on: 'ground', radius: BLAST_RADIUS[p.shell], slab: Block.Metal, by: this.cause });
    this.hurt(() => this.bringDown(hovering));
    if (p.shell === 'molotov') this.shatter(p.owner, pos, payload);
    if (p.shell === 'mjolnir') shock(this.arena, p.owner, pos, payload.affected);
  }

  /** It falls on whoever is under it, for as much as a hit with a shell does, the opponent of the side whose turn it is first. */
  private bringDown({ place }: InAir): void {
    const { state } = this.arena;
    const { cells, under } = shootDown(this.arena, place, this.vehicles(), this.restOf);
    breakScenery(this.arena, cells, 'rubble', this.by);
    breakOnCells(this.arena, cells, 'crater', this.by);
    this.liftBombs(cells);
    this.changed(cells);
    for (const v of [state[otherSide(state.turn)], state[state.turn]]) if (under.includes(v)) applyDamage(this.arena, v, BASE_DAMAGE.shell, 'fell', this.cause);
  }

  /** The 1910 shells on the ground where a wreck has come down on these cells are on top of that now: they lie or roll on there, and their fuses burn on. */
  private liftBombs(cells: readonly number[]): void {
    if (cells.length === 0) return;
    for (const p of this.arena.state.projectiles) {
      const track = this.payloads.get(p.id)?.track;
      if (!track?.body.rolling || track.body.pos.y >= WRECK_TOP || !cornersOf(track.body.pos).some((at) => cellsAt(at).some((cell) => cells.includes(cell)))) continue;
      const up = (pos: Vec3): Vec3 => ({ ...pos, y: WRECK_TOP });
      [track.body.pos, track.from, p.pos] = [up(track.body.pos), up(track.from), up(p.pos)];
    }
  }

  private strike(p: ProjectileState, { obstacle, pos }: Met): void {
    breakObstacle(this.arena, obstacle, 'shot', this.by);
    p.pos = pos;
    this.hitGround(p, pos, obstacle);
  }

  /** It goes off where it has come to the slab, on that side of it. */
  private hitSlab(p: ProjectileState, slab: Touch): void {
    p.pos = slab.pos;
    this.hitGround(p, slab.pos, null, slab);
  }

  private hitGround(p: ProjectileState, before: Vec3, struck: Obstacle | null, slab?: Touch): void {
    if (p.fragment) this.landFireball(p, before, struck, slab);
    else this.hitTerrain(p, before, struck, slab);
  }

  /**
   * It comes down at `at`, the last place before what stopped it: everything it does around it is reckoned from there.
   * Only which cell it ran into is told by where it is now, inside of that. `struck`: the standing sword that ended it,
   * not the ground. The place is then on the edge of its cell. `slab`: the same for a slab over the ground.
   */
  private hitTerrain(p: ProjectileState, at: Vec3, struck: Obstacle | null, slab?: Touch): void {
    const { world } = this.arena;
    const payload = this.remove(p);
    // A sword that breaks another is spent. Looked at before the tree that it struck is felled: a sword does not
    // stand where one was, nor on a slab. And once more below: its own hit may have let something rise there, or a fuel tank fall.
    const stands = p.shell === 'sword' && !struck && !slab && holdsSword(world, p.pos) ? cellAt(p.pos.x, p.pos.z) : null;
    let broken: number[] = [];
    this.hurt(() => {
      const { victims, fuel } = this.burst(p.shell, at, {
        owner: p.owner, points: this.pointsOf(p), reached: payload.struck,
        under: struck ? middleOf(struck.cell) : slab ? null : p.pos, slab: slab?.kind, tree: struck || slab ? null : p.pos,
        on: slab?.cell ?? (struck ? undefined : cellsAt(p.pos)[0]),
      });
      for (const v of victims) if (v.hp > 0) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast', this.cause);
      broken = [...fuel, ...this.dropSpans()];
    });
    if (p.shell === 'molotov') this.shatter(p.owner, at, payload);
    if (p.shell === 'mjolnir') shock(this.arena, p.owner, at, payload.affected);
    if (stands !== null && holdsSword(world, middleOf(stands), this.arena.state.fuel)) standObstacle(this.arena, 'sword', stands);
    this.scatterFuel(broken);
  }

  /**
   * A shell goes off at `at`, on something else than a vehicle, and what it has left no points of the slabs comes down. Returns
   * those in its blast, for the caller to hurt in the batch that this is a part of, and the fuel tanks that it broke, to scatter
   * after that.
   */
  private burst(
    shell: ShellId, at: Vec3, { owner, points, reached, under, slab, on, tree, barrage }: Burst,
  ): { victims: VehicleState[]; fuel: number[] } {
    const { state, world, emit } = this.arena;
    const radius = BLAST_RADIUS[shell];
    emit({ type: 'impact', pos: at, shell, on: 'ground', radius, by: this.cause, ...(barrage !== undefined && { barrage }), ...(slab !== undefined && { slab }) });
    const inBlast = () => ({ victims: this.victims(owner, at, radius), lying: this.lyingAt(at, radius, under) });
    let caught = inBlast(); // before the ground is dug away
    const riders = onDecks(caught.victims);
    const dug = breaksBuildings(shell) && !(under && isWater(world, under.x, under.z))
      ? this.breakGround(at, SMALL_CRATER_RADIUS, points, reached, under !== null && isOpenGround(world, under.x, under.z)) : [];
    if (!breaksBuildings(shell) && on !== undefined) this.touch(on, slab !== undefined, reached);
    const crushed = this.dropSlabs();
    if (crushed) caught = inBlast(); // a slab that is down keeps it from nobody
    const { lying } = caught;
    const victims = withThose(caught.victims, riders);
    this.fell(at, radius, tree);
    breakInBlast(this.arena, at, radius, this.by);
    breakScenery(this.arena, lying.scenery, lying.cause, this.by);
    breakScenery(this.arena, dug, 'crater', this.by);
    this.open(lying.hydrants);
    return { victims, fuel: [...crushed ?? [], ...this.breakFuelOf(lying.fuel, dug)] };
  }

  /**
   * The cells on which a shot that goes off at `at` breaks a fuel tank, a piece of scenery or a hydrant: those in its blast, or without
   * one the cell that it has struck, on the ground as on a vehicle, but a hydrant only by underStrike(); when that was a slab over one, only what lies on that, on a deck.
   */
  private lyingAt(at: Vec3, radius: number, under: Spot | null): { fuel: number[]; scenery: number[]; hydrants: number[]; cause: SceneryCause } {
    const { state, world } = this.arena;
    if (radius > 0) {
      const hydrants = withinBlast(world, state.hydrants?.whole ?? [], at, radius);
      return { fuel: fuelInBlast(world, state.fuel, at, radius), scenery: sceneryInBlast(world, piecesOf(state), at, radius), hydrants, cause: 'blast' };
    }
    const struck = cellsAt(under ?? at).filter((cell) => (under !== null || isHeldUp(state.terrain, cell)) && isLevelWith(state.terrain, cell, at.y));
    return { fuel: struck, scenery: struck, hydrants: underStrike(state.terrain, struck, at), cause: 'shot' };
  }

  /** Who is in the blast of a shot that has struck no vehicle: in a forecast its parked player too, which is not in the match of that. */
  private victims(owner: Side, pos: Vec3, radius: number): VehicleState[] {
    const { state } = this.arena;
    const [player] = this.parked ?? [];
    return [...blastVictims(state, owner, pos, radius, null), ...(player && radius > 0 && blastReaches(state.terrain, player, pos, radius) ? [player] : [])];
  }

  private pointsOf({ owner, shell }: ProjectileState): number {
    return pointsTaken(this.arena.state[owner].id, shell);
  }

  /**
   * Digs the open ground around an explosion at `at`, where it `digs`, and then damages the buildings and the spans in
   * reach. Returns the cells of the crater, but for those that have what lies on them on a deck. A slab with no points left hangs until dropSlabs(), and a span stands until dropSpans(),
   * after the damage of the blast. `inAir`: too high over what is below it for any of that, but for the slabs.
   */
  private breakGround(at: Vec3, radius: number, points: number, reached: Set<number>, digs = true, inAir = false): number[] {
    const { state, world, emit } = this.arena;
    const spare = new Set([...standingCells(world, this.buildings), ...boatCells(state), ...bargeCells(state), ...standingWrecks(state)]);
    const crater = digs ? digCrater(world, at.x, at.z, radius === LARGE_CRATER_RADIUS, radius, spare, at.y) : [];
    const { cracked, bitten, fallen, roofs } = strikeBuildings(
      world, this.buildings, at, radius, points, reached, this.vehicles(),
      rubbleRng(this.seed, state.turnNumber), inAir,
    );
    const gone = [...crater, ...bitten.flatMap(({ cells }) => cells)];
    breakOnCells(this.arena, gone, 'crater', this.by);
    breakScenery(this.arena, [...bitten.flatMap(({ cells }) => cells), ...fallen.flat()], 'rubble', this.by);
    state.cracked = crackedCells(world, this.buildings);
    this.changed([...gone, ...fallen.flat()]);
    for (const cells of fallen) emit({ type: 'collapse', cells });
    for (const { cells, left } of bitten) emit({ type: 'buildingBitten', cells, left });
    for (const cells of cracked) emit({ type: 'buildingHit', cells });
    const bared = crater.filter((cell) => !isHeldUp(state.terrain, cell));
    this.loosen(roofs);
    if (inAir) return bared;
    const spans = world.spans ?? [];
    for (const span of strikeSpans(spans, this.buildings.length, at, radius, points, reached, raisedSpans(state))) {
      if (pointsLeft(span) === 0) this.falling.push(span);
      else emit({ type: 'spanHit', cells: [...span.cells], left: pointsLeft(span) });
    }
    strikeBoat(this.arena, this.buildings.length + spans.length, at, radius, points, reached);
    strikeStacks(this.arena, this.buildings.length + spans.length + 1, at, radius, points, reached);
    const first = this.buildings.length + spans.length + 1 + (state.stacks?.length ?? 0);
    for (const { cells, left } of strikeWrecks(this.arena, first, at, radius, points, reached)) {
      if (left === 0) this.changed(cells);
      emit({ type: left === 0 ? 'collapse' : 'buildingHit', cells });
    }
    return bared;
  }

  /** These have lost points: what is due to fall hangs until dropSlabs(). */
  private loosen(roofs: readonly Building[]): void {
    const { world, emit } = this.arena;
    if (roofs.length === 0) return;
    renewRoof(world.terrain, this.buildings);
    for (const roof of roofs) {
      if (isDue(roof)) {
        this.loose.push(roof);
        continue;
      }
      const left = leftUntil(roof, stageOf(roof));
      const slabs = hangingOf(roof);
      for (const { cells } of slabs) emit({ type: 'slabHit', cells: [...cells], left });
      if (slabs.length === 0) emit({ type: 'buildingHit', cells: standingCells(world, this.buildings).filter((cell) => roof.cells.includes(cell)) });
    }
  }

  /**
   * A shot that takes no points off buildings has struck this cell, or the slab over it: where any shot will do, it takes one off what
   * it has struck itself, the slab or a column that stands. The ground under a slab is no part of that.
   */
  private touch(cell: number, onSlab: boolean, reached: Set<number>): void {
    const { terrain, ground } = this.arena.world;
    this.loosen(this.buildings.filter((building, i) => {
      if (!building.drop?.[stageOf(building)]?.any || reached.has(i)) return false;
      const isOn = onSlab ? hangingOf(building).some(({ cells }) => cells.includes(cell))
        : isUp(this.buildings, building) && building.cells.includes(cell) && terrain.height[cell] > ground[cell];
      if (!isOn) return false;
      reached.add(i);
      building.lost = (building.lost ?? 0) + 1;
      return true;
    }));
  }

  /**
   * The slabs that this blast has left no points come down, before it hurts anybody, and of what comes down in stages all that are
   * due, one after the other. Returns the fuel tanks that they broke, or null when nothing has fallen. Nobody has won until the
   * caller's batch is over.
   */
  private dropSlabs(): number[] | null {
    this.droppedFuel = [];
    if (this.loose.length === 0) return null;
    const fuel: number[] = [];
    for (let due = this.loose.splice(0); due.length > 0; due = due.filter(isDue)) fuel.push(...this.dropStage(due));
    return fuel;
  }

  /**
   * The next stage of each of these. All that stands or lies where something falls, or goes, is broken, the dormant buildings of the
   * stage rise, all of them whole or none at all, which who is lost to that very stage does not hinder, its fuel tanks come down where they may lie by then, for whoever touches one and lives on to take at once, and then whoever is under it is
   * hurt, or loses all that it has, and so is whose hull is in the way of what lands under the open sky (isHarmedBy()): the opponent of the side whose turn it is first. Of a vehicle that the stage kills, the motorbike
   * that may be left has the next stage of the same blast fall on it as well, and none is left by a stage that isFinal().
   * With a deck goes what stands on it, and each other one that has no way off without it, as if that had lost its points too. Who is on it comes to the ground, before what is under it is hurt.
   */
  private dropStage(due: readonly Building[]): number[] {
    const { state, world, emit } = this.arena;
    const stranded = strandedBy(this.buildings, (place) => this.buildings[place].collapsed || due.includes(this.buildings[place])).map((place) => this.buildings[place]);
    const falling = [...due, ...stranded];
    const roofs = [...falling, ...carriedBy(this.buildings, falling).filter((one) => !due.includes(one))];
    const decks = falling.filter(({ slabs = [] }) => slabs.some(({ deck }) => deck)).map((roof) => this.buildings.indexOf(roof));
    const sides = [state[otherSide(state.turn)], state[state.turn], ...(this.parked ?? [])];
    const riders = sides.filter((v) => decks.some((deck) => isOnDeck(state.terrain, v, deck))).map((v) => ({ v, from: { x: v.x, y: v.y, z: v.z } }));
    const fallen = roofs.map((roof) => {
      const at = stageOf(roof);
      const stage = stagesOf(roof)[at];
      return {
        roof, stage, at: at + 1, slabs: stage.slabs.map((i) => roof.slabs![i]),
        gone: dormantsOf(this.buildings, roof, 'to', at + 1).flatMap(({ cells }) => cells), rising: dormantsOf(this.buildings, roof, 'from', at + 1),
      };
    });
    const cells = [...new Set(fallen.flatMap(({ stage, gone }) => [...stage.cells, ...gone]))];
    for (const { roof, at } of fallen) {
      if (roof.drop) roof.stage = at;
      roof.collapsed = at === stagesOf(roof).length;
    }
    breakScenery(this.arena, cells, 'rubble', this.by);
    breakOnCells(this.arena, cells, 'crater', this.by);
    const fuel = breakFuel(this.arena, state.fuel.filter((cell) => cells.includes(cell)));
    const sunk = fallen.flatMap(({ gone }) => gone);
    crush(world, sunk);
    const under = new Set([...fallOnto(world, [{ cells }]), ...sunk]);
    const hurt = sides.flatMap((v) => {
      const stage = v.hp > 0 && !riders.some((one) => one.v === v) ? fallen.find((one) => one.stage.harm > 0 && isHarmedBy(one.stage, v))?.stage : undefined;
      return stage ? [{ v, stage, isLost: (v.id !== 'runner' || isFinal(stage)) && stage.harm >= v.hp }] : [];
    });
    for (const { stage, rising } of fallen) {
      if (rising.length === 0) continue;
      const isHeld = !isNeverHeld(stage, rising.flatMap((building) => building.cells))
        && this.isHeld(rising, hurt.filter((one) => one.isLost && one.stage === stage).map(({ v }) => v)); // all of them or none: see isHeldDown()
      for (const building of rising) {
        if (!isHeld) rise(world, building);
        for (const cell of building.cells) under.add(cell);
      }
    }
    renewRoof(world.terrain, this.buildings);
    if (roofs.some(({ drop }) => drop)) state.cracked = crackedCells(world, this.buildings);
    this.changed([...under]);
    for (const { roof, stage, slabs, at } of fallen) {
      for (const { cells: on, bottom, top, kind, deck, rides } of slabs) {
        emit({
          type: 'slabFell', cells: [...on], bottom, top, kind, ...(roof.drop && { stage: at }), ...(deck && { deckOf: this.buildings.indexOf(roof) }),
          ...(rides && { rides }),
        });
      }
      if (!roof.drop) continue;
      const [{ kind }] = roof.slabs!;
      const model = roof.slabs!.find((slab) => slab.model)?.model;
      emit({ type: 'dropStage', drop: this.buildings.indexOf(roof), cells: [...stage.cells], parts: [...stage.parts], stage: at, stages: roof.drop.length, harm: stage.harm, kind, ...(model && { model }) });
    }
    const tanks = fallen.flatMap(({ stage }) => stage.tanks).filter((cell) => mayFallOn(state, cell) && !isUnderHull(this.vehicles().filter(({ hp }) => hp === 0), cell));
    if (tanks.length > 0) {
      state.fuel = [...state.fuel, ...tanks].sort((a, b) => a - b);
      this.droppedFuel = [...this.droppedFuel, ...tanks];
      emit({ type: 'fuelDropped', cells: tanks });
    }
    for (const { v, from } of riders) this.dropOff(v, from, fallen.find(({ stage }) => stage.cells.includes(cellAt(from.x, from.z)))!.stage.cells);
    for (const { v, stage } of hurt) {
      const { harm } = stage;
      applyDamage(this.arena, v, harm === Infinity ? v.hp : harm, harm === Infinity ? 'crushed' : 'fell', this.cause);
      if (v.hp > 0 && isFinal(stage)) applyDamage(this.arena, v, v.hp, 'crushed', this.cause); // the bike that was left of it
    }
    if (tanks.length > 0) for (const v of this.inTurn(this.vehicles())) takeFuel(this.arena, v, []);
    return fuel;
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
    if (!to) return drown(this.arena, v, this.cause);
    const from = { x: v.x, y: v.y, z: v.z };
    setDown(v, state.terrain, to);
    emit({ type: 'ashore', side: v.side, from, to: { x: v.x, y: v.y, z: v.z } });
    driveThrough(this.arena, v, to, null);
    takeFuel(this.arena, v, [to, to]);
    this.passJets();
  }

  /**
   * A vehicle that was on a deck that has fallen comes to the ground, on the cell with room for it to which it is the shortest way from where
   * it was, over the ground: see landFrom(). When all of those are taken it is the nearest one on the whole map: see bankFor(). It has the
   * damage of that, and is not crushed by what fell with it. When there is no such cell either it is lost where it is, with all that it has left.
   */
  private dropOff(v: VehicleState, from: Vec3, cells: readonly number[]): void {
    const { state, world, emit } = this.arena;
    const onGround = (spot: Spot): VehicleState => ({ ...v, ...spot, y: heightAt(state.terrain, spot.x, spot.z), deck: undefined });
    const isFree = (spot: Spot) => !isBurning(state, spot) && touchedBy(state, onGround(spot)).length === 0;
    const other = this.vehicles().find(({ side }) => side !== v.side)!;
    const isRoom = mayBeSetDown(world, v, other, isFree);
    let cell: number | undefined;
    for (const ring of landFrom(world, v, cells)) {
      cell = ring.find(isRoom);
      if (cell !== undefined) break;
    }
    const free = cell === undefined ? bankFor(world, v, other, isFree) : middleOf(cell);
    const to = free ?? { x: v.x, z: v.z };
    this.dropped.delete(v.side);
    setDown(v, state.terrain, to);
    emit({ type: 'droppedOff', side: v.side, from, to: { x: v.x, y: v.y, z: v.z } });
    if (!free) return drown(this.arena, v, this.cause, 'fell');
    driveThrough(this.arena, v, to, null);
    takeFuel(this.arena, v, [to, to]);
    this.passJets();
    if (v.hp > 0) applyDamage(this.arena, v, FALL_DAMAGE, 'fell', this.cause);
  }

  /** Whose doing what now comes down is, as an impact and the damage tell it. */
  private get cause(): Cause {
    return this.by ?? 'field';
  }

  private vehicles(): readonly VehicleState[] {
    const { player, computer } = this.arena.state;
    return this.parked ?? [player, computer];
  }

  /** Those of them that live, the side whose turn it is first: of two that touch the same fuel tank it gets that. */
  private inTurn(vehicles: readonly VehicleState[]): VehicleState[] {
    const { turn } = this.arena.state;
    return vehicles.filter(({ hp }) => hp > 0).sort((a, b) => Number(b.side === turn) - Number(a.side === turn));
  }

  private other(side: Side): VehicleState {
    return this.vehicles().find((v) => v.side !== side)!;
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
    for (const v of this.parked ?? []) refreshVehicle(v, state.terrain);
    const { height, kind, crater } = state.terrain;
    emit({
      type: 'terrainChanged', cells,
      height: cells.map((cell) => height[cell]), kind: cells.map((cell) => kind[cell]), crater: cells.map((cell) => crater[cell]),
    });
    douseGround(this.arena);
    this.open(cells); // dug away, or buried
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
   * shot's, not the vehicle's. What the vehicle was against before is spared: a train has pushed it there. A fuel tank that it has come down to is its own.
   */
  private landDropped(): void {
    if (this.dropped.size === 0) return; // asked for every shot at every step
    const { state } = this.arena;
    for (const v of [state.player, state.computer]) {
      const against = this.dropped.get(v.side);
      if (against && v.hp > 0 && state.phase !== 'over') trample(this.arena, v, 'crater', this.by, against);
    }
    if (state.phase !== 'over') for (const v of this.inTurn([state.player, state.computer])) if (this.dropped.has(v.side)) takeFuel(this.arena, v, []);
    this.dropped.clear();
  }

  private ignite(v: VehicleState, payload: Payload): void {
    if (payload.affected.has(v.side)) return;
    payload.affected.add(v.side);
    if (payload.fuel !== undefined) this.fuelLit.add(v.side);
    igniteVehicle(payload.fuel !== undefined && !payload.by ? this.ofOthers() : this.arena, v, this.cause);
  }

  /** The arena for a fire that is not the doing of the side on turn: the event says so. */
  private ofOthers(): Arena {
    const { arena } = this;
    return { ...arena, emit: (e) => arena.emit(e.type === 'burn' ? { ...e, by: null } : e) };
  }

  /** Breaks the fuel tanks that a blast has reached, or whose ground it has dug away: not those that it has only just brought down. */
  private breakFuelOf(reached: readonly number[], dug: readonly number[]): number[] {
    const there = this.arena.state.fuel.filter((cell) => !this.droppedFuel.includes(cell));
    return breakFuel(this.arena, there.filter((cell) => reached.includes(cell) || dug.includes(cell)));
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
      const rise = topBelow(state.terrain, x, from.y, z) - from.y;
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

  private landFireball(p: ProjectileState, pos: Vec3, struck: Obstacle | null, slab?: Touch): void {
    const { state, world, emit } = this.arena;
    const payload = this.remove(p);
    emit({ type: 'impact', pos, shell: 'molotov', on: 'ground', radius: FIREBALL_REACH, by: this.cause, ...(slab && { slab: slab.kind }) });
    // On a deck, as on any slab, it goes out: it only breaks what lies there.
    const under = slab ? [] : cellsAt(struck ? middleOf(struck.cell) : p.pos);
    for (const cell of under) lightGround(this.arena, cell, this.by); // before a tree there is felled: that was no grass
    const lying = this.lyingAt(pos, 0, slab ? null : struck ? middleOf(struck.cell) : p.pos).fuel;
    const reachedScenery = [...sceneryInBlast(world, piecesOf(state), pos, FIREBALL_REACH), ...under.filter((cell) => !isHeldUp(state.terrain, cell))];
    this.fell(pos, FIREBALL_REACH, struck || slab ? null : p.pos);
    breakScenery(this.arena, reachedScenery, 'blast', this.by);
    const fuel = breakFuel(this.arena, lying);
    for (const v of blastVictims(state, p.owner, pos, FIREBALL_REACH, null)) this.ignite(v, payload);
    this.scatterFuel(fuel);
  }

  private stepBomb(p: ProjectileState, dt: number): void {
    const { state } = this.arena;
    const track = this.payloads.get(p.id)?.track;
    if (!track) throw new Error(`projectile ${p.id} has no track`);
    const { body } = track;
    const { terrain, obstacles, barges } = state;
    const own = this.other(otherSide(p.owner));
    const other = this.other(p.owner);
    const target = this.isPassed ? { ...other, x: -1000 } : other;
    const field: BombField = { terrain, obstacles, barges, ...lightersOf(state), helicopters: state.helicopters, own };
    if (body.rolling) settle(body, terrain);
    const look: BombLook = (pos, met) => this.look({ id: p.id, pos, met });
    if (p.rolling) look(rollingCentre(p.pos), null); // so slow that once a step will do
    const goesOff = isSpent(p.fuse - dt); // told as step() tells it
    track.ahead -= dt;
    while (!isSpent(body.fuse) && (goesOff || track.ahead < -1e-9)) {
      const before = { ...body };
      track.from = body.pos;
      const { used, end, off } = tickBomb(body, target, field, this.arena, look);
      if (end?.over && !goesOff && track.ahead + used > 1e-9) {
        // It is not there yet: the tick is made again with the next step, by what there is then. Nothing on it before that has changed anything.
        const share = -track.ahead / used;
        p.pos = {
          x: before.pos.x + (body.pos.x - before.pos.x) * share,
          y: before.pos.y + (body.pos.y - before.pos.y) * share,
          z: before.pos.z + (body.pos.z - before.pos.z) * share,
        };
        p.vel = body.vel;
        p.fuse = shownFuse(before, track.ahead);
        track.body = before;
        return;
      }
      if (off === target) this.onBounce?.();
      track.ahead += used;
      if (!end) continue;
      if (end.over) return this.hitHelicopter(p, end.over);
      if (end.by === 'jet' || end.by === 'fountain') return this.lose(p, { ...end.pos }, end.by === 'fountain');
      p.pos = body.pos; // where predictBomb() ends too
      if (end.by === 'barge') return this.explodeBomb(p, true);
      this.remove(p);
      return;
    }
    // The body is up to one tick ahead: show the point in between.
    const behind = goesOff ? 0 : Math.max(0, track.ahead) / TICK;
    p.pos = {
      x: body.pos.x + (track.from.x - body.pos.x) * behind,
      y: body.pos.y + (track.from.y - body.pos.y) * behind,
      z: body.pos.z + (track.from.z - body.pos.z) * behind,
    };
    p.fuse = goesOff ? 0 : shownFuse(body, track.ahead);
    p.vel = body.vel;
    p.rolling = body.rolling;
    if (goesOff) this.explodeBomb(p);
  }

  /** `atBarge`: it has struck one, which it breaks at whatever height, and as on anything built it digs nothing. */
  private explodeBomb(p: ProjectileState, atBarge = false): void {
    const { state, world, emit } = this.arena;
    const radius = BLAST_RADIUS.bomb1910;
    // The bombs of a Mangonel hurt as far, but dig less.
    const crater = state[p.owner].id === 'mangonel' ? MEDIUM_CRATER_RADIUS : LARGE_CRATER_RADIUS;
    const payload = this.remove(p);
    const slab = slabUnder(state.terrain, p.pos);
    emit({ type: 'impact', pos: p.pos, shell: p.shell, on: 'ground', radius, by: this.cause, ...(slab !== undefined && { slab }) });
    const inBlast = () => ({ victims: this.victims(p.owner, p.pos, radius), lying: this.lyingAt(p.pos, radius, p.pos) });
    let caught = inBlast();
    const riders = onDecks(caught.victims);
    const { x, y, z } = p.pos;
    const isOver = inMap(x, z) && isSheltered(state.terrain, cellAt(x, z), y); // on a slab, or in the air over one
    const inAir = !atBarge && y - topBelow(state.terrain, x, y, z) > crater;
    const dug = !inAir || state.terrain.roof
      ? this.breakGround(p.pos, crater, this.pointsOf(p), payload.struck, !isOver && !inAir && !atBarge, inAir) : [];
    let broken: number[] = [];
    this.hurt(() => {
      const crushed = this.dropSlabs();
      if (crushed) caught = inBlast(); // a slab that is down keeps it from nobody
      const { lying } = caught;
      const victims = withThose(caught.victims, riders);
      this.fell(p.pos, crater); // off the ground there is no crater to take them
      breakInBlast(this.arena, p.pos, radius, this.by);
      breakScenery(this.arena, lying.scenery, 'blast', this.by);
      breakScenery(this.arena, dug, 'crater', this.by);
      this.open(lying.hydrants);
      const fuel = this.breakFuelOf(lying.fuel, dug);
      // One before it in the same volley may have made a wreck of it.
      for (const v of victims) if (v.hp > 0) applyDamage(this.arena, v, payload.damage * BLAST_SHARE, 'blast', this.cause);
      broken = [...crushed ?? [], ...fuel, ...this.dropSpans()];
    });
    this.scatterFuel(broken);
  }
}

/** A shot in the air: a fireball, a flying sword that has yet to split, or any other. */
export interface Piece { fragment: boolean; whole: boolean; damage: number }

/**
 * Whether these can be what one throw of this shell has in the air. Some of it may have come down already, so there
 * may be fewer, but what is there shares the damage of the shell among as many as were thrown.
 */
export const isOneThrow = (id: VehicleId, shell: ShellId, pieces: readonly Piece[]): boolean => partsDown(id, shell, pieces) !== null;

/** How many parts of that throw are no longer in the air: swords of those that split, fireballs of bottles, else shells. Null when it is none. */
export function partsDown(id: VehicleId, shell: ShellId, pieces: readonly Piece[]): number | null {
  if (shell === 'beam') return null; // it is not in the air at all
  // What one that was thrown becomes: a sword the swords that it splits into, a bottle its fireballs.
  const parts = shell === 'sword' ? swordsFrom(id) : shell === 'molotov' ? FIREBALLS : 1;
  const isPart = ({ fragment, whole }: Piece) => (shell === 'sword' ? !whole : fragment);
  const inAir = pieces.reduce((sum, piece) => sum + (isPart(piece) ? 1 : parts), 0);
  const [least, most] = countsOf(id);
  for (let count = least; count <= most; count++) {
    const share = BASE_DAMAGE[shell] / count;
    const split = shell === 'sword' ? share / parts : share; // divided in the order of the rules, so the same digits
    if (inAir <= count * parts && pieces.every((piece) => piece.damage === (isPart(piece) ? split : share))) return count * parts - inAir;
  }
  return null;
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

/** Whether the gun of a Mangonel is raised so far that some of its pellets may fly to behind it. */
export const mayThrowBack = ({ pitch }: VehicleState): boolean => pitch + PELLET_PITCH_SPREAD > Math.PI / 2;

/**
 * Whether a pellet of the shell or boulder that this Mangonel has thrown can have come down within `radius` of one of
 * these cells. All fly straight on from the gun, spread to the sides, and none has flown for longer than those that are
 * still in the air.
 */
export function mayHaveReached(
  shooter: VehicleState, inAir: readonly ProjectileState[], cells: readonly number[], radius: number,
): boolean {
  const isBack = mayThrowBack(shooter);
  // Nearly straight up it is told by how much slower they rise: from the gun to the side they have hardly come.
  const flown = isBack ? flownBy(inAir) : Math.min(...inAir.map(({ pos, vel }) => trig.hypot(pos.x - shooter.x, pos.z - shooter.z) / trig.hypot(vel.x, vel.z)));
  const fastest = MUZZLE_SPEED * trig.cos(Math.max(0, Math.abs(shooter.pitch) - PELLET_PITCH_SPREAD));
  const farthest = VEHICLES[shooter.id].muzzleLen + fastest * flown + radius + EDGE;
  const [ahead, aside] = [trig.cos(PELLET_YAW_SPREAD), trig.sin(PELLET_YAW_SPREAD)];
  // Those that fly back do so from the muzzle, which is still a little before the middle of the hull, and so pass a little beside the spread from there.
  const beside = radius + EDGE + (isBack ? VEHICLES[shooter.id].muzzleLen * trig.cos(shooter.pitch) : 0);
  return cells.some((cell) => {
    const { x, z } = middleOf(cell);
    const [dx, dz] = [x - shooter.x, z - shooter.z];
    const away = trig.hypot(dx, dz);
    if (away > farthest) return false;
    const onward = dx * trig.sin(shooter.yaw) + dz * trig.cos(shooter.yaw);
    const along = isBack ? Math.abs(onward) : onward;
    const across = Math.abs(dx * trig.cos(shooter.yaw) - dz * trig.sin(shooter.yaw));
    // From the nearer edge of the spread, or from the gun when that is nearer still.
    const off = along * ahead + across * aside > 0 ? across * ahead - along * aside : away;
    return off <= beside;
  });
}

/**
 * How many seconds ago at most a side threw these 1910 bombs, those of its throw that are left: none can have climbed faster than its gun was
 * raised, and one that has touched nothing has lost of that what it falls faster now. Of any others, whose fuses began to burn at some time, it
 * is the longest flight and the whole fuse.
 */
export function thrownAgo({ pitch }: VehicleState, tracks: readonly (BombTrack | undefined)[]): number {
  const climb = MUZZLE_SPEED * trig.sin(Math.min(Math.PI / 2, pitch + PELLET_PITCH_SPREAD));
  const flying = tracks.flatMap((track) => (track && !track.body.lit ? [(climb - track.body.vel.y) / GRAVITY + TICK] : []));
  return Math.min(MAX_TIME + BOMB_FUSE, ...flying);
}

/**
 * The same of its 1910 bombs, thrown so many seconds ago, by the distance alone: one bounces off walls and slides off hulls, any way, but that
 * never makes it faster than it left the gun.
 */
export function mayBombHaveReached({ id, x, z }: VehicleState, ago: number, cells: readonly number[], radius: number): boolean {
  const farthest = VEHICLES[id].muzzleLen + MUZZLE_SPEED * ago + radius + EDGE;
  return cells.some((cell) => trig.hypot(middleOf(cell).x - x, middleOf(cell).z - z) <= farthest);
}

/** For how many seconds the longest of these has flown that were thrown upwards, by how much slower it rises than it did at first. */
const flownBy = (thrown: readonly Pick<Moving, 'vel'>[]): number => Math.max(...thrown.map(({ vel }) => (
  (Math.sqrt(Math.max(0, MUZZLE_SPEED * MUZZLE_SPEED - vel.x * vel.x - vel.z * vel.z)) - vel.y) / GRAVITY
)));

/**
 * Whether one of the swords that this Mangonel has thrown can have split by now, by those that are still whole: none has flown for longer than these, as told by how
 * much slower they rise than they did at first, and the one that was thrown the flattest is the first at the top of its arc.
 */
export function mayHaveSplit(shooter: VehicleState, whole: readonly Moving[]): boolean {
  return flownBy(whole) >= (MUZZLE_SPEED * trig.sin(shooter.pitch - PELLET_PITCH_SPREAD)) / GRAVITY - EDGE;
}

/** The most helicopters that one throw can bring down: each part of it is spent on one, but the fireballs of a bottle fly past. */
export const downAtMost = (id: VehicleId, shell: ShellId): number => (
  shell === 'beam' ? 1 : countsOf(id)[1] * (shell === 'sword' ? swordsFrom(id) : 1)
);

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
  const { pos: end, slab } = traceShot(pos, vel, dry(terrain), null); // the others may pass a jet that takes that one
  // The ground there; against a wall, the height at which it strikes.
  const top = slab?.top ?? heightAt(terrain, end.x, end.z);
  const level = Math.min(top, end.y + MAX_STEP);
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
 * also stand where they come down and fell the trees they strike; without it they only break. A hydrant that one of them ends on bursts.
 * With the `world` too the helicopters are there, and fall as in the match, or as `choose` has it for shootDown(); else they are none of the things that are met.
 */
export function traceThrow(
  id: VehicleId, from: Vec3, vel: Vec3, target: VehicleState, state: MatchState, ground: Uint8Array | null = null, world?: Arena['world'],
  choose?: Parameters<typeof shootDown>[3],
): SwordTrace[] {
  const { terrain, obstacles, salvos, trains, fuel, burning, scenery, hydrants } = state;
  const mayBurst = hydrants !== undefined && hydrants.whole.length > 0; // one sword that ends on a hydrant raises a jet before the others
  if (obstacles.length === 0 && !ground && !mayBurst) {
    const middle = traceSword(from, vel, terrain, target, obstacles);
    const { split } = middle;
    if (!split) return [middle];
    return [middle, ...armsOf(id, split, terrain).map((arm) => traceShot(split.pos, arm, terrain, target))];
  }
  const land = ground ? { ...terrain, height: terrain.height.slice(), kind: terrain.kind.slice() } : mayBurst ? { ...terrain } : terrain;
  const copy: MatchState = {
    ...state, terrain: land, obstacles: [...obstacles], salvos: [...salvos], trains: [...trains], fuel: [...fuel],
    burning: [...burning], scenery: [...scenery],
  };
  if (!world) delete copy.helicopters;
  const stage = { state: copy, emit: () => {} };
  return traceSwords(from, vel, target, copy, {
    arms: (split) => armsOf(id, split, land),
    hit: (pos) => void openJets(copy, underStrike(land, cellsAt(pos), pos)),
    over: ({ place }) => {
      const { cells } = shootDown({ ...stage, world: { ...world!, terrain: land } }, place, [state.player, state.computer], choose);
      for (const cell of cells) copy.obstacles = copy.obstacles.filter((one) => one.cell !== cell);
    },
    down: (pos, met, slab) => {
      if (!slab) openJets(copy, met ? [met.obstacle.cell] : cellsAt(pos));
      if (met) return breakObstacle(stage, met.obstacle, 'shot');
      if (!ground || slab) return;
      const field = { terrain: land, ground };
      const stands = holdsSword(field, pos);
      const cell = cellAt(pos.x, pos.z);
      fellTrees(field, pos, BLAST_RADIUS.sword, cell);
      if (stands) standObstacle(stage, 'sword', cell);
    },
  });
}

/** Those of them that a blast has reached on a deck: it has hurt them, whether that then falls with them or not. */
const onDecks = (victims: readonly VehicleState[]): VehicleState[] => victims.filter(({ deck }) => deck !== undefined);
const withThose = (victims: VehicleState[], more: readonly VehicleState[]): VehicleState[] => [...victims, ...more.filter((v) => !victims.includes(v))];

/** Whether this shell damages the buildings around the place where it explodes; the 1910 shell has rules of its own. */
const breaksBuildings = (shell: ShellId): boolean => shell === 'shell' || shell === 'boulder';

/** Water takes a shot that comes down in it: it digs nothing and damages no building. */
function isWater({ terrain }: Arena['world'], x: number, z: number): boolean {
  return inMap(x, z) && terrain.kind[cellAt(x, z)] === Block.Water;
}

/**
 * Whether a sword that came down here stays: on open ground or rubble, not on a structure, a tree or water, nor under a slab that is too low
 * for it, nor with a fuel tank, unless a deck holds that over it. One that lay there is broken by the hit, so that this is one of `fuel` that came down with it.
 */
export function holdsSword(world: Arena['world'], { x, z }: Pick<Vec3, 'x' | 'z'>, fuel: readonly number[] = []): boolean {
  if (!inMap(x, z)) return false;
  const [{ terrain }, cell] = [world, cellAt(x, z)];
  if (fuel.includes(cell) && !isHeldUp(terrain, cell)) return false;
  return (isOpenGround(world, x, z) || terrain.kind[cell] === Block.Rubble) && hasRoom(terrain, cell, terrain.height[cell], HAZARD_HEIGHT);
}

/** What the slab is of on which something at this place lies, if it does. */
function slabUnder({ roof }: Terrain, { x, y, z }: Vec3): Block | undefined {
  if (!roof || !inMap(x, z)) return undefined;
  const cell = cellAt(x, z);
  return roof.slabs.find(({ cells, top }) => y === top && cells.includes(cell))?.kind;
}

const copyOf = ({ height, kind, crater, roof, fountain, jets }: Terrain): Terrain => (
  { height: height.slice(), kind: kind.slice(), crater: crater.slice(), ...(roof && { roof }), ...(fountain && { fountain }), ...(jets && { jets }) }
);

/** The cell of a place, in a list; none off the map. */
const cellsAt = ({ x, z }: Pick<Vec3, 'x' | 'z'>): number[] => (inMap(x, z) ? [cellAt(x, z)] : []);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Whether a 1910 shell with so much of its fuse left goes off. */
const isSpent = (fuse: number): boolean => fuse <= 1e-9;

/** Whether the fuse of a 1910 shell burns, by what is shown of it: it has touched something. That it rolls tells it too early, as its body is ahead of that. */
export const isFuseLit = ({ fuse }: Pick<ProjectileState, 'fuse'>): boolean => fuse < BOMB_FUSE;

/** What is shown of the fuse of a 1910 shell whose body is so many seconds `ahead` of that. */
export const shownFuse = ({ fuse, lit }: Pick<BombBody, 'fuse' | 'lit'>, ahead: number): number => (
  lit ? Math.min(BOMB_FUSE, fuse + (Math.abs(ahead) > 1e-9 ? ahead : 0)) : BOMB_FUSE
);

function newBomb(from: Vec3, vel: Vec3): BombBody {
  return { pos: { ...from }, vel: { ...vel }, fuse: BOMB_FUSE, rolling: false };
}

/** Where a 1910 shell will be on every tick until it explodes, if both vehicles stay where they are, or until it is lost in a jet or off the map. */
export const predictBomb = (...[from, vel, target, terrain, obstacles = [], barges, around]: BombShot): Vec3[] => (
  traceBomb(from, vel, target, { terrain, obstacles, barges, ...around }).path
);

/** The same until it is spent on a helicopter, where the field has any: `over` is that one. */
export function traceBomb(from: Vec3, vel: Vec3, target: VehicleState, field: BombField): { path: Vec3[]; over: InAir | null } {
  const path = [from];
  const { over = null } = followBomb(from, vel, target, field, (pos) => path.push(pos));
  return { path, over };
}

type BombShot = [
  from: Vec3, vel: Vec3, target: VehicleState, terrain: Terrain, obstacles?: readonly Obstacle[], barges?: Barges, around?: Omit<BombField, 'terrain' | 'obstacles' | 'barges' | 'clear'>,
];

/** How a predicted 1910 shell ends. */
export interface BombLanding {
  /** Where it goes off, or was last. */
  pos: Vec3;
  /** Seconds after the shot. */
  time: number;
  /** By its fuse, or by what ended it before. */
  by: BombEnd['by'] | 'fuse';
  /** It has come into water that takes it, to a helicopter, or off the map without touching anything, and does not go off. */
  isDud: boolean;
  /** The helicopter that it was spent on. */
  over?: InAir;
}

/** The end of predictBomb(), without the way there. */
export const landBomb = (...[from, vel, target, terrain, obstacles = [], barges, around]: BombShot): BombLanding => (
  followBomb(from, vel, target, { terrain, obstacles, barges, ...around })
);

function followBomb(from: Vec3, vel: Vec3, target: VehicleState, around: BombField, passes?: (pos: Vec3) => void): BombLanding {
  const body = newBomb(from, vel);
  const field: BombField = { ...around, clear: clearOver(around, target) }; // its own: what the shell breaks is gone from that alone
  let time = 0;
  while (!isSpent(body.fuse)) {
    const { used, end } = tickBomb(body, target, field, null);
    time += used;
    passes?.(end?.pos ?? body.pos);
    if (end) return { pos: end.pos, time, by: end.by, isDud: end.by !== 'barge', ...(end.over && { over: end.over }) };
  }
  return { pos: body.pos, time, by: 'fuse', isDud: false };
}

/** Told of every look for a vehicle in the air, as `Projectiles` is. */
type BombLook = (pos: Vec3, met: Pass['met']) => void;

/**
 * What ends the way of a 1910 shell before its fuse does, and where: water that takes it, a barge that it has struck, the helicopter that it has come to, which is
 * then `over` it, or that it is below the ground off the map.
 */
interface BombEnd { by: 'jet' | 'fountain' | 'barge' | 'helicopter' | 'map'; pos: Vec3; over?: InAir }

/** The time that a collision step of one took, what ended it in that, after how much of the step it first touched something, if it did, and the vehicle that has thrown it back. */
interface BombStep { used: number; end?: BombEnd; touched?: number; off?: VehicleState }

/**
 * Whether its record can be that of a 1910 shell. Its fuse is whole until it is lit, as one that rolls is. One whose fuse burns goes no faster to the
 * side than after a landing or off a hull, but in the air where there is anything that lights it and does not slow it, or where there are any slabs, for one that
 * has struck the underside of one: that has fallen from there ever since.
 */
export const isBombRight = ({ body }: BombTrack, hasSlabs = true, hasLighters = true): boolean => (
  body.lit ? trig.hypot(body.vel.x, body.vel.z) <= Math.max(MUZZLE_SPEED * LANDING_SPEED_KEPT, HULL_SLIDE) + EDGE
    || (!body.rolling && (hasLighters || (hasSlabs && Math.abs(body.vel.y + GRAVITY * (BOMB_FUSE - body.fuse)) <= 2 * GRAVITY * TICK)))
    : body.fuse === BOMB_FUSE && !body.rolling
);

/**
 * With an arena it breaks the swords that it meets; a prediction has none, and does so in its field. Returns the time that it took, and what ended it in that. A barge or a stack
 * on one sets it off right there, where it has come to that: it would roll off into the river. The fuse burns from the moment on at which it first touches
 * anything. A helicopter ends its way in the air: where it rolls there is none.
 */
function tickBomb(b: BombBody, target: VehicleState, field: BombField, arena: Arena | null, look?: BombLook): { used: number; end?: BombEnd; off?: VehicleState } {
  const length = b.lit ? Math.min(TICK, b.fuse) : TICK;
  let left = length;
  let off: VehicleState | undefined;
  while (left > 1e-9 && !isInFountain(field.terrain, b.pos)) {
    const { pos: before, rolling } = b;
    const { used, end, touched, off: hull } = rolling ? rollBomb(b, left, target, field) : flyBomb(b, left, target, field, arena, look);
    if (hull === target) off = hull;
    left -= used;
    if (b.lit) b.fuse -= used;
    else if (touched !== undefined) {
      b.lit = true;
      b.fuse -= used - touched;
    }
    if (end) return { used: length - left, end, off };
    // Rolling, it breaks what it touches and rolls on.
    if (!b.rolling) continue;
    const [from, to] = [rollingCentre(rolling ? before : b.pos), rollingCentre(b.pos)];
    if (arena) breakMet(arena, from, to, 'shot', BOMB_RADIUS, otherSide(target.side));
    else for (let met = firstMet(field, from, to, BOMB_RADIUS); met; met = firstMet(field, from, to, BOMB_RADIUS)) forget(field, met);
  }
  return { used: length - left, off, ...(isInFountain(field.terrain, b.pos) && { end: { by: 'fountain', pos: b.pos } }) };
}

/** What a prediction has met is broken for it from then on: of the field alone, which is its own. */
function forget(field: BombField, { obstacle }: Met): void {
  field.obstacles = field.obstacles.filter((one) => one !== obstacle);
}

const rollingCentre = ({ x, y, z }: Vec3): Vec3 => ({ x, y: y + BOMB_RADIUS, z });

/** One collision step. What it comes to first ends it there, but what throws it back: from a wall, the side or the underside of a slab, or a hull it starts anew. */
function flyBomb(
  b: BombBody, limit: number, target: VehicleState, field: BombField, arena: Arena | null, look?: BombLook,
): BombStep {
  const { terrain } = field;
  const { pos: before, vel } = b;
  const used = moveInAir(b, limit);
  const { stop, light } = firstContact(field, target, before, vel, b.pos, used, { lit: b.lit });
  if (stop?.by === 'helicopter') {
    b.pos = stop.pos;
    return { used: stop.time, end: { by: stop.by, pos: stop.pos, over: stop.over }, touched: light };
  }
  look?.(b.pos, stop && stop.by !== 'hull' && stop.by !== 'ground' ? stop : null);
  if (!stop) return { used, touched: light };
  const { time } = stop;
  const touched = light ?? time;
  b.pos = stop.pos;
  switch (stop.by) {
    case 'jet': case 'barge':
      return { used: time, end: { by: stop.by, pos: stop.pos }, touched: light };
    case 'fountain':
      return { used: time, touched: light };
    case 'post':
      return onto(b, stop.met, field, arena, target, time, touched);
    case 'slab':
      if (stop.slab.face === 'top') {
        comeDown(b, stop.slab.top);
        return { used: time, touched };
      }
      b.pos = before; // it falls from there
      b.vel = stop.slab.face === 'bottom' ? { ...b.vel, y: 0 } : { x: b.vel.x * WALL_BOUNCE, y: b.vel.y, z: b.vel.z * WALL_BOUNCE };
      return { used, touched };
    case 'ground':
      // Only a shot that has left the map without touching anything comes to the level under it unlit.
      if (!b.lit && light === undefined && !inMap(stop.pos.x, stop.pos.z)) {
        b.pos = { ...stop.pos, y: -EDGE };
        return { used: time, end: { by: 'map', pos: b.pos } };
      }
      if (stop.face === 'top') {
        comeDown(b, stop.top);
        return { used: time, touched };
      }
      b.pos = before;
      b.vel = { x: b.vel.x * WALL_BOUNCE, y: b.vel.y, z: b.vel.z * WALL_BOUNCE };
      return { used, touched };
    case 'hull':
      return slideOff(b, stop.hull, { time, left: used - time, touched }, field, arena, target);
  }
}

/** It comes down on a sword or a hazard, which breaks, and lies on the ground there. */
function onto(b: BombBody, met: Met, field: BombField, arena: Arena | null, target: VehicleState, used: number, touched: number): BombStep {
  if (arena) breakObstacle(arena, met.obstacle, 'shot', otherSide(target.side));
  else forget(field, met);
  b.pos = met.pos;
  comeDown(b, field.terrain.height[met.obstacle.cell]); // the place is on its edge, which may be read as the next cell
  return { used, touched };
}

/**
 * Off a hull, from the place right before that, it slides aside, level and away from the middle of it, for the time that is `left` of this step. What it comes to on that
 * way it asks as in the air: what it would strike there keeps it where it is until the next step.
 */
function slideOff(
  b: BombBody, hull: VehicleState, { time, left, touched }: { time: number; left: number; touched: number }, field: BombField, arena: Arena | null, target: VehicleState,
): BombStep {
  const from = b.pos;
  b.vel = scale(direction(trig.atan2(from.x - hull.x, from.z - hull.z), 0), HULL_SLIDE);
  const to = { x: from.x + b.vel.x * left, y: from.y, z: from.z + b.vel.z * left };
  const { stop } = left > 0 ? firstContact(field, target, from, b.vel, to, left, { lit: true, fall: 0, off: hull }) : { stop: null };
  if (!stop) {
    b.pos = to;
    return { used: time + left, touched, off: hull };
  }
  const used = time + stop.time;
  switch (stop.by) {
    case 'jet': case 'barge':
      b.pos = stop.pos;
      return { used, end: { by: stop.by, pos: stop.pos }, touched, off: hull };
    case 'fountain':
      b.pos = stop.pos;
      return { used, touched, off: hull };
    case 'post':
      return { ...onto(b, stop.met, field, arena, target, used, touched), off: hull };
    default:
      return { used: time + left, touched, off: hull };
  }
}

/** The 1910 shell lands and starts to roll. */
function comeDown(b: BombBody, top: number): void {
  b.pos = { ...b.pos, y: top };
  b.rolling = true;
  b.vel = { x: b.vel.x * LANDING_SPEED_KEPT, y: 0, z: b.vel.z * LANDING_SPEED_KEPT };
}

/** It has rolled over an edge: it flies on from there as fast as it rolled, and its fuse burns on. */
function dropOff(b: BombBody): void {
  b.rolling = false;
  b.vel = { ...b.vel, y: 0 };
}

/** The places right beside this one, in each of the cells that it is on the edge of. */
const cornersOf = ({ x, z }: Vec3): Spot[] => [-EDGE, EDGE].flatMap((dx) => [-EDGE, EDGE].map((dz) => ({ x: x + dx, z: z + dz })));

/**
 * Lets a 1910 shell on the ground down to what is under it now: another one may have taken away what it lay on. Beside
 * a standing sword it lies on the edge of two cells, and the higher one holds it.
 */
function settle(b: BombBody, terrain: Terrain): void {
  const { x, y, z } = b.pos;
  const top = Math.max(...cornersOf(b.pos).map((at) => topBelow(terrain, at.x, y, at.z)));
  if (top < y) b.pos = { x, y: top, z };
}

function rollBomb(b: BombBody, limit: number, target: VehicleState, { terrain, own }: BombField): BombStep {
  const speed = trig.hypot(b.vel.x, b.vel.z);
  const used = Math.min(limit, MAX_STEP / Math.max(1, speed));
  if (speed === 0 && !terrain.jets) return { used }; // most of its fuse it only lies there
  const x = b.pos.x + b.vel.x * used;
  const z = b.pos.z + b.vel.z * used;
  // One that lies in the way of a hull from the beginning rolls out of that.
  const [from, to] = [rollingCentre(b.pos), rollingCentre({ x, y: b.pos.y, z })];
  const hits = (own ? [target, own] : [target]).flatMap((hull) => {
    const share = hullEntry(hull, from, to, 'hull');
    return share === null ? [] : [{ hull, share }];
  });
  const slab = speed === 0 ? null : firstSlab(terrain, b.pos, { x: b.vel.x, y: 0, z: b.vel.z }, used);
  const jet = jetBefore(slab, terrain, b.pos, { x, y: b.pos.y, z }); // also one that has risen where it lies
  if (jet && hits.every(({ share }) => jet.share <= share)) return { used: used * jet.share, end: { by: 'jet', pos: jet.pos } };
  if (speed === 0) return { used };

  const top = topBelow(terrain, x, b.pos.y, z);
  if (top > b.pos.y || slab) {
    b.vel = scale(b.vel, WALL_BOUNCE);
  } else if (hits.length > 0) {
    b.vel = scale(b.vel, HULL_BOUNCE);
    return { used, off: hits[0].hull };
  } else {
    const water = waterBefore(null, terrain, b.pos, { x: b.vel.x, y: 0, z: b.vel.z }, used);
    if (water && !water.onGround) {
      b.pos = water.pos;
      return { used: used * water.share };
    }
    const drops = top < b.pos.y; // over an edge
    b.pos = { x, y: b.pos.y, z };
    const sinks = !drops && inMap(x, z) && terrain.kind[cellAt(x, z)] === Block.Water;
    b.vel = scale(b.vel, sinks ? 0 : Math.max(0, speed - ROLL_FRICTION * used) / speed);
    if (drops) dropOff(b);
  }
  return { used };
}
