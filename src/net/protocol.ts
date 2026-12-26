// The messages two devices exchange, and the check of what the other one sends: it is not trusted.
import {
  Block, MAP_D, MAP_W, PITCH_MAX, PITCH_MIN, SUDDEN_DEATH_TURNS,
  type MapId, type Obstacle, type Phase, type ShellId, type Side, type VehicleId, type VehicleState,
} from '../contract';
import { SHELLS, VEHICLES, type Snapshot } from '../sim';
import { BURN_TURNS, killChance, MAX_BURN_STACKS, SHIELD_COOLDOWN } from '../sim/damage';
import { BEAM_COOLDOWN, SETTLE_TIME, SHELL_CHANGES } from '../sim/match';
import { BOMB_FUSE, isOneThrow, SHOTS_MAX } from '../sim/projectile';
import { CELL_MAX, isPacked } from '../sim/snapshot';
import { MAP_IDS } from '../sim/terrain';
import { HAS_SHIELD, START_ENERGY } from '../sim/vehicle';

/** Goes up whenever a message changes. Every message carries it as `v`. */
export const PROTOCOL = 2;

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
    payloads: list(shape({
      id: upTo(MANY), damage: num, throw: count, missed: maybe(oneOf(true)), whole: maybe(oneOf(true)),
      track: maybe(shape({ body: shape({ pos: place, vel: velocity, fuse, rolling: bool }), from: place })),
    }), SHOTS_MAX),
  }),
  collapsed: list(count),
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
 * Every shot in the air is there once, and has what the rules keep about it. All of them are of one throw of the side
 * whose turn it is: a turn has a single shot, and the next one begins when nothing of it is left.
 */
function areShotsWhole({ state, shots: { nextId, throws, payloads } }: Snapshot): boolean {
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

const snapshot: Check = (v) => (
  snapshotShape(v) && isDecidedRight((v as Snapshot).state) && areShotsWhole(v as Snapshot)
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

/** Whether a copy can have come from the match that started like this on this map. */
export function isCopyOf({ state }: Snapshot, setup: MatchSetup, map: MapId): boolean {
  const { player, computer, playerShell, computerShell, shellChangesLeft, computerChangesLeft = 0, turn } = state;
  const loaded = turn === 'player' ? playerShell : computerShell;
  return state.map === map
    && isVehicleOf(setup.player.vehicle, player.id) && isVehicleOf(setup.computer.vehicle, computer.id)
    && isShellOf(setup.player.shell, playerShell, shellChangesLeft)
    && isShellOf(setup.computer.shell, computerShell, computerChangesLeft)
    && state.projectiles.every((p) => p.owner === turn && p.shell === loaded); // no swap while a shot is in the air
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
