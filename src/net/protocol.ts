// The messages two devices exchange, and the check of what the other one sends: it is not trusted.
import {
  Block, GRAVITY, MAP_D, MAP_W, PITCH_MAX, PITCH_MIN, SUDDEN_DEATH_TURNS,
  type Aboard, type Boat, type BurningCell, type Drawbridge, type Ferry, type Helicopters, type Hydrants, type MapId, type Obstacle, type Opening, type Phase, type Salvo, type Scenery, type ShellId, type Side, type Slab, type Span, type Terrain,
  type TrainRun,
  type VehicleId, type VehicleState,
} from '../contract';
import { type DuelConfig, mapOfDuel, SHELLS, VEHICLES, type Snapshot } from '../sim';
import { TICK } from '../sim/ballistics';
import { batteriesIn, isAimed, landedIn, ROUND_TURNS, type Running, runningIn, SALVO_TURNS, type Scheduled, soonestDraw, targetsOf } from '../sim/barrage';
import { distanceTo } from '../sim/bite';
import { BURNING_TURNS, isBurning, isGrass } from '../sim/burning';
import { areStagesLeft, BOMB_POINTS, cellsOf, isHeldDown, isLeftOf, isWornFrom, pointsOf, pointsTaken, reachesSlab, RUBBLE_MAX, SHELL_POINTS, SPLIT_BOMB_POINTS } from '../sim/collapse';
import { FALL_DAMAGE, isBarred } from '../sim/deck';
import { BURN_TURNS, type Fires, isOnFire, killChance, MAX_BURN_STACKS, otherSide, SHIELD_COOLDOWN } from '../sim/damage';
import { BOATS_MAX, columnsOf, isAfloat, isOnMiddle, landingsOf, openIn } from '../sim/drawbridge';
import { OPEN_TURNS, type ScheduledBridge } from '../sim/bridgeplan';
import { downBy, hangingOf, isFinal, isHarmedBy, isNeverHeld, isUp, isWreckUp, stagedSince, stageOf, stagesAt, stagesBy, stagesOf, tanksSince, withLosses } from '../sim/drops';
import { FUEL_ENERGY, FUEL_SHAPE, fuelReach, fuelUnderTree, mayFallOn } from '../sim/fuel';
import { cellsOfWreck, HELICOPTERS_MAX, WRECK_POINTS } from '../sim/helicopters';
import { footReach } from '../sim/hit';
import { hydrantsOf, isSprayed, isWetted, JET_TURNS } from '../sim/hydrants';
import { BEAM_COOLDOWN, SETTLE_TIME, SHELL_CHANGES } from '../sim/match';
import { BOMB_FUSE, downAtMost, FIREBALL_TIME, FIREBALLS, holdsSword, isBombRight, isOneThrow, mayBombHaveReached, mayHaveReached, mayHaveSplit, partsDown, type Piece, PELLETS_MAX, SHOTS_MAX, shownFuse, thrownAgo, thrownWith } from '../sim/projectile';
import { isHazard, SCENERY } from '../sim/kinds';
import { SPAN_POINTS_MAX } from '../sim/maps/builder';
import { renewRoof } from '../sim/roof';
import { piecesOf, settled } from '../sim/scenery';
import { SLAB_POINTS_MAX } from '../sim/slabplan';
import { bargeColumns, bargesOf, visitAt } from '../sim/bargeplan';
import { COURSE_TURNS, deckAt, FAR_PIER, ferryColumns, hasSailed, isDocked, pierAt, placeAt, spotAt } from '../sim/ferryplan';
import { isDeep, isOnWater } from '../sim/span';
import { CELL_MAX, isPacked, type PackedTerrain, unpackTerrain } from '../sim/snapshot';
import { type Building, cellAt, type GeneratedMap, inMap, LARGE_CRATER_RADIUS, MAP_IDS, MEDIUM_CRATER_RADIUS, middleOf, SMALL_CRATER_RADIUS, startsOf, surfaceOf } from '../sim/terrain';
import { earliestDraw, earliestRun, FIRST_TRAIN, isOnTrack, isShoveFrom, rulesOf, shovedTo, type Track } from '../sim/train';
import * as trig from '../sim/trig';
import { distanceToCell, HAS_SHIELD, isHullOver, START_ENERGY } from '../sim/vehicle';
import type { Wish } from './draw';
import { isAltered, mayBurstBy, mayBurstBySalvo } from './bursts';
import { areFireworksLit, fireworksCheck } from './fireworks';
import { areHelicoptersOf, areWrecksFew, cellsOfWrecks } from './helicopters';
import { areDrawn } from './openings';
import { areSpellsOf, type KnownSpells, spellsKnown } from './spells';

/** Goes up whenever a message changes. Every message carries it as `v`. */
export const PROTOCOL = 7;

/** The build of the game; both devices need the same one, as both reckon the match. */
export const buildVersion = (): string => (typeof __BUILD_VERSION__ === 'undefined' ? 'dev' : __BUILD_VERSION__);

/** One thing a player did, in the order done. */
export type Act = 'endMove' | 'fire' | 'pass' | { shell: ShellId } | { aim: [yaw: number, pitch: number] };

/** What one side did for one tick: where it steers in world space, and its acts at the end of the tick. */
export interface TickInput {
  drive?: [x: number, z: number];
  acts?: Act[];
}

export interface Pick { vehicle: VehicleId; shell: ShellId }

/** What a match starts from; the same on both devices. */
export interface MatchSetup {
  seed: number;
  /** Drawn from the seed when left out. */
  map?: MapId;
  /** The side of the rules the host plays. The side 'player' moves first. */
  host: Side;
  /** Ticks between an input and its effect. */
  delay: number;
  player: Pick;
  computer: Pick;
  /** "All random": the host drew the map and both picks, and the guest was asked for nothing. */
  all?: true;
  /** The URL of the host names the seed, and with it every draw: the match is not left to chance, for either player. */
  seeded?: true;
}

export type EndWord = 'left' | 'lost' | 'version';

/** `m` is the number of the match in this session, `n` a tick of it. */
export type Message =
  | { t: 'hello'; build: string }
  /** The sender has picked, or left it to chance, and waits for match `m`. `all`, never for the first: it wants an "All random" one. */
  | ({ t: 'ready'; m: number; all?: true } & Wish)
  /**
   * From the guest: it is done with the match before `m` and may be given that one without picking. From the host: it is back at
   * the selection, and its `ready` for match `m` no longer holds.
   */
  | { t: 'lobby'; m: number }
  /** From the host: the map it has chosen for the next match; null for a random one. */
  | { t: 'map'; map: MapId | null }
  | ({ t: 'start'; m: number } & MatchSetup)
  /** The sender's inputs of the ticks from `n` on. */
  | { t: 'in'; m: number; n: number; i: TickInput[] }
  /** The hash of the rules before tick `n`; `e` counts the repairs, `end` marks the decided match. */
  | { t: 'hash'; m: number; n: number; h: number; e: number; end?: boolean }
  /** The host's match before tick `n`, for a guest that has come to differ. */
  | { t: 'snap'; m: number; n: number; e: number; s: Snapshot }
  | { t: 'away'; on: boolean }
  | { t: 'bye'; why: EndWord };

export type SyncMessage = Extract<Message, { t: 'in' | 'hash' | 'snap' }>;

// ---------- checking ----------

type Check = (value: unknown) => boolean;

const BATCH_MAX = 600; // ticks in one message
const ACTS_MAX = 100; // in one tick
const LIST_MAX = 1000; // of a list that the rules set no other bound to
const CELLS = MAP_W * MAP_D;
/** In the air at once, or kept of what was: one throw, and what every fuel tank there can be has thrown. */
const FLYING_MAX = SHOTS_MAX + FIREBALLS * CELLS;

// What the rules can come to; a copy of a match outside of it is not one.
const FAR = 200; // blocks beyond the map or up; no shot gets that far before it lands or explodes
const SPEED_MAX = 100; // blocks / s along one axis, but for what falls
/**
 * Down: a fireball is thrown so that it falls from where its bottle broke, at most FAR up, to the ground below in FIREBALL_TIME, and
 * goes on over the edge of the map.
 */
const FALL_MAX = Math.sqrt((FAR / FIREBALL_TIME - (GRAVITY * FIREBALL_TIME) / 2) ** 2 + 2 * GRAVITY * (FAR + 1));
const TURN_MAX = 1e6; // radians: a hull turning on the spot adds up without end, but not to this
const ROUNDING = 1e-6;
const MANY = 1e9; // turns or shots of one match
const BLOCK_MAX = Math.max(...Object.values(Block).filter((b) => typeof b === 'number'));

const num: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const bool: Check = (v) => typeof v === 'boolean';
const count: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0;
const within = (min: number, max: number): Check => (v) => num(v) && (v as number) >= min && (v as number) <= max;
const upTo = (max: number): Check => (v) => count(v) && (v as number) <= max;
const SIDES = ['player', 'computer'] as const;
const text: Check = (v) => typeof v === 'string' && v.length <= 100;
const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
const keyOf = (table: object): Check => (v) => typeof v === 'string' && Object.hasOwn(table, v);
const orNull = (check: Check): Check => (v) => v === null || check(v);
const maybe = (check: Check): Check => (v) => v === undefined || check(v);
const list = (check: Check, max = LIST_MAX): Check => (v) => Array.isArray(v) && v.length <= max && v.every(check);
const pair: Check = (v) => Array.isArray(v) && v.length === 2 && v.every(num);
/** Exactly these fields, no others. */
const shape = (fields: Record<string, Check>): Check => (v) => (
  typeof v === 'object' && v !== null && !Array.isArray(v)
  && Object.keys(v).every((key) => Object.hasOwn(fields, key))
  && Object.entries(fields).every(([key, check]) => check((v as Record<string, unknown>)[key]))
);

const side = oneOf('player', 'computer');
const cause = oneOf('player', 'computer', 'field');
const shell = keyOf(SHELLS);
const vehicle = keyOf(VEHICLES);
const choosable: Check = (v) => vehicle(v) && VEHICLES[v as VehicleId].selectable;
const place = shape({ x: within(-FAR, MAP_W + FAR), y: within(-1, FAR), z: within(-FAR, MAP_D + FAR) });
const speed = within(-SPEED_MAX, SPEED_MAX);
const velocity = shape({ x: speed, y: within(-FALL_MAX, SPEED_MAX), z: speed });
const fuse = within(-ROUNDING, BOMB_FUSE);
/** What of the scenery is among the obstacles, and all the rest of it. */
const hazard: Check = (v) => typeof v === 'string' && isHazard(v);
const harmless: Check = (v) => keyOf(SCENERY)(v) && !hazard(v);
const obstacle = shape({ kind: (v) => v === 'sword' || hazard(v), cell: upTo(CELLS - 1) });
/** At most one for each cell, and in the order of the cells: the rules look them up by it. */
const obstacles: Check = (v) => list(obstacle, CELLS)(v)
  && (v as Obstacle[]).every(({ cell }, i, all) => i === 0 || all[i - 1].cell < cell);
/** Of a salvo: also more than once the same, where its shells are aimed. */
const targets: Check = (v) => list(upTo(CELLS - 1), CELLS)(v) && (v as number[]).every((cell, i, all) => i === 0 || all[i - 1] <= cell);
/** Cells, or places in the list of the buildings, of which each has a cell of its own: each once and in order. */
const places: Check = (v) => list(count, CELLS)(v) && (v as number[]).every((n, i, all) => i === 0 || all[i - 1] < n);
const cells: Check = (v) => places(v) && (v as number[]).every((cell) => cell < CELLS);
const burningCells: Check = (v) => list(shape({ cell: upTo(CELLS - 1), until: upTo(MANY), by: maybe(side) }), CELLS)(v)
  && cells((v as BurningCell[]).map(({ cell }) => cell));
const hydrants: Check = (v) => shape({ whole: cells, jets: list(shape({ cell: upTo(CELLS - 1), until: upTo(MANY) }), CELLS) })(v)
  && cells((v as Hydrants).jets.map(({ cell }) => cell));
const sceneryPieces: Check = (v) => list(shape({ kind: harmless, cell: upTo(CELLS - 1) }), CELLS)(v)
  && cells((v as Scenery[]).map(({ cell }) => cell));
const salvo = shape({
  barrage: text, cells: targets, lands: upTo(MANY), hidden: bool, fires: maybe(oneOf(true)), aimed: maybe(oneOf(true)),
});
const train = shape({ track: text, direction: oneOf(1, -1), arrives: upTo(MANY), hidden: bool });
const passage = shape({
  openings: list(shape({ opens: upTo(MANY), hidden: bool }), 2),
  boat: orNull(shape({ cells, lost: upTo(SPAN_POINTS_MAX) })), sunk: upTo(BOATS_MAX),
});
const aboard: Check = (v) => shape({ side, since: upTo(MANY) })(v);
const stackLosses = list(upTo(SPAN_POINTS_MAX), CELLS);
const helicopters = shape({
  up: list(shape({ cell: upTo(CELLS - 1), bomb: orNull(upTo(CELLS - 1)) }), HELICOPTERS_MAX),
  wrecks: list(shape({
    from: upTo(CELLS - 1), at: orNull(upTo(CELLS - 1)), turn: upTo(MANY), lost: upTo(WRECK_POINTS), before: upTo(WRECK_POINTS),
  }), LIST_MAX),
  next: orNull(upTo(MANY)),
});
const packed = (max: number): Check => (v) => isPacked(v, CELLS, max);

const act: Check = (v) => oneOf('endMove', 'fire', 'pass')(v) || shape({ shell })(v) || shape({ aim: pair })(v);
const tickInput = shape({ drive: maybe(pair), acts: maybe(list(act, ACTS_MAX)) });
const pick = shape({ vehicle: choosable, shell });
const orRandom = (check: Check): Check => (v) => v === 'random' || check(v);

const vehicleShape = (of: Side): Check => shape({
  side: oneOf(of), id: vehicle, x: num, y: within(0, CELL_MAX), z: num, heading: within(-TURN_MAX, TURN_MAX),
  yaw: within(-Math.PI, Math.PI), pitch: within(PITCH_MIN, PITCH_MAX), hp: num, maxHp: num,
  energy: within(0, START_ENERGY), speed: num, wheelsHit: list(bool), burnStacks: upTo(MAX_BURN_STACKS),
  burnTurnsLeft: upTo(BURN_TURNS), brokenDown: bool, pushed: bool, shieldTurns: orNull(upTo(SHIELD_COOLDOWN)),
  paralysis: orNull(oneOf('paralysed', 'immune')), deck: maybe(upTo(CELLS)),
});

/** What depends on the kind of vehicle: it stands on the map, whole or damaged but never better than new. */
const vehicleState = (of: Side): Check => (v) => {
  if (!vehicleShape(of)(v)) return false;
  const { id, x, z, hp, maxHp, speed: pace, wheelsHit, burnStacks, burnTurnsLeft, shieldTurns } = v as VehicleState;
  const def = VEHICLES[id];
  return within(def.radius, MAP_W - def.radius)(x) && within(def.radius, MAP_D - def.radius)(z)
    && maxHp === def.maxHp && within(0, maxHp)(hp) && within(1, def.speed)(pace) && wheelsHit.length === def.wheels
    && (burnStacks === 0) === (burnTurnsLeft === 0) && (shieldTurns !== null) === HAS_SHIELD.has(id);
};

const spell = shape({ begins: upTo(MANY), hidden: bool });

