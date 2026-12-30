// The match against the computer that is under way, kept in local storage as each turn begins, so that one that was left by accident can go on.
import { MAP_D, MAP_W, type MatchConfig, type VehicleId } from '../contract';
import { areCountsStored, loadCounts, noteAdded, takeBack, type Added, type Earned } from '../awards/store';
import { AWARDS } from '../awards/table';
import type { Notes } from '../awards/tally';
import { buildVersion, PROTOCOL, readMessage } from '../net/protocol';
import { resumeSim, SHELLS, type Mind, type Snapshot, type SoloSim, type TurnStart, VEHICLES } from '../sim';
import { MAPS } from '../sim/maps';
import { DIFFICULTIES } from '../ui/difficulty';
import type { Loadout } from '../ui/menus';

const KEY = 'raf-match';
/** Characters: many times what any match comes to. Longer ones are not even parsed. */
const LENGTH_MAX = 1_000_000;

/** What a match was begun with, and what of it is not in the rules. */
export interface Setup {
  config: MatchConfig;
  loadout: Loadout;
  /** As in TallyConfig. */
  luck: boolean;
  animals: boolean;
}

/** How the match stood for the awards as the turn began. */
export interface Progress {
  notes: Notes;
  earned: Earned[];
}

/** A turn that has begun, as it is written. */
type Begun = Omit<TurnStart, 'told'>;

interface Saved extends Setup {
  /** The build that wrote it, and the only one that reads it. */
  build: string;
  /** The page that plays the match: the one that has begun it or gone on with it last. Any other one that does has to leave it alone. */
  owner: string;
  /** This record, by a name that no other one has: under it the awards keep what the turn has added to them. */
  mark: string;
  turn: Begun;
  /** Without what the match itself tells: see notesOf(). */
  notes: Omit<Notes, 'enemyHp' | 'driven'>;
  earned: Earned[];
}

/** A match that can go on. */
export interface Resumable extends Setup, Progress {
  sim: SoloSim;
  /** What it goes on from, to be written again. */
  turn: Begun;
  /** Takes back what the interrupted turn had already added to the awards. */
  takeBack(): void;
}

// ---------- writing ----------

/** Keeps one match. When it cannot be written the match is played on without. */
export interface Keeper {
  /** As a turn begins. The first time it takes the place of whatever is there. */
  save(turn: Begun, progress: Progress): void;
  /** Runs what may add to the awards, and keeps in mind what it has added. Null, and nothing is run, once another page has the match. */
  adding<T>(run: () => T): T | null;
  /** Nothing is left to go on with. What another page has written stays. */
  drop(): void;
  /** Another page has written in the storage, or taken something out of it. */
  heard(change: Pick<StorageEvent, 'key' | 'newValue'>): void;
  /** Whether another page has the match: from then on this one neither writes it nor adds to the awards. */
  isTaken(): boolean;
}

/** A name that nothing else has, on no page. */
export const newName = (): string => [...crypto.getRandomValues(new Uint32Array(3))].map((n) => n.toString(36)).join('-');

/** `owner`: the name of this page. */
export function createKeeper(setup: Setup, owner = newName()): Keeper {
  let isBegun = false; // before that the record is of a match before
  let isTaken = false;
  let mark: string | null = null; // null while none is written
  let added: Added = {};

  function look(text: string | null): boolean {
    const other = isBegun && !isTaken ? ownerOf(text) : null;
    if (other !== null && other !== owner) isTaken = true;
    return isTaken;
  }

  return {
    save({ snapshot, mind }, { notes: { shooter, enemyShell, myFire }, earned }) {
      if (look(stored())) return;
      isBegun = true;
      added = {};
      mark = newName();
      const isKept = write({ build: buildVersion(), owner, mark, ...setup, notes: { shooter, enemyShell, myFire }, earned, turn: { snapshot, mind } });
      if (!isKept) mark = null;
    },
    adding(run) {
      if (look(stored())) return null;
      if (!mark) return run();
      const before = loadCounts();
      const result = run();
      const after = loadCounts();
      const changed = Object.keys(after).filter((key) => after[key] !== before[key]);
      if (changed.length === 0) return result;
      for (const key of changed) {
        const now = before[key] ?? 0;
        const [was, is] = added[key] ?? [now, now];
        added[key] = [is === now ? was : Math.max(0, was + now - is), after[key]!]; // or somebody else has changed it in between
      }
      if (!areCountsStored() || !noteAdded(mark, added)) {
        mark = null;
        dropSaved(); // it would give the same again
      }
      return result;
    },
    drop() {
      if (!look(stored())) dropSaved();
    },
    heard({ key, newValue }) {
      if (key === KEY) look(newValue);
    },
    isTaken: () => isTaken,
  };
}

/** What is there; null for nothing, and when storage is blocked. */
function stored(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** The page whose record this is; null when it is none. */
function ownerOf(text: string | null): string | null {
  if (text === null || text.length > LENGTH_MAX) return null;
  try {
    const { owner } = Object(JSON.parse(text)) as { owner?: unknown };
    return typeof owner === 'string' ? owner : null;
  } catch {
    return null;
  }
}

/**
 * False when storage is full or blocked, or the counts are not in it, which this one goes by: then nothing is left of an earlier turn either, as
 * that would no longer be right.
 */
function write(saved: Saved): boolean {
  try {
    if (!areCountsStored()) throw new Error('the counts are not stored');
    localStorage.setItem(KEY, JSON.stringify(saved));
    return true;
  } catch {
    dropSaved();
    return false;
  }
}

export function dropSaved(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // storage blocked: there is none
  }
}

