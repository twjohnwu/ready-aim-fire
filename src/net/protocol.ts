// The messages two devices exchange, and the check of what the other one sends: it is not trusted.
import {
  Block, MAP_D, MAP_W, PITCH_MAX, PITCH_MIN, SUDDEN_DEATH_TURNS,
  type Boat, type BurningCell, type Drawbridge, type MapId, type Obstacle, type Opening, type Phase, type Salvo, type Scenery, type ShellId, type Side, type Span, type Terrain,
  type TrainRun,
  type VehicleId, type VehicleState,
} from '../contract';
import { type DuelConfig, mapOfDuel, SHELLS, VEHICLES, type Snapshot } from '../sim';
import { ROUND_TURNS, type Running, runningIn, SALVO_TURNS, type Scheduled, targetsOf } from '../sim/barrage';
import { distanceTo } from '../sim/bite';
import { BURNING_TURNS, isBurning, isGrass } from '../sim/burning';
import { BUILDING_POINTS, isLeftOf, isWornFrom, pointsTaken, SHELL_POINTS, SPLIT_BOMB_POINTS } from '../sim/collapse';
import { BURN_TURNS, killChance, MAX_BURN_STACKS, otherSide, SHIELD_COOLDOWN } from '../sim/damage';
import { BOATS_MAX, columnsOf, isAfloat, isOnMiddle, landingsOf, openIn } from '../sim/drawbridge';
import { OPEN_TURNS, type ScheduledBridge } from '../sim/bridgeplan';
import { fuelUnderTree } from '../sim/fuel';
import { BEAM_COOLDOWN, SETTLE_TIME, SHELL_CHANGES } from '../sim/match';
import { BOMB_FUSE, FIREBALLS, holdsSword, isOneThrow, mayHaveReached, PELLETS_MAX, SHOTS_MAX, thrownWith } from '../sim/projectile';
import { isHazard, SCENERY } from '../sim/kinds';
import { SPAN_POINTS_MAX } from '../sim/maps/builder';
import { piecesOf, settled } from '../sim/scenery';
import { isOnWater } from '../sim/span';
import { CELL_MAX, isPacked, type PackedTerrain, unpackTerrain } from '../sim/snapshot';
import { type Building, cellAt, type GeneratedMap, MAP_IDS, MEDIUM_CRATER_RADIUS, SMALL_CRATER_RADIUS, startsOf } from '../sim/terrain';
import { FIRST_TRAIN, isOnTrack } from '../sim/train';
import { HAS_SHIELD, START_ENERGY } from '../sim/vehicle';
import type { Wish } from './draw';
import { areDrawn } from './openings';

/** Goes up whenever a message changes. Every message carries it as `v`. */
export const PROTOCOL = 4;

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
const SPEED_MAX = 100; // blocks / s along one axis: a fireball thrown down from the tallest roof stays below
const TURN_MAX = 1e6; // radians: a hull turning on the spot adds up without end, but not to this
const FUSE_LAG = 0.02; // s, a little over the one tick a 1910 shell's track may be ahead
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
const shell = keyOf(SHELLS);
const vehicle = keyOf(VEHICLES);
const choosable: Check = (v) => vehicle(v) && VEHICLES[v as VehicleId].selectable;
const place = shape({ x: within(-FAR, MAP_W + FAR), y: within(-1, FAR), z: within(-FAR, MAP_D + FAR) });
const speed = within(-SPEED_MAX, SPEED_MAX);
const velocity = shape({ x: speed, y: speed, z: speed });
const fuse = within(-ROUNDING, BOMB_FUSE);
/** What of the scenery is among the obstacles, and all the rest of it. */
const hazard: Check = (v) => typeof v === 'string' && isHazard(v);
const harmless: Check = (v) => keyOf(SCENERY)(v) && !hazard(v);
const obstacle = shape({ kind: (v) => v === 'sword' || hazard(v), cell: upTo(CELLS - 1) });
/** At most one for each cell, and in the order of the cells: the rules look them up by it. */
const obstacles: Check = (v) => list(obstacle, CELLS)(v)
  && (v as Obstacle[]).every(({ cell }, i, all) => i === 0 || all[i - 1].cell < cell);