const snapshotShape = shape({
  terrain: shape({ height: packed(CELL_MAX), kind: packed(BLOCK_MAX), crater: packed(1) }),
  state: shape({
    map: oneOf(...MAP_IDS), player: vehicleState('player'), computer: vehicleState('computer'), turn: side,
    phase: oneOf(...(['move', 'aim', 'flight', 'over'] satisfies Phase[])), turnNumber: upTo(MANY),
    projectiles: list(shape({
      id: upTo(MANY), owner: side, shell, pos: place, vel: velocity, proc: bool, fuse, rolling: bool, fragment: bool,
    }), FLYING_MAX),
    obstacles, salvos: list(salvo), trains: list(train, 1), fuel: cells, burning: burningCells,
    scenery: sceneryPieces, passage: maybe(passage), aboard: maybe(orNull(aboard)), stacks: maybe(stackLosses),
    storm: maybe(orNull(spell)), fountain: maybe(orNull(spell)),
    hydrants: maybe(hydrants),
    helicopters: maybe(helicopters),
    playerShell: shell, shellChangesLeft: upTo(SHELL_CHANGES), computerShell: shell, winner: orNull(side),
    quietTurns: upTo(SUDDEN_DEATH_TURNS), harmed: shape({ player: upTo(CELLS), computer: upTo(CELLS) }),
    beamCooldown: shape({ player: upTo(BEAM_COOLDOWN), computer: upTo(BEAM_COOLDOWN) }),
    difficulty: oneOf('easy'), pvp: oneOf(true), computerChangesLeft: upTo(SHELL_CHANGES),
  }),
  rng: upTo(2 ** 32 - 1), hpLost: bool, beamFired: bool, beamReflected: bool, settleLeft: within(-SETTLE_TIME, SETTLE_TIME),
  driven: bool,
  shots: shape({
    nextId: upTo(MANY), throws: list(list(side, 2), SHOTS_MAX),
    struck: list(places, SHOTS_MAX),
    fuel: list(shape({ cell: upTo(CELLS - 1), lit: list(side, 2) }), CELLS), fuelLit: list(side, 2), groundLit: list(side, 2),
    fires: maybe(shape({ player: maybe(cause), computer: maybe(cause) })),
    payloads: list(shape({
      id: upTo(MANY), damage: num, throw: maybe(count), fuel: maybe(count), by: maybe(side), missed: maybe(oneOf(true)), whole: maybe(oneOf(true)),
      track: maybe(shape({ body: shape({ pos: place, vel: velocity, fuse, rolling: bool, lit: maybe(oneOf(true)) }), from: place, ahead: within(-TICK, TICK) })),
    }), FLYING_MAX),
  }),
  collapsed: places, lost: list(upTo(SLAB_POINTS_MAX), CELLS), lostBefore: list(upTo(SLAB_POINTS_MAX), CELLS),
  spans: list(upTo(SPAN_POINTS_MAX), CELLS), spansBefore: list(upTo(SPAN_POINTS_MAX), CELLS),
  nextSalvos: list(upTo(MANY)), nextTrains: list(upTo(MANY)),
  nextOpening: maybe(orNull(upTo(MANY))), boatBefore: maybe(upTo(SPAN_POINTS_MAX)), skipped: maybe(orNull(upTo(MANY))),
  stacksBefore: maybe(stackLosses),
  nextStorm: maybe(upTo(MANY)), nextFountain: maybe(upTo(MANY)),
});

/**
 * Whether the side on turn has fired in it, or let it go by. What ends a match as a turn begins leaves nobody a throw in it: the pause after one has yet to
 * begin then.
 */
const hasThrown = ({ phase, quietTurns }: Snapshot['state'], settleLeft: number): boolean => (
  phase === 'flight' || (phase === 'over' && (settleLeft > 0 || quietTurns === SUDDEN_DEATH_TURNS))
);

/** The side whose turn this is: they take turns from the first one on, which 'player' has. */
const sideIn = (turnNumber: number): Side => (turnNumber % ROUND_TURNS === 1 ? 'player' : 'computer');

/** The turn is of the side that has it by its number. There is a winner exactly when the match is over, and by the HP it is that one. */
function isDecidedRight({ state, settleLeft }: Snapshot): boolean {
  const { player, computer, phase, winner, turn, turnNumber, quietTurns } = state;
  if (turnNumber < 1 || turn !== sideIn(turnNumber)) return false;
  if (phase !== 'over') return winner === null && player.hp > 0 && computer.hp > 0 && quietTurns < SUDDEN_DEATH_TURNS;
  if (winner === null) return false;
  const won = winner === 'player' ? player.hp : computer.hp;
  const lost = winner === 'player' ? computer.hp : player.hp;
  if (lost === 0) return won > 0 || winner === turn || !hasThrown(state, settleLeft); // drawn by lot, when that was as the turn began
  return quietTurns === SUDDEN_DEATH_TURNS && lost - won < ROUNDING;
}

/** What there is of the throw of this turn: all in the air, and all that is kept of it, but what fuel tanks have thrown. */
function throwOf({ state: { projectiles }, shots }: Snapshot) {
  const payloads = shots.payloads.filter(({ fuel }) => fuel === undefined);
  const others = new Set(shots.payloads.flatMap(({ id, fuel }) => (fuel === undefined ? [] : [id])));
  return { payloads, projectiles: projectiles.filter(({ id }) => !others.has(id)) };
}

/** What of it is in the air, as isOneThrow() takes it. */
function piecesOfThrow(snapshot: Snapshot): Piece[] {
  const { payloads, projectiles } = throwOf(snapshot);
  const kept = new Map(payloads.map((p) => [p.id, p]));
  return projectiles.map(({ id, fragment }) => ({ fragment, whole: kept.get(id)?.whole === true, damage: kept.get(id)?.damage ?? 0 }));
}

/** How many parts of it have come down by now: see partsDown(). Any number once none is in the air, as nothing tells then how many there were. */
function downOf(snapshot: Snapshot): number {
  const { state } = snapshot;
  const pieces = piecesOfThrow(snapshot);
  return pieces.length === 0 ? Infinity : partsDown(state[state.turn].id, loadedIn(state), pieces) ?? Infinity;
}

/** How many helicopters it can have brought down by now, also when none of it is in the air any more. */
function mostDown(snapshot: Snapshot): number {
  const { state } = snapshot;
  const most = downAtMost(state[state.turn].id, loadedIn(state));
  const pieces = piecesOfThrow(snapshot);
  // A sword of a Mangonel that is gone before any can have split was spent on one alone.
  if (loadedIn(state) === 'sword' && pieces.length > 0 && pieces.every(({ whole }) => whole) && !mayHaveSplit(state[state.turn], throwOf(snapshot).projectiles)) {
    return (thrownWith(state[state.turn].id, 'sword', pieces[0].damage) || most) - pieces.length;
  }
  if (loadedIn(state) !== 'molotov' || pieces.length === 0) return Math.min(most, downOf(snapshot));
  // A bottle goes on in parts: those that are whole have come to nothing yet, of as many as share out the damage like this.
  return (thrownWith(state[state.turn].id, 'molotov', pieces[0].damage) || most) - pieces.filter(({ fragment }) => !fragment).length;
}

/**
 * A Runner that was lit by one bottle of a throw and split by another: its fire went out as it split, and nothing of the
 * same throw lights it again.
 */
const isPutOut = ({ id, burnStacks }: VehicleState): boolean => id === 'runnerBike' && burnStacks === 0;

/**
 * Whether a side is among those that a Molotov in the air, a fuel tank or burning ground has set on fire this turn just when
 * it is: a fire has burnt for a while as the turn begins. It is out again on a Runner that has split since: that takes damage, and a
 * second bottle of the other side.
 */
function isLitRight(snapshot: Snapshot, of: Side): boolean {
  const { state, hpLost, shots: { throws, fuelLit, groundLit } } = snapshot;
  const { payloads, projectiles } = throwOf(snapshot);
  const lit = throws[0].includes(of);
  if (state[of].burnTurnsLeft === BURN_TURNS) return lit || fuelLit.includes(of) || groundLit.includes(of);
  if (!lit) return true; // for one that only a tank or the ground has lit see isFuelRight() and isGroundRight()
  const { turn } = state;
  const bottles = thrownWith(state[turn].id, 'molotov', payloads[0].damage);
  return of !== turn && hpLost && isPutOut(state[of]) && projectiles.filter((p) => !p.fragment).length <= bottles - 2;
}

/** Whether a side can have been set on fire since the fires of this turn have burnt: that one is new, or out again. */
const isLitNow = (v: VehicleState, hpLost: boolean): boolean => v.burnTurnsLeft === BURN_TURNS || (hpLost && isPutOut(v));

const isOnce = (sides: Side[]): boolean => new Set(sides).size === sides.length;

/**
 * Whether what fuel tanks have thrown is as much as the rules let them, whatever phase it is: up to four fireballs of each
 * that is gone, which are of no throw and all by one side. A side that one of them has lit burns, or is a Runner that has split since; one lit
 * this turn has not burnt for a while yet. What a side's shot has made a tank throw is down before that side's turn ends.
 */
function isFuelRight({ state, hpLost, shots: { throws, fuel, fuelLit, payloads } }: Snapshot): boolean {
  const kept = new Map(payloads.flatMap((p) => (p.fuel === undefined ? [] : [[p.id, p]])));
  const mayBeBy = (of: Side) => of === state.turn && (state.phase === 'flight' || state.phase === 'over');
  const isDark = (of: Side) => state[of].burnStacks === 0 && !isPutOut(state[of]);
  return new Set(fuel.map(({ cell }) => cell)).size === fuel.length
    && fuel.every(({ cell, lit }) => {
      const balls = payloads.filter((p) => p.fuel === cell);
      return balls.length > 0 && balls.length <= FIREBALLS && balls.every(({ by }) => by === balls[0].by) && !state.fuel.includes(cell) && isOnce(lit) && !lit.some(isDark);
    })
    && isOnce(fuelLit) && fuelLit.every((of) => isLitNow(state[of], hpLost))
    && payloads.every((p) => (p.fuel === undefined ? p.throw !== undefined && p.throw < throws.length && p.by === undefined
      : p.throw === undefined && (p.by === undefined || mayBeBy(p.by)) && p.damage === 0 && !p.missed && !p.whole && !p.track && fuel.some(({ cell }) => cell === p.fuel)))
    && state.projectiles.every((p) => !kept.has(p.id) || (
      p.shell === 'molotov' && p.fragment && !p.proc && p.fuse === 0 && !p.rolling
    ));
}

/**
 * Whether each new fire has something that lit it: a fuel tank, a Molotov of this turn, or burning ground. That lights who has
 * stopped on it: a side pushed there by a train, the one whose turn it is after its move, the other one after its dodge.
 */
function isGroundRight({ state, hpLost, driven, shots: { fuelLit, groundLit } }: Snapshot): boolean {
  const { phase, turn, turnNumber, burning, projectiles } = state;
  const thrown = phase === 'flight' || phase === 'over';
  const dodged = phase === 'over' || (phase === 'flight' && projectiles.length === 0);
  // Nobody can drive while the other side aims, nor go on once nothing is in the air.
  const mayDrive = phase === 'move' ? !state[turn].pushed && !state[turn].brokenDown
    : phase === 'flight' && !dodged && !state[otherSide(turn)].brokenDown;
  // A shot lights what it does before its turn is over: the ground is by the side of that turn, or by the map.
  const mayBeBy = (of: Side, lit: number) => of === ((turnNumber - lit) % 2 === 0 ? turn : otherSide(turn)) && (lit < turnNumber || thrown);
  return burning.every(({ until, by }) => until > turnNumber && until <= turnNumber + BURNING_TURNS && (!by || mayBeBy(by, until - BURNING_TURNS)))
    && (!driven || mayDrive)
    && isOnce(groundLit) && groundLit.every((of) => isLitNow(state[of], hpLost)
      && (state[of].pushed || (of === turn ? phase !== 'move' : dodged)))
    && SIDES.every((of) => state[of].burnTurnsLeft !== BURN_TURNS || state[of].hp === 0
      || fuelLit.includes(of) || groundLit.includes(of) || (thrown && loadedIn(state) === 'molotov'));
}

/**
 * Every shot in the air is there once, and has what the rules keep about it. But for what fuel tanks throw, all of them are
 * of one throw of the side whose turn it is: a turn has a single shot, and the next one begins when nothing of it is left.
 */
function areShotsWhole(snapshot: Snapshot): boolean {
  const { state, shots: { nextId, throws, payloads: all } } = snapshot;
  const { phase, turn } = state;
  const kept = new Map(all.map((p) => [p.id, p]));
  if (kept.size !== all.length || new Set(state.projectiles.map((p) => p.id)).size !== state.projectiles.length) return false;
  if (!all.every((p) => p.id < nextId) || !state.projectiles.every((p) => kept.has(p.id)) || !isFuelRight(snapshot)) return false;
  // The end of a match takes the shots out of the air, but not what was kept of them.
  if (phase !== 'over' ? all.length !== state.projectiles.length : state.projectiles.length > 0) return false;
  const { projectiles, payloads } = throwOf(snapshot);
  if (phase !== 'flight' && projectiles.length > 0) return false;
  if (throws.length !== (payloads.length > 0 ? 1 : 0)) return false;
  if (projectiles.length === 0) return true;
  const [first] = projectiles;
  const { id } = state[turn]; // a Runner that splits meanwhile fires as before
  if (!isOneThrow(id, first.shell, piecesOfThrow(snapshot))) return false;
  if (throws[0].length > 0 && first.shell !== 'molotov' && first.shell !== 'mjolnir') return false; // nothing else is once for a side
  if (first.shell === 'molotov' && !(['player', 'computer'] as const).every((of) => isLitRight(snapshot, of))) return false;
  return projectiles.every((p) => {
    const payload = kept.get(p.id);
    if (!payload || p.owner !== turn || p.shell !== first.shell) return false;
    if (p.proc && (p.fragment || killChance(id, p.shell) === 0)) return false;
    if (p.fragment && p.shell !== 'molotov') return false;
    if (payload.whole && p.shell !== 'sword') return false;
    if (payload.missed && p.shell !== 'mjolnir') return false; // only a hammer flies on past a vehicle
    if (p.shell !== 'bomb1910') return p.fuse === 0 && !p.rolling && payload.track === undefined;
    const { track } = payload;
    return track !== undefined && p.rolling === track.body.rolling && isBombRight(track)
      && Math.abs(p.fuse - shownFuse(track.body, track.ahead)) <= ROUNDING;
  });
}

/** The shell of the side whose turn it is. */
const loadedIn = ({ turn, playerShell, computerShell }: Snapshot['state']): ShellId => (
  turn === 'player' ? playerShell : computerShell
);

/** Whether a building or a span that has `most` and had lost `before` can have lost `now` to one throw that takes so many points, or to none. */
const isShare = (before: number, now: number, points: number, most: number): boolean => (
  now === before || now === Math.min(most, before + points)
);

/** What the buildings and, after them, the spans have lost, as `struck` counts them. */
const lossesOf = ({ lost, spans }: Snapshot): number[] => [...lost, ...spans];
const lossesBefore = ({ lostBefore, spansBefore }: Snapshot): number[] => [...lostBefore, ...spansBefore];

/** Whether this turn's throw of 1910 bombs is long enough ago for the fuse of one to have burnt down. */
const mayHaveGoneOff = (snapshot: Snapshot): boolean => (
  thrownAgo(snapshot.state[snapshot.state.turn], throwOf(snapshot).payloads.map(({ track }) => track)) >= BOMB_FUSE
);

/**
 * What a building has lost since the turn began is no more than this turn's throw takes, and while that is in the air it has
 * reached just the buildings that lost any. So it is with the spans, the boat, the stacks on barges and the wrecks of helicopters after them. How many points one starts with, and
 * so whether it is down, only the map tells, and also what any shot takes a point off.
 */
function areBuildingsRight(snapshot: Snapshot): boolean {
  const { state, shots: { throws, struck }, lost, lostBefore, spans, spansBefore } = snapshot;
  const { payloads } = throwOf(snapshot);
  if (struck.length !== throws.length || lostBefore.length !== lost.length || spansBefore.length !== spans.length) return false;
  const { id } = state[state.turn];
  const loaded = loadedIn(state);
  const taken = pointsTaken(id, loaded);
  const points = state.phase === 'flight' || state.phase === 'over' ? Math.max(1, taken) : 0;
  const before = lossesBefore(snapshot);
  if (!lossesOf(snapshot).every((now, i) => now >= before[i] && now <= before[i] + points)) return false;
  if (!state.passage?.boat && (snapshot.boatBefore ?? 0) > 0) return false; // or it would have lost points, and be among those reached
  const { stacks = [] } = state;
  const { stacksBefore = [] } = snapshot;
  if (stacks.length !== stacksBefore.length) return false;
  if (throws.length === 0) return true;
  const reached = struck.flat();
  const wrecks = state.helicopters?.wrecks ?? [];
  const all = [...before, snapshot.boatBefore ?? 0, ...stacksBefore, ...wrecks.map((wreck) => wreck.before)];
  const damaged = [...lossesOf(snapshot), state.passage?.boat?.lost ?? 0, ...stacks, ...wrecks.map((wreck) => wreck.lost)].flatMap((now, i) => (now !== all[i] ? [i] : []));
  if (reached.length !== damaged.length || damaged.some((i, k) => reached[k] !== i)) return false;
  if (reached.length === 0) return true;
  // A sword that has split and a bottle go on in parts, whoever threw them.
  if (taken === 0) return downOf(snapshot) > 0 || piecesOfThrow(snapshot).some(({ fragment }) => fragment);
  // A single shot is gone as it comes down: only the pellets of a Mangonel fly on after one of them has.
  if (id !== 'mangonel') return false;
  // No bomb goes off before its fuse can have burnt down, but for one that a barge has set off.
  if (loaded === 'bomb1910' && !mayHaveGoneOff(snapshot) && reached.some((i) => i <= before.length || i > before.length + stacks.length)) return false;
  const [{ damage }] = payloads;
  return payloads.every((p) => p.damage === damage) && payloads.length < thrownWith(id, loaded, damage);
}

/**
 * Whether it is told of just those who are there and burn who has lit them: a side only once it can have fired. What is new since the fires of this turn have
 * burnt is of the side whose turn it is, unless a fuel tank or burning ground has lit it.
 */