// ---------- reading: anybody can have written there ----------

/** The match that was left, null when there is none, or 'invalid' when what is there is of another version or damaged. It stays there. */
export function loadSaved(): Resumable | 'invalid' | null {
  const text = stored();
  if (text === null) return null;
  try {
    return (text.length <= LENGTH_MAX && read(JSON.parse(text))) || 'invalid';
  } catch {
    return 'invalid';
  }
}

function read(data: unknown): Resumable | null {
  if (Object(data).build !== buildVersion() || !isSaved(data)) return null;
  const { config, loadout, luck, animals, turn, earned, mark } = data;
  const sim = resumeSim(config, { ...structuredClone(turn), told: 0 }); // which goes on in what it is given
  return sim && { sim, turn, config, loadout, luck, animals, notes: notesOf(data), earned, takeBack: () => takeBack(mark) };
}

/** What the tally had noted, with what follows from the match: a record cannot say anything else of it, as awards are given by that. */
function notesOf({ config: { playerVehicle }, turn: { snapshot: { state } }, notes }: Saved): Notes {
  return { ...notes, enemyHp: state.computer.hp, driven: [...new Set([playerVehicle, state.player.id])] };
}

type Check = (value: unknown) => boolean;

const FAR = 1000; // blocks, or radians: no place, way or angle that the computer remembers comes near it
const LIST_MAX = 1000;
const NAME_MAX = 100; // characters
/** Radians: against the computer the turret adds up all that it is turned, as a hull does. */
const TURN_MAX = 1e6;

const num: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const bool: Check = (v) => typeof v === 'boolean';
const near: Check = (v) => num(v) && Math.abs(v as number) <= FAR;
const upTo = (max: number): Check => (v) => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max;
const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
const keyOf = (table: object): Check => (v) => typeof v === 'string' && Object.hasOwn(table, v);
const orNull = (check: Check): Check => (v) => v === null || check(v);
const maybe = (check: Check): Check => (v) => v === undefined || check(v);
const list = (check: Check, max = LIST_MAX): Check => (v) => Array.isArray(v) && v.length <= max && v.every(check);
const pair = (first: Check, second: Check): Check => (v) => Array.isArray(v) && v.length === 2 && first(v[0]) && second(v[1]);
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
const orRandom = (check: Check): Check => (v) => v === 'random' || check(v);
const map = keyOf(MAPS);
const cell = upTo(MAP_W * MAP_D - 1);
const spot = shape({ x: near, z: near });
const place = shape({ x: near, y: near, z: near });
const aim = shape({ yaw: near, pitch: near });

const mind = shape({
  error: aim, lastOffset: orNull(spot), meant: orNull(shape({ aim, range: near, gun: place, shell })), seen: list(pair(upTo(1e9), place)),
  beamEnd: orNull(place), onTarget: bool, wasHit: bool, playerAtShot: orNull(spot), dodges: list(spot, 2),
  trials: shape({
    inShock: shape({ player: bool, computer: bool }), pieces: list(num), spent: shape({ hammer: bool, swords: bool }),
  }),
  aimed: orNull(shape({ by: orNull(cell), cells: list(cell, MAP_W * MAP_D), barrage: (v) => typeof v === 'string' })),
} satisfies Record<keyof Mind, Check>);

const turned: Check = (v) => num(v) && Math.abs(v as number) <= TURN_MAX;

/**
 * A copy of a match between two humans goes through the same check as it comes from the other device. This one is the same but for what only
 * those have, which is put in, the difficulty, which is always easy there, and how far the turrets have turned, which is less than once round there.
 */
const snapshot: Check = (v) => {
  const s = Object(v) as Snapshot;
  const state = Object(s.state) as Snapshot['state'];
  if ('pvp' in state || 'computerChangesLeft' in state || !oneOf(...DIFFICULTIES)(state.difficulty)) return false;
  if (![state.player, state.computer].every((of) => turned(Object(of).yaw))) return false;
  const [player, computer] = [state.player, state.computer].map((of) => ({ ...of, yaw: 0 }));
  const copy = { ...s, state: { ...state, player, computer, difficulty: 'easy', pvp: true, computerChangesLeft: 0 } };
  const message = readMessage({ v: PROTOCOL, t: 'snap', m: 0, n: 0, e: 0, s: copy });
  return message !== null && message !== 'version';
};

const earnedAward: Check = (v) => shape({ id: oneOf(...AWARDS.map(({ id }) => id)), level: upTo(LIST_MAX) })(v)
  && (v as Earned).level >= 1 && (v as Earned).level <= AWARDS.find(({ id }) => id === (v as Earned).id)!.levels.length;

const name: Check = (v) => typeof v === 'string' && v.length <= NAME_MAX;

const saved = shape({
  build: (v) => typeof v === 'string', owner: name, mark: name,
  config: shape({
    playerVehicle: choosable, playerShell: shell, seed: num, map: maybe(map), computerVehicle: maybe(choosable), difficulty: oneOf(...DIFFICULTIES),
  }),
  loadout: shape({ vehicle: orRandom(choosable), shell: orRandom(shell), map: maybe(map) }), luck: bool, animals: bool,
  notes: shape({ shooter: orNull(side), enemyShell: orNull(shell), myFire: bool }),
  earned: list(earnedAward, AWARDS.length),
  turn: shape({ snapshot, mind: orNull(mind) }),
} satisfies Record<keyof Saved, Check>);

const isSaved = (data: unknown): data is Saved => saved(data);
