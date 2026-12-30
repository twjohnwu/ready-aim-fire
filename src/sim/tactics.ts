// The hard and the hell computer: their decisions only. They fire, drive and cool down under the same rules
// as the player, and look at nothing the player cannot see.
import { Block, GRAVITY, MAP_D, MAP_W, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../contract';
import type {
  Difficulty, DriveInput, Fall, Helicopter, Leads, MatchState, ProjectileState, Roof, Salvo, ShellId, SimEvent, Slab, Span, Terrain, Vec3, VehicleState,
} from '../contract';
import { direction, flightAt, landingOf, launchPoint, MAX_TIME, scale, solvePitch, TICK, traceBeam, traceShot, traceTicks } from './ballistics';
import { placeOf, ROUND_TURNS, SALVO_TURNS } from './barrage';
import type { Barrage } from './barrage';
import { riderAhead, terrainAhead } from './barges';
import { distanceTo } from './bite';
import { boatCells } from './boat';
import { isBurning } from './burning';
import { isHeldDown, isReached, pointsTaken, SHELL_POINTS } from './collapse';
import { lightersOf } from './contact';
import { arcs, exactAim, highArc, isSwallowed, reaches } from './computer';
import type { Aim } from './computer';
import {
  BASE_DAMAGE, blockChance, BLAST_RADIUS, BLAST_SHARE, BURN_TURNS, burnDamage, CRIT, DODGE_CHANCE, DODGE_COST, HALVES_DIRECT,
  killChance, MAX_BURN_STACKS, reflectsBeam, SHOCK_CHANCE, shockRadius,
} from './damage';
import { VEHICLES } from './data';
import { deckTop, FALL_DAMAGE, isApart, isOnDeck, levelAt } from './deck';
import { isOnMiddle } from './drawbridge';
import { isHarmedBy, isLandedOn, strandedBy } from './drops';
import { deckNow, isHeld, restOf, wallsFor } from './ferry';
import { isUnderFireworks } from './fireworks';
import { isStormy } from './sandstorm';
import { aimedCells, BOMB_REACH, bombShare, crushedBy, dropsLeft, helicopterOn, HOVER, HOVER_TOP } from './helicopters';
import type { InAir, Sky } from './helicopters';
import { bodyCentre, hitPart, partCentre, sideReach } from './hit';
import { dry, firstJet, isInJet, isSprayed, isSprayedOn } from './hydrants';
import { FUEL_ENERGY, fuelAt, fuelReach, takeFuel } from './fuel';
import { hitBefore, obstaclesNear, touchedBy, trample } from './obstacles';
import {
  BOMB_FUSE, type BombLanding, FIREBALL_REACH, FIREBALL_SCATTER, FIREBALLS, HULL_SLIDE, landBomb, PELLET_PITCH_SPREAD, PELLET_YAW_SPREAD, swordsFrom, traceBomb, traceThrow,
  WALL_BOUNCE,
} from './projectile';
import type { Forecast, Foreseen, Laid, Pass } from './projectile';
import type { Rng } from './rng';
import { blastReaches, comesDownTo, HEADROOM, isCovered, isUnderFall, topBelow } from './roof';
import { isDeep, pointsLeft, spanAt } from './span';
import { cellAt, inMap, isSolid, middleOf, LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS, SMALL_CRATER_RADIUS, withinBlast } from './terrain';
import type { Spot, World3 } from './terrain';
import { isOnTrack, rulesOf } from './train';
import type { Track } from './train';
import * as trig from './trig';
import { canStand, distanceToCell, drive, refreshVehicle, START_ENERGY, steerFor } from './vehicle';

const DEG = Math.PI / 180;

/** The straight way to a place is no shorter than this share of the one over places half a block apart, in eight directions: the cosine of 22.5 degrees. */
const ROUTE_LEAST = 0.9238;
/** And the first and the last bit of that may be off by as much: it is never told of the player that it cannot leave where it could. */
const ROUTE_SLACK = 0.25;
/** So far over the edge of a cell it is asked whether a hull may be there. */
const EDGE = 0.01;
/** Raised no more than this, the gun has a shot come down far from it: some 27 blocks off on level ground. */
const STEEP = 80 * DEG;
/** Seconds in which a shot that is no steeper than that has flown over a helicopter near itself or past it: that is at most some 9 blocks off. */
const NEAR_TIME = 1.5;
/** Blocks between any pellet of a Mangonel and the nearest of nine by which it reckons with all of them, as far off as a helicopter over itself is. */
const PELLET_GAP = 0.4;
/** Blocks between the places at which it has the steepest pellets of a Mangonel come down, half of a cell. */
const RETURN_STEP = 0.5;
const within = (at: number, cell: number): number => Math.min(cell + 1 - EDGE, Math.max(cell + EDGE, at));

/** How well it plays. Angles are the largest errors; the first shot is off by up to that much. */
interface Skill {
  yawError: number;
  pitchError: number;
  /** Of every shot, not to be learned. */
  jitter: number;
  /** Share of a miss that it makes good with the next shot. */
  corrected: number;
  /** Rough shares of its shots that hit, and that land next to the target instead. */
  hitShare: number;
  nearShare: number;
  /** What a better place has to be worth more than the one it stands on. */
  worthMoving: number;
  /**
   * Picks the zone to hit, leads a player who always dodges the same way, plans its shells ahead, evades every shot
   * that would hurt it, by no more than it takes, and backs away from a player who comes too close.
   */
  expert: boolean;
  /**
   * Knows what comes down in stages, and the decks: keeps from under them, lets them fall on the player, or with it, and never on itself.
   * Without that, only plain roofs, and the deck that it stands on.
   */
  knowsDrops: boolean;
}

export const SKILLS: Record<Exclude<Difficulty, 'easy'>, Skill> = {
  hard: {
    yawError: 6 * DEG, pitchError: 5 * DEG, jitter: 1.5 * DEG, corrected: 0.7,
    hitShare: 0.6, nearShare: 0.2, worthMoving: 0.5, expert: false, knowsDrops: false,
  },
  hell: {
    yawError: 0.3 * DEG, pitchError: 0.3 * DEG, jitter: 0.1 * DEG, corrected: 1,
    hitShare: 0.95, nearShare: 0.05, worthMoving: 0.2, expert: true, knowsDrops: true,
  },
};

const NEW_RANGE = 12; // blocks the two have to move against each other for the ranging to be worth nothing
const MAX_CORRECTION = 6 * DEG; // from one miss
const NO_WAY = 1; // block; what comes down no farther off than that does not tell which way it flew
const MIN_SLOPE = 40; // blocks per radian; near 45 degrees the pitch hardly changes the range

// Shell choice.
const MANGONEL_PELLETS = 5; // on average
const MANGONEL_MOST_PELLETS = 6; // as a throw breaks up in projectile.ts
const TURNS_AHEAD = 3; // own turns, this one included
const LATER = 0.9; // what damage a turn later is worth
const CHOICES: readonly ShellId[] = ['shell', 'lance', 'boulder', 'rooster', 'molotov', 'bomb1910', 'mjolnir', 'sword'];
const LOST_TURN = 650; // HP that a lost turn is worth: a shot of 1000 that hits about two times in three

// Driving: straight, in one of the directions, to one of the distances.
const DIRECTIONS = 16;
const STOPS = [3, 6, 9, 12];
const DRIVE_TIME = 3; // s
const WAYS = 32; // directions it looks for a way out in, straight as well
const WAY_STEP = 0.25; // blocks between the places on a way that it considers
const WRECK_WAY_STEP = 0.5; // the same under a shot that brings a helicopter down on the way: each place has to be asked where the wreck lies then
const FORECASTS_MAX = 6; // of one shot, by where wrecks lie; a place that needs one more it leaves alone
const NARROW_FARTHEST = 6; // blocks, of the closer look for a way out of a lane
/** With no straight way out it also looks at those with one turn, at so many places at most, half a block apart, from each of which it goes on in the DIRECTIONS for NARROW_FARTHEST. */
const TURN_PLACES = 48;
/** Of WAY_STEP, for all of those together: twice as many as the straight ways have at most. */
const TURN_STEPS = 1500;
/** And drives so many of the best of those as the match would, until one leads where it is to. */
const TURN_TRIALS = 4;
const STOP_MARGIN = 0.05; // blocks each way between where a drive ends and a weak roof: the steps of the match go by those of the picture
const DODGE_RESERVE = 3 * DODGE_COST; // energy kept for three uses of the dodge skill
// What a place is worth.
const CAN_HIT = 4;
const BEAM_LINE = 1.5;
const COVER = 2;
const EXPOSED = -2; // in the open, where it was hit last turn
const IN_CRATER = -1;
const PER_BLOCK = -0.1;
/** Where a shell of the map is about to land: a place worth the same is worth the farthest drive to it, but no cover is given up. */
const MARKED = -1.75;
/** What being set on fire costs this vehicle for each hit point that the blast of a shell of the map takes. */
const fireToBlast = ({ id }: VehicleState): number => (BURN_TURNS * burnDamage(id, 1)) / (BASE_DAMAGE.shell * BLAST_SHARE);
/** On the track of a train that is coming: more than everything else that a place can be worth. */
const TRAIN_COMES = -20;
/** On the middle part of a drawbridge that is about to open: as bad. */
const BRIDGE_OPENS = -20;
/** On a span of a bridge or under a roof that the player can bring down: as bad. */
const WEAK_SPOT = -20;
/** Those that take points off a span, the ones that take the fewest first. */
const BREAKERS: readonly ShellId[] = ['shell', 'boulder', 'bomb1910'];
/** So many cells of a span are tried at most, one shot after the other: those nearest to the player, and as many of the others. */
const SPAN_TRIALS = 56;
/** The same for what hangs over the player: all of it comes down, wherever it is struck. */
const DROP_TRIALS = 8;
/** So many angles at most from the one that it would fire at to the one that it meant: one of them spares the roof over itself, or gets past a fountain. */
const ROOF_TRIALS = 8;
/** So many of those for a 1910 shell that would go off next to itself, before it takes another shell: each has its whole way to be followed. */
const BOMB_TRIALS = 4;
/** Between the middles of the two: from farther off no 1910 shell comes back from the player's vehicle in the time of its fuse so far that its blast reaches this one. */
const THROWN_BACK = 20;
/** Under this it keeps the answer for the angles that it means for a 1910 shell, beside those that have their angles for a name. */
const MEANT = 'meant';
/** Blocks that one comes back at most from a wall, which lights it. */
const OFF_A_WALL = -WALL_BOUNCE * MUZZLE_SPEED * BOMB_FUSE;
/** Where it fires when it can fire at nothing without that: in so many directions, each flat, down to the ground and up. */
const AWAY_WAYS = 8;
const AWAY_PITCHES = [0, PITCH_MIN, 45 * DEG, STEEP]; // no steeper: it is not to come down on itself
const BOMB_AWAY_PITCHES = [0, 45 * DEG]; // it rolls back from the ground beside it, and falls back from high up
/** At a hydrant beside it that is to put it out it fires past the middle of that by so many radians, flat or down: its water is what counts. */
const HYDRANT_YAWS = [0, 0.2, -0.2, 0.4, -0.4];
const HYDRANT_PITCHES = [PITCH_MIN, -8 * DEG, 0, 8 * DEG];
/** What each point of energy is worth in HP that the player does not get from a tank which is no longer there. */
const ENERGY_DENIED = 10;
/**
 * A tank has to be worth more than this to come before the 1910 shell that opens the way to the player: twice all that its energy can be, so
 * that its fire has to take at least as much again, and one that is only out of the player's hands then never does.
 */
const TANK_LEAST = 2 * ENERGY_DENIED * FUEL_ENERGY;
/** The expert tries a shot at so many tanks at most: those that are worth the most. */
const TANK_TRIALS = 6;
/** So far, in blocks, may the end of a way by a fuel tank be from the place that it was to go to. */
const SAME_PLACE = 0.3;
const WHEEL_ON_SWORD = 0.001; // less for a way that costs a wheel or track: decides between equals only
const WHEEL_ON_HAZARD = 1; // the same for one lost to an animal: worth a long way round, but no cover
const DRIVE_TICK = 1 / 60; // s; as often the match looks what a vehicle has run into

// Expert only.
const WHEEL_BONUS = 0.1; // of a shot's damage, for a wheel or track that still turns
const DODGED = 1; // blocks driven during a flight that count as a dodge
const SAME_WAY = 0.7; // cosine between two dodges
const EVADE_FARTHEST = 9; // blocks; out of the blast of the 1910 shell with room to spare
const EVADE_MARGIN = 0.25; // blocks a shot has to miss by, where it drives to
/** So many places in the way of a 1910 shell does it try with itself in that way: each takes as long as the whole forecast. */
const BOUNCE_TRIALS = 3;
const KEEP_AWAY = 6; // blocks from the player, centre to centre
const RETREAT_MARGIN = 0.1;
const RETREAT_TIME = 4; // s
const RETREAT_FARTHEST = 12; // blocks
const RETREAT_GAIN = 0.5; // blocks farther from the player that make a retreat worth it although it falls short
const COVER_DETOUR = 1; // energy that it spends more to end behind cover
const MARKED_DETOUR = 20; // and to end out of a marked blast: more than any retreat takes
const ELBOW = 2; // blocks it has to be able to drive on from where it retreats to

export interface Drive extends DriveInput {
  /** Blocks left to drive. */
  distance: number;
  /** Seconds left, so that a slide along a wall ends too. */
  time: number;
  /** Where it drives on to from there: by way of a fuel tank, or around a corner. */
  then?: Drive;
}

/** Projectiles.forecast() of the shot in the air. */
type Foretell = (held?: ReadonlySet<number>, wrecks?: Laid, at?: VehicleState | null) => Forecast;

/** Projectiles.rehearse() of the 1910 shells that it would throw at these angles now. */
type Rehearse = (aim: Aim, isPassed: boolean) => Forecast | null;

/** Projectiles.foretell(). */
type ForetellSalvos = (salvos: readonly Salvo[], held?: ReadonlySet<number>) => Forecast;

/** Where a shell goes off, and how many seconds after the shot. `inAir`: too high over what is below it to take points off that, but for slabs. */
interface Landed { pos: Vec3; time: number; inAir?: boolean }

const clampTo = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Angles on the way from these to those, the nearest first. */
const wayTo = (from: Aim, to: Aim, trials = ROOF_TRIALS): Aim[] => Array.from({ length: trials - 1 }, (_, i) => {
  const share = (i + 1) / trials;
  return { yaw: from.yaw + (to.yaw - from.yaw) * share, pitch: from.pitch + (to.pitch - from.pitch) * share };
});

/** What a shell's worth depends on, as it will be some turns from now. */
interface Outlook {
  hp: number;
  beamCooldown: number;
  /** The player's shieldTurns. */
  shields: number | null;
  burnStacks: number;
  burnTurnsLeft: number;
  /** A jet puts it out before a fire that it is set on now takes anything: see isPutOutNext(). */
  wet: boolean;
  /** Chance that a shock can still paralyse the player: that it is not immune, nor paralysed already. */
  open: number;
}

/** What a trial shot with each of these two shells came to, at the angles it would fire at. */
interface Trials {
  /** Who would stand in the shock of Mjölnir. */
  inShock: { player: boolean; computer: boolean };
  /** Damage of every piece of the flying sword that hits: the whole one, or some of those it splits into. */
  pieces: number[];
  /** Which of the two a helicopter takes, the flying sword with all that it splits into. */
  spent: { hammer: boolean; swords: boolean };
}

/**
 * The angles of a shot without errors, and the player as it reckons to hit it; with a `shell` they are for that one alone. `drops`: it is
 * not to hit the player, but to let something fall on it, as `over` is struck.
 */
interface Intent { target: VehicleState; aim: Aim; shell?: ShellId; drops?: true; over?: Fall }

/** All that it keeps from one turn to the next, as plain data: as the Tactician has it, and only right as a turn begins, before it plans that. */
export interface Mind {
  error: Aim;
  lastOffset: { x: number; z: number } | null;
  meant: { aim: Aim; range: number; gun: Vec3; shell: ShellId } | null;
  seen: [id: number, pos: Vec3][];
  beamEnd: Vec3 | null;
  onTarget: boolean;
  wasHit: boolean;
  playerAtShot: { x: number; z: number } | null;
  /** The last two, which are all that it goes by. */
  dodges: { x: number; z: number }[];
  trials: Trials;
  /** `barrage`: the id of the one that dropped them. */
  aimed: { by: number | null; cells: readonly number[]; barrage: string } | null;
}

export class Tactician {
  private readonly skill: Skill;
  /** How far off its aim still is. */
  private error: Aim = { yaw: 0, pitch: 0 };
  /** From itself to the player at the last shot; null before the first. */
  private lastOffset: { x: number; z: number } | null = null;
  /** The angles of the last shot without its error, from where, and how far off it should have come down; null when there is nothing to learn from it. */
  private meant: { aim: Aim; range: number; gun: Vec3; shell: ShellId } | null = null;
  private seen = new Map<number, Vec3>();
  private beamEnd: Vec3 | null = null;
  private onTarget = false;
  private wasHit = false;
  /** Where the player was when the last shot was fired, and how far it drove during each flight so far. */
  private playerAtShot: { x: number; z: number } | null = null;
  private dodges: { x: number; z: number }[] = [];
  private trials: Trials = { inShock: { player: false, computer: false }, pieces: [], spent: { hammer: false, swords: false } };
  /**
   * What tryOut() came to in this choice: the shots take most of the time that it has, and none comes out otherwise the second time. `isSure`: Mjölnir
   * strikes the player there, who has neither a skill nor a machine gun that may keep that from it.
   */
  private tried: { trials: Trials; isSure: boolean; onArc: Intent } | null = null;
  /** What overItself() has found, and of what. */
  private above: { up: readonly Helicopter[]; x: number; z: number; list: readonly Helicopter[]; crushes: Map<string, boolean> } | null = null;
  /** The helicopter that had to aim at the player as the last bombs were drawn, by its cell, and where that bomb may come down; `next` is that of the coming round. */
  private aimed: { by: number | undefined; cells: readonly number[]; barrage: string; next: () => number[] } | null = null;
  /** What it meant to do while it chose the shell, for the aim that follows: any shell on an arc but the 1910 shell, unless it names one. */
  private onArc: Intent | null = null;
  /** The part of the player that hard, which else aims at its middle, has found to stick out: for any shell on an arc but the 1910 shell. */
  private part: Intent | null = null;
  /** Whether the player may get off the span, or the deck, that both are on in so many seconds, for the shots looked at in this choice. */
  private escapes = new Map<string, boolean>();
  /** Whether the water of a fountain takes a shot at the player with this shell, for those looked at in this choice. */
  private swallowed = new Map<ShellId, boolean>();
  /** The same for whether a helicopter takes it, of those that do not fly as the hammer or the swords that it has tried. */
  private spent = new Map<ShellId, boolean>();
  /** The angles at the player, for the shells looked at in this choice. */
  private exact = new Map<ShellId, Aim>();
  /** The same for whether a shell brings down the roof that it is under. */
  private burials = new Map<ShellId, boolean>();
  /** It is looking for a way out of the lane of a tram or of scooters: hard too then minds what comes down in stages over where that ends. */
  private leavesLane = false;
  /** Whether a 1910 shell at these angles goes off next to itself, for those looked at in this choice and as it aims. */
  private blasts = new Map<string, boolean>();
  /** The same for whether another shell, raised so far, comes back to it. */
  private returns = new Map<string, boolean>();
  /** And where those 1910 shells go off. */
  private landings = new Map<string, BombLanding>();
  /** What bestZone() has found, by the player that it was asked of and how the shell flies; none known once the decision is made. */
  private zones = new Map<VehicleState, Map<ShellId, Aim | null>>();
  /** And where that will be: see whereItWillBe(). */
  private foreseen: VehicleState | null = null;
  /** It has chosen a shell and is yet to aim it: what it knows of its 1910 shells still holds. */
  private isChosen = false;
  /** The terrain by which it is seen from the player's gun in the turn after this one, as terrainAhead() has it; null until it is asked for, and whenever it has changed. */
  private ahead: Terrain | null = null;
  /** What the salvos that come together with one that is aimed at a side will do, by the dormant buildings that are held down; none known whenever the terrain has changed. */
  private drops = new Map<string, Forecast>();

  constructor(
    level: keyof typeof SKILLS, private readonly state: MatchState, private readonly rng: Rng,
    /** The map's ground, by which its trial throw of the flying sword stands swords and fells trees. */
    private readonly ground: Uint8Array | null = null,
    private readonly tracks: readonly Track[] = [],
    /** Without it, it fires no 1910 shell with a Mangonel: it cannot tell where those come down. */
    private readonly rehearse: Rehearse = () => null,
    /** Without it, it takes each shell of a salvo to come down on what is there now. */
    private readonly foretell: ForetellSalvos | null = null,
  ) {
    this.skill = SKILLS[level];
  }

  watch(event: SimEvent): void {
    const { turn } = this.state;
    if (event.type === 'terrainChanged' || event.type === 'phase' || event.type === 'helicopterDown') { // whose bomb does not come
      this.ahead = null;
      this.drops.clear();
    }
    if (event.type === 'phase' || event.type === 'fired') this.forgetZones();
    if (event.type === 'damage') {
      const shot = event.cause === 'direct' || event.cause === 'kill';
      if (turn === 'player' && event.side === 'computer' && (shot || event.cause === 'blast')) this.wasHit = true;
      if (turn === 'computer' && event.side === 'player' && shot) this.onTarget = true;
    } else if (turn !== 'computer') return;
    else if (event.type === 'fired' && this.playerAtShot) this.dodges.push({ x: 0, z: 0 }); // not as it aims: it may still pass
    else if (event.type === 'dodged' || event.type === 'blocked' || event.type === 'helicopterDown') this.onTarget = true;
    else if (event.type === 'beam') this.beamEnd = event.to;
    else if (event.type === 'shotLost' && !event.fragment) this.meant = null; // where a jet or a fountain took it is not where it would have come down
  }

  /** Called as helicopters are about to drop their bombs, by where the player is then. It is not told where one will come down. */
  noteBombs(world: World3, barrage: Barrage): void {
    const { state } = this;
    this.noteAimed(world, barrage, state.helicopters?.up[0]?.cell, aimedCells(state, world, barrage, state.turnNumber + SALVO_TURNS));
  }

  private noteAimed(world: World3, barrage: Barrage, by: number | undefined, cells: readonly number[]): void {
    const { state } = this;
    this.aimed = { by, cells, barrage: barrage.id, next: () => aimedCells(state, world, barrage, state.turnNumber + 1 + SALVO_TURNS) };
  }

  save(): Mind {
    const { error, lastOffset, meant, seen, beamEnd, onTarget, wasHit, playerAtShot, dodges, trials, aimed } = this;
    return {
      error, lastOffset, meant, seen: [...seen], beamEnd, onTarget, wasHit, playerAtShot, dodges: dodges.slice(-2), trials,
      aimed: aimed && { by: aimed.by ?? null, cells: aimed.cells, barrage: aimed.barrage },
    };
  }

  /** Goes on from there, before it has planned anything; `barrages` are those of the match. Keeps `mind` for itself. */
  load({ seen, aimed, ...rest }: Mind, world: World3, barrages: readonly Barrage[]): void {
    Object.assign(this, rest);
    this.seen = new Map(seen);
    this.aimed = null;
    const barrage = barrages.find(({ id }) => id === aimed?.barrage);
    if (aimed && barrage) this.noteAimed(world, barrage, aimed.by ?? undefined, aimed.cells);
  }

  /** Called while its shot is in the air: the last place of each projectile is where it came down. */
  track(projectiles: readonly ProjectileState[]): void {
    for (const p of projectiles) if (!p.fragment) this.seen.set(p.id, p.pos);
    const { player } = this.state;
    const from = this.playerAtShot;
    this.forgetZones(); // it goes by the dodges
    if (from) this.dodges[this.dodges.length - 1] = { x: player.x - from.x, z: player.z - from.z };
  }

  // ---------- driving ----------

  /** Energy for the dodge skill of the Howitzer and the Mortar is not driven away. */
  private reserve(): number {
    const { id } = this.state.computer;
    return id === 'howitzer' || id === 'mortar' ? DODGE_RESERVE : 0;
  }

  maySpend(): boolean {
    return this.state.computer.energy > this.reserve();
  }

  /** Drives a vehicle in the computer's place as the match would, also past the jets that put it out. Returns the distance covered; `way`: as for drive(), with the place where it is now. */
  private go(v: VehicleState, { x, z }: DriveInput, seconds: number, land = this.state.terrain, way?: Spot[]): number {
    const isLit = land.jets !== undefined && v.burnStacks > 0;
    const passed = way ?? (isLit ? [{ x: v.x, z: v.z }] : undefined);
    const moved = drive(v, this.state.player, land, x, z, seconds, passed, wallsFor(this.state, 'computer'));
    if (isLit && moved > 0 && isSprayedOn(land.jets, v, passed!)) v.burnStacks = v.burnTurnsLeft = 0;
    return moved;
  }

  /** How it drives while the player's shot flies. `usual` is what the easy computer would do; `forecast` is of that shot: see Projectiles. */
  evasion(usual: DriveInput | null, forecast: Foretell): Drive | null {
    if (!this.maySpend()) return null;
    if (this.skill.expert) return this.dodge(forecast);
    if (!usual) return null;
    return { ...steerFor(this.state.computer, Math.atan2(usual.x, usual.z)), distance: Infinity, time: Infinity };
  }

  /**
   * Whether this dodge, which goes on without end, leads in so many seconds onto a span that the throw in the air can break, or
   * under a weak roof: it may have to stop there. The expert has looked at its whole way already, by where the shot comes down.
   */
  dodgesOntoFalling(dodge: DriveInput, seconds: number): boolean {
    const { computer, player, playerShell, spans, terrain: { roof } } = this.state;
    if (this.skill.expert || !(spans || roof)) return false;
    const next = { ...computer };
    this.go(next, dodge, seconds);
    const weak = this.weakOver(next);
    if (weak && !this.nextFalls(computer).some(({ on }) => on[0] === weak.on[0])) return true;
    const taken = pointsTaken(player.id, playerShell);
    const span = spanAt(this.state, next);
    return span !== null && span !== spanAt(this.state, computer) && !span.unbreakable && pointsLeft(span) <= taken;
  }

  /**
   * The shortest straight drive to a place where the shot does it no harm, or null when it does none where it
   * stands, or when there is no such place that it gets to in time. Whether the dodge skill or the machine gun
   * would stop the shot, it cannot know. Of two as short, the one that costs no wheel on a standing sword.
   * It passes under a weak roof, but ends under one only when no other place will do: then the shortest drive to one.
   * It drives and stands on what the shots before have left of the terrain at that moment. What a stage lets stand is told by where it
   * is itself then: for each place there is the forecast in which its hull keeps down just what it is over. So it is with where the wreck of
   * a helicopter comes to lie, beside its hull.
   * A 1910 shell does it no harm by touching it, but is thrown back: some of the places where one would, and that would do otherwise, get a forecast with it there.
   */
  private dodge(forecast: Foretell): Drive | null {
    const { computer } = this.state;
    const stays = forecast();
    const isBomb = this.state.projectiles.some(({ shell }) => shell === 'bomb1910');
    if (computer.brokenDown || (isClear(computer, stays, 0, 0) && (isBomb || !firstHit(computer, stays, 0, 0)))) return null;
    const isAside = isBomb ? null : undefined; // out of the way of those, until a place turns out to be in it
    // Where a wreck lies is asked anew: what one that was thrown back did to the ground before is not so in that.
    const atLaunch = stays.bounced === undefined ? stays : forecast(heldBy(stays), undefined, isAside);
    let trials = BOUNCE_TRIALS;
    const known = new Map([[keyOf(heldBy(atLaunch), laidBy(atLaunch.wrecks)), atLaunch]]);
    const from = (shot: Forecast, v: VehicleState, step: number, to?: number) => asRisen(shot, v, step, to, (held, wrecks) => {
      const key = keyOf(held, wrecks);
      const again = known.get(key) ?? (wrecks.size > 0 && known.size >= FORECASTS_MAX ? null : forecast(held, wrecks, isAside));
      if (again) known.set(key, again);
      return again;
    });
    const wayStep = atLaunch.wrecks.length > 0 ? WRECK_WAY_STEP : WAY_STEP;
    let shot = atLaunch;
    let best: Drive | null = null;
    let underWeak: Drive | null = null;
    // Of the best: a wheel lost on the way, a marked blast or burning ground at the end, its own fire that no jet there or on the way puts
    // out, or a train or a bridge that opens, which is as bad as two.
    let faults = 0;
    let farthest = EVADE_FARTHEST; // that is still worth a look: shorter than the best, or as short when that costs a wheel
    let last: (Hit & { shot: Forecast }) | null = null; // what hit it in the last place mostly does in the next one too, so that is tried first
    for (let i = 0; i < WAYS; i++) {
      const input = steerFor(computer, (i * 2 * Math.PI) / WAYS);
      // As the match drives: step by step, the last one cut short.
      const probe = { ...computer };
      let covered = 0;
      let step = 0;
      let open = true;
      shot = atLaunch;
      for (let stop = wayStep; open && stop <= farthest; stop += wayStep) {
        while (open && stop - covered > probe.speed * shot.dt) {
          const moved = this.go(probe, input, shot.dt, shot.lands[step]);
          covered += moved;
          const then = from(shot, probe, step, step);
          if (!then) {
            open = false;
            break;
          }
          shot = then;
          open = moved > 0 && isClear(probe, shot, step, EVADE_MARGIN, step) && !firstHit(probe, shot, step, EVADE_MARGIN, step);
          step += 1;
          open &&= step < shot.passes.length;
          if (open && shot.lands[step] !== shot.lands[step - 1]) settle(probe, shot, step);
        }
        if (!open) break;
        const there = { ...probe };
        const moved = this.go(there, input, (stop - covered) / there.speed, shot.lands[step]);
        if (there.energy < this.reserve()) break;
        if (covered + moved < stop - 1e-6) continue;
        // Before the first wreck lies anywhere that hits it here as well, wherever that is going to be: so nobody has to ask where. A 1910 shell does not hurt by that.
        if (!isBomb && last && last.shot.wrecks.length > 0 && last.step >= step && !hasFallen(last.shot, last.step)
          && hitBefore(last.met, standing(there, last.shot, step, last.land), last.pos, EVADE_MARGIN)) continue;
        let stopped = from(shot, there, step);
        if (!stopped || !isClear(there, stopped, step, EVADE_MARGIN)) continue;
        const isHitAgain: boolean = last !== null && last.shot === stopped && last.step >= step
          && hitBefore(last.met, standing(there, stopped, step, last.land), last.pos, EVADE_MARGIN) !== null;
        const hit: Hit | null = isHitAgain ? null : firstHit(there, stopped, step, EVADE_MARGIN);
        if (hit) last = { ...hit, shot: stopped };
        if (isHitAgain || hit) {
          if (!isBomb || trials === 0) continue;
          trials -= 1;
          stopped = asRisen(forecast(heldBy(stopped), undefined, there), there, step, Infinity, (held, wrecks) => forecast(held, wrecks, there));
          if (!stopped || (stopped.bounced !== undefined && stopped.bounced < step)) continue; // before it is there
          if (!isClear(there, stopped, step, EVADE_MARGIN)) continue;
        }
        if (this.isUnderWeakRoof(there, stopped.after)) {
          if (!underWeak || stop < underWeak.distance) underWeak = { ...input, distance: stop, time: Infinity };
          continue;
        }
        const wrong = Number(this.wheelCost(input, stop) > 0) + Number(this.inMarkedBlast(there)) + Number(this.isInFire(there))
          + Number(stopped.after.jets !== undefined && there.burnStacks > 0 && !isSprayed(stopped.after.jets, there))
          + 2 * Number(this.inTrainsWay(there) || this.isOnOpeningBridge(there));
        if (best && stop === best.distance && wrong > faults) continue;
        best = { ...input, distance: stop, time: Infinity };
        faults = wrong;
        farthest = wrong > 0 ? stop : stop - wayStep;
      }
    }
    return best ?? underWeak;
  }

  /** Away from a player who has come too close; null when none has, or when there is nowhere to go but in front of a train. */
  retreat(): Drive | null {
    const { computer } = this.state;
    let isBestMarked = true; // it ends where a shell that is aimed at a side comes down: better any way that does not
    if (!this.skill.expert || computer.brokenDown || computer.pushed || !this.maySpend() || this.gap(computer) >= KEEP_AWAY) return null;

    let best: Drive | null = null;
    const leastGap = Math.min(KEEP_AWAY + RETREAT_MARGIN, this.gap(computer) + RETREAT_GAIN);
    let bestGap = leastGap;
    let bestCost = Infinity;
    for (let i = 0; i < WAYS; i++) {
      const input = steerFor(computer, (i * 2 * Math.PI) / WAYS);
      const probe = { ...computer };
      let covered = 0;
      let end = { v: { ...computer }, covered: 0 }; // the place on this way farthest from the player, and under no weak roof
      for (let time = 0; time < RETREAT_TIME && covered < RETREAT_FARTHEST && this.gap(end.v) < KEEP_AWAY + RETREAT_MARGIN;) {
        const seconds = WAY_STEP / probe.speed;
        const moved = this.go(probe, input, seconds);
        covered += moved;
        time += seconds;
        if (moved < WAY_STEP / 2 || probe.energy < this.reserve()) break; // against something, or spent
        if (this.gap(probe) > this.gap(end.v) && !this.isUnderWeakRoof(probe)) end = { v: { ...probe }, covered };
      }
      const gap = Math.min(KEEP_AWAY + RETREAT_MARGIN, this.gap(end.v));
      // Of two ways as dear, the one that leads farther off.
      const cost = computer.energy - end.v.energy - this.gap(end.v) - (this.inSight(end.v) ? 0 : COVER_DETOUR)
        + this.wheelCost(input, end.covered) + (this.inMarkedBlast(end.v) ? MARKED_DETOUR : 0)
        + (this.isInFire(end.v) ? MARKED_DETOUR * fireToBlast(end.v) : 0);
      const isMarked = this.inAimedBlast(end.v);
      const isFarther = gap > bestGap + 1e-9 || (gap > bestGap - 1e-9 && cost < bestCost - 1e-9);
      if (gap < leastGap - 1e-9 || (best && isMarked !== isBestMarked ? isMarked : !isFarther)) continue;
      if (this.inTrainsWay(end.v) || this.isOnOpeningBridge(end.v) || this.isAtWeakSpot(end.v) || !this.canGoOn(end.v)) continue;
      const way = { ...input, distance: end.covered, time: RETREAT_TIME + 1 };
      if (this.stopsByWeakRoof(way)) continue;
      bestGap = gap;
      bestCost = cost;
      best = way;
      isBestMarked = isMarked;
    }
    return best && isBestMarked && (!this.inAimedBlast(computer) || this.escape()) ? null : best; // it stays out of there, or planDrive() takes the way out
  }

  /** The way out of where a shell that is aimed at a side is about to come down; null when it is not there, or there is none: see wayOut(). */
  private escape(): Drive | null {
    return this.wayOut()?.way ?? null;
  }

  /**
   * That way, and how bad the place is that it leads to: the shortest one to a place where nothing threatens it, also when it has to drive away the energy
   * for the dodge skill for that, or else the shortest one to where the least does. It drives that energy away only for a better place, and makes a turn on the way
   * only for one too: see turningOut().
   */
  private wayOut(): { way: Drive; hazard: number } | null {
    const { computer } = this.state;
    if (computer.brokenDown || computer.pushed || !this.inAimedBlast(computer)) return null;
    let best: { way: Drive; hazard: number } | null = null;
    let hazard = Infinity;
    const straight: { reserve: number; ways: ReturnType<Tactician['narrowWays']> }[] = [];
    for (const reserve of new Set([this.reserve(), 0])) {
      const [last] = straight;
      if (last && last.ways.every(({ places }) => places.length > 0 && places.at(-1)![0].energy > last.reserve + 1)) { // with more of it none leads on
        straight.push({ reserve, ways: last.ways });
        break;
      }
      const ways = this.narrowWays(reserve);
      straight.push({ reserve, ways });
      let least = best ? 0 : Infinity; // as good a place without the reserve is none better
      for (const { places, input } of ways) {
        for (const [v, covered] of places) {
          const there = this.hazardOf(v);
          if (there === Infinity || there > hazard || (there === hazard && covered >= least)) continue;
          const cost = covered + this.wheelCost(input, covered);
          if (there === hazard && cost >= least) continue;
          [hazard, least] = [there, cost];
          best = { way: { ...input, distance: covered, time: DRIVE_TIME + 1 }, hazard };
        }
      }
      if (hazard === 0) return best;
    }
    return this.turningOut(hazard, straight) ?? best;
  }

  /**
   * The shortest way with one turn to a place that is less of a `hazard` than that, as out of a crater or from between walls: straight on, or along what it slides on, to the
   * corner or to any place before it, and from there on as straight. Null for none. First without the energy for the dodge skill, as wayOut(). It looks at no more than
   * TURN_PLACES times DIRECTIONS second parts, and drives no more than TURN_STEPS of WAY_STEP for them.
   */
  private turningOut(hazard: number, straight: readonly { reserve: number; ways: ReturnType<Tactician['narrowWays']> }[]): { way: Drive; hazard: number } | null {
    let best: { way: Drive; hazard: number } | null = null;
    let steps = TURN_STEPS;
    for (const { reserve, ways: known } of straight) {
      const ways = known.filter(({ places }) => places.length > 0);
      const ends = ways.map(({ places, input }) => ({ v: places.at(-1)![0], covered: places.at(-1)![1], input }));
      const all = ways.flatMap(({ places, input }) => places.map(([v, covered]) => ({ v, covered, input }))).sort((a, b) => a.covered - b.covered);
      const turns = new Map<string, (typeof all)[number]>();
      for (const turn of [...ends, ...all]) {
        const key = `${Math.round(2 * turn.v.x)} ${Math.round(2 * turn.v.z)} ${turn.v.deck ?? ''}`;
        if (!turns.has(key) && turns.size < TURN_PLACES) turns.set(key, turn);
      }
      let isSpent = ends.some(({ v }) => v.energy < reserve + 1); // with more of it some would lead on
      const found: { way: Drive; hazard: number }[] = []; // each better than those before it
      let [least, shortest] = [best?.hazard ?? hazard, 0];
      const passed = new Map<string, number>(); // by the way that it was driven, and how far on that: with no less behind it, it leads no farther
      for (const { v, covered, input } of turns.values()) {
        const first = { ...input, distance: Math.max(0, covered - STOP_MARGIN), time: DRIVE_TIME + 1 }; // so that it does not wait at a wall for the last bit of it
        for (let i = 0; i < DIRECTIONS; i++) {
          const next = steerFor(v, (i * 2 * Math.PI) / DIRECTIONS);
          const probe = { ...v };
          let last = '';
          for (let gone = 0; gone < NARROW_FARTHEST && steps > 0; steps--) {
            const moved = this.go(probe, next, WAY_STEP / probe.speed);
            gone += moved;
            isSpent ||= probe.energy < reserve;
            if (moved < WAY_STEP / 2 || probe.energy < reserve || (least === 0 && covered + gone >= shortest)) break;
            const place = `${i} ${Math.round(probe.x / WAY_STEP)} ${Math.round(probe.z / WAY_STEP)} ${probe.deck ?? ''}`;
            if (place !== last && (passed.get(place) ?? Infinity) <= gone) break;
            if (place !== last) passed.set(last = place, gone);
            const there = this.hazardOf(probe);
            if (there > least || (there === least && covered + gone >= shortest)) continue;
            if (this.around(probe).some((beside) => this.hazardOf(beside) > there)) continue; // it may come to a stop there
            [least, shortest] = [there, covered + gone];
            found.push({ way: { ...first, then: { ...next, distance: gone, time: DRIVE_TIME + 1 } }, hazard: there });
          }
        }
      }
      best = found.reverse().slice(0, TURN_TRIALS).find((one) => this.leadsOut(one, reserve)) ?? best;
      if (best?.hazard === 0 || !isSpent) break;
    }
    return best;
  }

  /** Whether both parts of it, driven as the match does, end at such a place. */
  private leadsOut({ way, hazard }: { way: Drive; hazard: number }, reserve: number): boolean {
    const run = { v: { ...this.state.computer }, fuel: [...this.state.fuel] };
    return this.follow(run, way, undefined, reserve) !== null && this.follow(run, way.then!, undefined, reserve) !== null && this.hazardOf(run.v) <= hazard;
  }

  /** How bad a place is that it flees to: 0 where nothing threatens it, and Infinity where it is no better off than under a shell that is aimed at it. */
  private hazardOf(v: VehicleState): number {
    if (this.inAimedBlast(v) || this.inTrainsWay(v) || this.isOnOpeningBridge(v) || this.isAtWeakSpot(v)) return Infinity;
    const isByWeakRoof = this.around(v).some((there) => this.isUnderWeakRoof(there));
    return (this.inMarkedBlast(v) ? -MARKED : 0) + (this.isInFire(v) ? -MARKED * fireToBlast(v) : 0) + (isByWeakRoof ? -WEAK_SPOT : 0);
  }

  /** Blocks between a place of its own and the player, centre to centre; of the two levels of a deck the one is far enough from the other. */
  private gap(v: VehicleState): number {
    const { player } = this.state;
    const gap = trig.hypot(v.x - player.x, v.z - player.z);
    return isApart(v, player) ? Math.max(KEEP_AWAY + RETREAT_MARGIN, gap) : gap;
  }

  private canGoOn(v: VehicleState): boolean {
    for (let i = 0; i < 8; i++) {
      const probe = { ...v, energy: START_ENERGY };
      const input = steerFor(probe, (i * Math.PI) / 4);
      if (this.go(probe, input, ELBOW / probe.speed) > ELBOW / 2) return true;
    }
    return false;
  }

  /**
   * Where it drives: to the best place, or stays, but by way of a fuel tank when it has more energy at the end for that. The tank is a
   * stop on the way to the same place, or the end of it, as it comes to touch that or in its middle, when that is worth as much and takes away no cover. Not while anything threatens it, nor
   * while the wall of a fountain stands: from another place its only shot past the water may be gone, and that is over after this round.
   * From under a shell that is aimed at a side it goes to the best place out of that where nothing threatens it, or gets out at all: see wayOut().
   */
  planDrive(): Drive | null {
    const planned = this.outOfBlast(this.bestPlace());
    return this.viaTank(planned) ?? planned;
  }

  /** That way, unless it leaves from under a shell that is aimed at a side for a worse place than there is. */
  private outOfBlast(planned: Drive | null): Drive | null {
    const { computer } = this.state;
    if (!this.inAimedBlast(computer)) return planned;
    const end = { v: { ...computer }, fuel: [...this.state.fuel] };
    if (planned) this.follow(end, planned, planned.time);
    const hazard = this.hazardOf(end.v);
    if (planned && hazard === 0) return planned;
    const out = this.wayOut();
    return out && (!planned || out.hazard < hazard) ? out.way : planned;
  }

  private viaTank(planned: Drive | null): Drive | null {
    const { computer, fuel, hydrants, terrain } = this.state;
    if (fuel.length === 0 || terrain.fountain || computer.brokenDown || computer.pushed || !this.maySpend() || this.isThreatened(computer)) return null;
    const usual = { v: { ...computer }, fuel: [...fuel] };
    if (planned) this.follow(usual, planned, planned.time);
    const goal = usual.v;
    if (this.isThreatened(goal)) return null;
    const isHidden = !this.inSight(goal);
    const nearest = this.skill.expert ? Math.min(KEEP_AWAY, this.gap(goal)) : 0;
    const far = (a: Spot, b: Spot) => trig.hypot(a.x - b.x, a.z - b.z);
    const direct = far(computer, goal);
    const reach = fuelReach(computer.id); // so much shorter at most is a way that only comes to touch it
    const ways = usual.fuel.flatMap((cell) => {
      const tank = middleOf(cell);
      const there = far(computer, tank);
      return [
        { cell, end: 'edge', extra: there - reach - direct }, { cell, end: 'middle', extra: there - direct }, // the one place may be worth less than the other
        { cell, end: 'goal', extra: there + far(tank, goal) - 2 * reach - direct },
      ];
    }).filter(({ extra }) => extra < FUEL_ENERGY).sort((a, b) => a.extra - b.extra || a.cell - b.cell);
    let worth: number | null = null; // of where it was to go
    for (const { cell, end } of ways) {
      const run = { v: { ...computer }, fuel: [...fuel] };
      const first = this.legTo(run, middleOf(cell), end === 'middle' ? undefined : cell);
      if (!first || run.fuel.includes(cell)) continue;
      const on = end === 'goal';
      const then = on ? this.legTo(run, goal) : null;
      if (on && !then) continue;
      const { v } = run;
      if (v.energy <= goal.energy + 1e-6 || this.isThreatened(v) || this.around(v).some((one) => this.isUnderWeakRoof(one))) continue;
      if (this.gap(v) < nearest - SAME_PLACE || (isHidden && this.inSight(v))) continue;
      if (!on && this.worth(v, false) < (worth ??= this.worth(goal, false)) - 1e-6) continue;
      // What the water puts out, or keeps off, it does not leave for a tank.
      if (hydrants && this.sparedBy(v) < this.sparedBy(goal)) continue;
      return then ? { ...first, then } : first;
    }
    return null;
  }

  /**
   * Drives a copy on from where it is as the match would, tick by tick, past the tanks that are left, or only until it has taken the one on the cell `tank`.
   * Returns how far it came; null when it is stopped short, or runs out of its energy or time.
   */
  private follow({ v, fuel }: { v: VehicleState; fuel: number[] }, { x, z, distance }: Drive, longest = DRIVE_TIME, reserve = this.reserve(), tank?: number): number | null {
    const stage = { state: { ...this.state, fuel }, emit: () => {} };
    let time = 0;
    let left = distance;
    while (left > 1e-6) {
      const [way, seconds] = [[{ x: v.x, z: v.z }], Math.min(DRIVE_TICK, left / v.speed)];
      const { y, deck } = v;
      const moved = this.go(v, { x, z }, seconds, undefined, way);
      left -= moved;
      time += seconds;
      takeFuel(stage, v, way, { y, deck }); // also when it has only turned
      if (moved === 0 || v.energy < reserve || time > longest) return null;
      if (tank !== undefined && !fuel.includes(tank)) break;
    }
    return distance - left;
  }

  /**
   * The straight way from where a copy is to a place, and drives it there; null when it does not get there, or loses a wheel or track on it. To a `tank`
   * it is only as far as it takes to touch that.
   */
  private legTo(run: { v: VehicleState; fuel: number[] }, goal: Spot, tank?: number): Drive | null {
    const { v } = run;
    const from = { ...v };
    const [dx, dz] = [goal.x - v.x, goal.z - v.z];
    const way: Drive = { ...steerFor(v, trig.atan2(dx, dz)), distance: trig.hypot(dx, dz), time: DRIVE_TIME + 1 };
    const covered = this.follow(run, way, undefined, undefined, tank);
    if (covered === null || this.wheelCost(way, covered, from) > 0) return null;
    if (tank !== undefined) return run.fuel.includes(tank) ? null : { ...way, distance: covered };
    return trig.hypot(goal.x - v.x, goal.z - v.z) <= SAME_PLACE ? way : null;
  }

  /**
   * The best place a straight drive leads to, or null when it is no better than where it stands. One under a weak roof is none,
   * and standing under one is worse than any that is not. When it can get to no other from there, it is the one of these, or where it
   * stands, that is worth the most by worth(), as any place is. Out of the lane of a tram or of scooters it also goes to one of these when
   * there is no other out of that and what may fall there takes less than the run does. When that run would be its end, it also drives
   * away the energy for the dodge skill to get out, if it does not get out with less.
   */
  private bestPlace(): Drive | null {
    const { computer } = this.state;
    const { wasHit } = this;
    this.wasHit = false;
    if (computer.brokenDown || computer.pushed) return null;
    const isInLane = this.inTrainsWay(computer, true);
    const isDoomed = isInLane && this.isEndedByRun();
    if (!isDoomed && !this.maySpend()) return null;

    const nearest = Math.min(KEEP_AWAY, this.gap(computer));
    let best: Drive | null = null;
    this.leavesLane = isInLane;
    const isWeak = this.isUnderWeakRoof(computer);
    let isOut = !isInLane; // where the best one leads
    let bestWorth = isWeak || this.inAimedBlast(computer) ? -Infinity : this.worth(computer, wasHit) + this.skill.worthMoving;
    const underWeak: Parameters<typeof consider>[] = [];
    let isSafe = !this.isThreatened(computer);
    const ways: { places: [v: VehicleState, covered: number][]; isShort: boolean; input: DriveInput }[] = []; // when it flees
    const consider = (v: VehicleState, covered: number, input: DriveInput, mayBeWeak = true) => {
      const leads = isInLane && !this.inTrainsWay(v); // out of it
      if (this.inAimedBlast(v) && !leads) return; // which nothing makes up for
      const isWeakThere = this.isUnderWeakRoof(v);
      // Rather that near than crushed, or run over.
      if (this.skill.expert && this.gap(v) < nearest && !leads && (isWeakThere || !isWeak)) return;
      if (mayBeWeak && isWeakThere) {
        if (isWeak || leads) underWeak.push([{ ...v }, covered, input]);
        return;
      }
      let worth = this.worth(v, wasHit, bestWorth - covered * PER_BLOCK) + covered * PER_BLOCK;
      if (worth <= bestWorth) return; // before a look at the swords, which takes longer than the drive
      worth -= this.wheelCost(input, covered);
      if (worth <= bestWorth) return;
      const way = { ...input, distance: covered, time: DRIVE_TIME + 1 };
      if (mayBeWeak && this.stopsByWeakRoof(way)) {
        if (isWeak || leads) underWeak.push([{ ...v }, covered, input]);
        return;
      }
      bestWorth = worth;
      best = way;
      isOut = !isInLane || leads;
      isSafe = !this.isThreatened(v);
    };
    const flees = !isSafe;
    for (let i = 0; i < DIRECTIONS; i++) {
      const input = steerFor(computer, (i * 2 * Math.PI) / DIRECTIONS);
      const probe = { ...computer };
      let covered = 0;
      let time = 0;
      const way = { places: [] as [VehicleState, number][], isShort: false, input };
      if (flees) ways.push(way);
      for (const stop of STOPS) {
        while (stop - covered > 1e-6) {
          const wanted = Math.min(0.5, stop - covered);
          const seconds = wanted / probe.speed;
          const moved = this.go(probe, input, seconds);
          covered += moved;
          time += seconds;
          if (flees && time <= DRIVE_TIME && probe.energy >= this.reserve()) way.places.push([{ ...probe }, covered]);
          if (moved < wanted / 2) break; // against something
        }
        if (stop - covered > 1e-6 || time > DRIVE_TIME || probe.energy < this.reserve()) {
          way.isShort = true;
          break;
        }
        consider(probe, covered, input);
      }
    }
    // Rather a short way out of what is coming than none: as far as it gets, and then the first safe place that it passes.
    if (!isSafe) for (const { places, isShort, input } of ways) if (isShort && places.length > 0) consider(...places.at(-1)!, input);
    if (!isSafe) {
      for (const { places, input } of ways) {
        const safe = places.find(([v]) => !this.isThreatened(v));
        if (safe) consider(...safe, input);
      }
    }
    if (!isOut) {
      const narrow = this.narrowWays(isDoomed ? 0 : this.reserve());
      const exits = narrow.flatMap(({ places, input }) => {
        const safe = places.find(([v]) => !this.isThreatened(v) && this.around(v).every((there) => !this.isUnderWeakRoof(there)));
        return safe ? [{ safe, input }] : [];
      });
      const isSpared = ({ safe: [v] }: (typeof exits)[number]) => v.energy >= this.reserve();
      for (const { safe, input } of exits.filter(isSpared)) consider(...safe, input);
      if (!isOut) for (const { safe, input } of exits.filter((exit) => !isSpared(exit))) consider(...safe, input);
      if (!isOut) {
        for (const { places, input } of narrow) {
          const out = places.find(([v]) => !this.inTrainsWay(v));
          if (out) underWeak.push([...out, input]);
        }
        const lesser = underWeak.filter(([v]) => !this.inTrainsWay(v) && this.harmOver(v) < this.harmOfRun());
        if (lesser.length > 0) bestWorth = -Infinity;
        for (const [v, covered, input] of lesser) consider(v, covered, input, false);
      }
    }
    if (isWeak && !best) {
      bestWorth = this.worth(computer, wasHit) + this.skill.worthMoving;
      for (const [v, covered, input] of underWeak) consider(v, covered, input, false);
    }
    this.leavesLane = false;
    return best;
  }

  /**
   * The places on short ways in twice as many directions, by smaller steps and also along what it slides on, for the exits that the wider
   * look misses: as far as so much energy is left.
   */
  private narrowWays(reserve: number): { places: [v: VehicleState, covered: number][]; input: DriveInput }[] {
    const { computer } = this.state;
    return Array.from({ length: WAYS }, (_, i) => {
      const input = steerFor(computer, (i * 2 * Math.PI) / WAYS);
      const probe = { ...computer };
      const places: [VehicleState, number][] = [];
      let covered = 0;
      for (let time = 0; time < DRIVE_TIME && covered < NARROW_FARTHEST;) {
        const seconds = WAY_STEP / probe.speed;
        const moved = this.go(probe, input, seconds);
        if (moved === 0 || probe.energy < reserve) break;
        covered += moved;
        time += seconds;
        places.push([{ ...probe }, covered]);
      }
      return { places, input };
    });
  }

  /** What the run that is coming takes of whoever is in its lane. */
  private harmOfRun(): number {
    return Math.max(...this.state.trains.flatMap(({ track: id }) => this.tracks.filter((track) => track.id === id).map((track) => rulesOf(track).damage)));
  }

  /** Whether that takes the last hit points that it has, after the fire that takes its share as the same turn begins. */
  private isEndedByRun(): boolean {
    const { id, hp, burnStacks, burnTurnsLeft } = this.state.computer;
    return hp - (burnTurnsLeft > 0 ? burnDamage(id, burnStacks) : 0) <= this.harmOfRun();
  }

  /** The most that something which the player can bring down would take of it here, or so near that it might stop there. */
  private harmOver(v: VehicleState): number {
    return Math.max(0, ...this.around(v).flatMap((there) => this.weakFalls(there)).map(({ harm }) => harm));
  }

  /** Whether it reckons with what comes down in stages. */
  private get mindsDrops(): boolean {
    return this.skill.knowsDrops || this.leavesLane;
  }

  /** What it can see coming that would hurt it here: a train, a salvo, the fire on the ground, a bridge that opens or falls, a roof that does. */
  private isThreatened(v: VehicleState): boolean {
    return this.inTrainsWay(v) || this.inMarkedBlast(v) || this.isInFire(v) || this.isOnOpeningBridge(v) || this.isAtWeakSpot(v);
  }

  /** All that it knows of that would harm a vehicle where it stands as it falls, in the order in which it does: a deck under it too. */
  private fallsOver(v: VehicleState, { roof } = this.state.terrain): Fall[] {
    return (roof?.falls ?? []).flatMap((fall) => {
      if (fall.deck !== undefined && fall.deck === v.deck) return [{ ...fall, harm: FALL_DAMAGE }];
      return fall.harm > 0 && (this.mindsDrops || !fall.staged) && isHarmedBy(fall, v) ? [fall] : [];
    });
  }

  /**
   * The next one of these for each thing that can be struck for it: that of a roof, or the first such stage of what comes down in stages.
   * A deck falls with others too, those that leave it no way off.
   */
  private nextFalls(v: VehicleState, terrain = this.state.terrain): Fall[] {
    const falls = this.fallsOver(v, terrain);
    return falls.filter(({ on }, i) => falls.findIndex((other) => other.on[0] === on[0]) === i);
  }

  /** The slabs that can be struck for it: not what stands on a deck, which has points of its own. */
  private slabsOf({ on }: Fall, { roof } = this.state.terrain): Roof['slabs'] {
    return (roof?.slabs ?? []).filter(({ cells, rides }) => !rides && on.includes(cells[0]));
  }

  /** Whether an explosion takes points off it: by what can be struck for it now, wherever the vehicle is that it falls on. */
  private strikes(fall: Fall, pos: Vec3, radius: number, terrain = this.state.terrain, inAir = false): boolean {
    return isReached(terrain, inAir ? [] : fall.columns, this.slabsOf(fall, terrain), pos, radius);
  }

  /** What a throw with this shell takes off what is to fall so. */
  private takes(v: VehicleState, shell: ShellId, { any }: Fall): number {
    return Math.max(pointsTaken(v.id, shell), any ? 1 : 0);
  }

  /** Whether it is on a span, or under a roof, with a single point left, or one that the next throw of the player can bring down. */
  private isAtWeakSpot(v: VehicleState): boolean {
    const span = spanAt(this.state, v);
    return this.isUnderWeakRoof(v) || (span !== null && !span.unbreakable && this.isWeak(pointsLeft(span)));
  }

  /**
   * With what the salvos that are marked will have taken off it by then: each does that once, however many of its shells reach it. The deck
   * that it stands on is such a roof too; hard stands under one as it does under what comes down in stages.
   */
  private isUnderWeakRoof(v: VehicleState, terrain = this.state.terrain): boolean {
    return this.weakOver(v, terrain) !== undefined;
  }

  private weakOver(v: VehicleState, terrain = this.state.terrain): Fall | undefined {
    return this.weakFalls(v, terrain)[0];
  }

  private weakFalls(v: VehicleState, terrain = this.state.terrain): Fall[] {
    return this.nextFalls(v, terrain).filter(({ deck }) => deck === undefined || deck === v.deck || this.mindsDrops)
      .filter((over) => this.isWeak(over.left, over) || this.isWeak(over.left - SHELL_POINTS * this.salvosOn(over, terrain), over));
  }

  /**
   * Whether this drive ends under a weak roof, or so near to one that it might: driven as the match drives it, which is in smaller
   * steps than a plan is made with, and may end elsewhere where it slides along something.
   */
  private stopsByWeakRoof({ x, z, distance, time }: Drive): boolean {
    const { computer, terrain: { roof } } = this.state;
    if (!roof?.slabs.length) return false;
    const v = { ...computer };
    for (let [left, rest] = [distance, time]; left > 1e-6 && rest > 0; rest -= DRIVE_TICK) {
      const moved = this.go(v, { x, z }, Math.min(DRIVE_TICK, left / v.speed));
      if (moved === 0) break;
      left -= moved;
    }
    return this.around(v).some((there) => this.isUnderWeakRoof(there));
  }

  /** The vehicle at each corner of where it may come to a stop when this is where it is to. */
  private around(v: VehicleState): VehicleState[] {
    return [-STOP_MARGIN, STOP_MARGIN].flatMap((dx) => [-STOP_MARGIN, STOP_MARGIN].map((dz) => this.shifted(v, dx, dz)));
  }

  /** The vehicle so far beside its place, on the level that it would have there. */
  private shifted(v: VehicleState, dx: number, dz: number): VehicleState {
    const { terrain } = this.state;
    const there = { ...v, x: v.x + dx, z: v.z + dz };
    return terrain.roof?.decks && inMap(there.x, there.z) ? { ...there, deck: undefined, ...levelAt(terrain, cellAt(there.x, there.z), v) } : there;
  }

  /** How many of the salvos that it knows of take a point off what is to fall, as they come down on this terrain. */
  private salvosOn(fall: Fall, terrain: Terrain): number {
    const { salvos } = this.state;
    const world = { terrain, ground: this.ground ?? terrain.height };
    return salvos.filter((salvo) => (
      this.foresees(salvo) && salvo.cells.some((cell) => this.strikes(fall, placeOf(world, cell), SMALL_CRATER_RADIUS, terrain))
    )).length;
  }

  /**
   * Whether a throw of the player can take so many points, with the shell that it has or may swap to. The last one of a span or a plain
   * roof counts as good as gone whatever it has; a stage of what comes down in stages comes only of what takes that off it.
   */
  private isWeak(left: number, fall?: Fall): boolean {
    const { player, playerShell, shellChangesLeft, beamCooldown } = this.state;
    if (!fall?.staged) return left <= Math.max(1, pointsTaken(player.id, shellChangesLeft > 0 ? 'bomb1910' : playerShell));
    if (shellChangesLeft > 0) return left <= this.takes(player, 'bomb1910', fall); // no other one takes more
    return left <= (playerShell === 'beam' && beamCooldown.player > 0 ? 0 : this.takes(player, playerShell, fall));
  }

  /**
   * What it is worth to it to keep off this way for the wheels and tracks that it would lose there, driven as the match
   * drives it, from where it is or from elsewhere: 0 when none. It knows the hazards among the animals of the map, which the easy computer takes for harmless.
   */
  private wheelCost({ x, z }: DriveInput, distance: number, start = this.state.computer): number {
    const { terrain } = this.state;
    const obstacles = obstaclesNear(this.state, start, distance + 1e-6); // the drive may slide any way, but goes no farther
    if (obstacles.length === 0) return 0;
    const most = obstacles.some(({ kind }) => kind !== 'sword') ? WHEEL_ON_HAZARD : WHEEL_ON_SWORD;
    const probe = { ...start, wheelsHit: [...start.wheelsHit] };
    let cost = 0;
    let met = 0;
    const stage = { // what it runs into breaks in a copy only
      state: { terrain, obstacles },
      emit: ({ type }: SimEvent) => {
        if (type === 'wheelHit') cost = Math.max(cost, met);
        else met = type === 'swordBroken' ? WHEEL_ON_SWORD : WHEEL_ON_HAZARD;
      },
    };
    for (let left = distance; left > 1e-6;) {
      const { heading } = probe;
      const moved = this.go(probe, { x, z }, Math.min(DRIVE_TICK, left / probe.speed));
      if (moved > 0) trample(stage, probe);
      else if (probe.heading !== heading) trample(stage, probe, 'vehicle', probe.side, touchedBy(stage.state, { ...probe, heading }));
      if (moved === 0 || cost === most) break;
      left -= moved;
    }
    return cost;
  }

  /** Whether it knows where the shells of this salvo come down: everyone sees them coming, or they are aimed and it is the expert. */
  private foresees({ hidden, fires, aimed }: Salvo): boolean {
    return !fires && (!hidden || (aimed === true && this.skill.expert));
  }

  /** The same of one that is aimed at a side: there it does not stay if it can help it. */
  private inAimedBlast(v: VehicleState): boolean {
    return this.inMarkedBlast(v, true);
  }

  /**
   * Whether a shell of the map that it knows of would hurt it here. One that is aimed at a side is reckoned with all others that it knows of and that come with the same turn, each
   * on what those before it have left, and with what they bring down: that counts for the aimed ones, whichever of them takes the last point.
   */
  private inMarkedBlast(v: VehicleState, onlyAimed = false): boolean {
    const { salvos, terrain } = this.state;
    if (salvos.length === 0) return false; // asked at every place that it considers
    const aimed = this.foretell ? salvos.find((salvo) => salvo.aimed && this.foresees(salvo)) : undefined;
    if (aimed && this.isHurtBy(salvos.filter((salvo) => salvo.lands === aimed.lands && this.foresees(salvo)), v, onlyAimed)) return true;
    const world = { terrain, ground: this.ground ?? terrain.height };
    return salvos.some((salvo) => {
      if (!this.foresees(salvo) || (onlyAimed && !salvo.aimed) || salvo.lands === aimed?.lands) return false;
      return salvo.cells.some((cell) => blastReaches(terrain, v, placeOf(world, cell), BLAST_RADIUS.shell));
    });
  }

  /** Whether these salvos hurt it here as they come down together; `onlyAimed`: of the blasts, those that are aimed at a side. */
  private isHurtBy(salvos: readonly Salvo[], v: VehicleState, onlyAimed: boolean): boolean {
    const told = asRisen(this.dropOf(salvos), v, 0, 0, (held) => this.dropOf(salvos, held))!; // there is always one more of these
    const isCounted = (barrage?: string) => !onlyAimed || salvos.some((salvo) => salvo.aimed && salvo.barrage === barrage);
    return told.falls.some((fall) => this.minds(fall, v) && fallsOn(fall, v, told, 0))
      || told.impacts.some(({ pos, radius, barrage, land }) => isCounted(barrage) && blastReaches(land, standing(v, told, 0, land), pos, radius));
  }

  /** Whether it reckons with this one, as fallsOver() and weakFalls() have it: hard with plain roofs, spans and the deck that it stands on. */
  private minds({ staged, deck }: Forecast['falls'][number], v: VehicleState): boolean {
    return this.mindsDrops || (!staged && (deck === undefined || deck === v.deck));
  }

  private dropOf(salvos: readonly Salvo[], held?: ReadonlySet<number>): Forecast {
    const key = held ? [...held].sort((a, b) => a - b).join() : 'here';
    let told = this.drops.get(key);
    if (!told) this.drops.set(key, told = this.foretell!(salvos, held));
    return told;
  }

  /** Whether the ground here is alight, or fireworks are about to light it. The expert knows of those that nobody is told of. */
  private isInFire(v: VehicleState): boolean {
    return isBurning(this.state, v) || isUnderFireworks(this.state, v, this.skill.expert);
  }

  /**
   * Whether a train that everyone can see coming would run over it here. It does not look at a hidden one, but the expert knows of
   * those that RUNS lets it foresee. `noTrain`: only of a run that is something else.
   */
  private inTrainsWay(v: VehicleState, noTrain = false): boolean {
    return this.state.trains.some((run) => (
      this.tracks.some((track) => (
        (!run.hidden || (this.skill.expert && rulesOf(track).foresees)) && track.id === run.track
          && !(noTrain && track.kind === undefined) && isOnTrack(track, v)
      ))
    ));
  }

  /** Whether it would slide off the drawbridge from here when that opens. The expert knows of an opening that nobody is told of. */
  private isOnOpeningBridge(v: VehicleState): boolean {
    const { drawbridge, passage, spans = [], turnNumber } = this.state;
    return drawbridge !== undefined && passage !== undefined
      && passage.openings.some(({ opens, hidden }) => opens > turnNumber && (!hidden || this.skill.expert))
      && isOnMiddle(drawbridge, spans, v);
  }

  /** What a place is worth to it. One that is worth no more than `least` whatever it can hit from there gets some such worth. */
  private worth(v: VehicleState, wasHit: boolean, least = -Infinity): number {
    const { player, beamCooldown } = this.state;
    const covered = !this.inSight(v);
    const start = covered ? COVER : wasHit ? EXPOSED : 0;
    const beam = beamCooldown.computer === 0 && !reflectsBeam(player);
    // To follow the shots takes far longer than all the rest.
    const dangers = this.dangersOf(v);
    const withDangers = (worth: number) => dangers.reduce((sum, danger) => sum + danger, worth);
    const most = withDangers(start + CAN_HIT + (beam ? BEAM_LINE : 0));
    if (most < least - 1e-6) return most;
    let worth = start;
    if (this.hasArc(v)) worth += CAN_HIT;
    if (beam && this.beamReaches(v)) worth += BEAM_LINE;
    return withDangers(worth);
  }

  /** What each thing that is bad about the place itself takes off its worth. */
  private dangersOf(v: VehicleState): number[] {
    const dangers: number[] = [];
    if (v.deck === undefined && this.state.terrain.crater[cellAt(v.x, v.z)]) dangers.push(IN_CRATER);
    if (this.inMarkedBlast(v)) dangers.push(MARKED);
    if (this.isInFire(v)) dangers.push(MARKED * fireToBlast(v)); // so much worse than a marked place that cover is given up too
    if (this.inTrainsWay(v)) dangers.push(TRAIN_COMES);
    if (this.isOnOpeningBridge(v)) dangers.push(BRIDGE_OPENS);
    if (this.isAtWeakSpot(v)) dangers.push(WEAK_SPOT);
    const spared = this.sparedBy(v);
    if (spared > 0) dangers.push((-MARKED * spared) / (BASE_DAMAGE.shell * BLAST_SHARE)); // the one that is good
    return dangers;
  }

  /** What the fire that burns on this vehicle has yet to take, no more than it has left. */
  private fireLeft({ id, hp, burnStacks, burnTurnsLeft }: VehicleState): number {
    return burnStacks > 0 ? Math.min(hp, burnTurnsLeft * burnDamage(id, burnStacks)) : 0;
  }

  /** What of its own fire a jet takes away here, or has on the way here, or, when that fire would be the end of it, a hydrant that it can burst. */
  private sparedBy(v: VehicleState): number {
    const { computer, terrain, hydrants } = this.state;
    if (!hydrants) return 0;
    const left = this.fireLeft(computer);
    const isOut = v.burnStacks === 0 || isSprayed(terrain.jets, v);
    return left > 0 && (isOut || (left === computer.hp && isSprayed(hydrants.whole, v))) ? left : 0;
  }

  /** Whether a jet that still runs as the next turn begins puts out a vehicle that stays here, before its fire takes anything. `opened`: with those that are yet to burst. */
  private isPutOutNext(v: VehicleState, opened: readonly number[] = []): boolean {
    const { hydrants, turnNumber } = this.state;
    if (!hydrants) return false;
    return isSprayed([...hydrants.jets.filter(({ until }) => until > turnNumber + 1).map(({ cell }) => cell), ...opened], v);
  }

  /** Whether a straight line from the player's gun to its body will be free of terrain when that fires next. Hidden barges are known to the expert alone. */
  private inSight(v: VehicleState): boolean {
    const player = riderAhead(this.state, this.state.player);
    const terrain = (this.ahead ??= terrainAhead(this.state, this.skill.expert));
    const from = { x: player.x, y: player.y + VEHICLES[player.id].pivot[1], z: player.z };
    const to = bodyCentre(v);
    if (isCovered(terrain, from, to)) return false;
    const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) * 4);
    for (let i = 1; i < steps; i++) {
      const share = i / steps;
      const y = from.y + (to.y - from.y) * share;
      if (isSolid(terrain, from.x + (to.x - from.x) * share, y, from.z + (to.z - from.z) * share)) return false;
    }
    return true;
  }

  /** The flat arc or the high one; the scan of every pitch is left to the shot itself. */
  private hasArc(v: VehicleState): boolean {
    const { player, terrain, obstacles } = this.state;
    const goal = bodyCentre(player);
    const yaw = Math.atan2(goal.x - v.x, goal.z - v.z);
    return [false, true].some((high) => {
      const pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, solvePitch(v, goal, high)));
      return reaches(v, { yaw, pitch }, player, terrain, obstacles);
    });
  }

  private beamReaches(v: VehicleState, terrain = this.state.terrain, player = this.state.player): boolean {
    const aim = exactAim(v, player, 'beam', terrain);
    const from = launchPoint({ ...v, ...aim }, player, dry(terrain));
    return traceBeam(from, direction(aim.yaw, aim.pitch), terrain, player).hit === 'vehicle';
  }

  // ---------- shell ----------

  chooseShell(): ShellId {
    const { computer, player, terrain, obstacles, beamCooldown } = this.state;
    this.onArc = this.part = this.tried = null;
    this.forget();
    this.isChosen = true;
    const beam = this.beamReaches(computer);
    const now: Outlook = {
      hp: player.hp, beamCooldown: beamCooldown.computer, shields: player.shieldTurns,
      burnStacks: player.burnStacks, burnTurnsLeft: player.burnTurnsLeft,
      open: player.paralysis ? 0 : 1, wet: this.isPutOutNext(player),
    };
    const aim = this.exactly('shell');
    const isScreened = !reaches(computer, aim, player, terrain, obstacles);
    const water = this.aimAtHydrant(now, beam, !isScreened);
    if (water) return (this.onArc = water).shell;
    const above = this.aimAbove(now, beam, isScreened);
    if (above) return (this.onArc = above).shell;
    if (isScreened) {
      if (this.mayDropOnPlayer()) {
        const isExposed = this.exposedPart() !== null;
        if (isExposed) this.trials = this.tryOut();
        const dropping = this.aimAtDrop(this.bestDirect(now, beam, isExposed));
        this.onArc = dropping;
        if (dropping) return dropping.shell;
      }
      if (beam && this.beamReady(now) && !this.undoesItself('beam')) return 'beam';
      const drowning = this.aimAtSpan();
      if (drowning) return (this.onArc = drowning).shell;
      // Only when nothing can hit the player, no part of it either: a boat that a Shell can.
      const boat = this.aimAtBoat();
      const part = boat && this.exposedPart();
      if (boat && !part) {
        this.onArc = { target: player, aim: boat };
        return 'shell';
      }
      // Out of reach of every arc: the 1910 shell opens the way, unless it would go off next to itself. The bombs
      // of a Mangonel need two throws for a structure, so they are not counted on.
      if (!boat) {
        // Not through the water of a fountain, which it does not open: that is gone after this round.
        const opens = computer.id !== 'mangonel' && !terrain.fountain && !this.undoesItself('bomb1910');
        const burning = this.aimAtTank(opens ? TANK_LEAST : 0);
        // A part of the player that sticks out can be worth more: then that is weighed below, as in the open.
        if (!burning || !this.exposedPart()) {
          if (burning) return (this.onArc = burning).shell;
          if (opens) return 'bomb1910';
          // Which takes nothing off a span or a roof; where any shot does, it is for aim() to fire it at nothing.
          return this.undoesItself('shell') ? 'lance' : 'shell';
        }
      }
      if (!this.skill.expert) this.part = part;
    }
    const under = this.spanOver(player);
    const kill = under && BREAKERS.find((shell) => (
      this.breaks(under, shell) && !this.undoesItself(shell) && !(isScreened && shell === 'bomb1910')
    ));
    if (kill) return kill;
    this.trials = this.tryOut();
    const dropping = this.mayDropOnPlayer() ? this.aimAtDrop(this.bestDirect(now, beam, true)) : null;
    if (dropping) return (this.onArc = dropping).shell;
    const burning = this.aimAtTank(this.bestDirect(now, beam, true));
    if (burning) return (this.onArc = burning).shell;
    if (this.skill.expert) return this.plan(now, this.beamsAhead(beam)).shell;
    return beam && this.beamReady(now) && !this.undoesItself('beam') ? 'beam' : this.plan(now, [false]).shell;
  }

  /**
   * The angles at which a Shell brings down a helicopter that hovers so near to the expert that its bombs may hurt that, when all of those that
   * it has yet to drop from there are worth more than any shot at the player; null for none. The player under it counts too. Where its bomb will
   * come down is not known to it: each cell in reach is as likely, and for the one that has to aim at the player each near that. Hard, as easy,
   * never shoots at one.
   */
  private aimAbove(now: Outlook, beam: boolean, isScreened: boolean): (Intent & { shell: ShellId }) | null {
    const { computer, player, terrain, helicopters, turnNumber } = this.state;
    const near = this.skill.expert ? (helicopters?.up ?? []).filter(({ cell }) => distanceTo(cell, [computer.x, computer.z]) <= BOMB_REACH) : [];
    if (near.length === 0) return null;
    const hits = !isScreened || this.exposedPart() !== null;
    if (hits) this.trials = this.tryOut();
    let most = this.bestDirect(now, beam, hits);
    this.onArc = null;
    this.burials.clear();
    const world = { terrain, ground: this.ground ?? terrain.height };
    const hurts = (at: number) => blastReaches(terrain, computer, placeOf(world, at), BLAST_RADIUS.shell);
    const shareOf = (cells: readonly number[]) => cells.filter(hurts).length / cells.length;
    const harm = BASE_DAMAGE.shell * BLAST_SHARE;
    let best: (Intent & { shell: ShellId }) | null = null;
    for (const one of near) {
      if (crushedBy(one.cell, [computer]).length > 0) continue; // it would fall on the computer itself
      const isDue = one.bomb !== null;
      const own = bombShare(one.cell, hurts);
      const due = one.cell === this.aimed?.by ? this.aimed.cells : [];
      const next = one === helicopters!.up[0] ? this.aimed?.next() ?? [] : []; // the first of them, whichever that was before
      const later = Array.from({ length: dropsLeft(one, turnNumber) - (isDue ? 1 : 0) }, () => harm);
      const share = isDue ? (due.length > 0 ? shareOf(due) : own) : 0;
      const block = 1 - (next.length > 0 ? shareOf(next) : own);
      // No more than it has left, however many of them hit.
      const spared = share * (Math.min(computer.hp, harm) + lossTo(later, computer.hp - harm, block)) + (1 - share) * lossTo(later, computer.hp, block);
      const crushed = crushedBy(one.cell, [player]).length > 0 ? Math.min(player.hp, BASE_DAMAGE.shell) : 0;
      const worth = (spared + crushed) * this.skill.hitShare;
      if (worth <= most + 1e-9) continue;
      const aim = this.aimsAt([one.cell], (HOVER + HOVER_TOP) / 2).find((goal) => {
        const met = this.meets('shell', goal);
        return met !== undefined && helicopters!.up[met.place] === one && !this.mayBury('shell', goal);
      });
      if (!aim) continue;
      best = { target: player, aim, shell: 'shell' };
      most = worth;
    }
    return best;
  }

  /**
   * The first helicopter near itself that a shot at these angles comes to, flown as the match flies it, from where the gun ends at the angles `held`: all the
   * pellets of a Mangonel leave it there. A flying sword has yet to split by then.
   */
  private meets(shell: ShellId, aim: Aim, sky: Sky = this.state, player = this.state.player, held = aim): InAir | undefined {
    const { computer, terrain, obstacles, barges } = this.state;
    const { helicopters, spare } = sky;
    const vel = direction(aim.yaw, aim.pitch);
    if (shell === 'beam') return traceBeam(launchPoint({ ...computer, ...aim }, player, dry(terrain)), vel, terrain, player, sky).over;
    const air = { terrain, obstacles, helicopters, spare };
    const [[from], [, speed]] = [this.launched(held), this.launched(aim)];
    if (shell === 'bomb1910') return traceBomb(from, speed, player, { ...air, barges, ...lightersOf(this.state), own: { ...computer, ...held } }).over ?? undefined;
    // Most come to none, whatever is in their way: that the arc alone tells, all of it at once.
    // A steeper one comes down among them again.
    const time = aim.pitch > STEEP ? comesDownTo(from.y - HOVER, speed.y, GRAVITY) : NEAR_TIME;
    const used = time + TICK;
    if (!helicopterOn({ helicopters, spare: (spare ?? 0) + 1e-6 }, from, flightAt(from, speed, used), { vel: speed, used })) return undefined;
    return traceTicks(from, speed, player, time, air, shell === 'sword').over;
  }

  /** The helicopters that would fall on the expert itself where it stands. Hard does not think of them. */
  private overItself(): readonly Helicopter[] {
    const { computer: { x, z }, helicopters } = this.state;
    if (!this.skill.expert || !helicopters || helicopters.up.length === 0) return [];
    if (this.above?.up !== helicopters.up || this.above.x !== x || this.above.z !== z) { // asked for each angle that it looks at
      this.above = { up: helicopters.up, x, z, list: helicopters.up.filter(({ cell }) => crushedBy(cell, [this.state.computer]).length > 0), crushes: new Map() };
    }
    return this.above.list;
  }

  /**
   * Whether a throw at these angles can bring down a helicopter that hovers over the expert itself: that it comes to one of those first, or of a
   * Mangonel any pellet.
   */
  private crushesItself(shell: ShellId, aim: Aim, player = this.state.player): boolean {
    if (this.overItself().length === 0) return false;
    // All that is thrown flies alike until it strikes something, as in exactly(), but for the 1910 shell too.
    const like = shell === 'beam' || shell === 'sword' || shell === 'bomb1910' ? shell : 'shell';
    const { crushes } = this.above!;
    const key = `${like} ${aim.yaw} ${aim.pitch} ${player.x} ${player.y} ${player.z} ${player.heading}`;
    let is = crushes.get(key);
    if (is === undefined) crushes.set(key, is = this.comesToOneAbove(like, aim, player));
    return is;
  }

  private comesToOneAbove(shell: ShellId, aim: Aim, player: VehicleState): boolean {
    const { computer, helicopters } = this.state;
    const above = this.overItself();
    if (computer.id !== 'mangonel' || shell === 'beam') {
      const met = this.meets(shell, aim, this.state, player);
      return met !== undefined && above.includes(helicopters!.up[met.place]);
    }
    const sky = { helicopters: { ...helicopters!, up: above }, spare: PELLET_GAP };
    return this.spreadOf(aim).some((one) => this.meets(shell, one, sky, player, aim) !== undefined);
  }

  /** Nothing that it has found out about its shots holds any more. */
  private forget(): void {
    for (const known of [this.escapes, this.exact, this.burials, this.swallowed, this.spent, this.blasts, this.returns, this.landings]) known.clear();
    this.above = null;
    this.forgetZones();
  }

  private forgetZones(): void {
    this.zones.clear();
    this.foreseen = null;
  }

  /** Whether anything hangs that a throw of the expert can let fall on the player where that stands. Hard does not think of it. */
  private mayDropOnPlayer(): boolean {
    return this.skill.expert && BREAKERS.some((shell) => this.harmOf(shell, this.state.player) > 0);
  }

  /** What all that a throw with this shell can bring down does to a vehicle that stays where it is, no more than it has left. */
  private harmOf(shell: ShellId, v: VehicleState): number {
    return Math.max(0, ...this.nextFalls(v).map((next) => this.harmBy(next, shell, v)));
  }

  /** The same of what falls as just this one is struck. */
  private harmBy({ on }: Fall, shell: ShellId, v: VehicleState): number {
    const { computer } = this.state;
    const due = this.fallsOver(v).filter((fall) => fall.on[0] === on[0] && fall.left <= this.takes(computer, shell, fall));
    return Math.min(v.hp, due.reduce((sum, { harm }) => sum + harm, 0));
  }

  /** The most damage that it expects of a shot at the player itself, with a shell on an arc only when one `hits` that, and none that a fountain or a helicopter takes. */
  private bestDirect(now: Outlook, beam: boolean, hits: boolean): number {
    const shells = [...(beam && this.beamReady(now) ? (['beam'] as const) : []), ...(hits ? CHOICES : [])];
    const shots = shells.filter((shell) => !this.isWasted(shell)).map((shell) => ({ shell, worth: this.expected(shell, now) }));
    return shots.sort((a, b) => b.worth - a.worth).find(({ shell }) => !this.isSpent(shell))?.worth ?? 0;
  }

  /** Whether a helicopter takes the shot at the player with this shell as it is aimed. All on an arc but the 1910 shell fly as tryOut() had them. */
  private isSpent(shell: ShellId): boolean {
    if (!this.hovers()) return false;
    if (shell !== 'beam' && shell !== 'bomb1910') return shell === 'sword' ? this.trials.spent.swords : this.trials.spent.hammer;
    let is = this.spent.get(shell);
    if (is === undefined) {
      const { target, aim } = this.intended(shell);
      this.spent.set(shell, is = this.meets(shell, aim, this.state, target) !== undefined);
    }
    return is;
  }

  private hovers(): boolean {
    return (this.state.helicopters?.up.length ?? 0) > 0;
  }

  /**
   * The shell and the angles that let something fall on the player for more than the `direct` damage of any shot at it, by the
   * place at which the shell goes off; null for none. Of two that do as much, the one that takes fewer points. None that would
   * bring anything down on the computer too, nor a 1910 shell that goes off next to it. A deck is brought down with the computer on it only
   * as dropsOwnRoof() has it, and that of the player also while its own is as weak, by angles that spare that.
   */
  private aimAtDrop(direct: number): (Intent & { shell: ShellId }) | null {
    const { computer, player, terrain } = this.state;
    let best: (Intent & { shell: ShellId }) | null = null;
    let most = direct;
    for (const [shell, over] of BREAKERS.flatMap((one) => this.nextFalls(player).map((fall) => [one, fall] as const))) {
      const worth = this.harmBy(over, shell, player) * this.skill.hitShare;
      if (worth <= most + 1e-9 || (this.harmOf(shell, computer) > 0 && over.deck === undefined)) continue;
      const places = [...this.slabsOf(over), ...(over.columns.length > 0 ? [{ cells: over.columns, top: terrain.height[over.columns[0]] }] : [])]
        .flatMap(({ cells, top }) => cells.map((cell) => ({ cell, top })));
      const every = places.length / Math.min(DROP_TRIALS, places.length);
      const goals = places.filter((_, i) => Math.floor(i / every) !== Math.floor((i - 1) / every)).flatMap(({ cell, top }) => this.aimsAt([cell], top));
      // A 1910 shell that is thrown at the player rolls under it, where one that is thrown onto it rolls off again.
      const aim = [...(shell === 'bomb1910' ? [this.intended(shell).aim] : []), ...goals].find((goal) => this.dropsOnPlayer(shell, goal, over) && !this.crushesItself(shell, goal) && (over.deck === undefined || !this.mayBury(shell, goal)));
      if (!aim) continue;
      best = { target: player, aim, shell, drops: true, over };
      most = worth;
    }
    return best;
  }

  /** Whether a shot with this shell at just these angles brings that down on the player, the next thing that would fall there if none is said, and is no 1910 shell that goes off next to it. */
  private dropsOnPlayer(shell: ShellId, aim: Aim, over = this.nextFalls(this.state.player).at(0)): boolean {
    const { computer, terrain } = this.state;
    const radius = this.craterOf(shell);
    const end = shell === 'bomb1910' ? this.bombAt(aim, radius) : this.shellAt(aim);
    return over !== undefined && end !== null && this.strikes(over, end.pos, radius, terrain, end.inAir)
      && !(shell === 'bomb1910' && blastReaches(terrain, computer, end.pos, BLAST_RADIUS.bomb1910));
  }

  /**
   * The angles at which a Shell bursts a hydrant for what the water does: it puts out the computer, for more than its best shot at the
   * player does, or, for the expert, it rises in the way of the shot that would be the end of the computer, when that cannot end the
   * match itself now. Never by a blast that would be its end. `inOpen`: a shot at the middle of the player hits it. Null for none.
   */
  private aimAtHydrant(now: Outlook, beam: boolean, inOpen: boolean): (Intent & { shell: ShellId }) | null {
    const { computer, player, terrain, hydrants } = this.state;
    if (!hydrants || hydrants.whole.length === 0) return null;
    const left = this.isPutOutNext(computer) ? 0 : this.fireLeft(computer);
    const beside = left > 0 ? hydrants.whole.filter((cell) => isSprayed([cell], computer)) : [];
    const between = this.skill.expert && computer.hp <= BASE_DAMAGE.shell && this.inSight(computer) ? this.inShotsWay(hydrants.whole) : [];
    if (beside.length === 0 && between.length === 0) return null;
    const hits = inOpen || (this.skill.expert && this.exposedPart() !== null);
    if (hits) this.trials = this.tryOut();
    const direct = this.bestDirect(now, beam, hits);
    this.onArc = null;
    const harmOf = (end: Vec3) => (blastReaches(terrain, computer, end, BLAST_RADIUS.shell) ? BASE_DAMAGE.shell * BLAST_SHARE : 0);
    for (const cell of beside) {
      const { x, z } = middleOf(cell);
      const yaw = Math.atan2(x - computer.x, z - computer.z);
      for (const aim of HYDRANT_YAWS.flatMap((off) => HYDRANT_PITCHES.map((pitch) => ({ yaw: yaw + off, pitch })))) {
        const end = this.burstsAt(cell, aim);
        if (end && harmOf(end) < computer.hp && (left - harmOf(end)) * this.skill.hitShare > direct) return { target: player, aim, shell: 'shell' };
      }
    }
    if (direct >= player.hp * this.skill.hitShare) return null;
    for (const cell of between) {
      const aim = this.aimsAt([cell], terrain.height[cell]).find((one) => {
        const end = this.burstsAt(cell, one);
        return end !== null && harmOf(end) < computer.hp;
      });
      if (aim) return { target: player, aim, shell: 'shell' };
    }
    return null;
  }

  /**
   * Those of these cells on which a jet would stop the next shot of the player: the one that it would fire from where it stands with the shell
   * that it has, by the lowest arc that hits the computer. None when nothing does, when it is paralysed and skips that turn, or when that is
   * a beam that is ready, which no water stops; for one that is cooling it takes a Shell.
   */
  private inShotsWay(cells: readonly number[]): number[] {
    const { player, computer, terrain, obstacles, playerShell, beamCooldown } = this.state;
    if (player.paralysis === 'paralysed' || (playerShell === 'beam' && beamCooldown.player === 0)) return [];
    const below = cells.filter((cell) => { // the others need no shot to be tried
      const y = Math.max(player.y, terrain.height[cell]); // from lower ground it fires up into it
      return firstJet({ height: terrain.height, jets: [cell] }, { x: player.x, y, z: player.z }, { x: computer.x, y, z: computer.z });
    });
    if (below.length === 0) return [];
    const shell = playerShell === 'beam' ? 'shell' : playerShell;
    const aim = exactAim(player, computer, shell, terrain, obstacles);
    const hits = (land: Terrain) => reaches(player, aim, computer, land, obstacles, shell);
    return hits(terrain) ? below.filter((cell) => !hits({ ...terrain, jets: [...(terrain.jets ?? []), cell] })) : [];
  }

  /** Where a Shell at these angles goes off when that bursts the hydrant on this cell, and brings nothing down on the computer; else null. */
  private burstsAt(cell: number, aim: Aim): Vec3 | null {
    const { terrain } = this.state;
    const end = this.shellAt(aim);
    const world = { terrain, ground: this.ground ?? terrain.height };
    return end && withinBlast(world, [cell], end.pos, BLAST_RADIUS.shell).length > 0 && !this.mayBury('shell', aim) ? end.pos : null;
  }

  /**
   * The angles at which a Shell breaks a fuel tank, for more than the `direct` damage of any shot at the player: by the fire that its
   * fireballs set to the player, without what they do to the computer, and by the energy that the player can get no more. Only for
   * the expert; null for none.
   */
  private aimAtTank(direct: number): (Intent & { shell: ShellId }) | null {
    const { computer, player, terrain, fuel, hydrants } = this.state;
    if (!this.skill.expert || fuel.length === 0) return null;
    const own = this.spanOver(computer);
    if (own && this.breaks(own, 'shell')) return null;
    const world = { terrain, ground: this.ground ?? terrain.height };
    const burns = (cell: number, opened?: readonly number[]) => this.skill.hitShare * (this.burnsBy(cell, player, opened) - this.burnsBy(cell, computer, opened));
    const isMore = ({ worth }: { worth: number }) => worth > direct + 1e-9;
    // Who gets to a tank is looked at only where it matters.
    const tanks = fuel.map((cell) => ({ cell, worth: burns(cell) + this.mostGain(cell, player) })).filter(isMore)
      .map(({ cell }) => ({ cell, energy: this.gainsBy(cell, player) - this.gainsBy(cell, computer) }))
      .map(({ cell, energy }) => ({ cell, energy, worth: burns(cell) + energy })).filter(isMore)
      .sort((a, b) => b.worth - a.worth || a.cell - b.cell).slice(0, TANK_TRIALS);
    for (const { cell, energy } of tanks) {
      const aim = this.aimsAt([cell], fuelAt(world, cell).y).find((one) => {
        const end = this.shellAt(one);
        if (!end || withinBlast(world, [cell], end.pos, BLAST_RADIUS.shell).length === 0
          || blastReaches(terrain, computer, end.pos, BLAST_RADIUS.shell) || !this.mayFire('shell', one)) return false;
        const opened = withinBlast(world, hydrants?.whole ?? [], end.pos, BLAST_RADIUS.shell); // whose water puts out what the tank sets on fire
        return opened.length === 0 || isMore({ worth: burns(cell, opened) + energy });
      });
      if (aim) return { target: player, aim, shell: 'shell' };
    }
    return null;
  }

  /**
   * What the fire takes of this vehicle, on average, when the tank on this cell breaks: one fireball that reaches it sets it alight. Nothing
   * where a jet puts that out before it burns, one of those just `opened` too; one that ends before then does not.
   */
  private burnsBy(cell: number, v: VehicleState, opened: readonly number[] = []): number {
    if (this.isPutOutNext(v, opened)) return 0;
    const { x, z } = middleOf(cell);
    const reach = FIREBALL_REACH + VEHICLES[v.id].radius;
    const share = clampTo((FIREBALL_SCATTER + reach - trig.hypot(v.x - x, v.z - z)) / (2 * reach), 1); // of its reach that is within the scatter
    if (share <= 0) return 0;
    const chance = 1 - (1 - share * Math.min(1, (reach / FIREBALL_SCATTER) ** 2)) ** FIREBALLS;
    const fire = BURN_TURNS * burnDamage(v.id, Math.min(MAX_BURN_STACKS, v.burnStacks + 1));
    return chance * Math.max(0, Math.min(v.hp, fire) - this.fireLeft(v));
  }

  /** What the energy of the tank on this cell is worth to a vehicle that gets there in one move. */
  private gainsBy(cell: number, v: VehicleState): number {
    const most = this.mostGain(cell, v);
    return most > 0 && this.getsTo(cell, v) ? most : 0;
  }

  /** The same when nothing is in its way: see energyOf(). */
  private mostGain(cell: number, v: VehicleState): number {
    const { x, z } = middleOf(cell);
    const farthest = Math.min(STOPS[STOPS.length - 1], v.speed * DRIVE_TIME, this.energyOf(v));
    const lacks = v.side === 'player' ? FUEL_ENERGY : START_ENERGY - v.energy;
    return trig.hypot(v.x - x, v.z - z) - fuelReach(v.id) <= farthest ? ENERGY_DENIED * Math.min(FUEL_ENERGY, lacks) : 0;
  }

  /** What it has to drive with. How much the player has is its secret: it is taken to get as far as with all of it, and still to have room for all that a tank gives. */
  private energyOf({ side, energy }: VehicleState): number {
    return side === 'player' ? START_ENERGY : energy;
  }

  /** Whether it takes the tank on this cell as the match would drive it, always towards that and along what it slides on, in the time of one move. Not one that may not drive. */
  private getsTo(cell: number, v: VehicleState): boolean {
    const { player, computer, terrain } = this.state;
    if (v.pushed || isHeld(this.state, v)) return false;
    const [probe, goal, other] = [{ ...v, energy: this.energyOf(v) }, middleOf(cell), v.side === 'player' ? computer : player];
    const [walls, deck] = [wallsFor(this.state, v.side), deckNow(this.state)];
    const stage = { state: { ...this.state, fuel: [cell] }, emit: () => {} };
    for (let time = 0; time < DRIVE_TIME; time += DRIVE_TICK) {
      const { x, z } = steerFor(probe, trig.atan2(goal.x - probe.x, goal.z - probe.z));
      const [way, began] = [[{ x: probe.x, z: probe.z }], { y: probe.y, deck: probe.deck }];
      const moved = drive(probe, other, terrain, x, z, DRIVE_TICK, way, walls, deck);
      takeFuel(stage, probe, way, began);
      if (stage.state.fuel.length === 0) return true;
      if (moved === 0) return false;
    }
    return false;
  }

  /** The angles at a part of the player that a shell can hit although nothing that is aimed at its middle does; null for none. */
  private exposedPart(): Intent | null {
    const { computer, player, terrain, obstacles } = this.state;
    const target = this.skill.expert ? this.whereItWillBe() : player;
    const aim = this.bestZone('shell', target);
    return aim && reaches(computer, aim, target, terrain, obstacles) ? { target, aim } : null;
  }

  /** The angles at which a Shell comes down on the boat of the drawbridge, by the flat arc or the high one; null for none. */
  private aimAtBoat(): Aim | null {
    const { player, terrain, obstacles, drawbridge } = this.state;
    const cells = boatCells(this.state);
    if (!drawbridge || cells.length === 0) return null;
    const goals = [0.5, 0, 1].map((share) => cells[Math.floor((cells.length - 1) * share)]);
    return this.aimsAt(goals, drawbridge.boat.top).find((aim) => {
      const { pos, hit } = traceShot(...this.launched(aim), terrain, player, undefined, obstacles);
      return hit !== 'vehicle' && inMap(pos.x, pos.z) && cells.includes(cellAt(pos.x, pos.z));
    }) ?? null;
  }

  /** The flat arc and the high one to the middle of each of these cells, so high up, as far as the gun can be laid so. */
  private aimsAt(cells: readonly number[], y: number): Aim[] {
    const { computer } = this.state;
    return cells.flatMap((cell) => {
      const { x, z } = middleOf(cell);
      const yaw = Math.atan2(x - computer.x, z - computer.z);
      return [false, true].map((high) => ({ yaw, pitch: solvePitch(computer, { x, y, z }, high) }));
    }).filter(({ pitch }) => pitch >= PITCH_MIN && pitch <= PITCH_MAX);
  }

  /** Where a shot at these angles begins, and how fast. */
  private launched(aim: Aim): [from: Vec3, vel: Vec3] {
    const { computer, player, terrain, obstacles } = this.state;
    return [launchPoint({ ...computer, ...aim }, player, terrain, obstacles), scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED)];
  }

  /**
   * The shell and the angles that bring down the span under the player where no Shell can hit the player itself, by the place
   * at which the shell goes off; null for none. Rather one that leaves the computer's own standing: with both down it has won
   * too, but not if the shot is a little off, nor if the player has driven off by then, so that it has to be unable to.
   */
  private aimAtSpan(): (Intent & { shell: ShellId }) | null {
    const { computer, player, terrain } = this.state;
    const under = this.spanOver(player);
    if (!under) return null;
    const own = this.spanOver(computer);
    const landed = new Map<Aim, Landed | null>(); // a Shell and a boulder fly alike
    const landing = (aim: Aim) => {
      if (!landed.has(aim)) landed.set(aim, this.shellAt(aim));
      return landed.get(aim)!;
    };
    const away = (cell: number) => Math.hypot(middleOf(cell).x - player.x, middleOf(cell).z - player.z);
    const cells = [...under.cells].sort((a, b) => away(a) - away(b) || a - b);
    const near = cells.splice(0, SPAN_TRIALS / 2);
    const every = Math.max(1, cells.length / (SPAN_TRIALS / 2)); // the crater of a shell is wider than the gaps
    const others = cells.filter((_, i) => Math.floor(i / every) !== Math.floor((i - 1) / every));
    const goals = this.aimsAt([...near, ...others], terrain.height[under.cells[0]]);
    for (const shell of BREAKERS) {
      if (!this.breaks(under, shell)) continue;
      const radius = this.craterOf(shell);
      const bomb = shell === 'bomb1910';
      let both: Aim | null = null;
      for (const aim of bomb ? [this.intended(shell).aim, ...goals] : goals) {
        const end = bomb ? this.bombAt(aim, radius) : landing(aim);
        const isStruck = (span: Span) => end !== null && !end.inAir && span.cells.some((cell) => distanceTo(cell, [end.pos.x, end.pos.z]) <= radius);
        if (!end || !isStruck(under)) continue;
        if (!own || !this.breaks(own, shell) || !isStruck(own)) return { target: player, aim, shell };
        if (!both && !this.mayLeave([under, own], end.time)) both = aim;
      }
      if (both) return { target: player, aim: both, shell };
    }
    return null;
  }

  /**
   * Whether the player may be off these spans, or these slabs of a deck, within so many seconds, for all that the computer knows of it: its
   * energy is a secret. It is off them as soon as its middle is over the edge of the first cell beside them. It cannot when it has broken
   * down, or water, walls and rails are around it, or no way is wide enough for its hull. How far it is, is the way that it has to drive.
   */
  private mayLeave(from: readonly { cells: readonly number[] }[], time: number): boolean {
    const { player, terrain } = this.state;
    if (player.brokenDown || player.paralysis === 'paralysed' || isHeld(this.state, player)) return false;
    const reach = player.speed * time;
    const own = new Set(from.flatMap(({ cells }) => cells));
    if (!own.has(cellAt(player.x, player.z))) return true;
    const walls = wallsFor(this.state, 'player');
    const nobody = { ...this.state.computer, x: -MAP_W, z: -MAP_D }; // that the other one is in its way counts for nothing: it can be gone by then
    // The shortest way by places half a block apart, the nearest first.
    const best = new Map<string, number>();
    const next: { v: VehicleState; far: number; key: string }[] = [{ v: player, far: 0, key: '' }];
    for (let one = next.pop(); one; one = next.pop()) {
      const { v, far, key } = one;
      if (far > (best.get(key) ?? Infinity)) continue;
      if (far * ROUTE_LEAST - ROUTE_SLACK > reach) return false;
      const [cx, cz] = [Math.floor(v.x), Math.floor(v.z)];
      for (let z = cz - 1; z <= cz + 1; z++) {
        for (let x = cx - 1; x <= cx + 1; x++) {
          const gap = distanceToCell(v.x, v.z, x, z);
          if (!inMap(x, z) || own.has(z * MAP_W + x) || gap > 0.5) continue;
          const least = Math.max(distanceToCell(player.x, player.z, x, z), (far + gap) * ROUTE_LEAST - ROUTE_SLACK);
          if (least <= reach && canStand(v, nobody, terrain, walls, within(v.x, x), within(v.z, z))) return true;
        }
      }
      for (let hz = Math.ceil(2 * v.z) - 1; hz <= Math.floor(2 * v.z) + 1; hz++) {
        for (let hx = Math.ceil(2 * v.x) - 1; hx <= Math.floor(2 * v.x) + 1; hx++) {
          const [x, z] = [hx / 2, hz / 2];
          if (!inMap(x, z) || !own.has(cellAt(x, z))) continue;
          const to = far + trig.hypot(x - v.x, z - v.z);
          const level = levelAt(terrain, cellAt(x, z), v);
          const place = `${hx} ${hz} ${level.deck ?? ''}`;
          if (to >= (best.get(place) ?? Infinity) || !canStand(v, nobody, terrain, walls, x, z)) continue;
          best.set(place, to);
          const after = next.findIndex((other) => other.far <= to); // the nearest one is the last
          next.splice(after < 0 ? next.length : after, 0, { v: { ...v, x, z, deck: undefined, ...level }, far: to, key: place });
        }
      }
    }
    return false;
  }

  /** The way of a Shell, which ends on the first helicopter that it comes to, as in the match. */
  private fly(from: Vec3, vel: Vec3, target: VehicleState) {
    const { terrain, obstacles, helicopters } = this.state;
    return this.hovers() ? traceTicks(from, vel, target, MAX_TIME, { terrain, obstacles, helicopters }, false) : traceShot(from, vel, terrain, target, undefined, obstacles);
  }

  /** Where a Shell at these angles goes off; null off the map, in a jet, in water and on a helicopter, which take it. */
  private shellAt(aim: Aim): Landed | null {
    const { player, terrain } = this.state;
    const end = this.fly(...this.launched(aim), player);
    const { x, z } = end.pos;
    return !end.lost && !end.over && inMap(x, z) && terrain.kind[cellAt(x, z)] !== Block.Water ? { pos: landingOf(end), time: end.time } : null;
  }

  /** Where a 1910 shell at these angles goes off; null off the map, in a jet and on a helicopter. So high up that it reaches nothing below within `radius` it is `inAir`. */
  private bombAt(aim: Aim, radius: number): Landed | null {
    const { terrain } = this.state;
    const { pos, time, isDud } = this.landBomb(aim);
    return inMap(pos.x, pos.z) && !isDud ? { pos, time, inAir: pos.y - topBelow(terrain, pos.x, pos.y, pos.z) > radius } : null;
  }

  /** How a 1910 shell ends that is fired at these angles. */
  private landBomb(aim: Aim, player = this.state.player): BombLanding {
    const key = `${aim.yaw} ${aim.pitch} ${player.x} ${player.z}`;
    const known = this.landings.get(key);
    if (known) return known;
    const { computer, terrain, obstacles, barges, helicopters } = this.state;
    const own = { ...computer, ...aim };
    const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
    const landing = landBomb(launchPoint(own, player, terrain, obstacles), vel, player, terrain, obstacles, barges, { ...lightersOf(this.state), helicopters, own });
    this.landings.set(key, landing);
    return landing;
  }

  /** The span over deep water that a vehicle is on, if any. */
  private spanOver(v: VehicleState): Span | null {
    const span = spanAt(this.state, v);
    return span && isDeep(this.state, v) ? span : null;
  }

  private breaks(span: Span, shell: ShellId): boolean {
    return !span.unbreakable && pointsTaken(this.state.computer.id, shell) >= pointsLeft(span);
  }

  /**
   * Whether a shot at the player with this shell may drown it, but not the player: when both drown in its turn it has won. On
   * one span with it the player may dodge ashore, and leaves the shot to come down on the deck.
   */
  private sinksItself(shell: ShellId): boolean {
    const { computer, player } = this.state;
    const own = this.spanOver(computer);
    if (!own || !this.breaks(own, shell)) return false;
    if (own === spanAt(this.state, player)) return this.mayEscape([own], this.flightTime(shell, (this.onArc ?? this.intended(shell)).aim));
    return own.cells.some((cell) => distanceTo(cell, [player.x, player.z]) <= this.craterOf(shell) + VEHICLES[player.id].radius);
  }

  /**
   * Whether a shot at the player with this shell brings down the roof that it is under itself, or a helicopter over it, by the place at which that goes off
   * as it is aimed. That the player may be under it too is no reason to: it may have driven off by then.
   */
  private buriesItself(shell: ShellId): boolean {
    if (this.ownFalls(shell).length === 0 && this.overItself().length === 0) return false;
    const known = this.burials.get(shell);
    if (known !== undefined) return known;
    const falls = this.mayBury(shell, ((shell !== 'bomb1910' && this.onArc) || this.intended(shell)).aim);
    this.burials.set(shell, falls);
    return falls;
  }

  /** What would fall on it where it is, or with it, that this shell can take the last points until. */
  private ownFalls(shell: ShellId): Fall[] {
    const { computer } = this.state;
    return this.nextFalls(computer).filter((over) => this.takes(computer, shell, over) >= over.left);
  }

  /**
   * Whether the fall of the deck that both are on ends the match, by a shot at just these angles: with both down in its turn it has won. As on
   * a span the player must be unable to get off it in time, nor onto one that comes down with it; it must also have no more left than the fall
   * takes, and nothing that it goes on as. `isStruck`: see struckBy().
   */
  private winsByFall({ deck }: Fall, shell: ShellId, aim: Aim, isStruck: (over: Fall) => boolean): boolean {
    const { computer, player } = this.state;
    if (deck === undefined || computer.deck !== deck || player.deck !== deck || player.hp > FALL_DAMAGE || player.id === 'runner') return false;
    return !this.mayEscape(this.decksDownBy(shell, isStruck), this.flightTime(shell, aim));
  }

  /** The decks that a shot brings down which strikes these: those that it leaves no points, and all that hang by nothing without them. */
  private decksDownBy(shell: ShellId, isStruck: (over: Fall) => boolean): Roof['slabs'] {
    const { computer, terrain: { roof } } = this.state;
    const { of } = roof!.decks!;
    const ways: { leads?: Leads }[] = []; // by the place of each deck in the list of the buildings
    for (const { deck, leads } of roof!.falls) if (deck !== undefined && leads) ways[deck] = { leads };
    const down = new Set(roof!.falls.filter((over) => over.deck !== undefined && this.takes(computer, shell, over) >= over.left && isStruck(over)).map(({ deck }) => deck!));
    const decks = roof!.slabs.filter((slab) => slab.deck);
    const placeOf = ({ cells }: Roof['slabs'][number]) => of[cells[0]];
    const hanging = new Set(decks.map(placeOf));
    for (const place of strandedBy(ways, (other) => !hanging.has(other) || down.has(other))) down.add(place);
    return decks.filter((slab) => down.has(placeOf(slab)));
  }

  /** See mayLeave(), of what comes down with the one that both are on: asked for one flight, and one set of those, after the other. */
  private mayEscape(from: readonly { cells: readonly number[] }[], time: number): boolean {
    const key = `${from.map(({ cells }) => cells[0]).join()} ${time}`;
    if (!this.escapes.has(key)) this.escapes.set(key, this.mayLeave(from, time));
    return this.escapes.get(key)!;
  }

  /** Whether a throw with this shell at these angles brings that down, or a helicopter over it, of a Mangonel by one of its pellets, that flies as far off them as any can. */
  private mayBury(shell: ShellId, aim: Aim, player = this.state.player): boolean {
    if (this.crushesItself(shell, aim, player)) return true;
    if (this.ownFalls(shell).length === 0) return false;
    return (shell === 'beam' ? [aim] : this.spreadOf(aim)).some((one) => this.dropsOwnRoof(shell, one, player));
  }

  /**
   * Whether it may fire at these angles: nothing comes down on it by that, no 1910 shell goes off next to it, no other comes back to it from high up, and
   * no fountain takes the shot. Where it cannot, aim() has found no others, and it passes, but for what instead() has.
   */
  mayFire(shell: ShellId, aim: Aim): boolean {
    return !this.isSwallowed(shell, aim) && !this.mayBury(shell, aim) && !this.blastsItself(shell, aim) && !this.comesBack(shell, aim);
  }

  /**
   * Whether a 1910 shell at these angles goes off so near that its blast reaches this vehicle, whether the player stays in its way or not. Those of a
   * Mangonel are asked for as they will be thrown, but not by the angles that are only `meant`, of which it asks for every shell that it weighs.
   */
  private blastsItself(shell: ShellId, aim: Aim, isMeant = false): boolean {
    if (shell !== 'bomb1910') return false;
    const { computer, player, terrain } = this.state;
    const key = `${aim.yaw} ${aim.pitch} ${isMeant}`;
    const known = this.blasts.get(key);
    if (known !== undefined) return known;
    const gone = { ...player, x: -1000 };
    const isNear = trig.hypot(player.x - computer.x, player.z - computer.z) < THROWN_BACK;
    const is = computer.id === 'mangonel' && !isMeant ? !this.isVolleySafe(aim) : (isNear ? [player, gone] : [gone]).some((there) => {
      const { pos, isDud } = this.landBomb(aim, there);
      return !isDud && blastReaches(terrain, computer, pos, BLAST_RADIUS.bomb1910);
    });
    this.blasts.set(key, is);
    return is;
  }

  /**
   * Whether the very bombs that a Mangonel would throw now, one after the other on what those before have left of the ground, all go off away from it:
   * with the player where it is, out of their way, and wherever it may drive into that. When it cannot be told they are not safe.
   */
  private isVolleySafe(aim: Aim): boolean {
    const { computer, player } = this.state;
    const stands = this.rehearse(aim, false);
    if (!stands || !isClear(computer, stands, 0, 0) || this.mayBeThrownBack(stands)) return false;
    // What goes on from where the player is can come back only off a wall, and if that is far no blast of it gets here before its fuse has burnt.
    const gap = trig.hypot(player.x - computer.x, player.z - computer.z) - sideReach(player.id);
    const isFar = gap > BLAST_RADIUS.bomb1910 + VEHICLES[computer.id].radius + OFF_A_WALL;
    const passed = stands.bounced === undefined || isFar || !canDrive(player) ? stands : this.rehearse(aim, true);
    return passed !== null && isClear(computer, passed, 0, 0);
  }

  /** Whether the player, as fast as it drives, can come into the way of one of these at a place from which that might come back to this vehicle in the time of its fuse. */
  private mayBeThrownBack({ passes, dt }: Forecast): boolean {
    const { computer, player, terrain } = this.state;
    if (!canDrive(player)) return false;
    const [hull, back] = [sideReach(player.id), BLAST_RADIUS.bomb1910 + VEHICLES[computer.id].radius + HULL_SLIDE * BOMB_FUSE];
    return passes.some((step, i) => step.some(({ pos }) => (
      trig.hypot(pos.x - computer.x, pos.z - computer.z) <= back
        && trig.hypot(pos.x - player.x, pos.z - player.z) <= hull + player.speed * (i + 1) * dt
        && pos.y - topBelow(terrain, pos.x, pos.y, pos.z) <= HEADROOM + 1
    )));
  }

  /**
   * What it fires instead of a shell that at no angles near those that it meant would go off away from itself, a 1910 shell or one that comes back to it: another shell at the player whose blast
   * does not reach it either, or else the same one at nothing, or else another one all the same. Null when there is no need, or nothing else that it may fire.
   */
  instead(shell: ShellId, aim: Aim): { shell: ShellId; aim: Aim } | null {
    if (!this.blastsItself(shell, aim) && !this.comesBack(shell, aim)) return null;
    this.meant = null; // it has not fired what it learns from
    let last: { shell: ShellId; aim: Aim } | null = null;
    for (const other of CHOICES) {
      if (other === shell || this.undoesItself(other)) continue;
      const { aim: at } = this.intended(other);
      if (!this.mayFire(other, at)) continue;
      if (!this.spreadOf(at).some((one) => this.goesOffBeside(other, one, this.state.player))) return { shell: other, aim: at };
      last ??= { shell: other, aim: at };
    }
    const away = this.aimAway(shell);
    return away && this.mayFire(shell, away) ? { shell, aim: away } : last;
  }

  /**
   * What it throws as its gun is laid: that same 1910 shell only if it still goes off away from it, on the ground and by the rolls as they are at this moment, for
   * the fireballs of a fuel tank may have flown on while it aimed, and Mjölnir only if that does not come back to it. Else what instead() has; null for nothing.
   */
  atLaunch(shell: ShellId, aim: Aim): { shell: ShellId; aim: Aim } | null {
    if (shell !== 'bomb1910' && shell !== 'mjolnir') return { shell, aim };
    this.forget();
    return this.blastsItself(shell, aim) || this.comesBack(shell, aim) ? this.instead(shell, aim) : { shell, aim };
  }

  private isSwallowed(shell: ShellId, aim: Aim): boolean {
    const { computer, player, terrain, obstacles } = this.state;
    return isSwallowed(computer, aim, player, terrain, obstacles, shell, this.state);
  }

  /** The same of a shot at the player as it is aimed. */
  private isWasted(shell: ShellId): boolean {
    if (!this.state.terrain.fountain) return false;
    let is = this.swallowed.get(shell);
    if (is === undefined) this.swallowed.set(shell, is = this.isSwallowed(shell, ((shell !== 'bomb1910' && this.onArc) || this.intended(shell)).aim));
    return is;
  }

  /**
   * The angles that it would fire at, or when a fountain takes that shot, the nearest to them on the way to those that it `meant` that get past
   * the water, and else the high arc. When none does they are left as they are, for it to pass.
   */
  private pastFountain(shell: ShellId, fired: Aim, meant: Aim): Aim {
    if (!this.isSwallowed(shell, fired)) return fired;
    const other = [...wayTo(fired, meant), meant].find((aim) => this.isOpen(shell, aim));
    if (other) return other;
    this.meant = null; // it has not aimed at the player any more
    const high = highArc(this.state.computer, this.state.player);
    return this.isOpen(shell, high) ? high : fired;
  }

  /**
   * Whether a shot with this shell that is raised so far that it comes back near this vehicle reaches it with its blast, or that of the expert
   * with its shock, unless just that shot decides the match; of a Mangonel's, any that it may throw. A flat one is looked at only when it is a hammer
   * that would decide the match by striking the player: mayThrow() has let that be thrown so near, and by its error it may pass the player and go off
   * right behind. For 1910 shells see blastsItself().
   */
  comesBack(shell: ShellId, aim: Aim): boolean {
    if (shell === 'beam' || shell === 'bomb1910') return false;
    const { computer, player, terrain, obstacles } = this.state;
    const isShock = shell === 'mjolnir' && this.skill.expert;
    const isFlat = aim.pitch <= STEEP;
    if (isFlat && !(isShock && this.wouldDecide())) return false;
    const radius = isShock ? shockRadius(computer.id) : BLAST_RADIUS[shell];
    if (radius === 0) return false;
    const key = `${radius} ${aim.yaw} ${aim.pitch} ${isShock}`; // all that is thrown flies alike until it strikes something
    let is = this.returns.get(key);
    if (is === undefined) {
      const [from] = this.launched(aim); // all of a Mangonel's leave it there
      // A flat volley is taken by the one in its middle, as mayThrow() has taken it.
      this.returns.set(key, is = !(isFlat && this.meetsPlayer(aim)) && [...this.steepOf(aim, radius), ...this.spreadOf(aim)].some((one) => {
        const vel = scale(direction(one.yaw, one.pitch), MUZZLE_SPEED);
        const end = landingOf(isFlat ? this.inTicks(from, vel) : traceShot(from, vel, terrain, player, undefined, obstacles));
        return !isInJet(terrain, end) && blastReaches(terrain, computer, end, radius) && !(isShock && this.decides(one));
      }));
    }
    return is;
  }

  /**
   * Whether a throw of Mjölnir at just these angles, which is long in the air, ends the match for certain: it takes all that the player has, strikes it as
   * the match has it fly, and the player can neither stop it nor get out of its way. Of a Mangonel's hammers another one may come down first.
   */
  private decides(aim: Aim): boolean {
    return this.state.computer.id !== 'mangonel' && this.wouldDecide() && this.meetsPlayer(aim);
  }

  /** Whether Mjölnir ends the match if it strikes the player, who can neither stop it nor get out of its way. */
  private wouldDecide(): boolean {
    const { player } = this.state;
    const isStuck = player.brokenDown || player.paralysis === 'paralysed' || isHeld(this.state, player); // its energy is a secret
    return isStuck && !this.mayStop() && this.mjolnirWins(player);
  }

  /** Whether what is thrown at just these angles strikes the player where it is. */
  private meetsPlayer(aim: Aim): boolean {
    return this.inTicks(...this.launched(aim)).hit === 'vehicle';
  }

  /** The way of what is thrown, as the match has it fly. */
  private inTicks(from: Vec3, vel: Vec3) {
    const { player, terrain, obstacles, helicopters } = this.state;
    return traceTicks(from, vel, player, MAX_TIME, { terrain, obstacles, helicopters }, false);
  }

  /**
   * The angles of a Mangonel's pellets that may come down within this radius of its hull, one for each RETURN_STEP of the way there: spreadOf() has none
   * between a wall that stops the steepest one and the player.
   */
  private steepOf({ yaw, pitch }: Aim, radius: number): Aim[] {
    const { id } = this.state.computer;
    if (id !== 'mangonel') return [];
    const steps = Math.ceil((radius + VEHICLES[id].radius + 1) / RETURN_STEP);
    return Array.from({ length: 2 * steps + 1 }, (_, i) => ({ yaw, pitch: PITCH_MAX + ((i - steps) * RETURN_STEP * GRAVITY) / (2 * MUZZLE_SPEED ** 2) }))
      .filter((one) => Math.abs(one.pitch - pitch) <= PELLET_PITCH_SPREAD);
  }

  /** The angles `off` by its error, unless those have the shot come back to it: then the nearest to them on the way to those that it `meant` at which it does not. With none it is for instead() to have another shot. */
  private clearOfItself(shell: ShellId, off: Aim, meant: Aim): Aim {
    if (!this.comesBack(shell, off)) return off;
    return [...wayTo(off, meant), meant].find((aim) => this.mayFire(shell, aim)) ?? off;
  }

  /** Whether the blast of a shot with this shell at just these angles reaches this vehicle, with this player in its way. */
  private goesOffBeside(shell: ShellId, aim: Aim, player: VehicleState): boolean {
    const { computer, terrain, obstacles } = this.state;
    const radius = BLAST_RADIUS[shell];
    if (radius === 0 || shell === 'bomb1910') return this.blastsItself(shell, aim);
    const end = landingOf(traceShot(...this.launched(aim), terrain, player, undefined, obstacles));
    return !isInJet(terrain, end) && blastReaches(terrain, computer, end, radius);
  }

  /** The angles of a throw: of a Mangonel's, those off by as much as its pellets may be too. */
  private spreadOf({ yaw, pitch }: Aim): Aim[] {
    const spread = this.state.computer.id === 'mangonel' ? [-1, 0, 1] : [0];
    return spread.flatMap((a) => spread.map((b) => ({ yaw: yaw + a * PELLET_YAW_SPREAD, pitch: pitch + b * PELLET_PITCH_SPREAD })));
  }

  /** The same as mayFire(), but that a Mangonel's 1910 shells, and all that comes back to it, are left for aim() to ask for: at the one aim that it has in the end. */
  private isOpen(shell: ShellId, aim: Aim): boolean {
    return !this.isSwallowed(shell, aim) && !this.mayBury(shell, aim) && (this.state.computer.id === 'mangonel' || !this.blastsItself(shell, aim));
  }

  /** Angles at which a shot with this shell lets nothing fall on it, whether it meets the player or not, nor goes off next to it; null for none, and for a Mangonel's 1910 shells, which it follows at one aim only. */
  private aimAway(shell: ShellId): Aim | null {
    const { computer, player } = this.state;
    const isBomb = shell === 'bomb1910';
    if (isBomb && computer.id === 'mangonel') return null;
    const gone = { ...player, x: -1000 };
    for (let way = 0; way < AWAY_WAYS; way++) {
      for (const pitch of isBomb ? BOMB_AWAY_PITCHES : AWAY_PITCHES) {
        const aim = { yaw: computer.yaw + (way * 2 * Math.PI) / AWAY_WAYS, pitch };
        if (!this.goesOffBeside(shell, aim, gone) && !this.mayBury(shell, aim) && !this.mayBury(shell, aim, gone)) return aim;
      }
    }
    return null;
  }

  /** Whether a shot with this shell at just these angles brings any of that down, unless it has won by that. */
  private dropsOwnRoof(shell: ShellId, aim: Aim, player = this.state.player): boolean {
    const struck = this.struckBy(shell, aim, player);
    return this.ownFalls(shell).some((over) => struck(over) && !this.winsByFall(over, shell, aim, struck));
  }

  /** Tells whether such a shot takes points off this one. */
  private struckBy(shell: ShellId, aim: Aim, player: VehicleState): (over: Fall) => boolean {
    const { computer, terrain, obstacles } = this.state;
    const shot = this.launched(aim);
    if (pointsTaken(computer.id, shell) === 0) { // it has to strike it
      const ends = shell === 'beam' ? [traceBeam(shot[0], direction(aim.yaw, aim.pitch), terrain, player)]
        : shell === 'sword' ? traceThrow(computer.id, ...shot, player, this.state) : [traceShot(...shot, terrain, player, undefined, obstacles)];
      return (over) => ends.some(({ slab, hit, pos: { x, z } }) => (
        slab ? over.on.includes(slab.cell) : hit === 'terrain' && inMap(x, z) && over.columns.includes(cellAt(x, z))
      ));
    }
    const { pos: end, isDud } = shell === 'bomb1910' ? this.landBomb(aim, player) : { pos: landingOf(traceShot(...shot, terrain, player, undefined, obstacles)), isDud: false };
    if (isDud || isInJet(terrain, end)) return () => false;
    const radius = this.craterOf(shell);
    const inAir = shell === 'bomb1910' && end.y - topBelow(terrain, end.x, end.y, end.z) > radius;
    return (over) => this.strikes(over, end, radius, terrain, inAir);
  }

  /**
   * The angles `off` by its error, unless a shot at those brings down the roof that it is under: then the nearest to them, on the
   * way to those that it `meant`, that does not. Null when even those do: chooseShell() has found no shell that is safe at them.
   */
  private sparingRoof(shell: ShellId, off: Aim, meant: Aim): Aim | null {
    if (!this.mayBury(shell, off)) return off;
    return [...wayTo(off, meant), meant].find((aim) => !this.mayBury(shell, aim)) ?? null;
  }

  /** Whether it is better off with any other shell. */
  private undoesItself(shell: ShellId): boolean {
    return this.sinksItself(shell) || this.buriesItself(shell) || (shell === 'bomb1910' && this.meansToBlastItself());
  }

  /** Whether the blast of a 1910 shell as it is meant for the player reaches this vehicle, asked for once in a choice: plan() wants it for every turn that it looks at. */
  private meansToBlastItself(): boolean {
    let is = this.blasts.get(MEANT);
    if (is === undefined) this.blasts.set(MEANT, is = this.blastsItself('bomb1910', this.intended('bomb1910').aim, true));
    return is;
  }

  /** How many seconds this shell takes at these angles to go off when the player has driven out of its way. */
  private flightTime(shell: ShellId, aim: Aim): number {
    if (shell !== 'bomb1910') return this.pathPast(aim).time;
    return this.landBomb(aim, { ...this.state.player, x: -1000 }).time;
  }

  /** How far from where it goes off a shell of its own takes points off a span. */
  private craterOf(shell: ShellId): number {
    if (shell !== 'bomb1910') return SMALL_CRATER_RADIUS;
    return this.state.computer.id === 'mangonel' ? MEDIUM_CRATER_RADIUS : LARGE_CRATER_RADIUS;
  }

  private beamReady({ beamCooldown, shields }: Outlook): boolean {
    return beamCooldown === 0 && shields !== 0;
  }

  /**
   * Whether the beam gets from where it is to the player where that is in each of the own turns that it plans for, of which this is the first:
   * the barges that have come or gone by then, as the seed has it, close a line or open one, and who is aboard the ferry goes on with that.
   * All else is taken to stay as it is.
   */
  private beamsAhead(now: boolean): boolean[] {
    const { state } = this;
    return Array.from({ length: TURNS_AHEAD }, (_, n) => {
      const turns = n * ROUND_TURNS;
      const [ahead, player] = [terrainAhead(state, this.skill.expert, turns), riderAhead(state, state.player, turns)];
      return ahead === state.terrain && player === state.player ? now : this.beamReaches(state.computer, ahead, player);
    });
  }

  /** The shell to fire now for the most damage over the own turns from this one on, by whether the beam `reaches` in each, and that damage. */
  private plan(now: Outlook, reaches: readonly boolean[], turn = 0): { shell: ShellId; worth: number } {
    let best: { shell: ShellId; worth: number } = { shell: 'lance', worth: -1 }; // the last one that is left: it goes off beside nobody
    if (turn === reaches.length || now.hp <= 0) return { ...best, worth: 0 };
    for (const shell of reaches[turn] && this.beamReady(now) ? (['beam', ...CHOICES] as const) : CHOICES) {
      if ((shell === 'mjolnir' && !this.mayThrow(now)) || this.undoesItself(shell) || this.isWasted(shell)) continue;
      const damage = this.expected(shell, now);
      const shocked = shell === 'mjolnir' ? this.shockChance(now) : 0;
      let worth = damage;
      if (shell === 'mjolnir') worth += LOST_TURN * (shocked - this.ownShockChance(now));
      if (turn + 1 < reaches.length) {
        const lit = shell === 'molotov';
        const left = Math.max(0, now.burnTurnsLeft - 2); // it burns on the turns of both sides
        worth += LATER * this.plan({
          hp: now.hp - damage,
          beamCooldown: shell === 'beam' ? 1 : Math.max(0, now.beamCooldown - 1),
          shields: now.shields === null ? null : Math.max(0, now.shields - 1),
          burnStacks: lit ? Math.min(MAX_BURN_STACKS, now.burnStacks + 1) : left > 0 ? now.burnStacks : 0,
          burnTurnsLeft: lit ? BURN_TURNS - 2 : left,
          open: 1 - shocked, // immune in the turn after the one it lost
          wet: false, // it may have left the water by then
        }, reaches, turn + 1).worth;
      }
      if (worth > best.worth + 1e-9) best = { shell, worth };
    }
    return best;
  }

  /** The shots that tell what Mjölnir and the flying sword would do. */
  private tryOut(): Trials {
    const { computer, terrain, obstacles } = this.state;
    if (this.tried) {
      this.onArc = this.tried.onArc;
      this.burials.clear();
      this.swallowed.clear();
      return this.tried.trials;
    }
    const { target, aim } = this.onArc = this.intended('mjolnir');
    this.burials.clear(); // from now on they are asked of this arc
    this.swallowed.clear();
    const from = launchPoint({ ...computer, ...aim }, target, terrain, obstacles);
    const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
    const hammer = this.fly(from, vel, target);
    const pos = landingOf(hammer);
    const inShock = (v: VehicleState) => !isInJet(terrain, pos) && blastReaches(terrain, v, pos, shockRadius(computer.id));

    // A Mangonel's swords are reckoned with as one that carries the damage of all of them.
    // A wreck that one of them brings down is left out: to look for its place takes long, and it is far below the others.
    const world = this.hovers() && this.ground ? { terrain, ground: this.ground } : undefined;
    const swords = traceThrow(computer.id, from, vel, target, this.state, this.ground, world, () => null);
    const pieces = swords.filter(({ hit }) => hit === 'vehicle').map(() => BASE_DAMAGE.sword / swords.length);
    const spent = { hammer: hammer.over !== undefined, swords: swords.every(({ over }) => over !== undefined) };
    const trials = { inShock: { player: inShock(target), computer: inShock(computer) }, pieces, spent };
    this.tried = { trials, isSure: hammer.hit === 'vehicle' && !this.mayStop(), onArc: this.onArc };
    return trials;
  }

  /** What the player makes of the damage of a direct hit, wherever it is hit. */
  private directFactor(): number {
    const { id } = this.state.player;
    return (id === 'mortar' ? CRIT : 1) * (HALVES_DIRECT.has(id) ? 0.5 : 1);
  }

  /**
   * Whether a hit with Mjölnir ends the match. The Kamikaze Tank goes on as a motorbike. A Mangonel's hammers
   * share the damage, and only the least that one of them can carry is certain.
   */
  private mjolnirWins({ hp }: Pick<Outlook, 'hp'>): boolean {
    const certain = BASE_DAMAGE.mjolnir / (this.state.computer.id === 'mangonel' ? MANGONEL_MOST_PELLETS : 1);
    return this.state.player.id !== 'runner' && certain * this.directFactor() >= hp;
  }

  /** Whether the player may dodge a hit with Mjölnir where it stands, or stop that with its machine gun. */
  private mayStop(): boolean {
    const { id, paralysis } = this.state.player;
    return paralysis !== 'paralysed' && (DODGE_CHANCE[id] !== undefined || blockChance(id, 'mjolnir') > 0);
  }

  /** The expert stays out of its own shock, unless there is no next turn to lose. */
  private mayThrow(now: Outlook): boolean {
    return !this.skill.expert || !this.trials.inShock.computer || (this.tried?.isSure === true && this.mjolnirWins(now));
  }

  /** Chance that Mjölnir goes off where the trial shot did, on or beside the player, and has not won the match. */
  private goesOff(now: Outlook): number {
    const { hitShare, nearShare } = this.skill;
    return (this.mjolnirWins(now) ? 0 : hitShare * (1 - blockChance(this.state.player.id, 'mjolnir'))) + nearShare;
  }

  private shockChance(now: Outlook): number {
    return this.trials.inShock.player ? this.goesOff(now) * SHOCK_CHANCE * now.open : 0;
  }

  private ownShockChance(now: Outlook): number {
    return this.trials.inShock.computer && !this.state.computer.paralysis ? this.goesOff(now) * SHOCK_CHANCE : 0;
  }

  /** Expected loss of HP from one shot of this shell. */
  private expected(shell: ShellId, now: Outlook): number {
    const { computer, player } = this.state;
    const { hitShare, nearShare } = this.skill;
    const { hp, burnStacks, burnTurnsLeft } = now;
    const blast = BLAST_RADIUS[shell] > 0 ? BASE_DAMAGE[shell] * BLAST_SHARE : 0;
    // The bombs of a Mangonel share the damage: all of them together do as much as the single one.
    if (shell === 'bomb1910') return Math.min(hp, blast) * hitShare;

    const pellets = computer.id === 'mangonel' ? MANGONEL_PELLETS : 1;
    const factor = this.directFactor();
    if (shell === 'sword') {
      const block = blockChance(player.id, shell);
      const near = Math.min(hp, (BASE_DAMAGE.sword / swordsFrom(computer.id)) * factor) * (1 - block); // one of the outer swords
      return hitShare * lossTo(this.trials.pieces.map((damage) => damage * factor), hp, block) + nearShare * near;
    }
    const lands = hitShare * (shell === 'beam' ? 1 : 1 - blockChance(player.id, shell));
    const kill = 1 - (1 - killChance(computer.id, shell) * lands) ** pellets;
    let direct = BASE_DAMAGE[shell] * factor;
    let near = blast;
    if (shell === 'molotov') {
      near = now.wet ? 0 : BURN_TURNS * burnDamage(player.id, Math.min(MAX_BURN_STACKS, burnStacks + 1))
        - (burnStacks > 0 ? burnTurnsLeft * burnDamage(player.id, burnStacks) : 0);
      direct += near;
    }
    return kill * hp + (1 - kill) * (Math.min(hp, direct) * lands + Math.min(hp, near) * nearShare);
  }

  // ---------- aim ----------

  /** The angles to fire at, if it mayFire() at them: a fountain may take a shot at any, a roof come down on it, or the shell go off next to it. */
  aim(shell: ShellId): Aim {
    const { computer, player, terrain, obstacles } = this.state;
    const { skill } = this;
    if (!this.isChosen) {
      this.blasts.clear();
      this.returns.clear();
      this.landings.clear();
      this.above = null;
      this.forgetZones();
    }
    this.isChosen = false;
    this.learn();
    const offset = { x: player.x - computer.x, z: player.z - computer.z };
    const { lastOffset } = this;
    const moved = lastOffset ? Math.hypot(offset.x - lastOffset.x, offset.z - lastOffset.z) : NEW_RANGE;
    const fresh = Math.min(1, moved / NEW_RANGE);
    this.error.yaw += this.wobble() * skill.yawError * fresh;
    this.error.pitch += this.wobble() * skill.pitchError * fresh;
    this.lastOffset = offset;

    const { onArc } = this;
    const isMeant = onArc?.shell ? onArc.shell === shell : shell !== 'beam' && shell !== 'bomb1910';
    const { target, aim, over } = (isMeant && onArc) || this.intended(shell);
    this.onArc = null;
    this.exact.clear();
    // The 1910 shell rolls on after it lands, and a shot that cannot arrive tells nothing.
    const telling = shell === 'beam' || (shell !== 'bomb1910' && reaches(computer, aim, target, terrain, obstacles, shell));
    this.meant = telling && !isStormy(this.state) ? { // nor does one that the wind has turned aside
      aim, shell,
      range: this.rangeOf(aim, shell),
      gun: { x: computer.x, y: computer.y + VEHICLES[computer.id].pivot[1], z: computer.z },
    } : null;
    this.seen.clear();
    this.beamEnd = null;
    this.onTarget = false;
    this.playerAtShot = shell === 'beam' ? null : { x: player.x, z: player.z };
    const pitch = aim.pitch + this.error.pitch + this.wobble() * skill.jitter;
    const off = {
      yaw: aim.yaw + this.error.yaw + this.wobble() * skill.jitter,
      pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch)),
    };
    const fired = this.sparingRoof(shell, off, aim);
    if (!fired) {
      this.meant = null; // from a shot at nothing it learns nothing
      return this.aimAway(shell) ?? off;
    }
    // That one was tried, and an error is not worth the whole of it.
    const past = over && !this.dropsOnPlayer(shell, fired, over) ? aim : this.pastFountain(shell, fired, aim);
    // Of a Mangonel's bombs no other angles are followed: instead() has another shell.
    if (computer.id === 'mangonel' || !this.blastsItself(shell, past)) return this.clearOfItself(shell, past, aim);
    return [...wayTo(past, aim, BOMB_TRIALS), aim].find((one) => this.mayFire(shell, one)) ?? past;
  }

  private intended(shell: ShellId): Intent {
    const { computer, player, terrain, obstacles } = this.state;
    const { expert } = this.skill;
    if (this.part && shell !== 'beam' && shell !== 'bomb1910') return this.part;
    const target = expert && shell !== 'beam' ? this.whereItWillBe() : player;
    return { target, aim: (expert && this.bestZone(shell, target)) || (target === player ? this.exactly(shell) : exactAim(computer, target, shell, terrain, obstacles)) };
  }

  /**
   * exactAim() at the player where it is, asked for once in a choice: at one that no shot reaches it tries every pitch. All that is thrown
   * flies alike until it strikes something, but that a sword meets other obstacles.
   */
  private exactly(shell: ShellId): Aim {
    const { computer, player, terrain, obstacles } = this.state;
    const like = shell === 'beam' || shell === 'sword' ? shell : 'shell';
    let aim = this.exact.get(like);
    if (!aim) this.exact.set(like, aim = exactAim(computer, player, like, terrain, obstacles));
    return aim;
  }

  /** How far off a shot at these angles comes down when it hits no vehicle. */
  private rangeOf(aim: Aim, shell: ShellId): number {
    const { computer } = this.state;
    const { pos } = this.pathPast(aim, shell);
    return Math.hypot(pos.x - computer.x, pos.z - computer.z);
  }

  /** The end of a shot at these angles with the player out of its way. */
  private pathPast(aim: Aim, shell: ShellId = 'shell') {
    const { computer, player, terrain, obstacles } = this.state;
    const gone = { ...player, x: -1000 };
    const from = launchPoint({ ...computer, ...aim }, gone, terrain, obstacles);
    const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
    return traceShot(from, vel, terrain, gone, undefined, obstacles, shell === 'sword');
  }

  /** The player as it stands, or where it will be if it dodges the way it did the last two times, asked for once in a decision. */
  private whereItWillBe(): VehicleState {
    return (this.foreseen ??= this.foreseePlayer());
  }

  private foreseePlayer(): VehicleState {
    const { player, computer, terrain } = this.state;
    const [a, b] = this.dodges.slice(-2);
    if (!a || !b || isHeld(this.state, player)) return player;
    const [far, near] = [Math.hypot(a.x, a.z), Math.hypot(b.x, b.z)];
    if (Math.min(far, near) < DODGED || (a.x * b.x + a.z * b.z) / (far * near) < SAME_WAY) return player;
    const there = { ...player, energy: START_ENERGY }; // what is left of it is the player's secret
    const input = steerFor(there, Math.atan2(a.x + b.x, a.z + b.z));
    drive(there, computer, terrain, input.x, input.z, (far + near) / 2 / there.speed, undefined, wallsFor(this.state, 'player'), deckNow(this.state));
    const spot = restOf(this.state, there);
    if (spot) refreshVehicle(Object.assign(there, spot), terrain); // it was on the pier, or in a crater there
    return there;
  }

  /**
   * Angles at the part that pays most, allowing for the spread of the shot; null when none is in reach. It is looked for once in a decision for all
   * that flies alike, as in exactly().
   */
  private bestZone(shell: ShellId, target: VehicleState): Aim | null {
    if (shell === 'bomb1910') return null;
    const like = shell === 'beam' || shell === 'sword' ? shell : 'shell';
    let known = this.zones.get(target);
    if (!known) this.zones.set(target, known = new Map());
    let aim = known.get(like);
    if (aim === undefined) known.set(like, aim = this.findZone(like, target));
    return aim;
  }

  private findZone(shell: ShellId, target: VehicleState): Aim | null {
    const { computer: v } = this.state;
    const { jitter } = this.skill;
    const most = Math.max(CRIT, 1 + WHEEL_BONUS); // of one shot
    const spread = [[0, 0], [jitter, 0], [-jitter, 0], [0, jitter], [0, -jitter]];
    let best: Aim | null = null;
    let bestWorth = 0;
    for (const part of VEHICLES[target.id].parts) {
      if (part.role === 'deco') continue;
      const goal = partCentre(target, part);
      const yaw = Math.atan2(goal.x - v.x, goal.z - v.z);
      const flat = Math.hypot(goal.x - v.x, goal.z - v.z);
      const pitches = shell === 'beam'
        ? [Math.atan2(goal.y - v.y - VEHICLES[v.id].pivot[1], flat)]
        : [solvePitch(v, goal, false), solvePitch(v, goal, true)];
      for (const pitch of pitches) {
        if (pitch < PITCH_MIN || pitch > PITCH_MAX || this.crushesItself(shell, { yaw, pitch }, target)) continue;
        let worth = 0;
        for (const [i, [dYaw, dPitch]] of spread.entries()) {
          if (worth + (spread.length - i) * most <= bestWorth + 1e-9) break; // no better, wherever the others go
          worth += this.zoneWorth(shell, { yaw: yaw + dYaw, pitch: pitch + dPitch }, target);
        }
        if (worth > bestWorth + 1e-9) {
          bestWorth = worth;
          best = { yaw, pitch };
        }
      }
    }
    return best;
  }

  private zoneWorth(shell: ShellId, aim: Aim, target: VehicleState): number {
    const { computer, terrain, obstacles } = this.state;
    const from = launchPoint({ ...computer, ...aim }, target, shell === 'beam' ? dry(terrain) : terrain, shell === 'beam' ? [] : obstacles);
    const dir = direction(aim.yaw, aim.pitch);
    const vel = scale(dir, MUZZLE_SPEED);
    if (shell !== 'beam' && arcs.endsShort(from, vel, target, terrain)) return 0;
    const end = shell === 'beam'
      ? traceBeam(from, dir, terrain, target)
      : traceShot(from, vel, terrain, target, undefined, obstacles, shell === 'sword');
    const part = end.hit === 'vehicle' ? hitPart(target, end.pos) : null;
    if (!part) return 0;
    if (part.role === 'barrel' && target.id !== 'mortar') return CRIT; // every hit on a mortar pays that
    return part.wheel !== undefined && !target.wheelsHit[part.wheel] ? 1 + WHEEL_BONUS : 1;
  }

  /** From -1 to 1, small values more often. */
  private wobble(): number {
    return this.rng() + this.rng() - 1;
  }

  /** Corrects its aim by where the last shot came down; it may have driven since. */
  private learn(): void {
    const { meant, onTarget, skill } = this;
    const end = this.beamEnd ?? meanOf([...this.seen.values()]);
    if (!meant || onTarget || !end) return;
    const { aim, range, gun, shell } = meant;
    const reach = Math.hypot(end.x - gun.x, end.z - gun.z);
    const yawOff = reach > NO_WAY ? wrapAngle(Math.atan2(end.x - gun.x, end.z - gun.z) - aim.yaw) : 0;
    let pitchOff = Math.atan2(end.y - gun.y, reach) - aim.pitch; // the beam runs straight
    if (shell !== 'beam') {
      const slope = (2 * MUZZLE_SPEED ** 2 * Math.cos(2 * aim.pitch)) / GRAVITY; // of the range over the pitch
      pitchOff = (reach - range) / (slope < 0 ? Math.min(-MIN_SLOPE, slope) : Math.max(MIN_SLOPE, slope));
    }
    this.error.yaw -= skill.corrected * clampTo(yawOff, MAX_CORRECTION);
    this.error.pitch -= skill.corrected * clampTo(pitchOff, MAX_CORRECTION);
  }
}

