// Shells that a map fires at itself on a schedule: guns outside of the field, whose crews shoot at places by chance.
// Every roll is one of the match's own generator, made as a turn begins, and what it came to is kept in the match.
import { MAP_D, MAP_W } from '../contract';
import type { Difficulty, MatchState, Salvo, Vec3, VehicleState } from '../contract';
import { randInt } from './rng';
import type { Rng } from './rng';
import { withSuddenDeath } from './shelling';
import { cellAt, inMap, middleOf, nearStart, surfaceOf } from './terrain';
import type { World3 } from './terrain';

/** What a barrage goes by: the difficulty, or that two humans play, for which no difficulty applies. */
export type Mode = Difficulty | 'pvp';

/** What a map does by itself every so many rounds: it is drawn as a turn begins, and happens SALVO_TURNS later. */
export interface Scheduled {
  /** Its own among those of its kind on this map. */
  id: string;
  /** From one time to the next, and from the start to the first one; at least 1. */
  rounds: readonly [least: number, most: number];
  /** The round as which begins the first one comes, for one that nothing is drawn for before; `rounds` tells of all after that. */
  first?: number;
  /** The matches in which it does; in those left out it does nothing. 'hidden': nobody is told. */
  modes: Partial<Record<Mode, 'marked' | 'hidden'>>;
}

/** One battery of a map. It has at most one salvo on its way. */
export interface Barrage extends Scheduled {
  /** The cells that it may hit: a list, or a rectangle with both ends included. */
  area: { cells: readonly number[] } | { rect: readonly [x0: number, x1: number, z0: number, z1: number] };
  /** How many come down at once, each on another cell. */
  shells: number;
  /** They are fireworks: see fireworks.ts. */
  fires?: true;
  /** Helicopters drop them, one each, near where they hover: helicopters.ts has what they do. There are as many of them as `shells` at most. */
  helicopters?: true;
  /** In these matches the first helicopter there is drops its bomb so many blocks from the vehicle of the player at most, instead of near itself. Only for matches against the computer. */
  nearPlayer?: Partial<Record<Difficulty, number>>;
  /** From this round on each of its shells is aimed at one side or the other: see shelling.ts. */
  aimedFrom?: number;
}

/** One in a match that names it. */
export type Running<T extends Scheduled = Barrage> = T & { hidden: boolean };

/** In a round both sides have had a turn. */
export const ROUND_TURNS = 2;
/** From the turn as which begins a salvo or a train is drawn until the one with which it comes: each side has a move to get away. */
export const SALVO_TURNS = 2;
/** The round that a turn is of, the first one 1. */
export const roundOf = (turn: number): number => Math.ceil(turn / ROUND_TURNS);
/** The turn as which a round begins. */
const turnOf = (round: number): number => ROUND_TURNS * (round - 1) + 1;
export const GUARDED_ROUNDS = 2; // at the start of a match nothing comes down near the starts
const GUARDED_RADIUS = 5;

/** Those of a map's barrages or tracks that take part in this match, in the order in which they are drawn. */
export function runningIn<T extends Scheduled>(
  all: readonly T[] = [], { pvp, difficulty }: Pick<MatchState, 'pvp' | 'difficulty'>,
): Running<T>[] {
  const mode: Mode = pvp ? 'pvp' : difficulty; // that of a match between two humans says nothing
  return all.flatMap((one) => {
    const how = one.modes[mode];
    return how ? [{ ...one, hidden: how === 'hidden' }] : [];
  });
}

/** The barrages of this match: those that the map has declared, and with them that of sudden death. */
export const batteriesIn = (own: readonly Barrage[] | undefined, state: Pick<MatchState, 'pvp' | 'difficulty'>): Running[] => (
  runningIn(withSuddenDeath(own), state)
);

/** Those of them that may have hit something by this turn: not one that is yet to begin. */
export const landedIn = (own: readonly Barrage[] | undefined, state: Pick<MatchState, 'pvp' | 'difficulty' | 'turnNumber'>): Running[] => (
  batteriesIn(own, state).filter(({ first }) => first === undefined || turnOf(first) <= state.turnNumber)
);