/** Cells, or places in the list of the buildings, of which each has a cell of its own: each once and in order. */
const places: Check = (v) => list(count, CELLS)(v) && (v as number[]).every((n, i, all) => i === 0 || all[i - 1] < n);
const cells: Check = (v) => places(v) && (v as number[]).every((cell) => cell < CELLS);
const burningCells: Check = (v) => list(shape({ cell: upTo(CELLS - 1), until: upTo(MANY), by: maybe(side) }), CELLS)(v)
  && cells((v as BurningCell[]).map(({ cell }) => cell));
const sceneryPieces: Check = (v) => list(shape({ kind: harmless, cell: upTo(CELLS - 1) }), CELLS)(v)
  && cells((v as Scenery[]).map(({ cell }) => cell));
const salvo = shape({
  barrage: text, cells, lands: upTo(MANY), hidden: bool,
});
const train = shape({ track: text, direction: oneOf(1, -1), arrives: upTo(MANY), hidden: bool });
const passage = shape({
  openings: list(shape({ opens: upTo(MANY), hidden: bool }), 2),
  boat: orNull(shape({ cells, lost: upTo(SPAN_POINTS_MAX) })), sunk: upTo(BOATS_MAX),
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
  paralysis: orNull(oneOf('paralysed', 'immune')),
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

const snapshotShape = shape({
  terrain: shape({ height: packed(CELL_MAX), kind: packed(BLOCK_MAX), crater: packed(1) }),
  state: shape({
    map: oneOf(...MAP_IDS), player: vehicleState('player'), computer: vehicleState('computer'), turn: side,
    phase: oneOf(...(['move', 'aim', 'flight', 'over'] satisfies Phase[])), turnNumber: upTo(MANY),
    projectiles: list(shape({
      id: upTo(MANY), owner: side, shell, pos: place, vel: velocity, proc: bool, fuse, rolling: bool, fragment: bool,
    }), FLYING_MAX),
    obstacles, salvos: list(salvo), trains: list(train, 1), fuel: cells, burning: burningCells,
    scenery: sceneryPieces, passage: maybe(passage),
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
    payloads: list(shape({
      id: upTo(MANY), damage: num, throw: maybe(count), fuel: maybe(count), by: maybe(side), missed: maybe(oneOf(true)), whole: maybe(oneOf(true)),
      track: maybe(shape({ body: shape({ pos: place, vel: velocity, fuse, rolling: bool }), from: place })),
    }), FLYING_MAX),
  }),
  collapsed: places, lost: list(upTo(BUILDING_POINTS), CELLS), lostBefore: list(upTo(BUILDING_POINTS), CELLS),
  spans: list(upTo(SPAN_POINTS_MAX), CELLS), spansBefore: list(upTo(SPAN_POINTS_MAX), CELLS),
  nextSalvos: list(upTo(MANY)), nextTrains: list(upTo(MANY)),
  nextOpening: maybe(orNull(upTo(MANY))), boatBefore: maybe(upTo(SPAN_POINTS_MAX)), skipped: maybe(orNull(upTo(MANY))),
});

/** There is a winner exactly when the match is over, and by the HP it is that one. */
function isDecidedRight({ player, computer, phase, winner, turn, quietTurns }: Snapshot['state']): boolean {
  if (phase !== 'over') return winner === null && player.hp > 0 && computer.hp > 0 && quietTurns < SUDDEN_DEATH_TURNS;
  if (winner === null) return false;
  const won = winner === 'player' ? player.hp : computer.hp;
  const lost = winner === 'player' ? computer.hp : player.hp;
  if (lost === 0) return won > 0 || winner === turn;
  return quietTurns === SUDDEN_DEATH_TURNS && lost - won < ROUNDING;
}

/** What there is of the throw of this turn: all in the air, and all that is kept of it, but what fuel tanks have thrown. */
function throwOf({ state: { projectiles }, shots }: Snapshot) {
  const payloads = shots.payloads.filter(({ fuel }) => fuel === undefined);
  const others = new Set(shots.payloads.flatMap(({ id, fuel }) => (fuel === undefined ? [] : [id])));
  return { payloads, projectiles: projectiles.filter(({ id }) => !others.has(id)) };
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
  const pieces = projectiles.map((p) => ({
    fragment: p.fragment, whole: kept.get(p.id)?.whole === true, damage: kept.get(p.id)?.damage ?? 0,
  }));
  if (!isOneThrow(id, first.shell, pieces)) return false;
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
    return payload.track !== undefined && Math.abs(p.fuse - payload.track.body.fuse) <= FUSE_LAG;
  });
}