function areFiresRight({ state, shots: { fires, fuelLit, groundLit } }: Snapshot): boolean {
  const { turn, turnNumber, phase } = state;
  const hasFired = (of: Side) => turnNumber > (of === 'player' ? 1 : 2) || (of === turn && (phase === 'flight' || phase === 'over'));
  return (fires !== undefined) === SIDES.some((of) => isOnFire(state[of])) && SIDES.every((of) => {
    const { burnStacks, burnTurnsLeft } = state[of];
    const by = fires?.[of];
    if (by === undefined || !isOnFire(state[of])) return by === undefined && !isOnFire(state[of]);
    if (by !== 'field' && !hasFired(by)) return false;
    if (burnStacks > 1 || burnTurnsLeft < BURN_TURNS || groundLit.includes(of)) return true;
    return by === turn || (by === 'field' && fuelLit.includes(of));
  });
}

const snapshot: Check = (v) => (
  snapshotShape(v) && isDecidedRight(v as Snapshot) && areShotsWhole(v as Snapshot) && isGroundRight(v as Snapshot)
    && areBuildingsRight(v as Snapshot) && areFiresRight(v as Snapshot)
);

/** The vehicle picked for the match, or what is left of it once it has split. */
const isVehicleOf = (picked: VehicleId, id: VehicleId): boolean => (
  id === picked || (picked === 'runner' && id === 'runnerBike')
);

/** The shell picked for the match, until the swaps used up since then have changed it. */
function isShellOf(picked: ShellId, id: ShellId, changesLeft: number): boolean {
  const swaps = SHELL_CHANGES - changesLeft;
  return swaps > 1 || (id === picked) === (swaps === 0); // a swap is always to another shell
}

/** What the rules start the match with. */
export const duelOf = ({ seed, map, host, player, computer }: MatchSetup): DuelConfig => ({
  seed, map, playerVehicle: player.vehicle, playerShell: player.shell,
  computerVehicle: computer.vehicle, pvp: { computerShell: computer.shell }, firstSeat: host,
});

/** The map that the match started on. */
export const mapOf = (setup: MatchSetup): GeneratedMap => mapOfDuel(duelOf(setup));

const unpacked = (terrain: PackedTerrain): Terrain => {
  const cells = () => new Uint8Array(MAP_W * MAP_D);
  const all = { height: cells(), kind: cells(), crater: cells() };
  unpackTerrain(terrain, all);
  return all;
};

/** What is known of an earlier moment of a match, for what cannot have been undone since. */
interface Earlier {
  turnNumber: number;
  /** The throw of that turn is over: it does nothing more. */
  spent: boolean;
  /** Of the spans too: see lossesOf(). */
  lost: number[];
  lostBefore: number[];
  terrain: Terrain;
  obstacles: Obstacle[];
  salvos: Salvo[];
  trains: TrainRun[];
  /** Not known of the beginning, which is taken from the map alone. */
  nextSalvos: number[] | null;
  nextTrains: number[] | null;
  /** The sides that a train had pushed, and that had yet to lose a move for it. */
  pushed: Side[];
  /** The two vehicles; not known of the beginning. */
  vehicles: Record<Side, VehicleState> | null;
  /** Nothing is in the air any more, not even from a fuel tank: nobody drives until the next turn begins. */
  landed: boolean;
  /** The sides that had split, and those that the throw in the air was done with. */
  split: Side[];
  done: Side[];
  /**
   * The fuel tanks that lay there, those that had fireballs in the air with whom each had lit, which those were and whose
   * doing, and the sides lit by any in that turn.
   */
  fuel: number[];
  broken: { cell: number; lit: Side[]; balls: number[]; by?: Side }[];
  fuelLit: Side[];
  /** Who had lit those that burnt. */
  fires?: Fires;
  burning: BurningCell[];
  scenery: Scenery[];
  harmed: Record<Side, number>;
  /** Of a match with a drawbridge; `nextOpening` is undefined at the beginning, null when none comes any more. */
  openings: Opening[];
  nextOpening?: number | null;
  boat: Boat | null;
  boatBefore: number;
  sunk: number;
  skipped: number | null;
  /** Who was on the ferry. */
  aboard: Aboard | null;
  /** What the stacks on barges had lost, and as that turn began. */
  stacks: readonly number[];
  stacksBefore: readonly number[];
  spells: KnownSpells;
  /** Of a map with any. */
  hydrants?: Hydrants;
  /** Null at the beginning, and where there are none. */
  helicopters: Helicopters | null;
  /** The shell of each side and the swaps that it had left; and whether the throw of that turn was made. */
  loaded: Record<Side, { shell: ShellId; left: number }>;
  thrown: boolean;
  /** The match itself once the side whose turn it was had stopped: it stays there until the turn is over. Null before that, and at the beginning. */
  stopped: Snapshot | null;
}

const pushedIn = (state: Snapshot['state']): Side[] => SIDES.filter((of) => state[of].pushed);

/** The fireballs of this fuel tank that are in the air. */
const ballsOf = (cell: number, { payloads }: Snapshot['shots']): number[] => payloads.filter((p) => p.fuel === cell).map(({ id }) => id);
/** The side that broke this fuel tank, which all of its fireballs have alike. */
const breakerOf = (cell: number, { payloads }: Snapshot['shots']): Side | undefined => payloads.find((p) => p.fuel === cell)?.by;

const loadedOf = ({ playerShell, computerShell, shellChangesLeft, computerChangesLeft = 0 }: Snapshot['state']): Earlier['loaded'] => ({
  player: { shell: playerShell, left: shellChangesLeft }, computer: { shell: computerShell, left: computerChangesLeft },
});

function earlierOf(then: Snapshot): Earlier {
  const { state, terrain, nextSalvos, nextTrains, shots, nextOpening, boatBefore = 0, skipped = null } = then;
  const { openings, boat, sunk } = state.passage ?? { openings: [], boat: null, sunk: 0 };
  const spent = state.phase === 'over' || (state.phase === 'flight' && throwOf(then).projectiles.length === 0);
  return {
    turnNumber: state.turnNumber, spent,
    lost: lossesOf(then), lostBefore: lossesBefore(then), terrain: unpacked(terrain), obstacles: state.obstacles, salvos: state.salvos, nextSalvos,
    trains: state.trains, nextTrains, pushed: pushedIn(state), vehicles: { player: state.player, computer: state.computer },
    landed: state.phase === 'flight' && state.projectiles.length === 0,
    split: SIDES.filter((of) => state[of].id === 'runnerBike'), done: shots.throws.flat(),
    fuel: state.fuel, fuelLit: shots.fuelLit, fires: shots.fires,
    broken: shots.fuel.map(({ cell, lit }) => ({ cell, lit, balls: ballsOf(cell, shots), by: breakerOf(cell, shots) })),
    burning: state.burning, scenery: state.scenery, harmed: state.harmed, openings, nextOpening, boat, boatBefore, sunk, skipped,
    aboard: state.aboard ?? null, stacks: state.stacks ?? [], stacksBefore: then.stacksBefore ?? [], spells: spellsKnown(then), hydrants: state.hydrants, helicopters: state.helicopters ?? null,
    loaded: loadedOf(state), thrown: state.phase === 'flight' || state.phase === 'over', stopped: state.phase === 'move' ? null : then,
  };
}

const beginningOf = ({ terrain, buildings, fuel, scenery: laid, spans = [], hydrants: posts }: GeneratedMap, { player, computer }: MatchSetup): Earlier => {
  const none = [...buildings, ...spans].map(() => 0);
  const { scenery, obstacles } = settled(laid);
  return {
    turnNumber: 1, spent: false, lost: none, lostBefore: none, terrain, obstacles, salvos: [], nextSalvos: null, split: [], done: [],
    trains: [], nextTrains: null, pushed: [], vehicles: null, landed: false,
    fuel, broken: [], fuelLit: [], burning: [], scenery, harmed: { player: 0, computer: 0 },
    openings: [], boat: null, boatBefore: 0, sunk: 0, skipped: null, aboard: null, stacks: [], stacksBefore: [], spells: null, helicopters: null, thrown: false, stopped: null, ...hydrantsOf({ hydrants: posts }),
    loaded: { player: { shell: player.shell, left: SHELL_CHANGES }, computer: { shell: computer.shell, left: SHELL_CHANGES } },
  };
};

/** Whether a shell of a salvo that comes down on the cell `at` is near enough to a building or a span, whatever the height. */
const isNear = (part: Parameters<typeof cellsOf>[0]) => (at: number): boolean => (
  cellsOf(part).some((cell) => distanceTo(cell, [(at % MAP_W) + 0.5, Math.floor(at / MAP_W) + 0.5]) <= SMALL_CRATER_RADIUS)
);

/** How many of the salvos that landed as this turn began can have struck a building or a span, for all that was known `then`. */
const salvosOn = (
  part: Parameters<typeof cellsOf>[0], { salvos }: { salvos: readonly { lands: number; cells: readonly number[]; fires?: true }[] }, turnNumber: number, reaches = isNear(part),
): number => salvos.filter(({ lands, cells: at, fires }) => !fires && lands === turnNumber && at.some(reaches)).length;

/**
 * The same for slabs, by the height too, of a shell that came down on the cell as this turn began: on the slab over that as long as
 * it hung, or else on the ground. That was no lower than it is now, and no higher than it is, than it was `then`, or than rubble of a
 * building that a crater has been dug in since: that of a slab is flat.
 */
const mayReach = ({ buildings, ground }: GeneratedMap, now: Terrain, { lostBefore }: Snapshot, then: Earlier, slabs: readonly Slab[]) => (at: number): boolean => {
  const from = (y: number) => slabs.some((slab) => reachesSlab(slab, { ...middleOf(at), y }, SMALL_CRATER_RADIUS));
  const over = buildings.flatMap((building, i) => (building.slabs?.some(({ cells }) => cells.includes(at)) ? [i] : [])); // a deck, and what stands on it
  const topsOf = (lost: readonly number[]) => {
    const down = downBy(buildings, lost);
    return over.flatMap((i) => (down[i] ? [] : hangingOf(buildings[i], stagesAt(buildings[i], lost[i])).filter(({ cells }) => cells.includes(at)).map(({ top }) => top)));
  };
  if (topsOf(then.lost).some(from)) return true;
  if (topsOf(lostBefore).length > 0) return false; // it hung until after the last salvo
  const levels = [then.terrain, now].map((terrain) => surfaceOf({ terrain, ground }, at));
  if (now.crater[at] && over.length === 0) levels.push(ground[at] + RUBBLE_MAX);
  for (let y = Math.min(...levels); y <= Math.max(...levels); y++) if (from(y)) return true;
  return false;
};

/** How far an explosion digs that takes so many points. */
const CRATER_OF = new Map([[SHELL_POINTS, SMALL_CRATER_RADIUS], [SPLIT_BOMB_POINTS, MEDIUM_CRATER_RADIUS], [BOMB_POINTS, LARGE_CRATER_RADIUS]]);

/**
 * The radii that the bite of a building can have been made with. The points that it took tell which, and they are known
 * when it was made this turn, in the turn of `then` with no salvo of the map since, or after the building had cracked.
 */
function radiiOf(i: number, building: Building, { state, lostBefore }: Snapshot, then: Earlier, setup: MatchSetup): number[] {
  const bitten = pointsOf(building) - 1;
  const bombs = [setup.player, setup.computer].map(({ vehicle }) => pointsTaken(vehicle, 'bomb1910')).filter((points) => points <= bitten);
  if (bombs.length === 0) return [SMALL_CRATER_RADIUS];
  const had = lostBefore[i] < bitten ? lostBefore[i] : then.lost[i];
  const known = lostBefore[i] < bitten || had === bitten - 1
    || (had < bitten && state.turnNumber <= then.turnNumber + 1 && salvosOn(building, then, state.turnNumber) === 0);
  return (known ? [bitten - had] : [...new Set([SHELL_POINTS, ...bombs])]).flatMap((points) => CRATER_OF.get(points) ?? []);
}

/**
 * Whether all buildings of the map are there, each down exactly when it has no points left, or is a deck with no way off or on one that is down, with the damage that those it has lost
 * stand for, and those that the throw in the air has reached on its way. Nothing lies where a slab has fallen but the tanks that
 * came down with it, those that are there where they may have fallen, and nobody who lives is inside of what rose there: a wreck is lifted.
 */
function areBuildingsOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier, setup: MatchSetup): boolean {
  const { state, lost, shots, collapsed } = snapshot;
  const { buildings, spans = [] } = world;
  if (lost.length !== buildings.length || snapshot.spans.length !== spans.length) return false;
  if ((state.stacks ?? []).length > (world.barges?.layout.stacks ?? []).length) return false; // or what is struck may be none of the map
  const fallen = downBy(buildings, lost).flatMap((isDown, i) => (isDown ? [i] : []));
  if (!buildings.every((building, i) => lost[i] <= pointsOf(building)) || !isSame(collapsed, fallen)) return false;
  const none = lost.map(() => 0);
  const [buried, tanks] = [buriedSince(world, lost, none), tanksSince(buildings, lost, none)];
  if (piecesOf(state).some(({ cell }) => buried.has(cell))) return false;
  if (!state.fuel.every((cell) => (tanks.includes(cell) ? mayFallOn({ ...state, terrain: now, fuel: state.fuel.filter((other) => other !== cell) }, cell) : !buried.has(cell)))) return false;
  const list = withLosses(buildings, lost);
  const built = new Set(list.filter((building, i) => building.rises && !building.collapsed && isUp(list, building) && !mayBeClimbed(world, list, i, then))
    .flatMap(({ cells, rises }) => cells.filter((cell) => now.height[cell] === rises!.height)));
  if (SIDES.some((of) => state[of].hp > 0 && built.has(cellAt(state[of].x, state[of].z)))) return false;
  const down = sunkIn(world, snapshot);
  const moved = mayHaveDropped(world, lossesOf(snapshot), lossesBefore(snapshot)); // the shooter too may have come ashore
  return list.every((building, i) => (building.drop ? areStagesLeft(world, list, building, now, (of) => radiiOf(of, buildings[of], snapshot, then, setup)) : building.rises !== undefined || (
    down.has(building.cells[0]) || isLeftOf(world, building, building.collapsed ? pointsOf(building) : lost[i], now, radiiOf(i, building, snapshot, then, setup))
  )))
    // A 1910 bomb bounces and rolls.
    && (loadedIn(state) === 'bomb1910' || pointsTaken(state[state.turn].id, loadedIn(state)) === 0 || moved || shots.struck.flat().every((i) => (
      mayHaveReached(state[state.turn], throwOf(snapshot).projectiles, cellsOf([...buildings, ...spans, state.passage?.boat ?? { cells: [] }, ...(world.barges?.layout.stacks ?? []).map((cells) => ({ cells })), ...(state.helicopters?.wrecks ?? []).map((wreck) => ({ cells: cellsOfWreck(wreck) }))][i]), SMALL_CRATER_RADIUS)
    )));
}

/**
 * Whether somebody can have driven onto a dormant building since that rose, the one in this place of the list as withLosses() has it:
 * from what may have been beside it since then and by now, one block lower or less. Another dormant one is that only once a stage has
 * let it stand, and not when it was gone by then: when this one had yet to rise `then` it is no higher than it was. Rubble is piled up
 * only where a building has come down.
 */
function mayBeClimbed({ terrain, ground }: GeneratedMap, buildings: readonly Building[], place: number, then: Earlier): boolean {
  const { cells, rises } = buildings[place];
  const own = new Set(cells);
  const carrier = rises!.by ?? place;
  const hadRisen = stagesAt(buildings[carrier], then.lost[carrier]) >= rises!.from;
  const topOf = ({ rises: its, drop, collapsed }: Building, i: number, cell: number): number => {
    const rubble = collapsed && !drop ? ground[cell] + RUBBLE_MAX : 0;
    if (!its) return rubble;
    const by = its.by ?? i;
    if (stageOf(buildings[by]) < its.from || (by === carrier && (its.to <= rises!.from || rises!.to <= its.from))) return 0;
    return Math.max(rubble, !hadRisen && stagesAt(buildings[by], then.lost[by]) >= its.from ? then.terrain.height[cell] : its.height);
  };
  const beside = new Set(cells.flatMap((cell) => [-1, 0, 1].flatMap((dz) => [-1, 0, 1].map((dx) => [(cell % MAP_W) + dx, Math.floor(cell / MAP_W) + dz])))
    .filter(([x, z]) => inMap(x, z)).map(([x, z]) => z * MAP_W + x).filter((cell) => !own.has(cell)));
  return [...beside].some((cell) => (
    Math.max(terrain.height[cell], ...buildings.flatMap(({ slabs = [] }) => slabs.filter((slab) => slab.deck && slab.cells.includes(cell)).map(({ top }) => top)), ...buildings.map((building, i) => (building.cells.includes(cell) ? topOf(building, i, cell) : 0))) >= rises!.height - 1
  ));
}

/** Those that are down by these losses, and were not by the earlier ones. */
function downSince({ buildings }: GeneratedMap, now: readonly number[], then: readonly number[]): Building[] {
  const [down, was] = [downBy(buildings, now), downBy(buildings, then)];
  return buildings.filter((_, i) => down[i] && !was[i]);
}