/** Whether the shells of a salvo that lands with this turn are aimed at the two sides. */
export const isAimed = ({ aimedFrom }: Barrage, lands: number): boolean => aimedFrom !== undefined && roundOf(lands) >= aimedFrom;

/** The cells that a salvo which lands with this turn may be drawn from, in their order; of an aimed one, those that a vehicle can be on. */
export function targetsOf(world: World3, { area }: Barrage, lands: number): number[] {
  const listed = new Set('cells' in area ? area.cells : []);
  const inArea = (x: number, z: number, cell: number) => (
    'cells' in area ? listed.has(cell) : x >= area.rect[0] && x <= area.rect[1] && z >= area.rect[2] && z <= area.rect[3]
  );
  const guarded = lands <= GUARDED_ROUNDS * ROUND_TURNS;
  const cells: number[] = [];
  for (let z = 0; z < MAP_D; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const cell = z * MAP_W + x;
      if (!inArea(x, z, cell) || (guarded && nearStart(world, x + 0.5, z + 0.5, GUARDED_RADIUS))) continue;
      cells.push(cell);
    }
  }
  return cells;
}

/** The first turn as which begins one can be drawn, whatever the rolls. */
export const soonestDraw = ({ rounds: [least], first }: Scheduled): number => (
  first === undefined ? 1 - SALVO_TURNS + ROUND_TURNS * least : turnOf(first) - SALVO_TURNS
);

/** The turn as which begins the first salvo is drawn. */
export const firstDraw = (of: Scheduled, rng: Rng): number => (of.first === undefined ? nextDraw(of, 1 - SALVO_TURNS, rng) : soonestDraw(of));

/** And the one after a draw as `turn` began. */
export const nextDraw = ({ rounds }: Scheduled, turn: number, rng: Rng): number => turn + ROUND_TURNS * randInt(rng, ...rounds);

/** Whether one drawn as `turn` began can be followed by one as `later` begins, with any number of others between the two. */
export function mayFollow({ rounds: [least, most] }: Scheduled, turn: number, later: number): boolean {
  const rounds = (later - turn) / ROUND_TURNS;
  return rounds > 0 && Number.isInteger(rounds) && Math.ceil(rounds / most) * least <= rounds;
}

/** Whether the next one can be drawn as `next` begins when one was as `turn` began, the last one before `next` being such as `isLast` says: that one, or one after it. */
export function mayBeNext(of: Scheduled, turn: number, next: number, isLast: (draw: number) => boolean): boolean {
  const [least, most] = of.rounds.map((n) => n * ROUND_TURNS);
  for (let draw = next - most; draw <= next - least; draw += ROUND_TURNS) {
    if ((draw === turn || mayFollow(of, turn, draw)) && isLast(draw)) return true;
  }
  return false;
}

/**
 * The salvo drawn as `turn` begins; null when there is no cell to hit. Each shell of an aimed one draws its side, and comes down where that is
 * now: several may be for the same cell.
 */
export function drawSalvo(world: World3, barrage: Running, turn: number, rng: Rng, sides: readonly [VehicleState, VehicleState]): Salvo | null {
  const lands = turn + SALVO_TURNS;
  if (isAimed(barrage, lands)) {
    const at = sides.map(({ x, z }) => cellAt(x, z));
    const cells = Array.from({ length: barrage.shells }, () => at[randInt(rng, 0, 1)]);
    return { barrage: barrage.id, cells: cells.sort((a, b) => a - b), lands, hidden: barrage.hidden, aimed: true };
  }
  const left = targetsOf(world, barrage, lands);
  const cells: number[] = [];
  while (cells.length < barrage.shells && left.length > 0) cells.push(...left.splice(randInt(rng, 0, left.length - 1), 1));
  if (cells.length === 0) return null;
  return { barrage: barrage.id, cells: cells.sort((a, b) => a - b), lands, hidden: barrage.hidden, ...(barrage.fires && { fires: true }) };
}

/** Where a shell that comes down on this cell goes off: in its middle, on the slab over it or else on the ground, under what stands there. */
export const placeOf = (world: World3, cell: number): Vec3 => (
  { ...middleOf(cell), y: world.terrain.roof?.top[cell] || surfaceOf(world, cell) }
);
