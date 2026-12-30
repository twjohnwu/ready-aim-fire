// The match against the computer that is under way, kept in local storage as each turn begins, so that one that was left by accident can go on.
import { MAP_D, MAP_W, type MatchConfig, type VehicleId } from '../contract';
import { areCountsStored, loadCounts, takeBack, type Earned } from '../awards/store';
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

interface Saved extends Setup, Progress {
  /** The build that wrote it, and the only one that reads it. */
  build: string;
  turn: Omit<TurnStart, 'told'>;
  /** The counts that have changed since, which are stored at once: what each was as the turn began, and what it is now. The turn is played again. */
  since: Record<string, [was: number, is: number]>;
}

/** A match that can go on. */
export interface Resumable extends Setup, Progress {
  sim: SoloSim;
  /** Takes back what the interrupted turn had already added to the awards. */
  takeBack(): void;
}

// ---------- writing ----------

/** Keeps one match. When it cannot be written the match is played on without. */
export interface Keeper {
  /** As a turn begins. */
  save(turn: TurnStart, progress: Progress): void;
  /** Runs what may add to the awards, and keeps in mind what it has added. */
  adding<T>(run: () => T): T;
}

export function createKeeper(setup: Setup): Keeper {
  let saved: Saved | null = null; // none before the first turn that begins
  return {
    save({ snapshot, mind }, progress) {
      saved = { build: buildVersion(), ...setup, ...progress, turn: { snapshot, mind }, since: {} };
      if (!write(saved)) saved = null;
    },
    adding(run) {
      if (!saved) return run();
      const before = loadCounts();
      const result = run();
      const after = loadCounts();
      const changed = Object.keys(after).filter((key) => after[key] !== before[key]);
      if (changed.length === 0) return result;
      for (const key of changed) saved.since[key] = [saved.since[key]?.[0] ?? before[key] ?? 0, after[key]!];
      if (!write(saved)) saved = null;
      return result;
    },
  };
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
  let text: string | null;
  try {
    text = localStorage.getItem(KEY);
  } catch {
    return null; // storage blocked
  }
  if (text === null) return null;
  try {
    return (text.length <= LENGTH_MAX && read(JSON.parse(text))) || 'invalid';
  } catch {
    return 'invalid';
  }
}

function read(data: unknown): Resumable | null {
  if (Object(data).build !== buildVersion() || !isSaved(data)) return null;
  const { config, loadout, luck, animals, turn, notes, earned, since } = data;
  const sim = resumeSim(config, { ...turn, told: 0 });
  return sim && { sim, config, loadout, luck, animals, notes, earned, takeBack: () => takeBack(since) };
}

type Check = (value: unknown) => boolean;

const FAR = 1000; // blocks, or radians: no place, way or angle that the computer remembers comes near it
const LIST_MAX = 1000;
const COUNTS_MAX = 100; // that one turn can change

const num: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const bool: Check = (v) => typeof v === 'boolean';
const near: Check = (v) => num(v) && Math.abs(v as number) <= FAR;
const least = (min: number): Check => (v) => num(v) && (v as number) >= min;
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

/**
 * A copy of a match between two humans goes through the same check as it comes from the other device. This one is the same but for what only
 * those have, which is put in, and the difficulty, which is always easy there.
 */
const snapshot: Check = (v) => {
  const s = Object(v) as Snapshot;
  const state = Object(s.state) as Snapshot['state'];
  if ('pvp' in state || 'computerChangesLeft' in state || !oneOf(...DIFFICULTIES)(state.difficulty)) return false;
  const copy = { ...s, state: { ...state, difficulty: 'easy', pvp: true, computerChangesLeft: 0 } };
  const message = readMessage({ v: PROTOCOL, t: 'snap', m: 0, n: 0, e: 0, s: copy });
  return message !== null && message !== 'version';
};

const earnedAward: Check = (v) => shape({ id: oneOf(...AWARDS.map(({ id }) => id)), level: upTo(LIST_MAX) })(v)
  && (v as Earned).level >= 1 && (v as Earned).level <= AWARDS.find(({ id }) => id === (v as Earned).id)!.levels.length;

const changes: Check = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
  && Object.keys(v).length <= COUNTS_MAX && Object.values(v).every((change) => pair(least(0), num)(change) && change[1] >= change[0]);

const saved = shape({
  build: (v) => typeof v === 'string',
  config: shape({
    playerVehicle: choosable, playerShell: shell, seed: num, map: maybe(map), computerVehicle: maybe(choosable), difficulty: oneOf(...DIFFICULTIES),
  }),
  loadout: shape({ vehicle: orRandom(choosable), shell: orRandom(shell), map: maybe(map) }), luck: bool, animals: bool,
  notes: shape({ shooter: orNull(side), enemyShell: orNull(shell), enemyHp: least(0), myFire: bool, driven: list(vehicle, Object.keys(VEHICLES).length) }),
  earned: list(earnedAward, AWARDS.length),
  turn: shape({ snapshot, mind: orNull(mind) }), since: changes,
} satisfies Record<keyof Saved, Check>);

const isSaved = (data: unknown): data is Saved => saved(data);