/** The shell of the side whose turn it is. */
const loadedIn = ({ turn, playerShell, computerShell }: Snapshot['state']): ShellId => (
  turn === 'player' ? playerShell : computerShell
);

/** Whether a building that had lost `before`, or a span that has `most`, can have lost `now` to one throw that takes so many points, or to none. */
const isShare = (before: number, now: number, points: number, most = BUILDING_POINTS): boolean => (
  now === before || now === Math.min(most, before + points)
);

/** What the buildings and, after them, the spans have lost, as `struck` counts them. */
const lossesOf = ({ lost, spans }: Snapshot): number[] => [...lost, ...spans];
const lossesBefore = ({ lostBefore, spansBefore }: Snapshot): number[] => [...lostBefore, ...spansBefore];

/**
 * A building is down exactly when it has no points left. What it has lost since the turn began is the share of this
 * turn's throw, and while that is in the air it has reached just the buildings that lost any. So it is with the spans and
 * the boat after them, but how many points one starts with only the map tells.
 */
function areBuildingsRight(snapshot: Snapshot): boolean {
  const { state, shots: { throws, struck }, collapsed, lost, lostBefore, spans, spansBefore } = snapshot;
  const { payloads } = throwOf(snapshot);
  const down = lost.flatMap((points, i) => (points === BUILDING_POINTS ? [i] : []));
  if (down.length !== collapsed.length || down.some((i, k) => collapsed[k] !== i)) return false;
  if (struck.length !== throws.length || lostBefore.length !== lost.length || spansBefore.length !== spans.length) return false;
  const { id } = state[state.turn];
  const loaded = loadedIn(state);
  const points = state.phase === 'flight' || state.phase === 'over' ? pointsTaken(id, loaded) : 0;
  if (!lost.every((now, i) => isShare(lostBefore[i], now, points))) return false;
  if (!spans.every((now, i) => now >= spansBefore[i] && now <= spansBefore[i] + points)) return false;
  if (!state.passage?.boat && (snapshot.boatBefore ?? 0) > 0) return false; // or it would have lost points, and be among those reached
  if (throws.length === 0) return true;
  const reached = struck.flat();
  const before = [...lossesBefore(snapshot), snapshot.boatBefore ?? 0];
  const damaged = [...lossesOf(snapshot), state.passage?.boat?.lost ?? 0].flatMap((now, i) => (now !== before[i] ? [i] : []));
  if (reached.length !== damaged.length || damaged.some((i, k) => reached[k] !== i)) return false;
  if (reached.length === 0) return true;
  // A single shot is gone as it comes down: only the pellets of a Mangonel fly on after one of them has.
  if (id !== 'mangonel') return false;
  // The bombs all go off in the same tick, whoever has lost by the first of them.
  if (loaded === 'bomb1910') return false;
  const [{ damage }] = payloads;
  return payloads.every((p) => p.damage === damage) && payloads.length < thrownWith(id, loaded, damage);
}

const snapshot: Check = (v) => (
  snapshotShape(v) && isDecidedRight((v as Snapshot).state) && areShotsWhole(v as Snapshot) && isGroundRight(v as Snapshot)
    && areBuildingsRight(v as Snapshot)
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
  /** The shell of each side and the swaps that it had left; and whether the throw of that turn was made. */
  loaded: Record<Side, { shell: ShellId; left: number }>;
  thrown: boolean;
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
    trains: state.trains, nextTrains, pushed: pushedIn(state),
    split: SIDES.filter((of) => state[of].id === 'runnerBike'), done: shots.throws.flat(),
    fuel: state.fuel, fuelLit: shots.fuelLit,
    broken: shots.fuel.map(({ cell, lit }) => ({ cell, lit, balls: ballsOf(cell, shots), by: breakerOf(cell, shots) })),
    burning: state.burning, scenery: state.scenery, harmed: state.harmed, openings, nextOpening, boat, boatBefore, sunk, skipped,
    loaded: loadedOf(state), thrown: state.phase === 'flight' || state.phase === 'over',
  };
}

