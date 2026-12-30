// The match against the computer that is under way, kept in local storage as each turn begins, so that one that was left by accident can go on.
import { MAP_D, MAP_W, type MatchConfig, type VehicleId } from '../contract';
import { addCounts, openJournal, takeBack, type Earned, type Names } from '../awards/store';
import { AWARDS } from '../awards/table';
import type { Delta, Notes } from '../awards/tally';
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
  /** The match, by a name that no other one has. */
  id: string;
  /** This record, in the same way: by it the awards keep what the turn has added to them. */
  mark: string;
  /** What their journal was called as the turn began. */
  before: string;
  /** See Keeper.save(). */
  isCounted: boolean;
  turn: Begun;
  /** Without what the match itself tells: see notesOf(). */
  notes: Omit<Notes, 'enemyHp' | 'driven'>;
  earned: Earned[];
}

/** A match that can go on. */
export interface Resumable extends Setup, Progress {
  id: string;
  mark: string;
  sim: SoloSim;
  /** What it goes on from, to be written again. */
  turn: Begun;
  /** Takes back what the interrupted turn had already added to the awards. False when that is not known: then it is not to add anything again. */
  takeBack(): boolean;
}

// ---------- writing ----------

/** Keeps one match. When it cannot be written, or this is not the page that keeps matches, the match is played on without. */
export interface Keeper {
  /**
   * As a turn begins. On a page that does not keep matches it is written once that does, if the turn is still under way. The first time it takes
   * the place of whatever is there. `isCounted`: the turn is played again, and what it had added to the awards could not be taken back: until the
   * next one nothing is added.
   */
  save(turn: Begun, progress: Progress, isCounted?: boolean): void;
  /** Adds to the awards, and keeps in mind with them what the turn has added. */
  add(delta: Delta): Earned[];
  /** The page keeps matches now, or does so again: writes the turn that is under way, or takes away what drop() had to leave there. */
  claimed(): void;
  /** Nothing is left to go on with, for good. A record that this one has not written stays. */
  drop(): void;
}

/** A name that nothing else has, on no page. */
export const newName = (): string => [...crypto.getRandomValues(new Uint32Array(3))].map((n) => n.toString(36)).join('-');

/** The turn that is under way. */
interface Current {
  turn: Begun;
  progress: Progress;
  /** What is written of it: also when it has added something that the journal does not have. */
  isCounted: boolean;
  /** It is written, or is about to be. */
  isAsked: boolean;
}

/** `from`: the record of a match that goes on. `isHeld`: whether this is the page that keeps matches (claim.ts); any other one does not touch the record. */
export function createKeeper(setup: Setup, from?: { id: string; mark: string }, isHeld = (): boolean => true): Keeper {
  const id = from?.id ?? newName();
  /** The record of this match that was last there; null when there was none. */
  let mark = from?.mark ?? null;
  let names: Names = { mark: null, before: null };
  let current: Current | null = null;
  /** The turn is played again, and has been counted before. */
  let isRepeated = false;
  let isOver = false;
  /** Another page has gone on while this one was away, with this match or with another one: from then on the record is not of this page. */
  let isLost = false;

  /** Whether what is there is anything but the last record of this match. The same match by another mark is one that another page has gone on with. */
  function isForeign(): boolean {
    const text = mark === null ? null : stored();
    if (text === null) return false;
    const there = namesIn(text);
    return there?.id !== id || there?.mark !== mark;
  }

  /** Behind all that the awards have yet to write, and right before what this turn adds: so the two are never at odds, wherever the page is gone. */
  function put(): void {
    if (!current || current.isAsked || isOver || isLost || !isHeld()) return;
    const begun = current;
    const { turn: { snapshot, mind }, progress: { notes: { shooter, enemyShell, myFire }, earned } } = begun;
    const last = names;
    const name = newName();
    const next: Names = { mark: name, before: null };
    names = next;
    begun.isAsked = true;
    next.before = openJournal(newName(), (before, isStored) => {
      next.before = before;
      if (isOver) return;
      if (!isHeld()) { // the page was left in between: the turn before is still the one that is there
        Object.assign(next, last);
        Object.assign(begun, { isAsked: false, isCounted: true });
        return;
      }
      isLost = isForeign();
      if (isLost) return void Object.assign(next, { mark: null, before: null });
      const isKept = isStored && write({
        build: buildVersion(), id, mark: name, before, isCounted: begun.isCounted, ...setup, notes: { shooter, enemyShell, myFire }, earned, turn: { snapshot, mind },
      });
      mark = isKept ? name : null;
      if (isKept) return;
      dropSaved(); // nor is an earlier turn left there, as that would no longer be right
      next.mark = null;
    });
  }

  function takeAway(): void {
    if (mark !== null && !isLost && isHeld() && !isForeign()) dropSaved();
  }

  return {
    save(turn, progress, isCounted = false) {
      isRepeated = isCounted;
      current = { turn, progress, isCounted, isAsked: false };
      put();
    },
    add(delta) {
      if (isRepeated) return [];
      if (current && !current.isAsked) current.isCounted = true;
      return addCounts(delta, names);
    },
    claimed() {
      if (isOver) takeAway();
      else put();
    },
    drop() {
      isOver = true;
      takeAway();
    },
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

/** The names of the match and of the record in this text; null when it is damaged. */
function namesIn(text: string): { id?: unknown; mark?: unknown } | null {
  try {
    return JSON.parse(text) as { id?: unknown; mark?: unknown } | null;
  } catch {
    return null;
  }
}

/** False when storage is full or blocked. */
function write(saved: Saved): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
    return true;
  } catch {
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
  const { id, config, loadout, luck, animals, turn, earned, mark, before, isCounted } = data;
  const sim = resumeSim(config, { ...structuredClone(turn), told: 0 }); // which goes on in what it is given
  return sim && {
    id, mark, sim, turn, config, loadout, luck, animals, notes: notesOf(data), earned, takeBack: () => !isCounted && takeBack(mark, before),
  };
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
  } satisfies Record<keyof Mind['trials'], Check>),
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
  build: (v) => typeof v === 'string', id: name, mark: name, before: name, isCounted: bool,
  config: shape({
    playerVehicle: choosable, playerShell: shell, seed: num, map: maybe(map), computerVehicle: maybe(choosable), difficulty: oneOf(...DIFFICULTIES),
  }),
  loadout: shape({ vehicle: orRandom(choosable), shell: orRandom(shell), map: maybe(map) }), luck: bool, animals: bool,
  notes: shape({ shooter: orNull(side), enemyShell: orNull(shell), myFire: bool }),
  earned: list(earnedAward, AWARDS.length),
  turn: shape({ snapshot, mind: orNull(mind) }),
} satisfies Record<keyof Saved, Check>);

const isSaved = (data: unknown): data is Saved => saved(data);
