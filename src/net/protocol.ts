// The messages two devices exchange, and the check of what the other one sends: it is not trusted.
import {
  Block, MAP_D, MAP_W, PITCH_MAX, PITCH_MIN, SUDDEN_DEATH_TURNS,
  type MapId, type Obstacle, type Phase, type ShellId, type Side, type Terrain, type VehicleId, type VehicleState,
} from '../contract';
import { type DuelConfig, mapOfDuel, SHELLS, VEHICLES, type Snapshot } from '../sim';
import { BUILDING_POINTS, isLeftOf, isWornFrom, pointsTaken, SPLIT_BOMB_POINTS } from '../sim/collapse';
import { BURN_TURNS, killChance, MAX_BURN_STACKS, otherSide, SHIELD_COOLDOWN } from '../sim/damage';
import { BEAM_COOLDOWN, SETTLE_TIME, SHELL_CHANGES } from '../sim/match';
import { BOMB_FUSE, holdsSword, isOneThrow, mayHaveReached, SHOTS_MAX, thrownWith } from '../sim/projectile';
import { CELL_MAX, isPacked, type PackedTerrain, unpackTerrain } from '../sim/snapshot';
import { type GeneratedMap, MAP_IDS, MEDIUM_CRATER_RADIUS, SMALL_CRATER_RADIUS } from '../sim/terrain';
import { HAS_SHIELD, START_ENERGY } from '../sim/vehicle';

/** Goes up whenever a message changes. Every message carries it as `v`. */
export const PROTOCOL = 3;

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
}

export type EndWord = 'left' | 'lost' | 'version';

/** `m` is the number of the match in this session, `n` a tick of it. */
export type Message =
  | { t: 'hello'; build: string }
  /** The sender has picked and waits for the (next) match. */
  | ({ t: 'ready' } & Pick)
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
const LIST_MAX = 1000;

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
const obstacle = shape({ kind: oneOf('sword'), cell: upTo(MAP_W * MAP_D - 1) });
/** At most one for each cell, and in the order of the cells: the rules look them up by it. */
const obstacles: Check = (v) => list(obstacle, MAP_W * MAP_D)(v)
  && (v as Obstacle[]).every(({ cell }, i, all) => i === 0 || all[i - 1].cell < cell);
/** Places in a list, each once and in order. */
const places: Check = (v) => list(count)(v) && (v as number[]).every((n, i, all) => i === 0 || all[i - 1] < n);
const packed = (max: number): Check => (v) => isPacked(v, MAP_W * MAP_D, max);

const act: Check = (v) => oneOf('endMove', 'fire', 'pass')(v) || shape({ shell })(v) || shape({ aim: pair })(v);
const tickInput = shape({ drive: maybe(pair), acts: maybe(list(act, ACTS_MAX)) });
const pick = shape({ vehicle: choosable, shell });

const vehicleShape = (of: Side): Check => shape({
  side: oneOf(of), id: vehicle, x: num, y: within(0, CELL_MAX), z: num, heading: within(-TURN_MAX, TURN_MAX),
  yaw: within(-Math.PI, Math.PI), pitch: within(PITCH_MIN, PITCH_MAX), hp: num, maxHp: num,
  energy: within(0, START_ENERGY), speed: num, wheelsHit: list(bool), burnStacks: upTo(MAX_BURN_STACKS),
  burnTurnsLeft: upTo(BURN_TURNS), brokenDown: bool, shieldTurns: orNull(upTo(SHIELD_COOLDOWN)),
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
    }), SHOTS_MAX),
    obstacles,
    playerShell: shell, shellChangesLeft: upTo(SHELL_CHANGES), computerShell: shell, winner: orNull(side),
    quietTurns: upTo(SUDDEN_DEATH_TURNS),
    beamCooldown: shape({ player: upTo(BEAM_COOLDOWN), computer: upTo(BEAM_COOLDOWN) }),
    difficulty: oneOf('easy'), pvp: oneOf(true), computerChangesLeft: upTo(SHELL_CHANGES),
  }),
  rng: upTo(2 ** 32 - 1), hpLost: bool, beamFired: bool, beamReflected: bool, settleLeft: within(-SETTLE_TIME, SETTLE_TIME),
  shots: shape({
    nextId: upTo(MANY), throws: list(list(side, 2), SHOTS_MAX),
    struck: list(places, SHOTS_MAX),
    payloads: list(shape({
      id: upTo(MANY), damage: num, throw: count, missed: maybe(oneOf(true)), whole: maybe(oneOf(true)),
      track: maybe(shape({ body: shape({ pos: place, vel: velocity, fuse, rolling: bool }), from: place })),
    }), SHOTS_MAX),
  }),
  collapsed: list(count), lost: list(upTo(BUILDING_POINTS), MAP_W * MAP_D), lostBefore: list(upTo(BUILDING_POINTS), MAP_W * MAP_D),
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