/** Expected loss of HP to pieces that are each stopped with the chance `block`. */
function lossTo([first, ...rest]: number[], hp: number, block: number): number {
  if (first === undefined || hp <= 0) return 0;
  const hit = Math.min(hp, first) + lossTo(rest, hp - first, block);
  return block === 0 ? hit : (1 - block) * hit + block * lossTo(rest, hp, block);
}

type Hit = Pass & Foreseen & { step: number };

/** By which two forecasts of one shot are told apart. */
const keyOf = (held: ReadonlySet<number>, wrecks: Laid): string => `${[...held].sort((a, b) => a - b).join()} ${[...wrecks].map(([from, { at }]) => `${from} ${at}`).join()}`;
/** Whether a wreck lies somewhere by the end of this step, which another place of its hull may have lie somewhere else. */
const hasFallen = ({ wrecks }: Forecast, by: number): boolean => wrecks.some(({ step }) => step <= by);
const laidBy = (wrecks: Forecast['wrecks']): Laid => new Map(wrecks.map((one) => [one.from, one]));
const heldBy = ({ rises }: Forecast): Set<number> => new Set(rises.filter(({ held }) => held).map(({ building }) => building));

/**
 * The forecast in which this vehicle, in its place from step `from` to step `to`, keeps down what it is at as that rises, and nothing
 * else, and in which each wreck lies where it does with this hull there: from one that is right up to then, one answer after the other is turned
 * round, as each may change those after it. No map has both. Null when `forecast` has no more of them.
 */