const beginningOf = ({ terrain, buildings, fuel, scenery: laid, spans = [] }: GeneratedMap, { player, computer }: MatchSetup): Earlier => {
  const none = [...buildings, ...spans].map(() => 0);
  const { scenery, obstacles } = settled(laid);
  return {
    turnNumber: 1, spent: false, lost: none, lostBefore: none, terrain, obstacles, salvos: [], nextSalvos: null, split: [], done: [],
    trains: [], nextTrains: null, pushed: [],
    fuel, broken: [], fuelLit: [], burning: [], scenery, harmed: { player: 0, computer: 0 },
    openings: [], boat: null, boatBefore: 0, sunk: 0, skipped: null, thrown: false,
    loaded: { player: { shell: player.shell, left: SHELL_CHANGES }, computer: { shell: computer.shell, left: SHELL_CHANGES } },
  };
};

/** How many of the salvos that landed as this turn began can have struck a building or a span, for all that was known `then`. */
const salvosOn = ({ cells }: { cells: readonly number[] }, { salvos }: { salvos: readonly { lands: number; cells: readonly number[] }[] }, turnNumber: number): number => salvos.filter((salvo) => (
  salvo.lands === turnNumber
    && salvo.cells.some((at) => cells.some((cell) => distanceTo(cell, [(at % MAP_W) + 0.5, Math.floor(at / MAP_W) + 0.5]) <= SMALL_CRATER_RADIUS))
)).length;

/**
 * The radii that the bite of a building can have been made with. The points that it took tell which, and they are known
 * when it was made this turn, in the turn of `then` with no salvo of the map since, or after the building had cracked.
 */
function radiiOf(i: number, building: Building, { state, lostBefore }: Snapshot, then: Earlier, setup: MatchSetup): number[] {
  if (setup.player.vehicle !== 'mangonel' && setup.computer.vehicle !== 'mangonel') return [SMALL_CRATER_RADIUS];
  const bitten = BUILDING_POINTS - 1;
  const had = lostBefore[i] < bitten ? lostBefore[i] : then.lost[i];
  const known = lostBefore[i] < bitten || had === bitten - 1
    || (had < bitten && state.turnNumber <= then.turnNumber + 1 && salvosOn(building, then, state.turnNumber) === 0);
  if (!known) return [SMALL_CRATER_RADIUS, MEDIUM_CRATER_RADIUS];
  return [bitten - had === SPLIT_BOMB_POINTS ? MEDIUM_CRATER_RADIUS : SMALL_CRATER_RADIUS];
}

/**
 * Whether all buildings of the map are there, each with the damage that the points it has lost stand for, and those that
 * the throw in the air has reached on its way.
 */
function areBuildingsOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier, setup: MatchSetup): boolean {
  const { state, lost, shots } = snapshot;
  const { buildings, spans = [] } = world;
  if (lost.length !== buildings.length || snapshot.spans.length !== spans.length) return false;
  const down = sunkIn(world, snapshot);
  const moved = fallenSince(world, lossesOf(snapshot), lossesBefore(snapshot)).length > 0; // the shooter too may have come ashore
  return buildings.every((building, i) => (
    down.has(building.cells[0]) || isLeftOf(world, building, lost[i], now, radiiOf(i, building, snapshot, then, setup))
  ))
    // A 1910 bomb bounces and rolls, and none is in the air by then.
    && (loadedIn(state) === 'bomb1910' || moved || shots.struck.flat().every((i) => (
      mayHaveReached(state[state.turn], throwOf(snapshot).projectiles, [...buildings, ...spans, ...(state.passage?.boat ? [state.passage.boat] : [])][i].cells, SMALL_CRATER_RADIUS)
    )));
}

