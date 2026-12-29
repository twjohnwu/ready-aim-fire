// The hard and the hell computer: their decisions only. They fire, drive and cool down under the same rules
// as the player, and look at nothing the player cannot see.
import { Block, GRAVITY, MAP_D, MAP_W, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../contract';
import type {
  Difficulty, DriveInput, Fall, Leads, MatchState, ProjectileState, Roof, ShellId, SimEvent, Slab, Span, Terrain, Vec3, VehicleState,
} from '../contract';
import { direction, landingOf, launchPoint, scale, solvePitch, traceBeam, traceShot } from './ballistics';
import { placeOf, ROUND_TURNS } from './barrage';
import { riderAhead, terrainAhead } from './barges';
import { distanceTo } from './bite';
import { boatCells } from './boat';
import { isBurning } from './burning';
import { isHeldDown, isReached, pointsTaken, SHELL_POINTS } from './collapse';
import { exactAim, highArc, isSwallowed, reaches } from './computer';
import type { Aim } from './computer';
import {
  BASE_DAMAGE, blockChance, BLAST_RADIUS, BLAST_SHARE, BURN_TURNS, burnDamage, CRIT, DODGE_COST, HALVES_DIRECT,
  killChance, MAX_BURN_STACKS, reflectsBeam, SHOCK_CHANCE, shockRadius,
} from './damage';
import { VEHICLES } from './data';
import { deckTop, FALL_DAMAGE, isApart, isOnDeck, levelAt } from './deck';
import { isOnMiddle } from './drawbridge';
import { isHarmedBy, isLandedOn, strandedBy } from './drops';
import { deckNow, isHeld, restOf, wallsFor } from './ferry';
import { isUnderFireworks } from './fireworks';
import { isStormy } from './sandstorm';
import { bodyCentre, hitPart, partCentre, sideReach } from './hit';
import { hitBefore, obstaclesNear, touchedBy, trample } from './obstacles';
import { BOMB_FUSE, PELLET_PITCH_SPREAD, PELLET_YAW_SPREAD, predictBomb, swordsFrom, traceThrow } from './projectile';
import type { Forecast, Foreseen, Pass } from './projectile';
import type { Rng } from './rng';
import { blastReaches, isCovered, isUnderFall, topBelow } from './roof';
import { isDeep, pointsLeft, spanAt } from './span';
import { cellAt, inMap, isSolid, middleOf, LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS, SMALL_CRATER_RADIUS } from './terrain';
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
const NARROW_FARTHEST = 6; // blocks, of the closer look for a way out of a lane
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
/** Where it fires when it can fire at nothing without that: in so many directions, each flat, down to the ground and up. */
const AWAY_WAYS = 8;
const AWAY_PITCHES = [0, PITCH_MIN, 45 * DEG, PITCH_MAX];
const WHEEL_ON_SWORD = 0.001; // less for a way that costs a wheel or track: decides between equals only
const WHEEL_ON_HAZARD = 1; // the same for one lost to an animal: worth a long way round, but no cover
const DRIVE_TICK = 1 / 60; // s; as often the match looks what a vehicle has run into

// Expert only.
const WHEEL_BONUS = 0.1; // of a shot's damage, for a wheel or track that still turns
const DODGED = 1; // blocks driven during a flight that count as a dodge
const SAME_WAY = 0.7; // cosine between two dodges
const EVADE_FARTHEST = 9; // blocks; out of the blast of the 1910 shell with room to spare
const EVADE_MARGIN = 0.25; // blocks a shot has to miss by, where it drives to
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
}

/** Where a shell goes off, and how many seconds after the shot. `inAir`: too high over what is below it to take points off that, but for slabs. */
interface Landed { pos: Vec3; time: number; inAir?: boolean }

