// The hard and the hell computer: their decisions only. They fire, drive and cool down under the same rules
// as the player, and look at nothing the player cannot see.
import { Block, GRAVITY, MAP_W, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../contract';
import type {
  Difficulty, DriveInput, MatchState, ProjectileState, ShellId, SimEvent, Span, Terrain, Vec3, VehicleState,
} from '../contract';
import { direction, landingOf, launchPoint, scale, solvePitch, traceBeam, traceShot } from './ballistics';
import { placeOf } from './barrage';
import { distanceTo } from './bite';
import { boatCells } from './boat';
import { isBurning } from './burning';
import { pointsTaken } from './collapse';
import { exactAim, reaches } from './computer';
import type { Aim } from './computer';
import {
  BASE_DAMAGE, blockChance, BLAST_RADIUS, BLAST_SHARE, BURN_TURNS, burnDamage, CRIT, DODGE_COST, HALVES_DIRECT,
  killChance, MAX_BURN_STACKS, reflectsBeam, SHOCK_CHANCE, shockRadius,
} from './damage';
import { VEHICLES } from './data';
import { isOnMiddle, raisedWalls } from './drawbridge';
import { bodyCentre, distanceToHull, hitPart, partCentre, sideReach } from './hit';
import { hitBefore, obstaclesNear, touchedBy, trample } from './obstacles';
import { BOMB_FUSE, predictBomb, swordsFrom, traceThrow } from './projectile';
import type { Forecast, Foreseen, Pass } from './projectile';
import type { Rng } from './rng';
import { isDeep, pointsLeft, spanAt } from './span';
import { cellAt, inMap, isSolid, middleOf, LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS, SMALL_CRATER_RADIUS } from './terrain';
import { isOnTrack } from './train';
import type { Track } from './train';
import * as trig from './trig';
import { distanceToCell, drive, refreshVehicle, START_ENERGY, steerFor } from './vehicle';

const DEG = Math.PI / 180;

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
}

