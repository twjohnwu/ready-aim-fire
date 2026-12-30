import { Block } from '../src/contract';
import type { MatchConfig, MatchState, ShellId, Side, Sim, SimEvent, Terrain, Vec3, VehicleId, VehicleState } from '../src/contract';
import type { Lockstep } from '../src/net/lockstep';
import type { TickInput } from '../src/net/protocol';
import type { Duel } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { refreshVehicle } from '../src/sim/vehicle';

export const IDLE = { x: 0, z: 0 };
/** High enough to miss every percentage roll. */
export const NEVER = 0.999;

/**
 * What a CI runner gets on top of its pace, for a processor that is slower at the rules than at the yardstick: the slow cores of the
 * Mac, which are as unlike its quick ones, are so by up to half. No more than that, for it hides as much of a slow rule.
 */
const CI_ALLOWANCE = 1.5;
/** Limit for a time measured with worked(). */
export const msLimit = (ms: number): number => (import.meta.env.CI ? CI_ALLOWANCE * ms : ms);

/** After so many milliseconds of work the pace is measured again: the thread may have come to a slower core since. */
const PACE_LASTS = 2;
/** No machine is taken for slower than this: a limit has to stay one. */
const SLOWEST_PACE = 6;

/** Milliseconds that the processor has spent on this thread alone, so that waiting for a core does not count. */
const spent = (): number => {
  const { user, system } = (globalThis as unknown as { process: { threadCpuUsage(): { user: number; system: number } } }).process.threadCpuUsage();
  return (user + system) / 1000;
};

const KEYS = Float64Array.from({ length: 4096 }, (_, i) => (Math.imul(i, 0x9e3779b1) >>> 0) / 2 ** 32);
let [order, merged] = [new Uint32Array(KEYS.length), new Uint32Array(KEYS.length)];

/** Sorts numbers in memory of its own, which tells how quick the core is. */
function sortNumbers(): void {
  const n = KEYS.length;
  for (let i = 0; i < n; i++) order[i] = i;
  for (let run = 1; run < n; run *= 2) {
    for (let low = 0; low < n; low += 2 * run) {
      const [middle, high] = [low + run, low + 2 * run];
      for (let a = low, b = middle, to = low; to < high; to++) {
        merged[to] = b === high || (a < middle && KEYS[order[a]] <= KEYS[order[b]]) ? order[a++] : order[b++];
      }
    }
    [order, merged] = [merged, order];
  }
  if (order[0] !== 0) throw new Error('nothing was sorted');
}

/** Makes objects and sorts them, which tells also how much of the memory the other tests leave. */
function sortObjects(): void {
  const all = Array.from({ length: 5000 }, (_, i) => ({ at: (Math.imul(i, 0x9e3779b1) >>> 0) / 2 ** 32, i }));
  all.sort((a, b) => a.at - b.at);
  if (all[0].i !== 0) throw new Error('nothing was sorted');
}

/** Work with nothing of the game in it, and the milliseconds that it takes on the Mac that the limits are for, while that does nothing else. */
const YARDSTICKS = [[sortNumbers, 0.094], [sortObjects, 0.43]] as const;

/** How many times as long as that the work takes now, by the slower yardstick; the quickest of three goes, for the first finds the caches full of what was done before it. */
const measurePace = (): number => Math.min(SLOWEST_PACE, Math.max(1, ...YARDSTICKS.map(([work, usual]) => {
  const goes = [0, 0, 0].map(() => {
    const start = spent();
    work();
    return spent() - start;
  });
  return Math.min(...goes) / usual;
})));

let clock: { pace: number; paced: number; last: number; told: number } | null = null;

/**
 * The clock of all tests with a time limit, in milliseconds: it counts the work of this thread by the pace of the machine, as if the
 * Mac that the limits are for did nothing else. What was done since the last call is counted by the pace from before it: one that is
 * measured after a slow rule may be slow for that very reason, and is only for what comes next.
 */