/** The spans that have no points left by these losses, and had some by the earlier ones. */
const fallenSince = ({ buildings, spans = [] }: GeneratedMap, now: readonly number[], then: readonly number[]): Span[] => (
  spans.filter(({ points }, i) => now[buildings.length + i] === points && then[buildings.length + i] < points)
);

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
function isDamagedSince({ buildings, spans = [] }: GeneratedMap, snapshot: Snapshot, then: Earlier): boolean {
  const { state } = snapshot;
  const [lost, lostBefore] = [lossesOf(snapshot), lossesBefore(snapshot)];
  const parts = [...buildings, ...spans];
  const mostOf = (i: number) => (i < buildings.length ? BUILDING_POINTS : spans[i - buildings.length].points);
  const { turnNumber: turn, lost: had, lostBefore: first, spent } = then;
  const { turnNumber } = state;
  const thrown = pointsTaken(state[state.turn].id, loadedIn(state));
  if (!lost.every((n, i) => isShare(lostBefore[i], n, thrown, mostOf(i)))) return false;
  if (turnNumber < turn) return false;
  if (turnNumber === turn) return lostBefore.every((n, i) => n === first[i]) && lost.every((n, i) => (spent ? n === had[i] : n >= had[i]));
  if (turnNumber > turn + 1) return lostBefore.every((n, i) => n >= had[i]);
  // Only the throw of that turn lies between, and the salvos that landed after it. The side that threw still has the same shell.
  const { turn: side, player, computer, playerShell, computerShell } = state;
  const points = side === 'player' ? pointsTaken(computer.id, computerShell) : pointsTaken(player.id, playerShell);
  return lostBefore.every((n, i) => {
    if (n < had[i]) return false;
    const most = n === had[i] ? 0 : salvosOn(parts[i], then, turnNumber);
    for (let salvos = 0; salvos <= most; salvos++) {
      const before = Math.min(mostOf(i), had[i] + salvos * SHELL_POINTS); // in either order it comes to the same
      if (n === before || (!spent && had[i] === first[i] && isShare(before, n, points, mostOf(i)))) return true;
    }
    return false;
  });
}

/** Whether the ground, the trees and the buildings can have come of what they were: see isWornFrom(). */
function isTerrainOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const { lost } = snapshot;
  const struck = world.buildings.flatMap(({ cells }, i) => (lost[i] > then.lost[i] && lost[i] >= BUILDING_POINTS - 1 ? cells : []));
  const sunk = fallenSince(world, lossesOf(snapshot), then.lost).flatMap(({ cells }) => cells);
  return isWornFrom(world, then.terrain, now, new Set(struck), new Set(sunk), movingIn(world, snapshot.state));
}

/** The drawbridge of this map, if it opens in this match. */
const bridgeOf = ({ drawbridge }: GeneratedMap, state: Snapshot['state']) => runningIn(drawbridge ? [drawbridge] : [], state).at(0);