/** The cells under the slabs that have fallen by these losses, and still hung by the earlier ones, and all where a stage has let something fall. */
const buriedSince = (world: GeneratedMap, now: readonly number[], then: readonly number[]): Set<number> => new Set([
  ...downSince(world, now, then).filter(({ slabs, drop, on }) => slabs && !drop && on === undefined).flatMap(cellsOf),
  ...stagedSince(world.buildings, now, then).keys(),
]);

/** Of plain data, whose keys are in the same order. */
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether each side is where its level says, on a map with decks: on a deck that hangs over its cell, at the height of that and on nothing
 * that stands there, or else on the ground. On any other map there is no level to tell of. Nor is a hull over a rail of its deck that has always
 * been there: only over one that came with the fall of the next deck may it stand, as it did before.
 */
function areLevelsOf(world: GeneratedMap, now: Terrain, { state, lost }: Snapshot): boolean {
  if (!world.terrain.roof?.decks) return SIDES.every((of) => !('deck' in state[of]));
  const { roof, height } = roofed(world, now, lost);
  return SIDES.every((of) => {
    const v = state[of];
    const cell = cellAt(v.x, v.z);
    if (!('deck' in v)) return v.y === height[cell];
    return roof!.decks?.of[cell] === v.deck && v.y === roof!.decks!.top[cell] && roof!.top[cell] === v.y && !isOverRail(world, { ...now, roof }, lost, v);
  });
}

/** What a hull may be nearer to a rail than where it got onto the deck: what it drives in one step, and half of what lies between two places tried. */
const RAIL_SLACK = 0.15;
const TRIED = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];

/**
 * Whether a hull on a deck is over something that is in its way there now, and has been from the beginning but for what else stands on decks,
 * and cannot have come over that. It can where it got onto the deck: from the side of the ground that leads there it was over the rail before
 * that was one for it, and has come no nearer to it since. So there is a place on that edge from which all that it is over was as near.
 */
function isOverRail(world: GeneratedMap, now: Terrain, lost: readonly number[], v: VehicleState): boolean {
  const { buildings, ground } = world;
  const down = downBy(buildings, lost);
  const first = { ...world.terrain };
  renewRoof(first, buildings.map((building) => ({ ...building, collapsed: building.on !== undefined })));
  const built = new Set(buildings.flatMap(({ cells }) => cells)); // what stood there has gone, or come, since
  const riding = new Set(buildings.flatMap(({ on, slabs = [] }, i) => (on !== undefined && !down[i] ? slabs.flatMap(({ cells }) => cells) : [])));
  const { radius } = VEHICLES[v.id];
  const reach = Math.ceil(radius);
  const over: { x: number; z: number; away: number }[] = [];
  for (let z = Math.floor(v.z) - reach; z <= Math.floor(v.z) + reach; z++) {
    for (let x = Math.floor(v.x) - reach; x <= Math.floor(v.x) + reach; x++) {
      const away = distanceToCell(v.x, v.z, x, z);
      if (!inMap(x, z) || away >= radius) continue;
      const cell = z * MAP_W + x;
      const isRail = (terrain: Terrain) => isBarred(terrain, cell, v.y, 1 + Math.floor(away), true);
      if (isRail(now) && (riding.has(cell) || (!built.has(cell) && isRail(first)))) over.push({ x, z, away });
    }
  }
  if (over.length === 0) return false;
  const { top, of } = first.roof!.decks!;
  /** Whether one gets onto a deck from one of these two cells beside each other to the other one, and is on another height or another kind of ground then. */
  const isEdge = (a: number, b: number) => {
    if (top[a] > 0 && top[b] > 0) return of[a] !== of[b] && top[a] !== top[b] && Math.abs(top[a] - top[b]) <= 1;
    return top[a] + top[b] > 0 && Math.abs((top[a] || ground[a]) - (top[b] || ground[b])) <= 1;
  };
  const mayStart = (x: number, z: number) => over.every((one) => distanceToCell(x, z, one.x, one.z) <= one.away + RAIL_SLACK);
  for (let z = Math.max(0, Math.floor(v.z) - 2 * reach); z <= Math.min(MAP_D - 1, Math.floor(v.z) + 2 * reach); z++) {
    for (let x = Math.max(0, Math.floor(v.x) - 2 * reach); x <= Math.min(MAP_W - 1, Math.floor(v.x) + 2 * reach); x++) {
      const cell = z * MAP_W + x;
      if (x + 1 < MAP_W && isEdge(cell, cell + 1) && TRIED.some((share) => mayStart(x + 1, z + share))) return false;
      if (z + 1 < MAP_D && isEdge(cell, cell + MAP_W) && TRIED.some((share) => mayStart(x + share, z + 1))) return false;
    }
  }
  return true;
}

/**
 * Whether a side that cannot have moved has nothing left, or is the bike of what it was, once the shot of this turn has brought down a slab
 * over it, or has lost what a stage takes, or what the fall with its deck does, and whether nothing but that fall has taken it off its deck.
 * The one whose turn it is has not moved since it began to aim, as it was `then`; the other one may dodge, unless it could not drive by then.
 * One that was on a span that has fallen since may have come ashore anywhere before that, but not from deep water: that takes all it has.
 */
function isCrushedRight(world: GeneratedMap, snapshot: Snapshot, then: Earlier): boolean {
  const { buildings } = world;
  const { state, lost } = snapshot;
  const { stopped } = then;
  if (!stopped || state.turnNumber !== then.turnNumber) return true;
  const isAshore = ashoreSince(world, snapshot, then);
  const down = downSince(world, lost, then.lost);
  const [from, to] = [stagesBy(buildings, then.lost), stagesBy(buildings, lost)];
  return SIDES.every((of) => {
    const was = stopped.state[of];
    const { hp, id, deck } = state[of];
    if (of !== state.turn && mayDrive(was, stopped.state.aboard)) return true;
    const harming = buildings.flatMap((building, i) => stagesOf(building).slice(from[i], to[i]).filter((stage) => stage.harm > 0 && isHarmedBy(stage, was)));
    if (harming.some(isFinal) && !isAshore(was) && was.deck === undefined) return hp === 0; // it goes on as nothing
    if (of !== state.turn && id !== was.id) return true;
    if (isAshore(was)) return hp === 0 || !isDeep(world, was);
    const isDropped = was.deck !== undefined && down.includes(buildings[was.deck]);
    if (!isDropped && deck !== was.deck) return false;
    const harm = harming.reduce((sum, stage) => sum + stage.harm, isDropped ? FALL_DAMAGE : 0);
    return harm === 0 || hp === 0 || hp <= was.hp - harm + ROUNDING || (was.id === 'runner' && id === 'runnerBike');
  });
}

/** Aboard a ferry it drives without energy too. */
const mayDrive = ({ side: of, energy, brokenDown, paralysis }: VehicleState, on?: Aboard | null): boolean => (
  (energy > 0 || on?.side === of) && !brokenDown && paralysis !== 'paralysed'
);

/** Whether this vehicle, as it was `then`, was on a span that has fallen since: no other one has come ashore. */
function ashoreSince(world: GeneratedMap, snapshot: Snapshot, then: Earlier): (was: VehicleState) => boolean {
  const cells = new Set(fallenSince(world, lossesOf(snapshot), then.lost).flatMap((span) => span.cells));
  return ({ x, z }) => cells.has(cellAt(x, z));
}

/**
 * Whether what a stage of this turn should have let stand, and is flat, can have been kept down: see isHeldDown(). By then it is known where the
 * one whose turn it is was, and the other one if it could not drive. None of them did that who was too far off, or was lost to that stage or
 * one before it of the same table; a Kamikaze Tank goes on as its bike. One that is down has stood: another boulder of the same throw broke it.
 * What lands where that kills for good nobody has ever kept down, whenever that was.
 */
function areHeldRight(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { state, lost } = snapshot;
  const { stopped } = then;
  const list = withLosses(world.buildings, lost);
  if (list.some((building, i) => {
    const { cells, rises, collapsed } = building;
    if (!rises || rises.by === null || collapsed || lost[i] > 0 || !isUp(list, building)) return false;
    return isNeverHeld(stagesOf(world.buildings[rises.by])[rises.from - 1], cells) && cells.every((cell) => now.height[cell] < rises.height);
  })) return false;
  if (!stopped || state.turnNumber !== then.turnNumber) return true;
  const [from, to] = [stagesBy(world.buildings, then.lost), stagesBy(world.buildings, lost)];
  const down = downSince(world, lost, then.lost);
  const isAshore = ashoreSince(world, snapshot, then);
  const isElsewhere = (of: Side, was: VehicleState) => (
    isAshore(was) || (was.deck !== undefined && down.includes(world.buildings[was.deck])) || (of !== state.turn && mayDrive(was, stopped.state.aboard))
  );
  return list.every((building, i) => {
    const { cells, rises } = building;
    if (!rises) return true;
    const by = rises.by ?? i;
    if (rises.by !== null && building.collapsed) return true;
    if (rises.from <= from[by] || rises.from > to[by] || !isUp(list, building) || cells.some((cell) => now.height[cell] >= rises.height)) return true;
    const stages = stagesOf(world.buildings[by]).slice(from[by], rises.from);
    const all = list.filter((other, k) => other.rises && (other.rises.by ?? k) === by && other.rises.from === rises.from).flatMap((other) => other.cells);
    return SIDES.some((of) => {
      const was = stopped.state[of];
      if (was.hp === 0) return false;
      if (isElsewhere(of, was)) return true;
      const harm = stages.filter((stage) => stage.harm > 0 && isHarmedBy(stage, was)).reduce((sum, stage) => sum + stage.harm, 0);
      return isHeldDown([was], { cells: all }) && (was.id === 'runner' || harm < was.hp);
    });
  });
}

/** Whether nothing has changed since `then` if both are of the same turn and of before its shot, with nothing in the air: only the gun moves. */
function isStillSince({ state, terrain, lost, spans }: Snapshot, { stopped, turnNumber }: Earlier): boolean {
  if (!stopped || state.turnNumber !== turnNumber || state.phase !== 'aim' || stopped.state.phase !== 'aim' || stopped.state.projectiles.length > 0) return true;
  const laid = (of: Snapshot['state']) => [
    of.obstacles, of.fuel, of.burning, of.scenery, of.harmed, of.aboard ?? null, of.hydrants ?? null, of.helicopters ?? null, ...SIDES.map((side) => ({ ...of[side], yaw: 0, pitch: 0 })),
  ];
  return isSame([terrain.height, terrain.kind, terrain.crater, lost, spans], [stopped.terrain.height, stopped.terrain.kind, stopped.terrain.crater, stopped.lost, stopped.spans])
    && isSame(laid(state), laid(stopped.state));
}

/**
 * Whether a crater can have been dug since `then`: by a salvo that has landed, or by a throw of a shell that digs, some of which
 * has come down.
 */
function mayBeDug(snapshot: Snapshot, then: Earlier): boolean {
  const { state } = snapshot;
  const { turn, turnNumber, phase } = state;
  const turns = turnNumber - then.turnNumber;
  if (turns > 1 || (turns === 1 && then.salvos.some(({ lands, fires }) => !fires && lands === turnNumber))) return true;
  const digs = (side: Side, shell: ShellId) => pointsTaken(state[side].id, shell) > 0;
  const other = otherSide(turn);
  if (turns === 1 && !then.spent && digs(other, loadedOf(state)[other].shell)) return true;
  if ((phase !== 'flight' && phase !== 'over') || !digs(turn, loadedIn(state))) return false;
  const { payloads } = throwOf(snapshot);
  if (payloads.length === 0 || phase === 'over') return true;
  // One that a barge has set off digs nothing.
  if (loadedIn(state) === 'bomb1910' && !mayHaveGoneOff(snapshot)) return false;
  return payloads.length < thrownWith(state[turn].id, loadedIn(state), payloads[0].damage);
}

/** The spans that have no points left by these losses, and had some by the earlier ones. */
const fallenSince = ({ buildings, spans = [] }: GeneratedMap, now: readonly number[], then: readonly number[]): Span[] => (
  spans.filter(({ points }, i) => now[buildings.length + i] === points && then[buildings.length + i] < points)
);

/** Whether a side may have come somewhere by nothing that it did: out of the water under a span that has fallen, or to the ground from a deck. */
const mayHaveDropped = (world: GeneratedMap, now: readonly number[], then: readonly number[]): boolean => (
  fallenSince(world, now, then).length > 0
    || downSince(world, now, then).some(({ slabs }) => slabs?.some(({ deck }) => deck))
);

/** The cells whose tank or piece of scenery is on a deck that hangs, so that nothing of the ground there does anything to it. */
function heldIn({ buildings }: GeneratedMap, { lost }: Snapshot): Set<number> {
  const down = downBy(buildings, lost);
  return new Set(buildings.flatMap(({ holds = [] }, i) => (down[i] ? [] : holds)));
}

/** The cells of all the spans that are down. */
const sunkIn = (world: GeneratedMap, snapshot: Snapshot): Set<number> => (
  new Set(fallenSince(world, lossesOf(snapshot), lossesOf(snapshot).map(() => 0)).flatMap(({ cells }) => cells))
);

/**
 * Whether each span of the map has its deck, whole and undug, or is down and has left nothing but the water that was under
 * it. Nobody is on water but who has drowned where one was. How the two of a drawbridge are tells isPassageOf().
 */
function areSpansOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot): boolean {
  const { spans = [] } = world;
  const { state } = snapshot;
  const sunk = sunkIn(world, snapshot);
  const moving = movingIn(world, state);
  const isDown = ({ cells, under }: Span) => cells.every((cell, i) => now.kind[cell] === Block.Water && now.height[cell] === under[i] && !now.crater[cell]);
  const stands = ({ cells }: Span) => cells.every((cell) => now.kind[cell] !== Block.Water && !now.crater[cell]);
  return spans.every((span, i) => {
    const lost = snapshot.spans[i];
    return lost <= (span.unbreakable ? 0 : span.points) && (moving.has(span.cells[0]) || (lost === span.points ? isDown(span) : stands(span)));
  })
    && ![...state.fuel, ...[...state.scenery, ...state.obstacles].map(({ cell }) => cell)].some((cell) => sunk.has(cell))
    && SIDES.every((of) => !isOnWater({ terrain: now }, state[of]) || (state[of].hp === 0 && sunk.has(cellAt(state[of].x, state[of].z))));
}

/** Whether the points that the buildings and the spans have lost can have come about since `then`. */
function isDamagedSince(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { buildings, spans = [] } = world;
  const { state } = snapshot;
  const [lost, lostBefore] = [lossesOf(snapshot), lossesBefore(snapshot)];
  const parts = [...buildings, ...spans];
  const mostOf = (i: number) => (i < buildings.length ? pointsOf(buildings[i]) : spans[i - buildings.length].points);
  const { turnNumber: turn, lost: had, lostBefore: first, spent } = then;
  const { turnNumber } = state;
  const thrown = pointsTaken(state[state.turn].id, loadedIn(state));
  /** A throw that takes no points off buildings takes one where a stage asks for no more than to be struck. */
  const sharesOf = (i: number, before: number, points: number) => (points === 0 && buildings[i]?.drop?.[stagesAt(buildings[i], before)]?.any ? 1 : points);
  if (!lost.every((n, i) => isShare(lostBefore[i], n, sharesOf(i, lostBefore[i], thrown), mostOf(i)))) return false;
  if (turnNumber < turn) return false;
  /** A deck can lose points only until it falls, though it may have some left, what stands on one as long as that hangs, and a dormant building only while it stands: what lets it rise has come by the one moment, and what crushes it had not by the other. */
  const mayLose = (i: number, from: readonly number[], to: readonly number[]) => {
    const { rises, on, leads } = buildings[i] ?? {};
    if (on !== undefined || leads) return !downBy(buildings, from)[on ?? i];
    if (!rises || rises.by === null) return true;
    const carrier = buildings[rises.by];
    return stagesAt(carrier, to[rises.by]) >= rises.from && stagesAt(carrier, from[rises.by]) < rises.to;
  };
  const ways = [[lostBefore, lost], turnNumber === turn ? [had, lost] : [had, lostBefore]];
  if (!ways.every(([from, to]) => to.every((n, i) => n === from[i] || mayLose(i, from, to)))) return false;
  /** Whether a shot had anything to strike `then` for the stages that are left: a slab that hung, or the wreck. That never comes back. */
  const known = withLosses(buildings, had);
  const isStruck = (i: number) => !buildings[i]?.drop || hangingOf(known[i]).length > 0 || isWreckUp(known, known[i], then.terrain);
  if (!lost.every((n, i) => n === had[i] || isStruck(i))) return false;
  if (turnNumber === turn) return lostBefore.every((n, i) => n === first[i]) && lost.every((n, i) => (spent ? n === had[i] : n >= had[i]));
  if (turnNumber > turn + 1) return lostBefore.every((n, i) => n >= had[i]);
  // Only the throw of that turn lies between, and the salvos that landed after it. The side that threw still has the same shell.
  const { turn: side, player, computer, playerShell, computerShell } = state;
  const points = side === 'player' ? pointsTaken(computer.id, computerShell) : pointsTaken(player.id, playerShell);
  return lostBefore.every((n, i) => {
    if (n < had[i]) return false;
    const slabs = buildings[i]?.drop ? undefined : buildings[i]?.slabs;
    const most = n === had[i] ? 0 : salvosOn(parts[i], then, turnNumber, slabs && mayReach(world, now, snapshot, then, slabs));
    for (let salvos = 0; salvos <= most; salvos++) {
      const before = Math.min(mostOf(i), had[i] + salvos * SHELL_POINTS); // in either order it comes to the same
      if (n === before || (!spent && had[i] === first[i] && isShare(before, n, sharesOf(i, had[i], points), mostOf(i)))) return true;
    }
    return false;
  });
}