export const SKILLS: Record<Exclude<Difficulty, 'easy'>, Skill> = {
  hard: {
    yawError: 6 * DEG, pitchError: 5 * DEG, jitter: 1.5 * DEG, corrected: 0.7,
    hitShare: 0.6, nearShare: 0.2, worthMoving: 0.5, expert: false,
  },
  hell: {
    yawError: 0.3 * DEG, pitchError: 0.3 * DEG, jitter: 0.1 * DEG, corrected: 1,
    hitShare: 0.95, nearShare: 0.05, worthMoving: 0.2, expert: true,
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
/** On a span of a bridge that the player can bring down: as bad. */
const WEAK_SPAN = -20;
/** Those that take points off a span, the ones that take the fewest first. */
const BREAKERS: readonly ShellId[] = ['shell', 'boulder', 'bomb1910'];
/** So many cells of a span are tried at most, one shot after the other: those nearest to the player, and as many of the others. */
const SPAN_TRIALS = 56;
const WHEEL_ON_SWORD = 0.001; // less for a way that costs a wheel or track: decides between equals only
const WHEEL_ON_HAZARD = 1; // the same for one lost to an animal: worth a long way round, but no cover
const DRIVE_TICK = 1 / 60; // s; as often the match looks what a vehicle has run into

// Expert only.
const WHEEL_BONUS = 0.1; // of a shot's damage, for a wheel or track that still turns
const DODGED = 1; // blocks driven during a flight that count as a dodge
const SAME_WAY = 0.7; // cosine between two dodges
const WAYS = 32; // directions it looks for a way out in, straight as well
const WAY_STEP = 0.25; // blocks between the places on a way that it considers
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

/** Where a shell goes off, and how many seconds after the shot. */
interface Landed { pos: Vec3; time: number }

const clampTo = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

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

/** The angles of a shot without errors, and the player as it reckons to hit it; with a `shell` they are for that one alone. */
interface Intent { target: VehicleState; aim: Aim; shell?: ShellId }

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
  /** Whether the player may get off the span that both are on before a shell that breaks it comes down, for those looked at in this choice. */
  private escapes = new Map<ShellId, boolean>();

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
    if (event.type === 'damage') {
      const shot = event.cause === 'direct' || event.cause === 'kill';
      if (turn === 'player' && event.side === 'computer' && (shot || event.cause === 'blast')) this.wasHit = true;
      if (turn === 'computer' && event.side === 'player' && shot) this.onTarget = true;
    } else if (turn !== 'computer') return;
    else if (event.type === 'dodged' || event.type === 'blocked') this.onTarget = true;
    else if (event.type === 'beam') this.beamEnd = event.to;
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
    return drive(v, this.state.player, land, x, z, seconds, undefined, raisedWalls(this.state));
  }

  /** How it drives while the player's shot flies. `usual` is what the easy computer would do; `forecast` is of that shot. */
  evasion(usual: DriveInput | null, forecast: () => Forecast): Drive | null {
    if (!this.maySpend()) return null;
    if (this.skill.expert) return this.dodge(forecast());
    if (!usual) return null;
    return { ...steerFor(this.state.computer, Math.atan2(usual.x, usual.z)), distance: Infinity, time: Infinity };
  }

  /**
   * Whether this dodge, which goes on without end, leads in so many seconds onto a span that the throw in the air can break. The
   * expert has looked at its whole way already, by where the shot comes down.
   */
  dodgesOntoFalling(dodge: DriveInput, seconds: number): boolean {
    const { computer, player, playerShell, spans } = this.state;
    if (this.skill.expert || !spans) return false;
    const next = { ...computer };
    this.go(next, dodge, seconds);
    const span = spanAt(this.state, next);
    return span !== null && span !== spanAt(this.state, computer) && !span.unbreakable && pointsLeft(span) <= pointsTaken(player.id, playerShell);
  }

  /**
   * The shortest straight drive to a place where the shot does it no harm, or null when it does none where it
   * stands, or when there is no such place that it gets to in time. Whether the dodge skill or the machine gun
   * would stop the shot, it cannot know. Of two as short, the one that costs no wheel on a standing sword.
   * It drives and stands on what the shots before have left of the terrain at that moment.
   */
  private dodge(shot: Forecast): Drive | null {
    const { computer } = this.state;
    if (computer.brokenDown || (isClear(computer, shot, 0, 0) && !firstHit(computer, shot, 0, 0))) return null;
    let best: Drive | null = null;
    // Of the best: a wheel lost on the way, a marked blast or burning ground at the end, or a train or a bridge that opens,
    // which is as bad as two.
    let faults = 0;
    let farthest = EVADE_FARTHEST; // that is still worth a look: shorter than the best, or as short when that costs a wheel
    let last: Hit | null = null; // what hit it in the last place mostly does in the next one too, so that is tried first
    for (let i = 0; i < WAYS; i++) {
      const input = steerFor(computer, (i * 2 * Math.PI) / WAYS);
      // As the match drives: step by step, the last one cut short.
      const probe = { ...computer };
      let covered = 0;
      let step = 0;
      let open = true;
      for (let stop = WAY_STEP; open && stop <= farthest; stop += WAY_STEP) {
        while (open && stop - covered > probe.speed * shot.dt) {
          const moved = this.go(probe, input, shot.dt, shot.lands[step]);
          covered += moved;
          open = moved > 0 && isClear(probe, shot, step, EVADE_MARGIN, step) && !firstHit(probe, shot, step, EVADE_MARGIN, step);
          step += 1;
          open &&= step < shot.passes.length;
          if (open && shot.lands[step] !== shot.lands[step - 1]) settle(probe, shot, step);
        }
        if (!open) break;
        const there = { ...probe };
        const moved = this.go(there, input, (stop - covered) / there.speed, shot.lands[step]);
        if (there.energy < this.reserve()) break;
        if (covered + moved < stop - 1e-6 || !isClear(there, shot, step, EVADE_MARGIN)) continue;
        if (last && last.step >= step && hitBefore(last.met, standing(there, shot, step, last.land), last.pos, EVADE_MARGIN)) continue;
        const hit = firstHit(there, shot, step, EVADE_MARGIN);
        last = hit ?? last;
        if (hit) continue;
        const wrong = Number(this.wheelCost(input, stop) > 0) + Number(this.inMarkedBlast(there)) + Number(isBurning(this.state, there))
          + 2 * Number(this.inTrainsWay(there) || this.isOnOpeningBridge(there));
        if (best && stop === best.distance && wrong > faults) continue;
        best = { ...input, distance: stop, time: Infinity };
        faults = wrong;
        farthest = wrong > 0 ? stop : stop - WAY_STEP;
      }
    }
    return best;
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
      let end = { v: { ...computer }, covered: 0 }; // the place on this way farthest from the player
      for (let time = 0; time < RETREAT_TIME && covered < RETREAT_FARTHEST && this.gap(end.v) < KEEP_AWAY + RETREAT_MARGIN;) {
        const seconds = WAY_STEP / probe.speed;
        const moved = this.go(probe, input, seconds);
        covered += moved;
        time += seconds;
        if (moved < WAY_STEP / 2 || probe.energy < this.reserve()) break; // against something, or spent
        if (this.gap(probe) > this.gap(end.v)) end = { v: { ...probe }, covered };
      }
      const gap = Math.min(KEEP_AWAY + RETREAT_MARGIN, this.gap(end.v));
      // Of two ways as dear, the one that leads farther off.
      const cost = computer.energy - end.v.energy - this.gap(end.v) - (this.inSight(end.v) ? 0 : COVER_DETOUR)
        + this.wheelCost(input, end.covered) + (this.inMarkedBlast(end.v) ? MARKED_DETOUR : 0)
        + (isBurning(this.state, end.v) ? MARKED_DETOUR * fireToBlast(end.v) : 0);
      if (gap < bestGap - 1e-9 || (gap < bestGap + 1e-9 && cost >= bestCost - 1e-9)) continue;
      if (this.inTrainsWay(end.v) || this.isOnOpeningBridge(end.v) || this.isOnWeakSpan(end.v) || !this.canGoOn(end.v)) continue;
      bestGap = gap;
      bestCost = cost;
      best = { ...input, distance: end.covered, time: RETREAT_TIME + 1 };
    }
    return best;
  }

  /** Blocks between a place of its own and the player, centre to centre. */
  private gap(v: VehicleState): number {
    const { player } = this.state;
    return trig.hypot(v.x - player.x, v.z - player.z);
  }

  private canGoOn(v: VehicleState): boolean {
    for (let i = 0; i < 8; i++) {
      const probe = { ...v, energy: START_ENERGY };
      const input = steerFor(probe, (i * Math.PI) / 4);
      if (this.go(probe, input, ELBOW / probe.speed) > ELBOW / 2) return true;
    }
    return false;
  }

  /** The best place a straight drive leads to, or null when it is no better than where it stands. */
  planDrive(): Drive | null {
    const { computer } = this.state;
    const { wasHit } = this;
    this.wasHit = false;
    if (computer.brokenDown || computer.pushed || !this.maySpend()) return null;

    const nearest = Math.min(KEEP_AWAY, this.gap(computer));
    let best: Drive | null = null;
    let bestWorth = this.worth(computer, wasHit) + this.skill.worthMoving;
    let isSafe = !this.isThreatened(computer);
    const ways: { places: [v: VehicleState, covered: number][]; isShort: boolean; input: DriveInput }[] = []; // when it flees
    const consider = (v: VehicleState, covered: number, input: DriveInput) => {
      if (this.skill.expert && this.gap(v) < nearest) return;
      let worth = this.worth(v, wasHit, bestWorth - covered * PER_BLOCK) + covered * PER_BLOCK;
      if (worth <= bestWorth) return; // before a look at the swords, which takes longer than the drive
      worth -= this.wheelCost(input, covered);
      if (worth <= bestWorth) return;
      bestWorth = worth;
      best = { ...input, distance: covered, time: DRIVE_TIME + 1 };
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
    return best;
  }

  /** What it can see coming that would hurt it here: a train, a salvo, the fire on the ground, a bridge that opens or falls. */
  private isThreatened(v: VehicleState): boolean {
    return this.inTrainsWay(v) || this.inMarkedBlast(v) || isBurning(this.state, v) || this.isOnOpeningBridge(v) || this.isOnWeakSpan(v);
  }

  /** Whether it is on a span with a single point left, or one that the next throw of the player can bring down. */
  private isOnWeakSpan(v: VehicleState): boolean {
    const span = spanAt(this.state, v);
    if (!span || span.unbreakable) return false;
    const { player, playerShell, shellChangesLeft } = this.state;
    return pointsLeft(span) <= Math.max(1, pointsTaken(player.id, shellChangesLeft > 0 ? 'bomb1910' : playerShell));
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
    return salvos.some((salvo) => !salvo.hidden && salvo.cells.some((cell) => (
      distanceToHull(v, placeOf(world, cell)) <= BLAST_RADIUS.shell
    )));
  }

  /** Whether a train that everyone can see coming would run over it here. It does not look at a hidden one. */
  private inTrainsWay(v: VehicleState): boolean {
    return this.state.trains.some((run) => (
      !run.hidden && this.tracks.some((track) => track.id === run.track && isOnTrack(track, v))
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
    const most = this.addDangers(v, start + CAN_HIT + (beam ? BEAM_LINE : 0));
    if (most < least - 1e-6) return most;
    let worth = start;
    if (this.hasArc(v)) worth += CAN_HIT;
    if (beam && this.beamReaches(v)) worth += BEAM_LINE;
    return this.addDangers(v, worth);
  }

  /** That much, with what is bad about the place itself. */
  private addDangers(v: VehicleState, worth: number): number {
    const { terrain } = this.state;
    if (terrain.crater[cellAt(v.x, v.z)]) worth += IN_CRATER;
    if (this.inMarkedBlast(v)) worth += MARKED;
    if (isBurning(this.state, v)) worth += MARKED * fireToBlast(v); // so much worse than a marked place that cover is given up too
    if (this.inTrainsWay(v)) worth += TRAIN_COMES;
    if (this.isOnOpeningBridge(v)) worth += BRIDGE_OPENS;
    if (this.isOnWeakSpan(v)) worth += WEAK_SPAN;
    return worth;
  }

  /** Whether a straight line from the player's gun to its body is free of terrain. */
  private inSight(v: VehicleState): boolean {
    const { player, terrain } = this.state;
    const from = { x: player.x, y: player.y + VEHICLES[player.id].pivot[1], z: player.z };
    const to = bodyCentre(v);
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

  private beamReaches(v: VehicleState): boolean {
    const { player, terrain } = this.state;
    const aim = exactAim(v, player, 'beam', terrain);
    const from = launchPoint({ ...v, ...aim }, player, terrain);
    return traceBeam(from, direction(aim.yaw, aim.pitch), terrain, player).hit === 'vehicle';
  }

  // ---------- shell ----------

  chooseShell(): ShellId {
    const { computer, player, terrain, obstacles, beamCooldown } = this.state;
    this.onArc = this.part = null;
    this.escapes.clear();
    const beam = this.beamReaches(computer);
    const now: Outlook = {
      hp: player.hp, beamCooldown: beamCooldown.computer, shields: player.shieldTurns,
      burnStacks: player.burnStacks, burnTurnsLeft: player.burnTurnsLeft,
      open: player.paralysis ? 0 : 1,
    };
    const aim = exactAim(computer, player, 'shell', terrain, obstacles);
    const isScreened = !reaches(computer, aim, player, terrain, obstacles);
    if (isScreened) {
      if (beam && this.beamReady(now)) return 'beam';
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
        if (computer.id !== 'mangonel' && this.bombIsSafe() && !this.sinksItself('bomb1910')) return 'bomb1910';
        return this.sinksItself('shell') ? 'lance' : 'shell'; // which takes nothing off a span
      }
      if (!this.skill.expert) this.part = part;
    }
    const under = this.spanOver(player);
    const kill = under && BREAKERS.find((shell) => (
      this.breaks(under, shell) && !this.sinksItself(shell) && !(isScreened && shell === 'bomb1910')
    ));
    if (kill) return kill;
    this.trials = this.tryOut();
    if (this.skill.expert) return this.plan(now, beam, TURNS_AHEAD).shell;
    return beam && this.beamReady(now) ? 'beam' : this.plan(now, false, 1).shell;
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
  private aimAtSpan(): Required<Intent> | null {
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
        const isStruck = (span: Span) => end !== null && span.cells.some((cell) => distanceTo(cell, [end.pos.x, end.pos.z]) <= radius);
        if (!end || !isStruck(under)) continue;
        if (!own || !this.breaks(own, shell) || !isStruck(own)) return { target: player, aim, shell };
        if (!both && !this.mayLeave([under, own], end.time)) both = aim;
      }
      if (both) return { target: player, aim: both, shell };
    }
    return null;
  }

  /**
   * Whether the player may be off these spans within so many seconds, for all that the computer knows of it: its energy is a
   * secret. It is off them as soon as its middle is over the edge of the first cell beside them. It cannot when it has broken down,
   * or water and walls are around it; a way counts that is too narrow for it.
   */
  private mayLeave(spans: readonly Span[], time: number): boolean {
    const { player, terrain } = this.state;
    if (player.brokenDown || player.paralysis === 'paralysed') return false;
    const decks = new Set(spans.flatMap(({ cells }) => cells));
    const walls = raisedWalls(this.state);
    const seen = new Set([cellAt(player.x, player.z)]);
    for (const cell of seen) {
      const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
      if (distanceToCell(player.x, player.z, x, z) > player.speed * time) continue;
      if (!decks.has(cell)) return true;
      for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
        const next = nz * MAP_W + nx;
        if (inMap(nx, nz) && terrain.kind[next] !== Block.Water && !walls.includes(next) && terrain.height[next] <= terrain.height[cell] + 1) seen.add(next);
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

  /** Where a 1910 shell at these angles goes off; null off the map, and so high up that it reaches nothing within `radius`. */
  private bombAt(aim: Aim, radius: number): Landed | null {
    const { player, terrain, obstacles } = this.state;
    const pos = predictBomb(...this.launched(aim), player, terrain, obstacles).at(-1)!;
    return inMap(pos.x, pos.z) && pos.y - terrain.height[cellAt(pos.x, pos.z)] <= radius ? { pos, time: BOMB_FUSE } : null;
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
    if (own === spanAt(this.state, player)) {
      if (!this.escapes.has(shell)) this.escapes.set(shell, this.mayLeave([own], this.flightTime(shell)));
      return this.escapes.get(shell)!;
    }
    return own.cells.some((cell) => distanceTo(cell, [player.x, player.z]) <= this.craterOf(shell) + VEHICLES[player.id].radius);
  }

  /** How many seconds this shell takes, as it would be aimed at the player, to go off when that has driven out of its way. */
  private flightTime(shell: ShellId): number {
    if (shell === 'bomb1910') return BOMB_FUSE;
    return this.pathPast((this.onArc ?? this.intended(shell)).aim).time;
  }

  /** How far from where it goes off a shell of its own takes points off a span. */
  private craterOf(shell: ShellId): number {
    if (shell !== 'bomb1910') return SMALL_CRATER_RADIUS;
    return this.state.computer.id === 'mangonel' ? MEDIUM_CRATER_RADIUS : LARGE_CRATER_RADIUS;
  }

  private beamReady({ beamCooldown, shields }: Outlook): boolean {
    return beamCooldown === 0 && shields !== 0;
  }

  /** The shell to fire now for the most damage over this many own turns, and that damage. */
  private plan(now: Outlook, beam: boolean, turns: number): { shell: ShellId; worth: number } {
    let best: { shell: ShellId; worth: number } = { shell: 'shell', worth: -1 };
    if (turns === 0 || now.hp <= 0) return { ...best, worth: 0 };
    for (const shell of beam && this.beamReady(now) ? (['beam', ...CHOICES] as const) : CHOICES) {
      if ((shell === 'mjolnir' && !this.mayThrow(now)) || this.sinksItself(shell)) continue;
      const damage = this.expected(shell, now);
      const shocked = shell === 'mjolnir' ? this.shockChance(now) : 0;
      let worth = damage;
      if (shell === 'mjolnir') worth += LOST_TURN * (shocked - this.ownShockChance(now));
      if (turns > 1) {
        const lit = shell === 'molotov';
        const left = Math.max(0, now.burnTurnsLeft - 2); // it burns on the turns of both sides
        worth += LATER * this.plan({
          hp: now.hp - damage,
          beamCooldown: shell === 'beam' ? 1 : Math.max(0, now.beamCooldown - 1),
          shields: now.shields === null ? null : Math.max(0, now.shields - 1),
          burnStacks: lit ? Math.min(MAX_BURN_STACKS, now.burnStacks + 1) : left > 0 ? now.burnStacks : 0,
          burnTurnsLeft: lit ? BURN_TURNS - 2 : left,
          open: 1 - shocked, // immune in the turn after the one it lost
        }, beam, turns - 1).worth;
      }
      if (worth > best.worth + 1e-9) best = { shell, worth };
    }
    return best;
  }

  /** The shots that tell what Mjölnir and the flying sword would do. */
  private tryOut(): Trials {
    const { computer, terrain, obstacles } = this.state;
    const { target, aim } = this.onArc = this.intended('mjolnir');
    const from = launchPoint({ ...computer, ...aim }, target, terrain, obstacles);
    const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
    const pos = landingOf(traceShot(from, vel, terrain, target, undefined, obstacles));
    const inShock = (v: VehicleState) => distanceToHull(v, pos) <= shockRadius(computer.id);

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
    const { computer, player, terrain, obstacles } = this.state;
    const aim = exactAim(computer, player, 'bomb1910', terrain, obstacles);
    const from = launchPoint({ ...computer, ...aim }, player, terrain, obstacles);
    const path = predictBomb(from, scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), player, terrain, obstacles);
    return distanceToHull(computer, path[path.length - 1]) > BLAST_RADIUS.bomb1910;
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
    const { target, aim } = (isMeant && onArc) || this.intended(shell);
    this.onArc = null;
    // The 1910 shell rolls on after it lands, and a shot that cannot arrive tells nothing.
    const telling = shell === 'beam' || (shell !== 'bomb1910' && reaches(computer, aim, target, terrain, obstacles, shell));
    this.meant = telling ? {
      aim, shell,
      range: this.rangeOf(aim, shell),
      gun: { x: computer.x, y: computer.y + VEHICLES[computer.id].pivot[1], z: computer.z },
    } : null;
    this.seen.clear();
    this.beamEnd = null;
    this.onTarget = false;
    this.playerAtShot = shell === 'beam' ? null : { x: player.x, z: player.z };
    if (this.playerAtShot) this.dodges.push({ x: 0, z: 0 });
    const pitch = aim.pitch + this.error.pitch + this.wobble() * skill.jitter;
    return {
      yaw: aim.yaw + this.error.yaw + this.wobble() * skill.jitter,
      pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch)),
    };
  }

  private intended(shell: ShellId): Intent {
    const { computer, player, terrain, obstacles } = this.state;
    const { expert } = this.skill;
    if (this.part && shell !== 'beam' && shell !== 'bomb1910') return this.part;
    const target = expert && shell !== 'beam' ? this.whereItWillBe() : player;
    return { target, aim: (expert && this.bestZone(shell, target)) || exactAim(computer, target, shell, terrain, obstacles) };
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
    if (!a || !b) return player;
    const [far, near] = [Math.hypot(a.x, a.z), Math.hypot(b.x, b.z)];
    if (Math.min(far, near) < DODGED || (a.x * b.x + a.z * b.z) / (far * near) < SAME_WAY) return player;
    const there = { ...player, energy: START_ENERGY }; // what is left of it is the player's secret
    const input = steerFor(there, Math.atan2(a.x + b.x, a.z + b.z));
    drive(there, computer, terrain, input.x, input.z, (far + near) / 2 / there.speed, undefined, raisedWalls(this.state));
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

/**
 * The height of a vehicle once the terrain has become this `land`, if it has been in its place since the beginning of
 * step `since`. A building that comes down leaves no rubble under a vehicle, of which the forecast cannot know.
 */
function heightOn(v: VehicleState, { lands, ground }: Forecast, since: number, land: Terrain): number {
  const cell = cellAt(v.x, v.z);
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

/** Whether a vehicle that stands here is out of the blasts by `margin` blocks, from step `from` to step `to`, and does not drown. */
function isClear(v: VehicleState, shot: Forecast, from: number, margin: number, to = Infinity): boolean {
  if (shot.falls.some(({ step, cells }) => step >= from && step <= to && cells.includes(cellAt(v.x, v.z)))) return false;
  return !shot.impacts.some(({ step, pos, radius, land }) => (
    radius > 0 && step >= from && step <= to && distanceToHull(standing(v, shot, from, land), pos) <= radius + margin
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