export function worked(): number {
  if (!clock) {
    for (let i = 0; i < 30; i++) measurePace(); // until it is compiled
    clock = { pace: measurePace(), paced: spent(), last: 0, told: 0 };
  } else {
    const now = spent();
    clock.told += (now - clock.last) / clock.pace;
    if (now - clock.paced > PACE_LASTS) {
      clock.pace = measurePace();
      clock.paced = spent();
    }
  }
  clock.last = spent(); // what the yardstick took is not counted
  return clock.told;
}

const PASSES = 3;

/**
 * The best of up to three passes of a measurement, or as many as told: a machine that is busy with other tests slows one of them down, a slow
 * rule all of them. A pass within the limit is enough.
 */
export function bestOf(limit: number, pass: (n: number) => number, passes = PASSES): number {
  let best = Infinity;
  for (let n = 0; n < passes && !(best < limit); n++) best = Math.min(best, pass(n));
  return best;
}

/** The slowest step of the quickest replay: one that is slow in every replay counts, whichever step that is in each of them. */
export const slowestStep = (limit: number, replay: () => readonly number[], passes?: number): number => bestOf(limit, () => Math.max(...replay()), passes);

export interface Rig {
  sim: Sim;
  /** Rolls returned next, in order; after that every roll is NEVER. */
  force(...rolls: number[]): void;
  rollsLeft(): number;
}

/** A match on flat open ground, without fuel tanks, with a forced random sequence. */
export function rig(
  playerVehicle: VehicleId, computerVehicle: VehicleId, playerShell: ShellId = 'shell',
  extra: Partial<MatchConfig> = {},
): Rig {
  const seeded = mulberry32(7);
  let forced: number[] | null = null;
  const rng = () => (forced ? forced.shift() ?? NEVER : seeded());
  const sim = createMatch({ playerVehicle, computerVehicle, playerShell, seed: 7, map: 'forest', ...extra }, rng);
  const { terrain, player, computer } = sim.state;
  terrain.height.fill(3);
  terrain.kind.fill(Block.Grass);
  sim.state.fuel = [];
  forced = [];
  player.brokenDown = false;
  refreshVehicle(player, terrain);
  refreshVehicle(computer, terrain);
  sim.step(0, IDLE);
  return {
    sim,
    force: (...rolls) => { forced = rolls; },
    rollsLeft: () => forced?.length ?? 0,
  };
}

export function aimAt(sim: Sim, target: VehicleState = sim.state.computer): void {
  const { player, terrain, playerShell } = sim.state;
  const aim = exactAim(player, target, playerShell, terrain);
  sim.setAim(aim.yaw, aim.pitch);
}

/** Steps until the predicate holds and returns all events on the way. */
export function runUntil(sim: Sim, done: () => boolean, seconds = 40): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < seconds * 60 && !done(); i++) events.push(...sim.step(1 / 60, IDLE));
  if (!done()) throw new Error('condition not reached in time');
  return events;
}

/** Fires the player's shot from the move phase and runs until it has resolved. */
export function shoot(sim: Sim, target?: VehicleState): SimEvent[] {
  sim.endMove();
  aimAt(sim, target);
  sim.fire();
  return runUntil(sim, () => sim.state.phase !== 'flight' || sim.state.projectiles.length === 0);
}

export function ofType<T extends SimEvent['type']>(events: SimEvent[], type: T): Extract<SimEvent, { type: T }>[] {
  return events.filter((e): e is Extract<SimEvent, { type: T }> => e.type === type);
}

/** What the rules tell once these cells have come to be as they are. */
export function changed({ height, kind, crater }: Terrain, cells: number[]): Extract<SimEvent, { type: 'terrainChanged' }> {
  const of = (layer: Uint8Array) => cells.map((cell) => layer[cell]);
  return { type: 'terrainChanged', cells, height: of(height), kind: of(kind), crater: of(crater) };
}

/** Steps while `on` says so, and fails rather than hangs when that does not end. */
export function stepWhile(on: () => boolean, step: () => void, failure = 'a shot does not come down', limit = 2400): void {
  for (let i = 0; on(); i++) {
    if (i >= limit) throw new Error(`${failure}: still so after ${limit} steps`);
    step();
  }
}

