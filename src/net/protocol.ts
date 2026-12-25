// The messages two devices exchange, and the check of what the other one sends: it is not trusted.
import {
  MAP_D, MAP_W, type MapId, type Phase, type ShellId, type Side, type VehicleId,
} from '../contract';
import { SHELLS, VEHICLES, type Snapshot } from '../sim';
import { CELL_MAX, isPacked } from '../sim/snapshot';
import { MAP_IDS } from '../sim/terrain';

/** Goes up whenever a message changes. Every message carries it as `v`. */
export const PROTOCOL = 1;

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

const num: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const bool: Check = (v) => typeof v === 'boolean';
const count: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0;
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
const vec = shape({ x: num, y: num, z: num });
const packed = (max: number): Check => (v) => isPacked(v, MAP_W * MAP_D, max);

const act: Check = (v) => oneOf('endMove', 'fire', 'pass')(v) || shape({ shell })(v) || shape({ aim: pair })(v);
const tickInput = shape({ drive: maybe(pair), acts: maybe(list(act, ACTS_MAX)) });
const pick = shape({ vehicle: choosable, shell });

const vehicleState = (of: Side): Check => (v) => shape({
  side: oneOf(of), id: vehicle, x: num, y: num, z: num, heading: num, yaw: num, pitch: num, hp: num, maxHp: num,
  energy: num, speed: num, wheelsHit: list(bool), burnStacks: count, burnTurnsLeft: count, brokenDown: bool,
  shieldTurns: orNull(count),
})(v) && (v as { wheelsHit: unknown[] }).wheelsHit.length === VEHICLES[(v as { id: VehicleId }).id].wheels;

const snapshotShape = shape({
  terrain: shape({ height: packed(CELL_MAX), kind: packed(CELL_MAX), crater: packed(1) }),
  state: shape({
    map: oneOf(...MAP_IDS), player: vehicleState('player'), computer: vehicleState('computer'), turn: side,
    phase: oneOf(...(['move', 'aim', 'flight', 'over'] satisfies Phase[])), turnNumber: count,
    projectiles: list(shape({
      id: count, owner: side, shell, pos: vec, vel: vec, proc: bool, fuse: num, rolling: bool, fragment: bool,
    })),
    playerShell: shell, shellChangesLeft: count, computerShell: shell, winner: orNull(side), quietTurns: count,
    beamCooldown: shape({ player: count, computer: count }), difficulty: oneOf('easy'), pvp: oneOf(true),
    computerChangesLeft: count,
  }),
  rng: count, hpLost: bool, beamFired: bool, beamReflected: bool, settleLeft: num,
  shots: shape({
    nextId: count, throws: list(list(side)),
    payloads: list(shape({
      id: count, damage: num, throw: count,
      track: maybe(shape({ body: shape({ pos: vec, vel: vec, fuse: num, rolling: bool }), from: vec })),
    })),
  }),
  collapsed: list(count),
});

/** Every shot in the air has what the rules keep about it. */
const snapshot: Check = (v) => {
  if (!snapshotShape(v)) return false;
  const { state, shots } = v as Snapshot;
  return shots.payloads.every((p) => p.throw < shots.throws.length) && state.projectiles.every((p) => (
    shots.payloads.some((q) => q.id === p.id && (p.shell !== 'bomb1910' || q.track !== undefined))
  ));
};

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

/** The message, 'version' when it is from another protocol, or null when it is not a valid one. */
export function readMessage(data: unknown): Message | 'version' | null {
  if (typeof data !== 'object' || data === null) return null;
  const { v, ...message } = data as Record<string, unknown>;
  if (v !== PROTOCOL) return Number.isSafeInteger(v) ? 'version' : null;
  const { t, ...fields } = message;
  if (typeof t !== 'string' || !Object.hasOwn(MESSAGES, t)) return null;
  return shape(MESSAGES[t as Message['t']])(fields) ? (message as Message) : null;
}