const clampTo = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Angles on the way from these to those, the nearest first. */
const wayTo = (from: Aim, to: Aim): Aim[] => Array.from({ length: ROOF_TRIALS - 1 }, (_, i) => {
  const share = (i + 1) / ROOF_TRIALS;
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
  /** Chance that a shock can still paralyse the player: that it is not immune, nor paralysed already. */
  open: number;
}

/** What a trial shot with each of these two shells came to, at the angles it would fire at. */
interface Trials {
  /** Who would stand in the shock of Mjölnir. */
  inShock: { player: boolean; computer: boolean };
  /** Damage of every piece of the flying sword that hits: the whole one, or some of those it splits into. */
  pieces: number[];
}

/**
 * The angles of a shot without errors, and the player as it reckons to hit it; with a `shell` they are for that one alone. `drops`: it is
 * not to hit the player, but to let something fall on it, as `over` is struck.
 */
interface Intent { target: VehicleState; aim: Aim; shell?: ShellId; drops?: true; over?: Fall }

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
  private trials: Trials = { inShock: { player: false, computer: false }, pieces: [] };
  /** What it meant to do while it chose the shell, for the aim that follows: any shell on an arc but the 1910 shell, unless it names one. */
  private onArc: Intent | null = null;
  /** The part of the player that hard, which else aims at its middle, has found to stick out: for any shell on an arc but the 1910 shell. */
  private part: Intent | null = null;
  /** Whether the player may get off the span, or the deck, that both are on in so many seconds, for the shots looked at in this choice. */
  private escapes = new Map<string, boolean>();
  /** Whether the water of a fountain takes a shot at the player with this shell, for those looked at in this choice. */
  private swallowed = new Map<ShellId, boolean>();
  /** The angles at the player, for the shells looked at in this choice. */
  private exact = new Map<ShellId, Aim>();
  /** The same for whether a shell brings down the roof that it is under. */
  private burials = new Map<ShellId, boolean>();
  /** It is looking for a way out of the lane of a tram or of scooters: hard too then minds what comes down in stages over where that ends. */
  private leavesLane = false;
  /** The terrain by which it is seen from the player's gun in the turn after this one, as terrainAhead() has it; null until it is asked for, and whenever it has changed. */
  private ahead: Terrain | null = null;

  constructor(
    level: keyof typeof SKILLS, private readonly state: MatchState, private readonly rng: Rng,
    /** The map's ground, by which its trial throw of the flying sword stands swords and fells trees. */
    private readonly ground: Uint8Array | null = null,
    private readonly tracks: readonly Track[] = [],
  ) {
    this.skill = SKILLS[level];
  }

  watch(event: SimEvent): void {
    const { turn } = this.state;
    if (event.type === 'terrainChanged' || event.type === 'phase') this.ahead = null;
    if (event.type === 'damage') {
      const shot = event.cause === 'direct' || event.cause === 'kill';
      if (turn === 'player' && event.side === 'computer' && (shot || event.cause === 'blast')) this.wasHit = true;
      if (turn === 'computer' && event.side === 'player' && shot) this.onTarget = true;
    } else if (turn !== 'computer') return;
    else if (event.type === 'fired' && this.playerAtShot) this.dodges.push({ x: 0, z: 0 }); // not as it aims: it may still pass
    else if (event.type === 'dodged' || event.type === 'blocked') this.onTarget = true;
    else if (event.type === 'beam') this.beamEnd = event.to;
    else if (event.type === 'shotLost') this.meant = null; // that tells nothing of where it would have come down
  }

  /** Called while its shot is in the air: the last place of each projectile is where it came down. */
  track(projectiles: readonly ProjectileState[]): void {
    for (const p of projectiles) if (!p.fragment) this.seen.set(p.id, p.pos);
    const { player } = this.state;
    const from = this.playerAtShot;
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

  /** Drives a vehicle in the computer's place as the match would. Returns the distance covered. */
  private go(v: VehicleState, { x, z }: DriveInput, seconds: number, land = this.state.terrain): number {
    return drive(v, this.state.player, land, x, z, seconds, undefined, wallsFor(this.state, 'computer'));
  }

  /** How it drives while the player's shot flies. `usual` is what the easy computer would do; `forecast` is of that shot: see Projectiles. */
  evasion(usual: DriveInput | null, forecast: (held?: ReadonlySet<number>) => Forecast): Drive | null {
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
   * is itself then: for each place there is the forecast in which its hull keeps down just what it is over.
   */
  private dodge(forecast: (held?: ReadonlySet<number>) => Forecast): Drive | null {
    const { computer } = this.state;
    const atLaunch = forecast(); // as if it stayed
    const known = new Map([[heldIn(atLaunch), atLaunch]]);
    const from = (shot: Forecast, v: VehicleState, step: number, to?: number) => asRisen(shot, v, step, to, (held) => {
      const key = keyOf(held);
      const again = known.get(key) ?? forecast(held);
      known.set(key, again);
      return again;
    });
    let shot = atLaunch;
    if (computer.brokenDown || (isClear(computer, shot, 0, 0) && !firstHit(computer, shot, 0, 0))) return null;
    let best: Drive | null = null;
    let underWeak: Drive | null = null;
    // Of the best: a wheel lost on the way, a marked blast or burning ground at the end, or a train or a bridge that opens,
    // which is as bad as two.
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
      for (let stop = WAY_STEP; open && stop <= farthest; stop += WAY_STEP) {
        while (open && stop - covered > probe.speed * shot.dt) {
          const moved = this.go(probe, input, shot.dt, shot.lands[step]);
          covered += moved;
          shot = from(shot, probe, step, step);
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
        const stopped = from(shot, there, step);
        if (!isClear(there, stopped, step, EVADE_MARGIN)) continue;
        if (last && last.shot === stopped && last.step >= step && hitBefore(last.met, standing(there, stopped, step, last.land), last.pos, EVADE_MARGIN)) continue;
        const hit = firstHit(there, stopped, step, EVADE_MARGIN);
        if (hit) {
          last = { ...hit, shot: stopped };
          continue;
        }
        if (this.isUnderWeakRoof(there, stopped.after)) {
          if (!underWeak || stop < underWeak.distance) underWeak = { ...input, distance: stop, time: Infinity };
          continue;
        }
        const wrong = Number(this.wheelCost(input, stop) > 0) + Number(this.inMarkedBlast(there)) + Number(this.isInFire(there))
          + 2 * Number(this.inTrainsWay(there) || this.isOnOpeningBridge(there));
        if (best && stop === best.distance && wrong > faults) continue;
        best = { ...input, distance: stop, time: Infinity };
        faults = wrong;
        farthest = wrong > 0 ? stop : stop - WAY_STEP;
      }
    }
    return best ?? underWeak;
  }

  /** Away from a player who has come too close; null when none has, or when there is nowhere to go but in front of a train. */
  retreat(): Drive | null {
    const { computer } = this.state;
    if (!this.skill.expert || computer.brokenDown || computer.pushed || !this.maySpend() || this.gap(computer) >= KEEP_AWAY) return null;

    let best: Drive | null = null;
    let bestGap = Math.min(KEEP_AWAY + RETREAT_MARGIN, this.gap(computer) + RETREAT_GAIN);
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
      if (gap < bestGap - 1e-9 || (gap < bestGap + 1e-9 && cost >= bestCost - 1e-9)) continue;
      if (this.inTrainsWay(end.v) || this.isOnOpeningBridge(end.v) || this.isAtWeakSpot(end.v) || !this.canGoOn(end.v)) continue;
      const way = { ...input, distance: end.covered, time: RETREAT_TIME + 1 };
      if (this.stopsByWeakRoof(way)) continue;
      bestGap = gap;
      bestCost = cost;
      best = way;
    }
    return best;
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
   * The best place a straight drive leads to, or null when it is no better than where it stands. One under a weak roof is none,
   * and standing under one is worse than any that is not. When it can get to no other from there, it is the one of these, or where it
   * stands, that is worth the most by worth(), as any place is. Out of the lane of a tram or of scooters it also goes to one of these when
   * there is no other out of that and what may fall there takes less than the run does. When that run would be its end, it also drives
   * away the energy for the dodge skill to get out, if it does not get out with less.
   */
  planDrive(): Drive | null {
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
    let bestWorth = isWeak ? -Infinity : this.worth(computer, wasHit) + this.skill.worthMoving;
    const underWeak: Parameters<typeof consider>[] = [];
    let isSafe = !this.isThreatened(computer);
    const ways: { places: [v: VehicleState, covered: number][]; isShort: boolean; input: DriveInput }[] = []; // when it flees
    const consider = (v: VehicleState, covered: number, input: DriveInput, mayBeWeak = true) => {
      const isWeakThere = this.isUnderWeakRoof(v);
      const leads = isInLane && !this.inTrainsWay(v); // out of it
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

  /** How many of the salvos that everyone can see coming take a point off what is to fall, as they come down on this terrain. */
  private salvosOn(fall: Fall, terrain: Terrain): number {
    const { salvos } = this.state;
    const world = { terrain, ground: this.ground ?? terrain.height };
    return salvos.filter(({ hidden, cells, fires }) => (
      !hidden && !fires && cells.some((cell) => this.strikes(fall, placeOf(world, cell), SMALL_CRATER_RADIUS, terrain))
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
   * drives it: 0 when none. It knows the hazards among the animals of the map, which the easy computer takes for harmless.
   */
  private wheelCost({ x, z }: DriveInput, distance: number): number {
    const { computer, terrain } = this.state;
    const obstacles = obstaclesNear(this.state, computer, distance + 1e-6); // the drive may slide any way, but goes no farther
    if (obstacles.length === 0) return 0;
    const most = obstacles.some(({ kind }) => kind !== 'sword') ? WHEEL_ON_HAZARD : WHEEL_ON_SWORD;
    const probe = { ...computer, wheelsHit: [...computer.wheelsHit] };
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

  /** Whether a shell of the map that everyone can see coming would hurt it here. It does not look at a hidden one. */
  private inMarkedBlast(v: VehicleState): boolean {
    const { salvos, terrain } = this.state;
    if (salvos.length === 0) return false; // asked at every place that it considers
    const world = { terrain, ground: this.ground ?? terrain.height };
    return salvos.some((salvo) => !salvo.hidden && !salvo.fires && salvo.cells.some((cell) => (
      blastReaches(terrain, v, placeOf(world, cell), BLAST_RADIUS.shell)
    )));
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
    return dangers;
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
    const from = launchPoint({ ...v, ...aim }, player, terrain);
    return traceBeam(from, direction(aim.yaw, aim.pitch), terrain, player).hit === 'vehicle';
  }

  // ---------- shell ----------

  chooseShell(): ShellId {
    const { computer, player, terrain, obstacles, beamCooldown } = this.state;
    this.onArc = this.part = null;
    this.escapes.clear();
    this.exact.clear();
    this.burials.clear();
    this.swallowed.clear();
    const beam = this.beamReaches(computer);
    const now: Outlook = {
      hp: player.hp, beamCooldown: beamCooldown.computer, shields: player.shieldTurns,
      burnStacks: player.burnStacks, burnTurnsLeft: player.burnTurnsLeft,
      open: player.paralysis ? 0 : 1,
    };
    const aim = this.exactly('shell');
    const isScreened = !reaches(computer, aim, player, terrain, obstacles);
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
        if (computer.id !== 'mangonel' && !terrain.fountain && this.bombIsSafe() && !this.undoesItself('bomb1910')) return 'bomb1910';
        // Which takes nothing off a span or a roof; where any shot does, it is for aim() to fire it at nothing.
        return this.undoesItself('shell') ? 'lance' : 'shell';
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
    if (this.skill.expert) return this.plan(now, this.beamsAhead(beam)).shell;
    return beam && this.beamReady(now) && !this.undoesItself('beam') ? 'beam' : this.plan(now, [false]).shell;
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

  /** The most damage that it expects of a shot at the player itself, with a shell on an arc only when one `hits` that. */
  private bestDirect(now: Outlook, beam: boolean, hits: boolean): number {
    const shells = [...(beam && this.beamReady(now) ? (['beam'] as const) : []), ...(hits ? CHOICES : [])];
    return Math.max(0, ...shells.map((shell) => this.expected(shell, now)));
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
      const aim = [...(shell === 'bomb1910' ? [this.intended(shell).aim] : []), ...goals].find((goal) => this.dropsOnPlayer(shell, goal, over) && (over.deck === undefined || !this.mayBury(shell, goal)));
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

  /** Where a Shell at these angles goes off; null off the map and in water, which takes it. */
  private shellAt(aim: Aim): Landed | null {
    const { player, terrain, obstacles } = this.state;
    const end = traceShot(...this.launched(aim), terrain, player, undefined, obstacles);
    const { x, z } = end.pos;
    return inMap(x, z) && terrain.kind[cellAt(x, z)] !== Block.Water ? { pos: landingOf(end), time: end.time } : null;
  }

  /** Where a 1910 shell at these angles goes off; null off the map. So high up that it reaches nothing below within `radius` it is `inAir`. */
  private bombAt(aim: Aim, radius: number): Landed | null {
    const { player, terrain, obstacles, barges } = this.state;
    const pos = predictBomb(...this.launched(aim), player, terrain, obstacles, barges).at(-1)!;
    return inMap(pos.x, pos.z) ? { pos, time: BOMB_FUSE, inAir: pos.y - topBelow(terrain, pos.x, pos.y, pos.z) > radius } : null;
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
   * Whether a shot at the player with this shell brings down the roof that it is under itself, by the place at which that goes off
   * as it is aimed. That the player may be under it too is no reason to: it may have driven off by then.
   */
  private buriesItself(shell: ShellId): boolean {
    if (this.ownFalls(shell).length === 0) return false;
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

  /** Whether a throw with this shell at these angles brings that down, of a Mangonel by one of its pellets, that flies as far off them as any can. */
  private mayBury(shell: ShellId, aim: Aim, player = this.state.player): boolean {
    if (this.ownFalls(shell).length === 0) return false;
    const spread = this.state.computer.id === 'mangonel' && shell !== 'beam' ? [-1, 0, 1] : [0];
    return spread.some((yaw) => spread.some((pitch) => (
      this.dropsOwnRoof(shell, { yaw: aim.yaw + yaw * PELLET_YAW_SPREAD, pitch: aim.pitch + pitch * PELLET_PITCH_SPREAD }, player)
    )));
  }

  /**
   * Whether it may fire at these angles: nothing comes down on it by that, and no fountain takes the shot. Where it cannot, aim() has found no
   * others, and it passes.
   */
  mayFire(shell: ShellId, aim: Aim): boolean {
    return !this.mayBury(shell, aim) && !this.isSwallowed(shell, aim);
  }

  private isSwallowed(shell: ShellId, aim: Aim): boolean {
    const { computer, player, terrain, obstacles } = this.state;
    return isSwallowed(computer, aim, player, terrain, obstacles, shell);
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
    const other = [...wayTo(fired, meant), meant].find((aim) => this.mayFire(shell, aim));
    if (other) return other;
    this.meant = null; // it has not aimed at the player any more
    const high = highArc(this.state.computer, this.state.player);
    return shell !== 'bomb1910' && this.mayFire(shell, high) ? high : fired;
  }

  /** Angles at which a shot with this shell lets nothing fall on it, whether it meets the player or not, nor goes off next to it; null for none. */
  private aimAway(shell: ShellId): Aim | null {
    const { computer, player, terrain, obstacles, barges } = this.state;
    const gone = { ...player, x: -1000 };
    const radius = BLAST_RADIUS[shell];
    const isBeside = (aim: Aim) => {
      if (radius === 0) return false;
      const shot = this.launched(aim);
      const end = shell === 'bomb1910' ? predictBomb(...shot, gone, terrain, obstacles, barges).at(-1)! : landingOf(traceShot(...shot, terrain, gone, undefined, obstacles));
      return blastReaches(terrain, computer, end, radius);
    };
    for (let way = 0; way < AWAY_WAYS; way++) {
      for (const pitch of AWAY_PITCHES) {
        const aim = { yaw: computer.yaw + (way * 2 * Math.PI) / AWAY_WAYS, pitch };
        if (!isBeside(aim) && !this.mayBury(shell, aim) && !this.mayBury(shell, aim, gone)) return aim;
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
    const { computer, terrain, obstacles, barges } = this.state;
    const shot = this.launched(aim);
    if (pointsTaken(computer.id, shell) === 0) { // it has to strike it
      const ends = shell === 'beam' ? [traceBeam(shot[0], direction(aim.yaw, aim.pitch), terrain, player)]
        : shell === 'sword' ? traceThrow(computer.id, ...shot, player, this.state) : [traceShot(...shot, terrain, player, undefined, obstacles)];
      return (over) => ends.some(({ slab, hit, pos: { x, z } }) => (
        slab ? over.on.includes(slab.cell) : hit === 'terrain' && inMap(x, z) && over.columns.includes(cellAt(x, z))
      ));
    }
    const end = shell === 'bomb1910' ? predictBomb(...shot, player, terrain, obstacles, barges).at(-1)! : landingOf(traceShot(...shot, terrain, player, undefined, obstacles));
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
    return this.sinksItself(shell) || this.buriesItself(shell);
  }

  /** How many seconds this shell takes at these angles to go off when the player has driven out of its way. */
  private flightTime(shell: ShellId, aim: Aim): number {
    return shell === 'bomb1910' ? BOMB_FUSE : this.pathPast(aim).time;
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
        }, reaches, turn + 1).worth;
      }
      if (worth > best.worth + 1e-9) best = { shell, worth };
    }
    return best;
  }

  /** The shots that tell what Mjölnir and the flying sword would do. */
  private tryOut(): Trials {
    const { computer, terrain, obstacles } = this.state;
    const { target, aim } = this.onArc = this.intended('mjolnir');
    this.burials.clear(); // from now on they are asked of this arc
    this.swallowed.clear();
    const from = launchPoint({ ...computer, ...aim }, target, terrain, obstacles);
    const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
    const pos = landingOf(traceShot(from, vel, terrain, target, undefined, obstacles));
    const inShock = (v: VehicleState) => blastReaches(terrain, v, pos, shockRadius(computer.id));

    // A Mangonel's swords are reckoned with as one that carries the damage of all of them.
    const swords = traceThrow(computer.id, from, vel, target, this.state, this.ground);
    const pieces = swords.filter(({ hit }) => hit === 'vehicle').map(() => BASE_DAMAGE.sword / swords.length);
    return { inShock: { player: inShock(target), computer: inShock(computer) }, pieces };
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
  private mjolnirWins({ hp }: Outlook): boolean {
    const certain = BASE_DAMAGE.mjolnir / (this.state.computer.id === 'mangonel' ? MANGONEL_MOST_PELLETS : 1);
    return this.state.player.id !== 'runner' && certain * this.directFactor() >= hp;
  }

  /** The expert stays out of its own shock, unless there is no next turn to lose. */
  private mayThrow(now: Outlook): boolean {
    return !this.skill.expert || !this.trials.inShock.computer || this.mjolnirWins(now);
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

  private bombIsSafe(): boolean {
    const { computer, player, terrain, obstacles, barges } = this.state;
    const aim = this.exactly('bomb1910');
    const from = launchPoint({ ...computer, ...aim }, player, terrain, obstacles);
    const path = predictBomb(from, scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), player, terrain, obstacles, barges);
    return !blastReaches(terrain, computer, path[path.length - 1], BLAST_RADIUS.bomb1910);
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
      near = BURN_TURNS * burnDamage(player.id, Math.min(MAX_BURN_STACKS, burnStacks + 1))
        - (burnStacks > 0 ? burnTurnsLeft * burnDamage(player.id, burnStacks) : 0);
      direct += near;
    }
    return kill * hp + (1 - kill) * (Math.min(hp, direct) * lands + Math.min(hp, near) * nearShare);
  }

  // ---------- aim ----------

  /** The angles to fire at, if it mayFire() at them: a fountain may take a shot at any, or a roof come down on it. */
  aim(shell: ShellId): Aim {
    const { computer, player, terrain, obstacles } = this.state;
    const { skill } = this;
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
    if (over && !this.dropsOnPlayer(shell, fired, over)) return aim; // that one was tried, and an error is not worth the whole of it
    return this.pastFountain(shell, fired, aim);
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
   * flies alike, but that a sword meets other obstacles and that the 1910 shell goes off on its way: where no Shell hits it does not either.
   * With a deck above it that is so as often as not; without one the flight is not looked at tick by tick, so there it is asked all the same.
   */
  private exactly(shell: ShellId): Aim {
    const { computer, player, terrain, obstacles } = this.state;
    const like = shell === 'beam' || shell === 'sword' || shell === 'bomb1910' ? shell : 'shell';
    let aim = this.exact.get(like);
    if (!aim) {
      const isOut = like === 'bomb1910' && terrain.roof?.decks && !reaches(computer, this.exactly('shell'), player, terrain, obstacles);
      aim = isOut ? this.exactly('shell') : exactAim(computer, player, like, terrain, obstacles);
      this.exact.set(like, aim);
    }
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

  /** The player as it stands, or where it will be if it dodges the way it did the last two times. */
  private whereItWillBe(): VehicleState {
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

  /** Angles at the part that pays most, allowing for the spread of the shot; null when none is in reach. */
  private bestZone(shell: ShellId, target: VehicleState): Aim | null {
    if (shell === 'bomb1910') return null;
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
        if (pitch < PITCH_MIN || pitch > PITCH_MAX) continue;
        let worth = 0;
        for (const [i, [dYaw, dPitch]] of spread.entries()) {
          if (worth + (spread.length - i) * most < bestWorth) break; // no better, wherever the others go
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
    const from = launchPoint({ ...computer, ...aim }, target, terrain, shell === 'beam' ? [] : obstacles);
    const dir = direction(aim.yaw, aim.pitch);
    const end = shell === 'beam'
      ? traceBeam(from, dir, terrain, target)
      : traceShot(from, scale(dir, MUZZLE_SPEED), terrain, target, undefined, obstacles, shell === 'sword');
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
    const yawOff = wrapAngle(Math.atan2(end.x - gun.x, end.z - gun.z) - aim.yaw);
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
const keyOf = (held: Iterable<number>): string => [...held].sort((a, b) => a - b).join();
const heldIn = ({ rises }: Forecast): string => keyOf(rises.filter(({ held }) => held).map(({ building }) => building));

/**
 * The forecast in which this vehicle, in its place from step `from` to step `to`, keeps down what it is at as that rises, and nothing
 * else: from one that is right up to then, one answer after the other is turned round, as each may change those after it.
 */
function asRisen(shot: Forecast, v: VehicleState, from: number, to = Infinity, forecast: (held: ReadonlySet<number>) => Forecast): Forecast {
  for (let right = shot; ;) {
    const wrong = right.rises.find(({ step, cells, held }) => step >= from && step <= to && isHeldDown([v], { cells }) !== held);
    if (!wrong) return right;
    const held = new Set(right.rises.filter((one) => one.held !== (one === wrong)).map(({ building }) => building));
    right = forecast(held);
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

/** Whether a vehicle that stands here is out of the blasts by `margin` blocks, from step `from` to step `to`, and neither drowns nor is under what falls, or on it. */
function isClear(v: VehicleState, shot: Forecast, from: number, margin: number, to = Infinity): boolean {
  if (shot.falls.some(({ step, parts, deck, land, lands }) => {
    if (step < from || step > to) return false;
    if (deck !== undefined && deck === v.deck) return true;
    const there = standing(v, shot, from, land);
    return isUnderFall({ parts }, there) || (lands && isLandedOn({ parts, harm: Infinity }, there));
  })) return false;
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