/**
 * Steps until the first shot in the air has ended, and tells all events on the way and where it told to have come down:
 * its own last place is inside of what it struck, less than a step farther. That one when it told nothing and left the map.
 */
export function flyFirst({ projectiles: list }: Pick<MatchState, 'projectiles'>, step: () => SimEvent[]): { events: SimEvent[]; place: Vec3 } {
  const [shot] = list;
  const events: SimEvent[] = [];
  let last: SimEvent[] = [];
  stepWhile(() => list.includes(shot), () => events.push(...(last = step())));
  const { pos } = shot;
  // It moves before the others in every step, which may strike right beside it.
  const told = ofType(last, 'impact').at(0)?.pos;
  return { events, place: told && Math.hypot(told.x - pos.x, told.y - pos.y, told.z - pos.z) < 0.16 ? told : pos };
}

/** A place that a shot is put at, and how it moves there; at rest when left out. */
export type Spot = Vec3 & { vel?: Vec3 };
const STILL = { player: IDLE, computer: IDLE };

/**
 * Waits for the turn of `side`, fires, and puts the pieces of the throw at these places, in this order: a 1910 bomb
 * goes off there, each `gap` seconds after the one before, any other shell falls from there. The rest go off the map.
 */
export function throwAt(duel: Duel, side: Side, spots: readonly Spot[], gap = 0): void {
  const { state } = duel;
  for (let i = 0; state.turn !== side || (state.phase !== 'move' && state.phase !== 'aim'); i++) {
    if (i > 600) throw new Error(`no turn of the ${side}`);
    duel.step(1 / 60, STILL);
  }
  duel.endMove(side);
  if (!duel.fire(side)) throw new Error(`the ${side} cannot fire`);
  const copy = structuredClone(duel.save());
  copy.state.projectiles.forEach((p, i) => {
    const { vel = { x: 0, y: 0, z: 0 }, ...pos } = spots[i] ?? { x: -5, y: 20, z: 2.5 };
    p.pos = { ...pos };
    p.vel = { ...vel };
    const { track } = copy.shots.payloads.find(({ id }) => id === p.id)!;
    if (!track) return;
    p.fuse = 0.05 + i * gap;
    track.from = { ...pos };
    track.body = { pos: { ...pos }, vel: { ...vel }, fuse: p.fuse, rolling: p.rolling, lit: true };
  });
  duel.load(copy);
}

/** Does what both sides did in one tick of another match, the drives before the acts, and tells what comes of it. */
export function repeatTick(duel: Duel, inputs: Record<Side, Map<number, TickInput>>, tick: number): SimEvent[] {
  const wayOf = (side: Side) => {
    const [x, z] = inputs[side].get(tick)?.drive ?? [0, 0];
    return { x, z };
  };
  const events = duel.step(1 / 60, { player: wayOf('player'), computer: wayOf('computer') });
  for (const side of ['player', 'computer'] as const) {
    for (const act of inputs[side].get(tick)?.acts ?? []) {
      if (act === 'endMove') duel.endMove(side);
      else if (act === 'fire') duel.fire(side);
      else if (act === 'pass') duel.passTurn(side);
      else if ('shell' in act) duel.changeShell(side, act.shell);
      else duel.setAim(side, ...act.aim);
    }
  }
  return events;
}

/** Notes what a device is told, and forgets what a repair makes void, as whoever shows or counts it has to. */
export function listen(match: Lockstep): () => SimEvent[] {
  let told: [tick: number, events: SimEvent[]][] = [];
  match.onEvents = (tick, events) => void told.push([tick, events]);
  match.onRewind = (from) => void (told = told.filter(([tick]) => tick < from));
  return () => told.flatMap(([, events]) => events);
}

/** Steps until nothing is in the air. */
export function land(duel: Duel): SimEvent[] {
  const events: SimEvent[] = [];
  stepWhile(() => duel.state.projectiles.length > 0, () => events.push(...duel.step(1 / 60, STILL)));
  return events;
}

export function throwOnto(duel: Duel, side: Side, spots: readonly Spot[]): SimEvent[] {
  throwAt(duel, side, spots);
  return land(duel);
}