/** Whether the ground, the trees and the buildings can have come of what they were: see isWornFrom(). */
function isTerrainOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { lost } = snapshot;
  const struck = world.buildings.flatMap((building, i) => (lost[i] > then.lost[i] && lost[i] >= pointsOf(building) - 1 && !building.drop ? building.cells : []));
  const sunk = fallenSince(world, lossesOf(snapshot), then.lost).flatMap(({ cells }) => cells);
  if (!mayBeDug(snapshot, then) && now.crater.some((_, cell) => isDugSince(then.terrain, now, cell))) return false;
  return isWornFrom(
    world, then.terrain, now, new Set(struck), new Set(sunk), movingIn(world, snapshot.state), buriedSince(world, lost, then.lost),
    stagedSince(world.buildings, lost, then.lost),
  );
}

/** The drawbridge of this map, if it opens in this match. */
const bridgeOf = ({ drawbridge }: GeneratedMap, state: Snapshot['state']) => runningIn(drawbridge ? [drawbridge] : [], state).at(0);

/** The cells of its middle part and of the lane of its boats, or of the lane of a ferry, of the barges and the wrecks of helicopters: no map has a bridge and any of these. */
function movingIn(world: GeneratedMap, state: Snapshot['state']): Set<number> {
  const running = bridgeOf(world, state);
  if (!running) return new Set([...world.ferry?.lane ?? [], ...world.barges?.layout.cells ?? [], ...cellsOfWrecks(state)]);
  const { halves, boat } = running.bridge;
  return new Set([...halves.flatMap(({ span }) => world.spans![span].cells), ...boat.lane]);
}

/** The first turn as which begins the drawbridge can have opened since `then`. */
const firstOpening = ({ rounds: [least] }: Scheduled, then: Earlier): number => {
  const pending = then.openings.find(({ opens }) => opens > then.turnNumber);
  if (pending) return pending.opens;
  if (then.nextOpening === null) return Infinity;
  return then.nextOpening === undefined ? 1 + least * ROUND_TURNS : then.nextOpening + SALVO_TURNS;
};

/**
 * Whether the drawbridge of the map does what its schedule has it do, and its boats what the bridge has them do: the cells of
 * both are just what they are then, with nobody and nothing on them while it is open. A map without one, or a match in which
 * it stays down, has none of these records.
 */
function isPassageOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier, setup: MatchSetup): boolean {
  const { state, nextOpening: next, boatBefore, skipped } = snapshot;
  const { passage: of, turnNumber: turn, phase } = state;
  const running = bridgeOf(world, state);
  if (!running || !of || next === undefined || boatBefore === undefined || skipped === undefined) {
    return !running && !of && next === undefined && boatBefore === undefined && skipped === undefined;
  }
  const { openings, boat } = of;
  const { bridge, hidden } = running;
  const lasting = openIn(of, turn);
  const pending = openings.find(({ opens }) => opens > turn);
  if (openings.length !== Number(!!lasting) + Number(!!pending) || openings[0] !== (lasting ?? pending) || openings.some((one) => one.hidden !== hidden)) return false;
  const wasOpen = lasting !== undefined && then.openings.some(({ opens }) => opens === lasting.opens) && then.turnNumber >= lasting.opens;
  const { points, places } = bridge.boat;
  const hasSunk = boat?.lost === points && !(wasOpen && then.boat?.lost === points); // the one that is there, since then
  if (!areOpeningsRight(world, running, snapshot, then, hasSunk, lasting?.opens, pending?.opens)) return false;
  if (!isSkippedRight(world, bridge, now, snapshot, then, setup)) return false;

  const spans = world.spans!.map((span, i) => ({ ...span, lost: snapshot.spans[i] }));
  const afloat = isAfloat(bridge, boat) ? boat : null;
  const columns = columnsOf(bridge, spans, lasting !== undefined, afloat);
  if (!columns.every(({ cell, height, kind }) => now.height[cell] === height && now.kind[cell] === kind && !now.crater[cell])) return false;

  const middle = new Set(bridge.halves.flatMap(({ span }) => world.spans![span].cells));
  const lying = [...state.fuel, ...piecesOf(state).map(({ cell }) => cell)];
  const opened = (lasting && lasting.opens > then.turnNumber)
    || (hasCome(snapshot, then) && then.openings.some(({ opens }) => opens > then.turnNumber && opens <= turn));
  if (opened && lying.some((cell) => middle.has(cell))) return false;
  if (!areHalvesSpared(world, bridge, snapshot, then)) return false;
  if (!lasting) return boat === null && boatBefore === 0;

  if (!boat) return false;
  const moving = movingIn(world, state);
  if ([...lying, ...state.obstacles.map(({ cell }) => cell), ...SIDES.map((side) => cellAt(state[side].x, state[side].z))].some((cell) => moving.has(cell))) return false;
  // Nothing takes points off a half that is raised.
  if (!bridge.halves.every(({ span }) => snapshot.spans[span] === snapshot.spansBefore[span])) return false;
  const thrown = phase === 'flight' || phase === 'over' ? pointsTaken(state[state.turn].id, loadedIn(state)) : 0;
  if (boat.lost > points || boatBefore > points || !isShare(boatBefore, boat.lost, thrown, points)) return false;
  // Where it was when it sank, it stays.
  const at = turn - lasting.opens;
  const place = places.findIndex((cells) => cells.length === boat.cells.length && cells.every((cell, i) => cell === boat.cells[i]));
  if (place < 0 || place > at || (place < at && boatBefore < points)) return false;
  const had = wasOpen ? then.boat! : { lost: 0 };
  if (had.lost === points && JSON.stringify(boat) !== JSON.stringify(had)) return false;
  if (wasOpen && turn === then.turnNumber) return boatBefore === then.boatBefore && (then.spent ? boat.lost === had.lost : boat.lost >= had.lost);
  if (had.lost === points) return boatBefore === points;
  const fates = fatesOf(world, running, snapshot, then, lasting.opens);
  const { began, sunk } = fates[place];
  return boatBefore < points ? began.has(boatBefore) : sunk.bySalvo || sunk.byThrow;
}

/** Whether so many blasts of one radius can have struck all of these, by the distances alone: no two that are too far apart for one of them share a blast. */
function areStruckBy(blasts: number, struck: readonly (readonly number[])[], radius: number): boolean {
  const isApart = (one: readonly number[], other: readonly number[]) => one.every((cell) => (
    other.every((far) => distanceTo(cell, [middleOf(far).x, middleOf(far).z]) > 2 * radius + ROUNDING)
  ));
  const apart: (readonly number[])[] = [];
  for (const cells of struck) if (apart.every((other) => isApart(cells, other))) apart.push(cells);
  return apart.length <= blasts;
}

/**
 * Whether the shots of this turn's throw that have come down can have struck these stacks: by how many they are at most, how far each of them
 * reaches, and how far they can have come. Of shells and boulders areBuildingsOf() asks where they flew.
 */
function mayHaveStruck(snapshot: Snapshot, struck: readonly (readonly number[])[]): boolean {
  if (struck.length === 0) return true;
  const { state } = snapshot;
  const { payloads } = throwOf(snapshot);
  const shooter = state[state.turn];
  const loaded = loadedIn(state);
  const down = payloads.length > 0 ? thrownWith(shooter.id, loaded, payloads[0].damage) - payloads.length : shooter.id === 'mangonel' ? PELLETS_MAX : 1;
  const radius = CRATER_OF.get(pointsTaken(shooter.id, loaded)) ?? 0;
  const ago = thrownAgo(shooter, payloads.map(({ track }) => track));
  return areStruckBy(down, struck, radius) && (loaded !== 'bomb1910' || struck.every((cells) => mayBombHaveReached(shooter, ago, cells, radius)));
}

/**
 * Whether the throw with which this visit of the barges began, that of the other side, can have struck all of these stacks: a shell or a bomb that
 * is not of a Mangonel is one alone. Nothing tells any more how many pellets there were, nor from where they flew.
 */
function mayHaveBegunWith({ state }: Snapshot, struck: readonly (readonly number[])[]): boolean {
  const { id } = state[otherSide(state.turn)];
  const { shell } = loadedOf(state)[otherSide(state.turn)];
  return areStruckBy(id === 'mangonel' ? PELLETS_MAX : 1, struck, CRATER_OF.get(pointsTaken(id, shell)) ?? 0);
}

/**
 * Whether the barges of the map are there just when the seed and the turn have them there, with nobody on them, and the stacks that these
 * losses leave: none are while they are away, or lost when they have only just come, and what is lost was so by an earlier moment of the
 * same visit or was struck since, by a salvo that landed as they came, by the throw of this turn, if one can have been made in it and by those of its shots that have come down, or of the one before, by as many shots as that can have had. A map without any has no record of them.
 */
function areBargesOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier, { seed }: MatchSetup): boolean {
  const { state, stacksBefore: before, settleLeft } = snapshot;
  const { stacks: lost, turnNumber: turn, phase } = state;
  const [running] = runningIn(world.barges ? [world.barges] : [], state);
  if (!running || !lost || !before) return !running && !lost && !before;
  const barges = bargesOf(running, seed);
  const { points, stacks, cells } = barges;
  const comes = visitAt(barges, turn);
  if (lost.length !== stacks.length || before.length !== stacks.length) return false;
  if (!bargeColumns(barges, comes === null ? null : lost).every(({ cell, height, kind }) => (
    now.height[cell] === height && now.kind[cell] === kind && !now.crater[cell]
  ))) return false;
  if (comes === null) return [...lost, ...before].every((n) => n === 0);
  if (SIDES.some((of) => isHullOver(state[of], cells))) return false;
  const threw = (of: Side) => pointsTaken(state[of].id, loadedOf(state)[of].shell);
  const taken = hasThrown(state, settleLeft) ? threw(state.turn) : 0;
  if (!mayHaveStruck(snapshot, stacks.filter((_, i) => lost[i] > before[i]))) return false;
  const isSameVisit = then.turnNumber >= comes && then.turnNumber <= turn;
  // A salvo lands only as a round begins, and so does a visit; which has two turns.
  const bySalvos = stacks.map((cells, i) => (isSameVisit ? then.stacksBefore[i] : SHELL_POINTS * salvosAt(world, cells, snapshot, then, comes)));
  if (turn > comes && !mayHaveBegunWith(snapshot, stacks.filter((_, i) => before[i] > bySalvos[i]))) return false;
  const isBegunWith = (i: number, points: number) => [0, bySalvos[i]].some((lost) => isShare(lost, before[i], points, barges.points));
  return stacks.every((_, i) => {
    if (lost[i] > points || !isShare(before[i], lost[i], taken, points)) return false;
    if (turn === comes) {
      if (!isSameVisit) return isBegunWith(i, 0);
      return before[i] === then.stacksBefore[i] && (then.spent ? lost[i] === then.stacks[i] : lost[i] >= then.stacks[i]);
    }
    if (!isSameVisit) return isBegunWith(i, threw(otherSide(state.turn)));
    if (then.turnNumber === turn) return before[i] === then.stacksBefore[i] && (then.spent ? lost[i] === then.stacks[i] : lost[i] >= then.stacks[i]);
    // One throw in a turn: what this one had taken by then is all of its share.
    return before[i] === then.stacks[i] || (!then.spent && then.stacks[i] === then.stacksBefore[i] && isShare(then.stacks[i], before[i], threw(otherSide(state.turn)), points));
  });
}

/** See areHelicoptersOf(), for what the throws of both sides can have done to them. The side that threw last still has the same shell. */
function areHelicoptersRight(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { state } = snapshot;
  const { turn, turnNumber, phase } = state;
  const other = otherSide(turn);
  const isThrown = phase === 'flight' || phase === 'over';
  const shellBefore = loadedOf(state)[other].shell;
  return areHelicoptersOf(world, now, snapshot, then, {
    points: isThrown ? pointsTaken(state[turn].id, loadedIn(state)) : 0,
    pointsBefore: pointsTaken(state[other].id, shellBefore),
    down: isThrown ? mostDown(snapshot) : 0,
    downBefore: downAtMost(state[other].id, shellBefore),
    salvosOn: (cells) => salvosOn({ cells }, then, turnNumber),
  });
}

/** The bank that each cell is on, by a number for each: all land that hangs together without the ferry, however high it is. 0 where there is water. */
function banksOf({ terrain }: GeneratedMap, { lane }: Ferry): Uint16Array {
  const banks = new Uint16Array(MAP_W * MAP_D);
  const isWet = Uint8Array.from(terrain.kind, (kind) => Number(kind === Block.Water));
  for (const cell of lane) isWet[cell] = 1;
  let count = 0;
  for (let first = 0; first < banks.length; first++) {
    if (isWet[first] || banks[first]) continue;
    banks[first] = ++count;
    for (const queue = [first]; queue.length > 0;) {
      const cell = queue.pop()!;
      const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
      for (let nz = z - 1; nz <= z + 1; nz++) {
        for (let nx = x - 1; nx <= x + 1; nx++) {
          const next = nz * MAP_W + nx;
          if (!inMap(nx, nz) || isWet[next] || banks[next]) continue;
          banks[next] = count;
          queue.push(next);
        }
      }
    }
  }
  return banks;
}

/**
 * Whether the ferry of the map is where the turn has it, with nothing but water in the rest of its lane, and has just the one aboard who has
 * any of its hull over the deck; no hull is over that water. Each side is where it can have come to by then: see isFerriedRight(). Who is aboard
 * stands in the middle, unless it is on its way off right now, over no water. A map without a ferry has no record of it.
 */
function isFerryOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier, setup: MatchSetup): boolean {
  const { ferry } = world;
  const { state, driven } = snapshot;
  const { aboard: on, turnNumber: turn, phase } = state;
  if (!ferry || on === undefined) return !ferry && on === undefined;
  if (turn < then.turnNumber || state.turn !== sideIn(turn)) return false; // all that follows goes by the two
  if (!ferryColumns(ferry, turn).every(({ cell, height, kind }) => now.height[cell] === height && now.kind[cell] === kind && !now.crater[cell])) return false;
  const deck = deckAt(ferry, turn);
  const open = ferry.lane.filter((cell) => !deck.includes(cell));
  if (!SIDES.every((of) => isHullOver(state[of], deck) === (on?.side === of) && !isHullOver(state[of], open))) return false;

  // A sword that stood on it was lost as it sailed: one that is there has been thrown since.
  const isThrown = (phase === 'flight' || phase === 'over') && loadedIn(state) === 'sword';
  const isThrownBefore = !hasSailed(turn) && loadedOf(state)[otherSide(state.turn)].shell === 'sword';
  const sailed = [turn - 1, turn].filter((t) => t > then.turnNumber && hasSailed(t)).length > 0 || turn > then.turnNumber + 1;
  if (sailed && !isThrown && !isThrownBefore && state.obstacles.some(({ cell }) => ferry.lane.includes(cell))) return false;

  if (!isFerriedRight(world, ferry, snapshot, then, setup)) return false;
  if (!on) return true;
  const { side: of, since } = on;
  const v = state[of];
  const spot = spotAt(ferry, turn);
  if (v.x === spot.x && v.z === spot.z) return v.y === ferry.height && (since < turn || phase !== 'move'); // to come aboard ends the move
  const isMoving = driven && since < turn && isDocked(turn) && (phase === 'move' ? of === state.turn : phase === 'flight' && of !== state.turn);
  return isMoving && v.y === now.height[cellAt(v.x, v.z)] && !isHullOver(v, wetNear(now, v));
}

/**
 * Where the two are, as far as a ferry has to do with it: the bank of each, 0 for the one that is aboard, whether that has come there in this turn,
 * and who has got off it since the last known moment.
 */
interface Banks { at: Record<Side, number>; on: Side | null; fresh: boolean; rode: Record<Side, boolean> }

/**
 * So many courses of the ferry after any moment all is reached that ever is: to any Banks lead no more than two rides of each side and one more to
 * be aboard, with two courses for each, and one to clear the deck first.
 */
const ALL_COURSES = 12;

/** No map with a ferry comes near so many ways at once: a copy that does is refused rather than followed. */
export const MOST_WAYS = 500;