/** The cells of its middle part and of the lane of its boats. */
function movingIn(world: GeneratedMap, state: Snapshot['state']): Set<number> {
  const running = bridgeOf(world, state);
  if (!running) return new Set();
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
  return runningIn(world.barrages, state).filter((barrage, i) => (
    (!nextSalvos || drawn >= nextSalvos[i]) && salvosOn({ cells }, { salvos: [{ lands: turn, cells: targetsOf(world, barrage, turn) }] }, turn) > 0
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
    const salvos = openIn(passage!, now) ? 0 : isKnown ? salvosOn(world.spans![span], then, now) : runningIn(world.barrages, state).length;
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

/** Whether each standing sword is on a cell that holds one, and was there before or can have been thrown since. */
function areSwordsOf({ ground }: GeneratedMap, now: Terrain, { state }: Snapshot, then: Earlier): boolean {
  const { phase, turn, turnNumber, playerShell, computerShell } = state;
  const isSword = ({ kind }: Obstacle) => kind === 'sword';
  const obstacles = state.obstacles.filter(isSword);
  const world = { terrain: now, ground };
  if (!obstacles.every(({ cell }) => holdsSword(world, { x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 }))) return false;
  const turns = turnNumber - then.turnNumber;
  const thrown = (phase === 'flight' || phase === 'over') && loadedIn(state) === 'sword' && (turns > 0 || !then.spent);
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
  { rounds }: Scheduled, { turnNumber: now, phase }: Snapshot['state'], next: number, comes: number | undefined, due: number | null,
): boolean {
  const [least, most] = rounds.map((n) => n * ROUND_TURNS);
  const follows = (drawn: number) => next >= drawn + least && next <= drawn + most;
  // Drawn as every round begins, if at all; a match that ends as a turn begins draws nothing more.
  if (next % ROUND_TURNS !== 1 || next < now || (next === now && phase !== 'over') || next > now + most) return false;
  if (comes !== undefined && (comes % ROUND_TURNS !== 1 || comes <= now || comes > now + SALVO_TURNS || !follows(comes - SALVO_TURNS))) return false;
  if (due === null || next === due) return true;
  if (due > now) return false;
  if (due + SALVO_TURNS <= now) return next >= due + least && (comes === undefined || comes >= due + least + SALVO_TURNS);
  return follows(due) && (comes === undefined || comes === due + SALVO_TURNS);
}

/**
 * Whether the salvos on their way are of the barrages of this map that fire in this match, each drawn when it may have been
 * and aimed at cells of its area. Of a barrage that was to draw later than now nothing can have changed since `then`.
 */
function areSalvosOf(world: GeneratedMap, { state, nextSalvos }: Snapshot, then: Earlier): boolean {
  const { turnNumber: now, salvos } = state;
  const running = runningIn(world.barrages, state);
  const pending = running.map(({ id }) => salvos.find(({ barrage }) => barrage === id));
  const known = pending.filter((of) => of !== undefined);
  if (nextSalvos.length !== running.length || known.length !== salvos.length || known.some((of, k) => of !== salvos[k])) return false;
  return running.every((barrage, i) => {
    const next = nextSalvos[i];
    const of = pending[i];
    const due = then.nextSalvos ? then.nextSalvos[i] : null;
    if (!isOnSchedule(barrage, state, next, of?.lands, due)) return false;
    if (of) {
      const targets = targetsOf(world, barrage, of.lands);
      if (of.hidden !== barrage.hidden || of.cells.length !== Math.min(barrage.shells, targets.length) || !of.cells.every((cell) => targets.includes(cell))) return false;
    }
    if (due === null) return true;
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
  if (run && (from < 0 || run.hidden !== running[from].hidden || run.arrives < FIRST_TRAIN)) return false;
  const due = then.nextTrains;
  const timely = running.every((track, i) => (
    nextTrains[i] >= FIRST_TRAIN - SALVO_TURNS && isOnSchedule(track, state, nextTrains[i], i === from ? run.arrives : undefined, due && due[i])
  ));
  if (!timely || !due) return timely;
  const was = then.trains.find(({ arrives }) => arrives > now);
  if (was) return JSON.stringify(run) === JSON.stringify(was);
  if (run) return nextTrains[from] !== due[from];
  return nextTrains.every((next, i) => next === due[i] || due[i] + SALVO_TURNS <= now);
}

/**
 * Whether those that cannot drive have been pushed by a train: it came as this turn began, or as the one before did for the
 * side that has the later turn of the round. Until it moves again such a vehicle is on the track, in the middle of a cell.
 */
function arePushedRight(world: GeneratedMap, snapshot: Snapshot, then: Earlier): boolean {
  const { state, hpLost } = snapshot;
  const { turnNumber: now, phase } = state;
  const dropped = fallenSince(world, lossesOf(snapshot), then.lost).length > 0; // it may have come ashore since
  const pushed = pushedIn(state);
  const came = now - ((now + 1) % ROUND_TURNS); // the last turn as which began a train can have come
  if (then.turnNumber >= came) {
    const still = then.pushed.filter((of) => of !== 'player' || now === came);
    return pushed.length === still.length && pushed.every((of) => still.includes(of));
  }
  if (pushed.length === 0) return true;
  const known = then.turnNumber >= came - SALVO_TURNS; // it was drawn by then
  const tracks = runningIn(world.tracks, state)
    .filter(({ id }) => !known || then.trains.some(({ track, arrives }) => track === id && arrives === came));
  if (came < FIRST_TRAIN || tracks.length === 0 || (now === came ? !hpLost : pushed.includes('player'))) return false;
  return pushed.every((of) => {
    const { x, z } = state[of];
    const mayHaveDriven = of === 'computer' && (now > came || phase === 'flight' || phase === 'over'); // it may dodge
    return mayHaveDriven || dropped || (x % 1 === 0.5 && z % 1 === 0.5 && tracks.some((track) => isOnTrack(track, { x, z })));
  });
}

/** Whether a crater has been dug at this cell since, or a deeper one than there was. */
const isDugSince = (then: Terrain, now: Terrain, cell: number): boolean => (
  now.crater[cell] === 1 && (then.crater[cell] !== 1 || now.height[cell] < then.height[cell])
);

/** Whether the map sends nothing in this match: what breaks then is the doing of a side. */
const isLeftAlone = ({ barrages, tracks }: GeneratedMap, state: Snapshot['state']): boolean => (
  runningIn(barrages, state).length === 0 && runningIn(tracks, state).length === 0
);

/**
 * Whether each fuel tank lay there before, on ground that no crater was dug in since, and what they throw and light is of
 * some that no longer do. A tank keeps who broke it and whom it has lit for as long as it has fireballs in the air,
 * and throws no more of those once it is broken. One that has broken since was broken by a side, unless the map can have done
 * it. None is left where the big tree of the map has come down.
 */
function isFuelOf(world: GeneratedMap, now: Terrain, { state, shots }: Snapshot, then: Earlier): boolean {
  const { ground, bigTree } = world;
  const { fuel, turnNumber } = state;
  if (fuelUnderTree({ terrain: now, ground, bigTree }, fuel).length > 0) return false;
  if (!fuel.every((cell) => then.fuel.includes(cell) && !isDugSince(then.terrain, now, cell))) return false;
  const broken = new Map(then.broken.map((tank) => [tank.cell, tank]));
  if (!shots.fuel.every(({ cell, lit }) => {
    if (then.fuel.includes(cell)) return breakerOf(cell, shots) !== undefined || !isLeftAlone(world, state);
    const was = broken.get(cell);
    return was !== undefined && breakerOf(cell, shots) === was.by && was.lit.every((side) => lit.includes(side)) && ballsOf(cell, shots).every((id) => was.balls.includes(id));
  })) return false;
  const known = turnNumber === then.turnNumber ? then.fuelLit : [];
  const more = then.fuel.length > fuel.length || then.broken.length > 0;
  return known.every((side) => shots.fuelLit.includes(side)) && shots.fuelLit.every((side) => more || known.includes(side));
}

/**
 * Whether each piece of scenery was there before as the same kind, on ground that since then nothing has dug, buried or set
 * alight; a hazard, which is among the obstacles, as any other. As with the tanks, one that is gone may have been driven
 * over, for all that is known without the inputs.
 */
function isSceneryOf(now: Terrain, { state }: Snapshot, then: Earlier): boolean {
  const was = new Map(piecesOf(then).map(({ cell, kind }) => [cell, kind]));
  const lit = new Set(state.burning.map(({ cell }) => cell));
  return piecesOf(state).every(({ cell, kind }) => (
    was.get(cell) === kind && !lit.has(cell) && !isDugSince(then.terrain, now, cell)
      && (now.kind[cell] !== Block.Rubble || then.terrain.kind[cell] === Block.Rubble)
  ));
}

/**
 * Whether the animals that each side has harmed are as many as before or more, and no more of them than are gone since: the
 * map breaks some too, and so do who comes ashore from a span that has fallen and a drawbridge that opens. Where neither can have been, they are just as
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
  const byNobody = !isLeftAlone(world, state) || fallenSince(world, lossesOf(snapshot), then.lost).length > 0
    || (bridge !== undefined && firstOpening(bridge, then) <= turnNumber);
  return SIDES.every((of) => more(of) >= 0) && (shot || more(otherSide(turn)) === 0) && (byNobody ? harmed <= gone : harmed === gone);
}

/**
 * How many fireballs can have come down in the turn `lit`, for all that was known `then`: of tanks, and of a Molotov if one
 * may have been thrown.
 */
function fireballsIn(lit: number, { state, shots }: Snapshot, then: Earlier): number {
  const { turnNumber: now, turn, phase, playerShell, computerShell, fuel } = state;
  const tanks = then.fuel.length - fuel.length + then.broken.length;
  const by = (now - lit) % 2 === 0 ? turn : otherSide(turn);
  // A side has the shell that it threw last until its next turn.
  const threw = lit === now ? phase === 'flight' || phase === 'over' : true;
  const molotov = lit < now - 1 || (threw && (by === 'player' ? playerShell : computerShell) === 'molotov');
  const bottles = !molotov || (lit === then.turnNumber && then.spent) ? 0 : state[by].id === 'mangonel' ? PELLETS_MAX : 1;
  return FIREBALLS * (tanks + bottles);
}

/**
 * Whether the ground that is alight is grass, and was so before or can have been lit since, and nothing has put out what was
 * alight but the end of its time, or of the grass. It keeps who lit it, and that is a side unless the map can have broken a
 * tank. Who was lit by it stands there still, unless it may have driven since.
 */
function isGroundOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier): boolean {
  const dropped = fallenSince(world, lossesOf(snapshot), then.lost).length > 0; // who was lit there may have come ashore since
  const { state, shots } = snapshot;
  const { burning, turn, turnNumber } = state;
  if (!burning.every(({ cell }) => isGrass(now, cell))) return false;
  const burnsOn = (was: BurningCell) => burning.some(({ cell, until }) => cell === was.cell && until >= was.until);
  if (!then.burning.every((was) => was.until <= turnNumber || !isGrass(now, was.cell) || burnsOn(was))) return false;
  const fresh = burning.filter(({ cell, until }) => !then.burning.some((lit) => lit.cell === cell && lit.until === until));
  if (!burning.every(({ cell, until, by }) => then.burning.every((was) => was.cell !== cell || was.until !== until || was.by === by))) return false;
  if (!fresh.every(({ by }) => by !== undefined || !isLeftAlone(world, state))) return false;
  const turns = fresh.map(({ until }) => until - BURNING_TURNS);
  const count = (lit: number) => turns.filter((n) => n === lit).length;
  if (!turns.every((lit) => lit >= then.turnNumber && count(lit) <= fireballsIn(lit, snapshot, then))) return false;
  return shots.groundLit.every((of) => {
    const { x, z, pushed } = state[of];
    const mayHaveLeft = of !== turn && pushed && (state.phase === 'flight' || state.phase === 'over');
    const dug = of === turn && !isGrass(now, cellAt(x, z)); // by its own shot, after it stopped there
    return isBurning(state, { x, z }) || mayHaveLeft || dug || dropped;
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
 */
export function isCopyOf(snapshot: Snapshot, setup: MatchSetup, map: MapId, world?: GeneratedMap, then?: Snapshot): boolean {
  const { state } = snapshot;
  const { player, computer, playerShell, computerShell, shellChangesLeft, computerChangesLeft = 0, turn } = state;
  if (state.map !== map
    || !isVehicleOf(setup.player.vehicle, player.id) || !isVehicleOf(setup.computer.vehicle, computer.id)
    || !isShellOf(setup.player.shell, playerShell, shellChangesLeft)
    || !isShellOf(setup.computer.shell, computerShell, computerChangesLeft)
    || !throwOf(snapshot).projectiles.every((p) => p.owner === turn && p.shell === loadedIn(state))) return false; // no swap while a shot is in the air
  const whole = world ?? mapOf(setup);
  const earlier = then ? earlierOf(then) : beginningOf(whole, setup);
  const now = unpacked(snapshot.terrain);
  return areBuildingsOf(whole, now, snapshot, earlier, setup) && areSpansOf(whole, now, snapshot) && isPassageOf(whole, now, snapshot, earlier, setup)
    && isDamagedSince(whole, snapshot, earlier)
    && isTerrainOf(whole, now, snapshot, earlier) && areSwordsOf(whole, now, snapshot, earlier)
    && areSalvosOf(whole, snapshot, earlier) && areTrainsOf(whole, snapshot, earlier) && arePushedRight(whole, snapshot, earlier)
    && isFuelOf(whole, now, snapshot, earlier) && isSceneryOf(now, snapshot, earlier) && areHarmedSince(whole, snapshot, earlier) && isGroundOf(whole, now, snapshot, earlier) && isSplitSince(snapshot, earlier);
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