function asRisen(
  shot: Forecast, v: VehicleState, from: number, to = Infinity, forecast: (held: ReadonlySet<number>, wrecks: Laid) => Forecast | null,
): Forecast | null {
  const isThen = ({ step }: { step: number }) => step >= from && step <= to;
  for (let right = shot; ;) {
    const { rises, wrecks } = right;
    const wrong = rises.find((one) => isThen(one) && isHeldDown([v], one) !== one.held);
    let elsewhere: Forecast['wrecks'] = []; // the first one that does not lie where it says, and those before it
    for (let i = 0; !wrong && elsewhere.length === 0 && i < wrecks.length; i++) {
      const at = isThen(wrecks[i]) ? wrecks[i].rest(v) : wrecks[i].at;
      if (at !== wrecks[i].at) elsewhere = [...wrecks.slice(0, i), { ...wrecks[i], at }];
    }
    if (!wrong && elsewhere.length === 0) return right;
    const held = new Set(rises.filter((one) => one.held !== (one === wrong)).map(({ building }) => building));
    const next = forecast(held, laidBy(wrong ? wrecks : elsewhere));
    if (!next) return null;
    right = next;
  }
}

/**
 * The height of a vehicle once the terrain has become this `land`, if it has been in its place since the beginning of
 * step `since`. A building that comes down leaves no rubble under a vehicle, of which the forecast cannot know.
 */