/** Each of these once, or null when they are more than anybody follows. */
export function distinctWays(ways: readonly Banks[]): Banks[] | null {
  const distinct = new Map(ways.map((way) => [JSON.stringify(way), way]));
  return distinct.size > MOST_WAYS ? null : [...distinct.values()];
}

/**
 * Whether both sides can have come to the banks that they are on, or aboard in the turn that is told, by one course of events since `then`: a
 * side boards from the bank that it is on, at the pier of that and with nobody aboard, and gets off in a later turn at the pier where the ferry is
 * then. In each turn the side whose turn it is drives first, and the other one dodges after that, if anything flew. The way to the deck, which is
 * at the pier of its bank the first time, has cost energy, also of who has crossed since, and until then only the tanks of that bank can have given
 * any, but for those beside a pier that who is aboard has touched from there; nothing after that costs any for certain. What cannot be told from the two moments counts as possible: a wrong refusal ends an honest match.
 */
function isFerriedRight(world: GeneratedMap, ferry: Ferry, snapshot: Snapshot, then: Earlier, setup: MatchSetup): boolean {
  const { state, driven, lost } = snapshot;
  const { aboard: on, turnNumber: turn, phase, fuel, quietTurns } = state;
  const { aboard: was, vehicles, turnNumber: first } = then;
  const banks = banksOf(world, ferry);
  const bankAt = ({ x, z }: { x: number; z: number }) => banks[cellAt(x, z)];
  const bankOf = (place: number) => banks[pierAt(ferry, place)[0]];
  const starts = startsOf(world, setup.host);
  const startOf = (of: Side) => vehicles?.[of] ?? { ...starts[of], id: setup[of].vehicle, energy: START_ENERGY };
  const stays = on && was?.side === on.side && was.since === on.since ? on.side : null; // it has been aboard all the time
  const gone = [...new Set([...then.fuel, ...tanksSince(world.buildings, lost, then.lost, true)])].filter((cell) => !fuel.includes(cell));

  /** The last turn of its own that this side has lost by a shock; undefined when nothing tells of one. Who is immune has just lost the last one before. */
  const lostBy = (of: Side): number | undefined => {
    if (state[of].paralysis !== 'immune') return undefined;
    if (sideIn(turn) !== of) return turn - 1;
    // The turn that is told is the lost one only when the match has ended with that: one that is taken ends with nobody immune.
    return phase === 'over' && quietTurns === SUDDEN_DEATH_TURNS ? turn : turn - ROUND_TURNS;
  };
  /** Whether this side was paralysed then, and still is in this turn: it is until the next turn of its own is over, which it loses. */
  const isHeldSince = (of: Side, t: number): boolean => (
    vehicles?.[of].paralysis === 'paralysed' && t <= first + (sideIn(first) === of ? ROUND_TURNS : 1)
  );
  /** Whether the side whose turn this was has lost it, as far as is known: then nobody drove in it, and nothing flew. */
  const isLost = (t: number): boolean => lostBy(sideIn(t)) === t || (t > first && isHeldSince(sideIn(t), t));
  /** What was fired in this turn, if anything: undefined when it is not known, as the side may have changed its shell since. */
  const shellIn = (t: number): ShellId | undefined => {
    const [had, has] = [then.loaded[sideIn(t)], loadedOf(state)[sideIn(t)]];
    if (t >= turn - 1 || has.left === had.left) return has.shell;
    return t === first && then.thrown ? had.shell : undefined;
  };
  /** Whether anything can have flown in this turn, so that the other side could dodge: a beam leaves nothing in the air but what a fuel tank throws. */
  const isDodgeOffered = (t: number): boolean => shellIn(t) !== 'beam' || gone.length > 0 || then.broken.length > 0;

  /** Whether this side can have driven in this turn, by what is known of it from then and now. */
  const drives = (of: Side, t: number): boolean => {
    const isOwn = sideIn(t) === of;
    if (t === turn && !(isOwn ? phase !== 'move' || driven : phase === 'flight' || phase === 'over')) return false;
    if (isLost(t) || isHeldSince(of, t) || (!isOwn && !isDodgeOffered(t))) return false;
    // A breakdown is rolled for as its own turn begins, and lasts until the next one.
    if (state[of].brokenDown && t >= (sideIn(turn) === of ? turn : turn - 1)) return false;
    if (!vehicles) return true;
    if (t === first) return mayDrive(vehicles[of], was) && (isOwn ? then.stopped === null : !then.landed);
    return t > first + 1 || isOwn || !vehicles[of].brokenDown;
  };
  /**
   * Whether this side can have come off the ferry in this turn without driving: a Runner that was on its way off, and could not go on, has split
   * since, and its bike is clear of the deck where it stood.
   */
  const slipsOff = (of: Side, t: number): boolean => (
    t === first && was?.side === of && vehicles?.[of].id === 'runner' && state[of].id === 'runnerBike'
      && !isHullOver({ ...vehicles[of], id: 'runnerBike' }, deckAt(ferry, first))
  );

  /** How far it is at least from where this side was to the deck at the pier of its bank; nothing for who was aboard then. */
  const wayOf = (of: Side): number => {
    if (was?.side === of) return 0;
    const start = startOf(of);
    const away = [0, FAR_PIER].filter((place) => bankOf(place) === bankAt(start))
      .flatMap((place) => ferry.places[place].map((cell) => distanceToCell(start.x, start.z, cell % MAP_W, Math.floor(cell / MAP_W))));
    return away.length > 0 ? Math.max(0, Math.min(...away) - Math.max(VEHICLES[start.id].radius, VEHICLES[state[of].id].radius)) : 0;
  };
  /** Those of the tanks that are gone that this side can have touched before it first boarded: those of its bank, no farther off than its energy and the others of them last. */
  const tanksBefore = (of: Side): number[] => {
    const start = startOf(of);
    if (start.energy <= 0) return [];
    const reach = Math.max(fuelReach(start.id), fuelReach(state[of].id));
    const near = gone.filter((cell) => banks[cell] === bankAt(start))
      .map((cell) => ({ cell, away: distanceToCell(start.x, start.z, cell % MAP_W, Math.floor(cell / MAP_W)) - reach })).sort((a, b) => a.away - b.away);
    const missed = near.findIndex(({ away }, i) => away > start.energy + FUEL_ENERGY * i + ROUNDING);
    return near.slice(0, missed < 0 ? near.length : missed).map(({ cell }) => cell);
  };
  /**
   * Those that who is aboard can have touched since it boarded, without ever leaving the deck: in a later turn in which the ferry was at a pier and it
   * could drive, by an end of its hull, wheels or tracks while the hull was still over the deck. What the tank itself takes up is reckoned with on
   * each side as it lies.
   */
  const tanksAboard = (of: Side): number[] => {
    if (!on || on.side !== of || gone.length === 0) return [];
    const ids = [startOf(of).id, state[of].id];
    const reach = Math.max(...ids.map((id) => VEHICLES[id].radius)) + Math.max(...ids.map(footReach));
    const piers = new Set<number>();
    for (let t = Math.max(first, on.since + 1); t <= turn && piers.size < 2; t++) if (isDocked(t) && drives(of, t)) piers.add(placeAt(t)); // both within a course
    return gone.filter((cell) => {
      const { x, z } = middleOf(cell);
      const [[x0, x1], [z0, z1]] = [FUEL_SHAPE.x, FUEL_SHAPE.z];
      return [...piers].some((place) => ferry.places[place].some((one) => {
        const [cx, cz] = [one % MAP_W, Math.floor(one / MAP_W)];
        return trig.hypot(Math.max(cx - x - x1, 0, x + x0 - cx - 1), Math.max(cz - z - z1, 0, z + z0 - cz - 1)) < reach + ROUNDING;
      }));
    });
  };
  const [wayTo, tanksTo] = [{ player: wayOf('player'), computer: wayOf('computer') }, { player: tanksBefore('player'), computer: tanksBefore('computer') }];
  const aboardOf = { player: tanksAboard('player'), computer: tanksAboard('computer') };
  /** Whether it can have driven to the deck at all: without energy it gets nowhere on land, not even to a fuel tank, unless it comes over one as it gets off. */
  const boards = (of: Side, { rode }: Banks): boolean => {
    const { energy } = startOf(of);
    if (was?.side === of) return energy > 0 || gone.length > 0;
    return rode[of] || (energy > 0 && energy + FUEL_ENERGY * tanksTo[of].length >= wayTo[of] - ROUNDING);
  };

  /** All that can come of this once this side has driven, or has only come off, with the ferry at the pier of this bank. */
  const drivenOn = (from: Banks, of: Side, bank: number, mayBoard: boolean): Banks[] => {
    const all = [from];
    if (from.on === of && !from.fresh) all.push({ at: { ...from.at, [of]: bank }, on: null, fresh: false, rode: { ...from.rode, [of]: true } });
    if (!mayBoard) return all;
    return [...all, ...all.filter((way) => way.on === null && way.at[of] === bank && boards(of, way)).map((way) => ({ ...way, at: { ...way.at, [of]: 0 }, on: of, fresh: true }))];
  };
  /** Whether it has no more energy than the way to the deck has left: each block costs at least one point. A fuel tank gives some back, to who stays aboard only one beside a pier. */
  const isPaid = (of: Side, { rode }: Banks): boolean => {
    const [start, v] = [startOf(of), state[of]];
    const wasOn = was?.side === of;
    if (!wasOn && on?.side !== of && bankAt(v) === bankAt(start)) return true; // as far as anybody knows it has not been aboard
    const tanks = stays === of ? aboardOf[of] : wasOn || rode[of] ? gone : [...new Set([...tanksTo[of], ...aboardOf[of]])];
    return start.energy + FUEL_ENERGY * tanks.length - v.energy >= wayTo[of] - ROUNDING;
  };
  const isRight = (way: Banks): boolean => (
    way.on === (on?.side ?? null) && (!on || way.fresh || stays !== null) && SIDES.every((of) => (of === way.on || way.at[of] === bankAt(state[of])) && isPaid(of, way))
  );
  const bankThen = (of: Side) => (was?.side === of ? 0 : bankAt(startOf(of)));
  let ways: Banks[] = [{ at: { player: bankThen('player'), computer: bankThen('computer') }, on: was?.side ?? null, fresh: was?.since === first, rode: { player: false, computer: false } }];
  if (!stays) {
    // From the turn in which one boarded who is still there nobody else can have come aboard.
    const last = on ? on.since : turn;
    if (last < first || last > turn) return false;
    const allBy = first + ALL_COURSES * COURSE_TURNS;
    const spare = COURSE_TURNS * Math.max(0, Math.floor((last - allBy) / COURSE_TURNS) - 1); // the turn may claim to be far off
    for (let t = first; t <= last; t += t === allBy ? 1 + spare : 1) {
      if (t > first) ways = ways.map((way) => ({ ...way, fresh: false }));
      if (!isDocked(t)) continue;
      const bank = bankOf(placeAt(t));
      for (const of of [sideIn(t), otherSide(sideIn(t))]) {
        const mayBoard = drives(of, t);
        if (!mayBoard && !slipsOff(of, t)) continue;
        const distinct = distinctWays(ways.flatMap((way) => drivenOn(way, of, bank, mayBoard)));
        if (!distinct) return false;
        ways = distinct;
      }
    }
  }
  return ways.some(isRight);
}

/** The cells of water that are near enough for a hull at this place to be over them. */
function wetNear({ kind }: Terrain, { x, z }: VehicleState): number[] {
  const wet: number[] = [];
  for (let cz = Math.floor(z) - 2; cz <= Math.floor(z) + 2; cz++) {
    for (let cx = Math.floor(x) - 2; cx <= Math.floor(x) + 2; cx++) {
      if (inMap(cx, cz) && kind[cz * MAP_W + cx] === Block.Water) wet.push(cz * MAP_W + cx);
    }
  }
  return wet;
}

/** What a boat can have come to in one turn of its opening: the points that it had lost as the throw of that was to come, still afloat, and what can have sunk it. */
interface Fate { began: Set<number>; sunk: { bySalvo: boolean; byThrow: boolean } }

/**
 * What the boat of the opening that begins as turn `opens` can have come to in each turn of that, by all that is known `then`: no
 * salvo and no throw takes more off it than its own points, and those that were made by then have done what they do. In the turn of
 * `snapshot` its throw is left out.
 */
function fatesOf(world: GeneratedMap, running: Running<ScheduledBridge>, snapshot: Snapshot, then: Earlier, opens: number): Fate[] {
  const { points, places } = running.bridge.boat;
  const now = snapshot.state.turnNumber;
  const isThere = then.turnNumber >= opens;
  let afloat = new Set([isThere ? then.boat?.lost ?? points : 0]);
  /** Takes one of these numbers of points off it, or none; tells whether that can sink it. */
  const strike = (losses: readonly number[]): boolean => {
    const after = [...afloat].flatMap((lost) => [lost, ...losses.map((loss) => lost + loss)]);
    afloat = new Set(after.filter((lost) => lost < points));
    return after.some((lost) => lost >= points);
  };
  afloat.delete(points);
  return places.map((cells, n) => {
    const turn = opens + n;
    const isPast = turn < then.turnNumber || turn > now;
    const salvos = isPast || turn === then.turnNumber ? 0 : salvosAt(world, cells, snapshot, then, turn);
    const bySalvo = salvos > 0 && strike(Array.from({ length: salvos }, (_, i) => (i + 1) * SHELL_POINTS));
    const began = afloat;
    const byThrow = !isPast && turn < now && strike(pointsIn(turn, snapshot, then));
    return { began, sunk: { bySalvo, byThrow } };
  });
}

/** How many salvos can have struck something on these cells as this turn began: just those that were on their way `then`, or as many as may have been drawn since. */
function salvosAt(world: GeneratedMap, cells: readonly number[], { state }: Snapshot, then: Earlier, turn: number): number {
  const { nextSalvos } = then;
  const drawn = turn - SALVO_TURNS;
  if (nextSalvos && drawn <= then.turnNumber) return salvosOn({ cells }, then, turn);
  if (turn % ROUND_TURNS !== 1) return 0;
  return batteriesIn(world.barrages, state).filter((barrage, i) => (
    drawn >= (nextSalvos?.[i] ?? soonestDraw(barrage)) && salvosOn({ cells }, { salvos: [{ ...barrage, lands: turn, cells: targetsOf(world, barrage, turn) }] }, turn) > 0
  )).length;
}

/**
 * The points that the throw of an earlier turn can have taken, from `then` on, off what it had not reached by then: one of these, or
 * none. It was made with the shell that its side had then, or has now, or with any when it has swapped more than once; the one of
 * the turn before with the shell that its side has now.
 */
function pointsIn(turn: number, { state }: Snapshot, then: Earlier): number[] {
  const side = (state.turnNumber - turn) % ROUND_TURNS === 0 ? state.turn : otherSide(state.turn);
  const { id } = state[side];
  const [was, is] = [then.loaded[side], loadedOf(state)[side]];
  const swaps = was.left - is.left;
  if (turn === then.turnNumber && then.thrown) return !then.spent && then.boat?.lost === then.boatBefore ? [pointsTaken(id, was.shell)] : [];
  if (swaps <= 0) return [pointsTaken(id, was.shell)];
  if (turn === state.turnNumber - 1) return [pointsTaken(id, is.shell)];
  return (swaps === 1 ? [was.shell, is.shell] : (['shell', 'bomb1910'] as const)).map((shell) => pointsTaken(id, shell));
}

/** Whether an opening that had yet to come `then` has come in its time: the third boat to sink cancels it, and it may have been skipped. */
const hasCome = ({ state, skipped = null }: Snapshot, then: Earlier): boolean => state.passage!.sunk < BOATS_MAX && skipped === then.skipped;

/**
 * Whether one that was skipped as this turn began had to be: somebody is on the middle part who can come to rest nowhere. Only
 * until the side whose turn it is has moved, and while nothing that came after it can have moved anybody. When it was
 * skipped tells areOpeningsRight().
 */
function isSkippedRight(world: GeneratedMap, bridge: Drawbridge, now: Terrain, { state, skipped, driven, spans: lost }: Snapshot, then: Earlier, setup: MatchSetup): boolean {
  const { turnNumber, phase } = state;
  if (skipped !== turnNumber || phase !== 'move' || driven || pushedIn(state).length > 0) return true;
  const spans = world.spans!.map((span, i) => ({ ...span, lost: lost[i] }));
  if (bridge.halves.some(({ span }) => spans[span].lost === spans[span].points)) return true; // a salvo may have made it fall since
  if (!SIDES.some((of) => state[of].hp > 0 && isOnMiddle(bridge, spans, state[of]))) return false;
  // What was alight until this turn is known from the one before it, and what the map sends may have made room since.
  if (then.turnNumber !== turnNumber - 1 || !isLeftAlone(world, state)) return true;
  const field = { ...state, terrain: now, spans, cracked: [], burning: [...state.burning, ...then.burning] };
  return landingsOf(field, { ...world, terrain: now }, bridge, startsOf(world, setup.host)) === null;
}