/**
 * A Runner that was lit by one bottle of a throw and split by another: its fire went out as it split, and nothing of the
 * same throw lights it again.
 */
const isPutOut = ({ id, burnStacks }: VehicleState): boolean => id === 'runnerBike' && burnStacks === 0;

/**
 * Whether a side is among those that a Molotov in the air has set on fire just when it is: a fire has burnt for a while as
 * the turn begins. It is out again on a Runner that has split since: that takes damage, and a second bottle of the other side.
 */
function isLitRight({ state, hpLost, shots: { throws, payloads } }: Snapshot, of: Side): boolean {
  const lit = throws[0].includes(of);
  if ((state[of].burnTurnsLeft === BURN_TURNS) === lit) return true;
  const { turn, projectiles } = state;
  const bottles = thrownWith(state[turn].id, 'molotov', payloads[0].damage);
  return lit && of !== turn && hpLost && isPutOut(state[of]) && projectiles.filter((p) => !p.fragment).length <= bottles - 2;
}

/**
 * Every shot in the air is there once, and has what the rules keep about it. All of them are of one throw of the side
 * whose turn it is: a turn has a single shot, and the next one begins when nothing of it is left.
 */
function areShotsWhole(snapshot: Snapshot): boolean {
  const { state, shots: { nextId, throws, payloads } } = snapshot;
  const { projectiles, phase, turn } = state;
  const kept = new Map(payloads.map((p) => [p.id, p]));
  if (kept.size !== payloads.length || new Set(projectiles.map((p) => p.id)).size !== projectiles.length) return false;
  if (phase !== 'flight' && projectiles.length > 0) return false;
  if (!payloads.every((p) => p.id < nextId && p.throw < throws.length)) return false;
  // The end of a match takes the shots out of the air, but not what was kept of them.
  if (phase !== 'over' && payloads.length !== projectiles.length) return false;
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

/** Whether a building that had lost `before` can have lost `now` to one throw that takes so many points, or to none. */
const isShare = (before: number, now: number, points: number): boolean => (
  now === before || now === Math.min(BUILDING_POINTS, before + points)
);

/**
 * A building is down exactly when it has no points left. What it has lost since the turn began is the share of this
 * turn's throw, and while that is in the air it has reached just the buildings that lost any.
 */
function areBuildingsRight({ state, shots: { throws, struck, payloads }, collapsed, lost, lostBefore }: Snapshot): boolean {
  const down = lost.flatMap((points, i) => (points === BUILDING_POINTS ? [i] : []));
  if (down.length !== collapsed.length || down.some((i, k) => collapsed[k] !== i)) return false;
  if (struck.length !== throws.length || lostBefore.length !== lost.length) return false;
  const { id } = state[state.turn];
  const loaded = loadedIn(state);
  const points = state.phase === 'flight' || state.phase === 'over' ? pointsTaken(id, loaded) : 0;
  if (!lost.every((now, i) => isShare(lostBefore[i], now, points))) return false;
  if (throws.length === 0) return true;
  const reached = struck.flat();
  const damaged = lost.flatMap((now, i) => (now !== lostBefore[i] ? [i] : []));
  if (reached.length !== damaged.length || damaged.some((i, k) => reached[k] !== i)) return false;
  if (reached.length === 0) return true;
  // A single shot is gone as it comes down: only the pellets of a Mangonel fly on after one of them has.
  if (id !== 'mangonel') return false;
  // The bombs all go off in the same tick: only the end of the match can keep some of them from it.
  if (loaded === 'bomb1910' && state.phase !== 'over') return false;
  const [{ damage }] = payloads;
  return payloads.every((p) => p.damage === damage) && payloads.length < thrownWith(id, loaded, damage);
}

const snapshot: Check = (v) => (
  snapshotShape(v) && isDecidedRight((v as Snapshot).state) && areShotsWhole(v as Snapshot) && areBuildingsRight(v as Snapshot)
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
export const duelOf = ({ seed, map, player, computer }: MatchSetup): DuelConfig => ({
  seed, map, playerVehicle: player.vehicle, playerShell: player.shell,
  computerVehicle: computer.vehicle, pvp: { computerShell: computer.shell },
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
  lost: number[];
  lostBefore: number[];
  terrain: Terrain;
  obstacles: Obstacle[];
  /** The sides that had split, and those that the throw in the air was done with. */
  split: Side[];
  done: Side[];
}

const earlierOf = ({ state, terrain, lost, lostBefore, shots }: Snapshot): Earlier => ({
  turnNumber: state.turnNumber,
  spent: state.phase === 'over' || (state.phase === 'flight' && state.projectiles.length === 0),
  lost, lostBefore, terrain: unpacked(terrain), obstacles: state.obstacles,
  split: (['player', 'computer'] as const).filter((of) => state[of].id === 'runnerBike'), done: shots.throws.flat(),
});

const beginningOf = ({ terrain, buildings }: GeneratedMap): Earlier => {
  const none = buildings.map(() => 0);
  return { turnNumber: 1, spent: false, lost: none, lostBefore: none, terrain, obstacles: [], split: [], done: [] };
};

/**
 * The radii that the bite of a building can have been made with. The points that it took tell which, and they are known
 * when it was made this turn, in the turn of `then`, or after the building had cracked.
 */
function radiiOf(i: number, { state, lostBefore }: Snapshot, then: Earlier, setup: MatchSetup): number[] {
  if (setup.player.vehicle !== 'mangonel' && setup.computer.vehicle !== 'mangonel') return [SMALL_CRATER_RADIUS];
  const bitten = BUILDING_POINTS - 1;
  const had = lostBefore[i] < bitten ? lostBefore[i] : then.lost[i];
  const known = lostBefore[i] < bitten || had === bitten - 1 || (had < bitten && state.turnNumber <= then.turnNumber + 1);
  if (!known) return [SMALL_CRATER_RADIUS, MEDIUM_CRATER_RADIUS];
  return [bitten - had === SPLIT_BOMB_POINTS ? MEDIUM_CRATER_RADIUS : SMALL_CRATER_RADIUS];
}

/**
 * Whether all buildings of the map are there, each with the damage that the points it has lost stand for, and those that
 * the throw in the air has reached on its way.
 */
function areBuildingsOf(world: GeneratedMap, now: Terrain, snapshot: Snapshot, then: Earlier, setup: MatchSetup): boolean {
  const { state, lost, shots } = snapshot;
  if (lost.length !== world.buildings.length) return false;
  return world.buildings.every((building, i) => isLeftOf(world, building, lost[i], now, radiiOf(i, snapshot, then, setup)))
    // A 1910 bomb bounces and rolls, and none is in the air by then.
    && (loadedIn(state) === 'bomb1910' || shots.struck.flat().every((i) => (
      mayHaveReached(state[state.turn], state.projectiles, world.buildings[i].cells, SMALL_CRATER_RADIUS)
    )));
}

/** Whether the points that the buildings have lost can have come about since `then`. */
function isDamagedSince({ state, lost, lostBefore }: Snapshot, { turnNumber: turn, lost: had, lostBefore: first, spent }: Earlier): boolean {
  const { turnNumber } = state;
  if (turnNumber < turn) return false;
  if (turnNumber === turn) return lostBefore.every((n, i) => n === first[i]) && lost.every((n, i) => (spent ? n === had[i] : n >= had[i]));
  if (turnNumber > turn + 1) return lostBefore.every((n, i) => n >= had[i]);
  // Only the throw of that turn lies between, and the side that threw it still has the same shell.
  const { turn: side, player, computer, playerShell, computerShell } = state;
  const points = side === 'player' ? pointsTaken(computer.id, computerShell) : pointsTaken(player.id, playerShell);
  return lostBefore.every((n, i) => n === had[i] || (!spent && had[i] === first[i] && isShare(had[i], n, points)));
}

/** Whether the ground, the trees and the buildings can have come of what they were: see isWornFrom(). */
function isTerrainOf({ ground, buildings }: GeneratedMap, now: Terrain, { lost }: Snapshot, then: Earlier): boolean {
  const struck = buildings.flatMap(({ cells }, i) => (lost[i] > then.lost[i] && lost[i] >= BUILDING_POINTS - 1 ? cells : []));
  return isWornFrom(ground, then.terrain, now, new Set(struck));
}

/** Whether each standing sword is on a cell that holds one, and was there before or can have been thrown since. */
function areSwordsOf({ ground }: GeneratedMap, now: Terrain, { state }: Snapshot, then: Earlier): boolean {
  const { obstacles, phase, turn, turnNumber, playerShell, computerShell } = state;
  const world = { terrain: now, ground };
  if (!obstacles.every(({ cell }) => holdsSword(world, { x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 }))) return false;
  const turns = turnNumber - then.turnNumber;
  const thrown = (phase === 'flight' || phase === 'over') && loadedIn(state) === 'sword' && (turns > 0 || !then.spent);
  const thrownBefore = turns > 0 && !then.spent && (turn === 'player' ? computerShell : playerShell) === 'sword';
  if (turns > 1 || thrown || thrownBefore) return true;
  const stood = new Set(then.obstacles.map(({ cell }) => cell));
  return obstacles.every(({ cell }) => stood.has(cell));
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
 * throw has done so far can all be possible and yet not be so. A guest is safe from that by Lockstep.isReckoned(), which
 * reckons the match again from the last moment both had alike. README.md lists every record and what checks it.
 */
export function isCopyOf(snapshot: Snapshot, setup: MatchSetup, map: MapId, world?: GeneratedMap, then?: Snapshot): boolean {
  const { state } = snapshot;
  const { player, computer, playerShell, computerShell, shellChangesLeft, computerChangesLeft = 0, turn } = state;
  if (state.map !== map
    || !isVehicleOf(setup.player.vehicle, player.id) || !isVehicleOf(setup.computer.vehicle, computer.id)
    || !isShellOf(setup.player.shell, playerShell, shellChangesLeft)
    || !isShellOf(setup.computer.shell, computerShell, computerChangesLeft)
    || !state.projectiles.every((p) => p.owner === turn && p.shell === loadedIn(state))) return false; // no swap while a shot is in the air
  const whole = world ?? mapOf(setup);
  const earlier = then ? earlierOf(then) : beginningOf(whole);
  const now = unpacked(snapshot.terrain);
  return areBuildingsOf(whole, now, snapshot, earlier, setup) && isDamagedSince(snapshot, earlier)
    && isTerrainOf(whole, now, snapshot, earlier) && areSwordsOf(whole, now, snapshot, earlier) && isSplitSince(snapshot, earlier);
}

const MESSAGES: Record<Message['t'], Record<string, Check>> = {
  hello: { build: text },
  ready: { vehicle: choosable, shell },
  start: {
    m: count, seed: count, map: maybe(oneOf(...MAP_IDS)), host: side, delay: (v) => count(v) && (v as number) <= 60,
    player: pick, computer: pick,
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