function heightOn(v: VehicleState, { lands, ground }: Forecast, since: number, land: Terrain): number {
  const cell = cellAt(v.x, v.z);
  if (v.deck !== undefined && isOnDeck(land, v, v.deck)) return deckTop(land, cell);
  const fell = land.kind[cell] === Block.Rubble && lands[since].kind[cell] !== Block.Rubble;
  return fell ? ground[cell] : land.height[cell];
}

/** The vehicle in its place at a moment of the forecast. */
function standing(v: VehicleState, shot: Forecast, since: number, land: Terrain): VehicleState {
  if (land === shot.lands[since]) return v;
  const y = heightOn(v, shot, since, land);
  return y === v.y ? v : { ...v, y };
}

/** Brings a vehicle in line with what the step before `step` has made of the terrain. */
function settle(v: VehicleState, shot: Forecast, step: number): void {
  const land = shot.lands[step];
  refreshVehicle(v, land);
  v.y = heightOn(v, shot, step - 1, land);
}

/** Whether it can still leave the place where it is. */
const canDrive = ({ brokenDown, energy }: VehicleState): boolean => !brokenDown && energy > 0;

/** Whether this of what the forecast has fall comes down on a vehicle that stands here since the beginning of step `since`, or with it. */
function fallsOn({ parts, deck, from, land, lands }: Forecast['falls'][number], v: VehicleState, shot: Forecast, since: number): boolean {
  if (deck !== undefined && deck === v.deck) return true;
  if (from !== undefined && crushedBy(from, [v]).length > 0) return true;
  const there = standing(v, shot, since, land);
  return isUnderFall({ parts }, there) || (lands === true && isLandedOn({ parts, harm: Infinity }, there));
}