/**
 * Whether the halves of the drawbridge have lost no more since `then` than they can have: nothing in the throws made while
 * they were raised. When all since were, only the salvos that land as the bridge is closed again are left.
 */
function areHalvesSpared(world: GeneratedMap, { halves }: Drawbridge, snapshot: Snapshot, then: Earlier): boolean {
  const { state, spansBefore } = snapshot;
  const { turnNumber: now, passage } = state;
  const came = then.openings.filter(({ opens }) => opens <= then.turnNumber || hasCome(snapshot, then));
  const openings = [...came, ...passage!.openings];
  for (let turn = then.turnNumber + Number(then.spent); turn < now; turn++) if (!openIn({ openings }, turn)) return true;
  const isKnown = then.turnNumber >= now - SALVO_TURNS; // what lands now was drawn by then
  return halves.every(({ span }) => {
    const salvos = openIn(passage!, now) ? 0 : isKnown ? salvosOn(world.spans![span], then, now) : landedIn(world.barrages, state).length;
    return spansBefore[span] <= then.lost[world.buildings.length + span] + salvos * SHELL_POINTS;
  });
}

/**
 * Whether one sequence of draws since `then` has all of this come of it: the opening that lasts since `began`, the one that `comes`,
 * the one that was `skipped`, the next draw, and the boats that have sunk, one in each opening at most and none in one that was
 * skipped. The third of them ends it. See areDrawn(). `hasSunk`: the boat that is there, since `then`.
 */
function areOpeningsRight(
  world: GeneratedMap, running: Running<ScheduledBridge>, snapshot: Snapshot, then: Earlier, hasSunk: boolean, began?: number, comes?: number,
): boolean {
  const { state: { turnNumber: now, phase, passage }, nextOpening: next = null, skipped = null } = snapshot;
  const { sunk } = passage!;
  if ((sunk === BOATS_MAX) !== (next === null) || sunk < then.sunk + Number(hasSunk)) return false;
  // Drawn as every round begins, if at all; a match that ends as a turn begins draws nothing more.
  if (next !== null && (next < now || (next === now && phase !== 'over'))) return false;
  if (skipped !== then.skipped && (skipped === null || skipped <= then.turnNumber || skipped > now)) return false;
  return areDrawn(running, {
    now, known: then.openings.map(({ opens }) => opens), due: then.nextOpening, began, comes, next,
    ...(skipped !== null && skipped !== then.skipped && { skipped }),
  }, sunk - then.sunk, (opens) => (
    opens === began ? hasSunk : fatesOf(world, running, snapshot, then, opens).some(({ sunk: { bySalvo, byThrow } }) => bySalvo || byThrow)
  ));
}

/** This terrain with the slabs that hang by these losses, which a copy does not tell of. */
function roofed({ buildings }: GeneratedMap, now: Terrain, lost: readonly number[]): Terrain {
  const terrain = { ...now };
  renewRoof(terrain, withLosses(buildings, lost));
  return terrain;
}

/**
 * Whether each standing sword is on a cell that holds one, and was there before or can have been thrown since, by a throw some of
 * which has come down. None is where a slab has fallen by the throw of this turn, as that has thrown none after it; one that fell
 * as the turn began may have some on it, and so may one that swords themselves have brought down.
 */
function areSwordsOf(map: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { state, lost, lostBefore } = snapshot;
  const { phase, turn, turnNumber, playerShell, computerShell } = state;
  const isSword = ({ kind }: Obstacle) => kind === 'sword';
  const obstacles = state.obstacles.filter(isSword);
  const world = { terrain: roofed(map, now, lost), ground: map.ground };
  const buried = buriedSince(map, lost, lostBefore);
  if (loadedIn(state) !== 'sword' && obstacles.some(({ cell }) => buried.has(cell))) return false;
  if (!obstacles.every(({ cell }) => holdsSword(world, { x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 }, state.fuel))) return false;
  const turns = turnNumber - then.turnNumber;
  const thrown = (phase === 'flight' || phase === 'over') && loadedIn(state) === 'sword' && (turns > 0 || !then.spent) && downOf(snapshot) > 0;
  const thrownBefore = turns > 0 && !then.spent && (turn === 'player' ? computerShell : playerShell) === 'sword';
  if (turns > 1 || thrown || thrownBefore) return true;
  const stood = new Set(then.obstacles.filter(isSword).map(({ cell }) => cell));
  return obstacles.every(({ cell }) => stood.has(cell));
}

/**
 * Whether a barrage or a track draws `next` when it may, and what it has on its way comes when that may. `due` is the turn of
 * its next draw as it was known at an earlier moment, null when it was not.
 */
function isOnSchedule(
  { rounds, first }: Scheduled, { turnNumber: now, phase }: Snapshot['state'], next: number, comes: number | undefined, due: number | null,
): boolean {
  const [least, most] = rounds.map((n) => n * ROUND_TURNS);
  const follows = (drawn: number) => next >= drawn + least && next <= drawn + most;
  // Drawn as every round begins, if at all; a match that ends as a turn begins draws nothing more.
  if (next % ROUND_TURNS !== 1 || next < now || (next === now && phase !== 'over') || (next > now + most && (first === undefined || next !== due))) return false;
  if (comes !== undefined && (comes % ROUND_TURNS !== 1 || comes <= now || comes > now + SALVO_TURNS || !follows(comes - SALVO_TURNS))) return false;
  if (due === null || next === due) return true;
  if (due > now) return false;
  if (due + SALVO_TURNS <= now) return next >= due + least && (comes === undefined || comes >= due + least + SALVO_TURNS);
  return follows(due) && (comes === undefined || comes === due + SALVO_TURNS);
}

/** Whether these are so many different ones of the cells that a salvo may hit, or all when there are fewer. */
const areDrawnFrom = (targets: readonly number[], { cells: at }: Salvo, shells: number): boolean => (
  at.length === Math.min(shells, targets.length) && new Set(at).size === at.length && at.every((cell) => targets.includes(cell))
);

/**
 * Whether shells aimed at the two sides come down in no more than two places. Nobody but the side whose
 * turn it is has moved since they were aimed until that has fired: by then one of the two places is that of the other side.
 */
function areAimedRight({ turnNumber, phase, computer }: Snapshot['state'], { cells: at, lands }: Salvo): boolean {
  const places = [...new Set(at)];
  if (places.length > 2) return false;
  if (lands !== turnNumber + SALVO_TURNS || (phase !== 'move' && phase !== 'aim')) return true;
  return places.length === 1 || places.includes(cellAt(computer.x, computer.z));
}

/**
 * Whether the salvos on their way are of the barrages of this map that fire in this match, each drawn when it may have been
 * and aimed at cells of its area. Of a barrage that was to draw later than now nothing can have changed since `then`.
 */
function areSalvosOf(world: GeneratedMap, { state, nextSalvos }: Snapshot, then: Earlier): boolean {
  const { turnNumber: now, salvos } = state;
  const running = batteriesIn(world.barrages, state);
  const pending = running.map(({ id }) => salvos.find(({ barrage }) => barrage === id));
  const known = pending.filter((of) => of !== undefined);
  if (nextSalvos.length !== running.length || known.length !== salvos.length || known.some((of, k) => of !== salvos[k])) return false;
  return running.every((barrage, i) => {
    const next = nextSalvos[i];
    const of = pending[i];
    const soonest = soonestDraw(barrage);
    const due = then.nextSalvos ? then.nextSalvos[i] : barrage.first === undefined ? null : soonest;
    if (next < soonest || (of && of.lands < soonest + SALVO_TURNS) || !isOnSchedule(barrage, state, next, of?.lands, due)) return false;
    if (of) {
      if (of.hidden !== barrage.hidden || of.fires !== barrage.fires || (of.aimed === true) !== isAimed(barrage, of.lands)) return false;
      // Where those of helicopters come down tells areHelicoptersOf().
      if (of.aimed ? of.cells.length !== barrage.shells || !areAimedRight(state, of) : !barrage.helicopters && !areDrawnFrom(targetsOf(world, barrage, of.lands), of, barrage.shells)) return false;
    }
    if (due === null || barrage.helicopters) return true;
    const was = then.salvos.find((salvo) => salvo.barrage === barrage.id && salvo.lands > now);
    if (next === due) return JSON.stringify(of) === JSON.stringify(was);
    return due + SALVO_TURNS <= now || of !== undefined || targetsOf(world, barrage, due + SALVO_TURNS).length === 0;
  });
}

/**
 * Whether the train on its way, if there is one, is of a track of this map on which trains run in this match, drawn when it
 * may have been. One that was known `then` is the same until it comes, and each draw has sent one.
 */
function areTrainsOf(world: GeneratedMap, { state, nextTrains }: Snapshot, then: Earlier): boolean {
  const { turnNumber: now, trains: [run] } = state;
  const running = runningIn(world.tracks, state);
  const from = running.findIndex(({ id }) => id === run?.track);
  if (nextTrains.length !== running.length) return false;
  if (run && (from < 0 || run.hidden !== running[from].hidden || run.arrives < earliestRun(running[from]))) return false;
  if (run && run.direction !== (running[from].direction ?? run.direction)) return false;
  const due = then.nextTrains;
  const timely = running.every((track, i) => (
    nextTrains[i] >= earliestDraw(track) && isOnSchedule(track, state, nextTrains[i], i === from ? run.arrives : undefined, due && due[i])
  ));
  if (!timely || !due) return timely;
  const was = then.trains.find(({ arrives }) => arrives > now);
  if (was) return JSON.stringify(run) === JSON.stringify(was);
  if (run) return nextTrains[from] !== due[from];
  return nextTrains.every((next, i) => next === due[i] || due[i] + SALVO_TURNS <= now);
}

/**
 * Whether those that cannot drive have been pushed by a train: it came as this turn began, or as the one before did for the
 * side that has the later turn of the round. Until it moves again such a vehicle is on the track, in the middle of a cell if it was
 * a train; what a tram can have done tells isShovedRight().
 */
function arePushedRight(world: GeneratedMap, snapshot: Snapshot, then: Earlier): boolean {
  const { state, hpLost } = snapshot;
  const { turnNumber: now, phase } = state;
  const dropped = mayHaveDropped(world, lossesOf(snapshot), then.lost); // it may have come ashore since
  const pushed = pushedIn(state);
  const came = now - ((now + 1) % ROUND_TURNS); // the last turn as which began a train can have come
  const mayHaveDriven = (of: Side) => of === 'computer' && (now > came || phase === 'flight' || phase === 'over'); // it may dodge
  if (then.turnNumber >= came) {
    const still = then.pushed.filter((of) => of !== 'player' || now === came);
    return pushed.length === still.length && pushed.every((of) => still.includes(of))
      && (dropped || !runningIn(world.tracks, state).some((of) => rulesOf(of).pushes === 'shove') || pushed.every((of) => (
        mayHaveDriven(of) || isSamePlace(state[of], then.vehicles![of])
      )));
  }
  const known = then.turnNumber >= came - SALVO_TURNS; // it was drawn by then
  const tracks = runningIn(world.tracks, state).filter((of) => (
    rulesOf(of).pushes && came >= earliestRun(of) && (!known || then.trains.some(({ track, arrives }) => track === of.id && arrives === came))
  ));
  const shoves = tracks.filter((of) => rulesOf(of).pushes === 'shove');
  if (known && shoves.length > 0 && !dropped && !isShovedRight(world, snapshot, then, shoves[0], came, mayHaveDriven)) return false;
  if (pushed.length === 0) return true;
  if (came < FIRST_TRAIN || tracks.length === 0 || (now === came ? !hpLost : pushed.includes('player'))) return false;
  return pushed.every((of) => {
    const { x, z } = state[of];
    const isMiddle = x % 1 === 0.5 && z % 1 === 0.5;
    return mayHaveDriven(of) || dropped || tracks.some((track) => (isMiddle || shoves.includes(track)) && isOnTrack(track, { x, z }));
  });
}

const isSamePlace = (a: VehicleState, b: VehicleState): boolean => a.x === b.x && a.z === b.z;

/**
 * Whether the tram that is known to have come over this track as the turn `came` began has left everybody where it can have. By the
 * end of the turn before, when nobody drives any more, that is one place for each of those who were on the track, and all of them are held
 * back; so is a side that had only stopped by then, or could not drive, and it is somewhere on the way that a shove goes. Before that
 * they may have driven. Who is held back stays so until its next turn is over, wherever it dodges to.
 */
function isShovedRight(
  world: GeneratedMap, snapshot: Snapshot, then: Earlier, track: Track, came: number, mayHaveDriven: (of: Side) => boolean,
): boolean {
  const { state } = snapshot;
  const { vehicles, trains, salvos, landed, stopped } = then;
  if (then.turnNumber !== came - 1 || !vehicles) return true;
  const { direction } = trains.find(({ arrives }) => arrives === came)!;
  // What a salvo of the same turn, or a bridge that opens, may have changed before the tram came is not known.
  const isExact = landed && !salvos.some(({ lands }) => lands === came) && !bridgeOf(world, state);
  const terrain = isExact ? roofed(world, then.terrain, then.lost) : then.terrain;
  /** Whether it was by then where the tram found it. */
  const isKnown = (of: Side): boolean => isExact || (!bridgeOf(world, state) && (
    of === 'computer' ? stopped !== null : !mayDrive(vehicles[of]) && state[of].id === vehicles[of].id
  ));
  /**
   * It as it was when `whose` turn it was to be shoved. A Runner that has split since the turn before did so by a fire or the tram,
   * and so before its own shove, as long as nobody has fired since; the other side goes by whether the tram has cost the bike anything.
   */
  const asThen = (of: Side, whose: Side): VehicleState[] => {
    const [was, is] = [vehicles[of], state[of]];
    const split = { ...was, id: is.id };
    if (state.phase !== 'move' && state.phase !== 'aim') return [was, split];
    return [whose !== of && is.hp === is.maxHp && isOnTrack(track, was) ? was : split];
  };
  return SIDES.every((of) => {
    const [was, is] = [vehicles[of], state[of]];
    if (is.hp === 0) return true;
    if (isKnown(of) && (of === 'computer' || state.turnNumber === came) && is.pushed !== isOnTrack(track, was)) return false;
    if (!is.pushed || mayHaveDriven(of)) return true;
    if (!isExact) return !isKnown(of) || isShoveFrom(track, direction, was, is);
    return asThen(of, of).some((v) => asThen(otherSide(of), of).some((other) => {
      const { x, z } = shovedTo({ terrain, ground: world.ground }, v, other, track, direction);
      return x === is.x && z === is.z;
    }));
  });
}

/** Whether a crater has been dug at this cell since, or a deeper one than there was. */
const isDugSince = (then: Terrain, now: Terrain, cell: number): boolean => (
  now.crater[cell] === 1 && (then.crater[cell] !== 1 || now.height[cell] < then.height[cell])
);

/** Whether the map sends nothing in this match that breaks anything: what breaks then is the doing of a side. */
const isLeftAlone = ({ barrages, tracks }: GeneratedMap, state: Snapshot['state']): boolean => (
  landedIn(barrages, state).every(({ fires }) => fires) && !runningIn(tracks, state).some((track) => rulesOf(track).breaks)
);

/** The jets that ran then, and those that have come since: not one that had ended by then. */
const openedSince = ({ hydrants }: Snapshot['state'], then: Earlier): number[] => (
  then.hydrants ? [...then.hydrants.whole, ...then.hydrants.jets.map(({ cell }) => cell)].filter((cell) => !hydrants?.whole.includes(cell)) : []
);

/**
 * Whether each fuel tank lay there before, on ground that no crater was dug in since, or has come down there with a stage, and what they throw and light is of
 * some that no longer do. A tank keeps who broke it and whom it has lit for as long as it has fireballs in the air,
 * and throws no more of those once it is broken. One that has broken since was broken by a side, unless the map can have done
 * it. None is left where the big tree of the map has come down, but under a slab.
 */
function isFuelOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { state, shots, lost } = snapshot;
  const { ground, bigTree } = world;
  const { fuel, turnNumber } = state;
  if (fuelUnderTree({ terrain: roofed(world, now, lost), ground, bigTree }, fuel).length > 0) return false;
  const dropped = tanksSince(world.buildings, lost, then.lost);
  const fellSince = tanksSince(world.buildings, lost, then.lost, true); // and those that a later stage has broken
  const held = heldIn(world, snapshot);
  if (!fuel.every((cell) => dropped.includes(cell) || (then.fuel.includes(cell) && (held.has(cell) || !isDugSince(then.terrain, now, cell))))) return false;
  const broken = new Map(then.broken.map((tank) => [tank.cell, tank]));
  const isStillIn = (lit: readonly Side[]) => (side: Side) => lit.includes(side) || openedSince(state, then).length > 0; // whom a jet has put out is no longer among those that were lit
  if (!shots.fuel.every(({ cell, lit }) => {
    if (then.fuel.includes(cell) || fellSince.includes(cell)) return breakerOf(cell, shots) !== undefined || !isLeftAlone(world, state);
    const was = broken.get(cell);
    return was !== undefined && breakerOf(cell, shots) === was.by && was.lit.every(isStillIn(lit)) && ballsOf(cell, shots).every((id) => was.balls.includes(id));
  })) return false;
  const known = turnNumber === then.turnNumber ? then.fuelLit : [];
  const more = [...then.fuel, ...fellSince].some((cell) => !fuel.includes(cell)) || then.broken.length > 0;
  return known.every(isStillIn(shots.fuelLit)) && shots.fuelLit.every((side) => more || known.includes(side));
}