/** Whether a vehicle that stands here is out of the blasts by `margin` blocks, from step `from` to step `to`, and neither drowns nor is under what falls, or on it. */
function isClear(v: VehicleState, shot: Forecast, from: number, margin: number, to = Infinity): boolean {
  if (shot.falls.some((fall) => fall.step >= from && fall.step <= to && fallsOn(fall, v, shot, from))) return false;
  return !shot.impacts.some(({ step, pos, radius, land }) => (
    radius > 0 && step >= from && step <= to && blastReaches(land, standing(v, shot, from, land), pos, radius + margin)
  ));
}

/** Where a shot comes within `margin` blocks of a vehicle that stands here in those steps, or null. */
function firstHit(v: VehicleState, shot: Forecast, from: number, margin: number, to = Infinity): Hit | null {
  const { passes } = shot;
  const reach = sideReach(v.id) + 2 * margin;
  for (let step = from; step <= to && step < passes.length; step++) {
    for (const pass of passes[step]) {
      const { pos, met } = pass;
      const [dx, dz] = [pos.x - v.x, pos.z - v.z];
      if (dx * dx + dz * dz >= reach * reach) continue;
      if (hitBefore(met, standing(v, shot, from, pass.land), pos, margin)) return { ...pass, step };
    }
  }
  return null;
}

function meanOf(points: Vec3[]): Vec3 | null {
  if (points.length === 0) return null;
  const mean = (axis: keyof Vec3) => points.reduce((sum, p) => sum + p[axis], 0) / points.length;
  return { x: mean('x'), y: mean('y'), z: mean('z') };
}