/**
 * Whether each piece of scenery was there before as the same kind, on ground that since then nothing has dug, buried or set
 * alight, unless a deck holds it over that; a hazard, which is among the obstacles, as any other. As with the tanks, one that is gone may have been driven
 * over, for all that is known without the inputs.
 */
function isSceneryOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { state } = snapshot;
  const held = heldIn(world, snapshot);
  const was = new Map(piecesOf(then).map(({ cell, kind }) => [cell, kind]));
  const lit = new Set(state.burning.map(({ cell }) => cell));
  return piecesOf(state).every(({ cell, kind }) => (
    was.get(cell) === kind && (held.has(cell) || (!lit.has(cell) && !isDugSince(then.terrain, now, cell)
      && (now.kind[cell] !== Block.Rubble || then.terrain.kind[cell] === Block.Rubble)))
  ));
}

/**
 * Whether the animals that each side has harmed are as many as before or more, and no more of them than are gone since: the
 * map breaks some too, and so do who comes ashore from a span that has fallen, or down with a deck, and a drawbridge that opens. Where neither can have been, they are just as
 * many. Before the shot of a turn only the side that drives can have harmed one.
 */
function areHarmedSince(world: GeneratedMap, snapshot: Snapshot, then: Earlier): boolean {
  const { state } = snapshot;
  const animals = (of: Parameters<typeof piecesOf>[0]) => piecesOf(of).filter(({ kind }) => SCENERY[kind].animal).length;
  const more = (of: Side) => state.harmed[of] - then.harmed[of];
  const { phase, turn, turnNumber } = state;
  const shot = turnNumber > then.turnNumber || phase === 'flight' || phase === 'over';
  const [harmed, gone] = [more('player') + more('computer'), animals(then) - animals(state)];
  const bridge = bridgeOf(world, state);
  const byNobody = !isLeftAlone(world, state) || landedIn(world.barrages, state).length > 0 || mayHaveDropped(world, lossesOf(snapshot), then.lost)
    || (bridge !== undefined && firstOpening(bridge, then) <= turnNumber);
  return SIDES.every((of) => more(of) >= 0) && (shot || more(otherSide(turn)) === 0) && (byNobody ? harmed <= gone : harmed === gone);
}

/**
 * How many fireballs can have come down in the turn `lit`, for all that was known `then`: of tanks, and of a Molotov if one
 * may have been thrown, but for what of that is in the air.
 */
function fireballsIn({ buildings }: GeneratedMap, lit: number, snapshot: Snapshot, then: Earlier): number {
  const { state, lost } = snapshot;
  const { turnNumber: now, turn, phase, playerShell, computerShell, fuel } = state;
  const lay = new Set([...then.fuel, ...tanksSince(buildings, lost, then.lost, true)]);
  const tanks = lay.size - fuel.length + then.broken.length;
  const by = (now - lit) % 2 === 0 ? turn : otherSide(turn);
  // A side has the shell that it threw last until its next turn.
  const threw = lit === now ? phase === 'flight' || phase === 'over' : true;
  const molotov = lit < now - 1 || (threw && (by === 'player' ? playerShell : computerShell) === 'molotov');
  const bottles = !molotov || (lit === then.turnNumber && then.spent) ? 0 : state[by].id === 'mangonel' ? PELLETS_MAX : 1;
  return FIREBALLS * tanks + Math.min(FIREBALLS * bottles, lit === now ? downOf(snapshot) : Infinity);
}

/**
 * Whether the ground that is alight is grass, and was so before or can have been lit since, and nothing has put out what was
 * alight but the end of its time, or of the grass, or a hydrant that has burst beside it. It keeps who lit it, unless such water can have put it out
 * and somebody else has lit it anew, and that is a side unless the map can have broken a tank. Who was lit by it stands there still, unless it may have driven since.
 */
function isGroundOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const dropped = mayHaveDropped(world, lossesOf(snapshot), then.lost); // who was lit there may have come ashore since
  const { state, shots } = snapshot;
  const { burning, turn, turnNumber } = state;
  if (!burning.every(({ cell }) => isGrass(now, cell))) return false;
  const opened = openedSince(state, then);
  const burnsOn = (was: BurningCell) => burning.some(({ cell, until }) => cell === was.cell && until >= was.until);
  if (!then.burning.every((was) => was.until <= turnNumber || !isGrass(now, was.cell) || isWetted(opened, was.cell) || burnsOn(was))) return false;
  const fresh = burning.filter(({ cell, until, by }) => !then.burning.some((lit) => lit.cell === cell && lit.until === until && lit.by === by));
  if (!fresh.every(({ cell, until }) => isWetted(opened, cell) || !then.burning.some((was) => was.cell === cell && was.until === until))) return false;
  if (!areFireworksLit(now, snapshot.state, then)) return false;
  const byFireworks = fireworksCheck(world, now, snapshot, then);
  const thrown = fresh.filter((lit) => !byFireworks(lit));
  if (!thrown.every(({ by }) => by !== undefined || !isLeftAlone(world, state))) return false;
  const turns = thrown.map(({ until }) => until - BURNING_TURNS);
  const count = (lit: number) => turns.filter((n) => n === lit).length;
  if (!turns.every((lit) => lit >= then.turnNumber && count(lit) <= fireballsIn(world, lit, snapshot, then))) return false;
  return shots.groundLit.every((of) => {
    const { x, z, deck, pushed } = state[of];
    const mayHaveLeft = of !== turn && pushed && (state.phase === 'flight' || state.phase === 'over');
    const dug = of === turn && !isGrass(now, cellAt(x, z)); // by its own shot, after it stopped there
    return isBurning(state, { x, z, deck }) || mayHaveLeft || dug || dropped;
  });
}

/**
 * Whether the hydrants are those of the map: each is whole on ground that nothing has dug or buried since, as it was before, or has burst
 * by a shot that was made since then, that of this turn by the way that it flew, or by a salvo, and its water rises for its time and no longer. Nothing burns beside that but what was lit this turn.
 */
function areHydrantsOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { state } = snapshot;
  const { hydrants: is, turnNumber, phase, burning } = state;
  const { hydrants: was } = then;
  if (!world.hydrants || !is || !was) return !world.hydrants && !is;
  const { whole, jets } = is;
  const isGone = (cell: number) => isDugSince(then.terrain, now, cell) || now.kind[cell] === Block.Rubble;
  if (!whole.every((cell) => was.whole.includes(cell) && !isGone(cell))) return false;
  const struck = (phase === 'flight' || phase === 'over') && (downOf(snapshot) > 0 || piecesOfThrow(snapshot).some(({ fragment }) => fragment));
  const first = then.turnNumber + Number(then.spent);
  const hasSalvos = landedIn(world.barrages, state).length > 0;
  const before = lossesBefore(snapshot);
  const mayHaveFallen = lossesOf(snapshot).some((lost, i) => lost !== before[i] && (i >= world.buildings.length || world.buildings[i].slabs)); // what falls with a slab or a span, and who is let down by it, nobody can tell
  const isThrown = (cell: number) => struck && (mayHaveFallen || isAltered(then.terrain, now, cell) || mayBurstBy(state[state.turn], loadedIn(state), then.terrain, now, cell));
  const isLaid = (turn: number, cell: number) => hasSalvos && turn > then.turnNumber && (isAltered(then.terrain, now, cell) || mayBurstBySalvo(then, turn, cell));
  const mayBurstIn = (turn: number, cell: number) => (turn >= first && (turn < turnNumber || (turn === turnNumber && isThrown(cell)))) || isLaid(turn, cell);
  if (!jets.every(({ cell, until }) => {
    if (until <= turnNumber || until > turnNumber + JET_TURNS || whole.includes(cell)) return false;
    const known = was.jets.find((jet) => jet.cell === cell);
    return known ? known.until === until : was.whole.includes(cell) && mayBurstIn(until - JET_TURNS, cell);
  })) return false;
  const running = jets.map(({ cell }) => cell);
  if (!was.jets.every(({ cell, until }) => until <= turnNumber || running.includes(cell))) return false;
  if (!was.whole.every((cell) => whole.includes(cell) || running.includes(cell) || first + JET_TURNS <= turnNumber)) return false;
  return burning.every(({ cell, until }) => until === turnNumber + BURNING_TURNS || !isWetted(running, cell))
    && SIDES.every((of) => phase === 'over' || [0, BURN_TURNS].includes(state[of].burnTurnsLeft) || !isSprayed(running, state[of]));
}

/**
 * Whether the fire of a vehicle that burnt before is still of whom it was, unless a jet has run since, wherever that was, or the fire can have
 * burnt out by itself. None is the map's where that sends nothing that lights one or breaks a tank. This only asks what is plausible, and the
 * replay decides: it alone refuses another owner where the water came to nobody, or where burning ground has fed the fire in its last turn.
 */
function areFiresOf(world: GeneratedMap, { state, shots }: Snapshot, then: Earlier): boolean {
  const turns = state.turnNumber - then.turnNumber;
  const isWet = openedSince(state, then).length > 0;
  const byMap = !isLeftAlone(world, state) || landedIn(world.barrages, state).length > 0;
  return SIDES.every((of) => {
    const by = shots.fires?.[of];
    const was = then.vehicles?.[of];
    const isSame = !isWet && was?.id === state[of].id && was.burnTurnsLeft > turns;
    return by === undefined || (isSame ? by === then.fires?.[of] : by !== 'field' || byMap);
  });
}

/** A Runner that had split stays a bike, and it was not lit and put out by a throw that began after that. */
function isSplitSince({ state, shots }: Snapshot, { turnNumber, split, done }: Earlier): boolean {
  return split.every((of) => {
    if (state[of].id !== 'runnerBike') return false;
    const putOut = loadedIn(state) === 'molotov' && shots.throws.flat().includes(of) && isPutOut(state[of]);
    return !putOut || (state.turnNumber === turnNumber && done.includes(of));
  });
}

/**
 * Whether a copy can have come from the match that started like this on this map. `world` is that map as generated, for
 * a caller that has it already; `then` an earlier moment of the match that is known, or else it is the beginning.
 *
 * This looks for what is impossible in the copy; it does not prove that the match came to it. Rolls, places and what a
 * throw has done so far can all be possible and yet not be so. A guest is safe from that by Lockstep.reckonTo(), which
 * reckons the match again from the last moment both had alike. README.md lists every record and what checks it.
 *
 * All of it is reckoned with the digits of the match itself: else what only just fits there might not do so here.
 */
export const isCopyOf = (...copy: Parameters<typeof canBeCopy>): boolean => trig.exactly(() => canBeCopy(...copy));

/** Whether a map has anything that lights the fuse of a 1910 shell and slows it by nothing: scenery, hydrants, or fuel tanks, also those that come down later. */
const hasLighters = ({ scenery, hydrants, fuel, buildings }: GeneratedMap): boolean => (
  fuel.length > 0 || hydrants !== undefined || settled(scenery).scenery.length > 0 || buildings.some(({ drop = [] }) => drop.some(({ tanks }) => tanks.length > 0))
);

function canBeCopy(snapshot: Snapshot, setup: MatchSetup, map: MapId, world?: GeneratedMap, then?: Snapshot): boolean {
  const { state } = snapshot;
  const { player, computer, playerShell, computerShell, shellChangesLeft, computerChangesLeft = 0, turn } = state;
  if (state.map !== map
    || !isVehicleOf(setup.player.vehicle, player.id) || !isVehicleOf(setup.computer.vehicle, computer.id)
    || !isShellOf(setup.player.shell, playerShell, shellChangesLeft)
    || !isShellOf(setup.computer.shell, computerShell, computerChangesLeft)
    || !throwOf(snapshot).projectiles.every((p) => p.owner === turn && p.shell === loadedIn(state))) return false; // no swap while a shot is in the air
  const whole = world ?? mapOf(setup);
  const hasSlabs = whole.terrain.roof !== undefined || whole.buildings.some(({ slabs }) => slabs);
  if (!throwOf(snapshot).payloads.every(({ track }) => !track || isBombRight(track, hasSlabs, hasLighters(whole)))) return false;
  const earlier = then ? earlierOf(then) : beginningOf(whole, setup);
  if (!areWrecksFew(state, earlier)) return false;
  const now = unpacked(snapshot.terrain);
  return areBuildingsOf(whole, now, snapshot, earlier, setup) && areSpansOf(whole, now, snapshot) && isPassageOf(whole, now, snapshot, earlier, setup)
    && isFerryOf(whole, now, snapshot, earlier, setup) && areBargesOf(whole, now, snapshot, earlier, setup) && areHelicoptersRight(whole, now, snapshot, earlier)
    && isDamagedSince(whole, now, snapshot, earlier) && areLevelsOf(whole, now, snapshot) && isCrushedRight(whole, snapshot, earlier) && areHeldRight(whole, now, snapshot, earlier) && isStillSince(snapshot, earlier)
    && isTerrainOf(whole, now, snapshot, earlier) && areSwordsOf(whole, now, snapshot, earlier)
    && areSalvosOf(whole, snapshot, earlier) && areTrainsOf(whole, snapshot, earlier) && areSpellsOf(whole, snapshot, earlier.spells, isOnSchedule) && arePushedRight(whole, snapshot, earlier)
    && isFuelOf(whole, now, snapshot, earlier) && isSceneryOf(whole, now, snapshot, earlier) && areHarmedSince(whole, snapshot, earlier) && isGroundOf(whole, now, snapshot, earlier) && areHydrantsOf(whole, now, snapshot, earlier) && areFiresOf(whole, snapshot, earlier) && isSplitSince(snapshot, earlier);
}

const MESSAGES: Record<Message['t'], Record<string, Check>> = {
  hello: { build: text },
  ready: { m: count, vehicle: orRandom(choosable), shell: orRandom(shell), all: maybe(oneOf(true)) },
  lobby: { m: count },
  map: { map: orNull(oneOf(...MAP_IDS)) },
  start: {
    m: count, seed: count, map: maybe(oneOf(...MAP_IDS)), host: side, delay: (v) => count(v) && (v as number) <= 60,
    player: pick, computer: pick, all: maybe(oneOf(true)), seeded: maybe(oneOf(true)),
  },
  in: { m: count, n: count, i: list(tickInput, BATCH_MAX) },
  hash: { m: count, n: count, h: count, e: count, end: maybe(bool) },
  snap: { m: count, n: count, e: count, s: snapshot },
  away: { on: bool },
  bye: { why: oneOf('left', 'lost', 'version') },
};

const FULL_TURN = 2 * Math.PI;

/**
 * An aim as the controls can make it, the yaw between -PI and PI. Both devices have to reckon with the
 * same digits, so this uses only what every engine rounds alike, and does nothing the second time.
 */
export function boundAim(yaw: number, pitch: number): [yaw: number, pitch: number] {
  const rest = yaw % FULL_TURN;
  const turned = rest > Math.PI ? rest - FULL_TURN : rest < -Math.PI ? rest + FULL_TURN : rest;
  return [turned + 0, Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch))]; // JSON knows no -0
}

const boundAct = (a: Act): Act => (typeof a === 'object' && 'aim' in a ? { aim: boundAim(...a.aim) } : a);

/**
 * What a message with a copy of the host's match says of itself, null for any other message. Nothing of the copy is looked at, as readMessage()
 * does, and that takes long: so one that nobody waits for can be refused before.
 */
export function headOfCopy(data: unknown): { m: number; n: number; e: number } | null {
  if (typeof data !== 'object' || data === null) return null;
  const { v, t, m, n, e } = data as Record<string, unknown>;
  return v === PROTOCOL && t === 'snap' && count(m) && count(n) && count(e) ? { m: m as number, n: n as number, e: e as number } : null;
}

/** The message, 'version' when it is from another protocol, or null when it is not a valid one. */
export function readMessage(data: unknown): Message | 'version' | null {
  if (typeof data !== 'object' || data === null) return null;
  const { v, ...message } = data as Record<string, unknown>;
  if (v !== PROTOCOL) return Number.isSafeInteger(v) ? 'version' : null;
  const { t, ...fields } = message;
  if (typeof t !== 'string' || !Object.hasOwn(MESSAGES, t)) return null;
  if (!shape(MESSAGES[t as Message['t']])(fields)) return null;
  const read = message as Message;
  if (read.t !== 'in') return read;
  return { ...read, i: read.i.map((input) => (input.acts ? { ...input, acts: input.acts.map(boundAct) } : input)) };
}
