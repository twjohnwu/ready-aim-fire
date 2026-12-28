// The ways of a map with decks and drop tables, looked at in every state that a match can bring them to, one after the other: what
// waysThrough() has to be at least as strict as. The game itself never does this; it costs a search for each state. Where a hull fits and
// drives, and which decks have no way off, is worked out here from the slabs themselves, without the code that the game has for that.
import { Block, MAP_D, MAP_W } from '../src/contract';
import { isCoveredBy } from '../src/sim/collapse';
import { stagesOf, strandedBy } from '../src/sim/drops';
import { LEVEL, WIDEST_RADIUS, WIDTHS } from '../src/sim/footing';
import type { Builder } from '../src/sim/maps/builder';
import { mulberry32, randInt } from '../src/sim/rng';
import { HEADROOM, renewRoof } from '../src/sim/roof';
import { layLeads, laySlabs, waysThrough } from '../src/sim/slabplan';
import { cellAt, startsOf } from '../src/sim/terrain';
import type { Building, World3 } from '../src/sim/terrain';
import { distanceToCell } from '../src/sim/vehicle';

export interface Laid { world: World3; laid: Building[] }

/** What the rules say of this map: null when they take it, or why they do not. `laid` is null when it does not get as far as the ways. */
export function askRules(b: Builder): { why: string | null; laid: Laid | null } {
  const world: World3 = Object.assign(b.world, b.spans.length > 0 && { spans: b.spans });
  let laid: Building[] | null = null;
  try {
    const found = laySlabs(world, b, () => false);
    renewRoof(world.terrain, found);
    layLeads(world, found);
    laid = found;
    return { why: waysThrough(world, found)(), laid: { world, laid } };
  } catch (e) {
    return { why: String(e), laid: laid && { world, laid } };
  }
}

/** `down`: the decks and what stands on them, by their places. `come`: of each table its stages so far, and those of them that have risen. */
interface State {
  /** The spans that have fallen, by their places. */
  sunk: ReadonlySet<number>;
  down: ReadonlySet<number>;
  come: readonly { stage: number; risen: readonly number[] }[];
}
interface Seen { state: State; been: Uint8Array[] }

const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const besideOf = (cell: number): number[] => [cell - 1, cell + 1, cell - MAP_W, cell + MAP_W]
  .filter((to) => to >= 0 && to < LEVEL && Math.abs(xOf(to) - xOf(cell)) < 2);

/** One picture of the map: its ground, what stands on that and what hangs over it. A place is a cell, or that and LEVEL for the deck over it. */
class Look {
  /** Of each cell the underside of what hangs there, the top of a deck, and the top of all; 0 for none. */
  private readonly under = new Uint8Array(LEVEL);
  readonly deck = new Uint8Array(LEVEL);
  private readonly top = new Uint8Array(LEVEL);
  private readonly wall = new Uint8Array(LEVEL);
  private readonly fit = new Map<number, Uint8Array>();
  private readonly known = new Map<string, Uint8Array>();
  /** The deck of each cell, by its place in the list. */
  readonly of = new Int16Array(LEVEL).fill(-1);

  constructor(private readonly world: World3, hanging: readonly { slab: NonNullable<Building['slabs']>[number]; of: number }[], readonly walls: readonly number[],
    private readonly water: ReadonlySet<number> = new Set(), private readonly tops: ReadonlyMap<number, number> = new Map()) {
    for (const cell of walls) this.wall[cell] = 1;
    for (const { slab, of } of hanging) {
      for (const cell of slab.cells) {
        if (!slab.rides) this.under[cell] = slab.bottom;
        this.top[cell] = Math.max(this.top[cell], slab.top);
        if (slab.deck) [this.deck[cell], this.of[cell]] = [slab.top, of];
      }
    }
  }

  private ground(cell: number): number {
    return this.tops.get(cell) ?? this.world.terrain.height[cell];
  }

  levelOf(place: number): number {
    return place < LEVEL ? this.ground(place) : this.deck[place - LEVEL];
  }

  /** Whether a hull may not be over this cell, `away` blocks from its middle: a slope rises, or falls, a block for each block. */
  isBad(cell: number, level: number, away: number, isUp: boolean): boolean {
    const slope = 1 + Math.floor(away);
    if (this.wall[cell] || this.water.has(cell) || this.world.terrain.kind[cell] === Block.Water) return true;
    if (this.deck[cell] > 0 && Math.abs(this.deck[cell] - level) <= slope) return this.top[cell] - level > slope;
    if (this.ground(cell) - level > slope || (isUp && level - this.ground(cell) > slope)) return true;
    return this.under[cell] > 0 && this.under[cell] - level < HEADROOM;
  }

  fits(place: number, width: number): boolean {
    let all = this.fit.get(width);
    if (!all) this.fit.set(width, all = new Uint8Array(2 * LEVEL)); // 0: not asked yet, 1: it does, 2: it does not
    return (all[place] ||= this.mayStand(place, WIDTHS[width]) ? 1 : 2) === 1;
  }

  private mayStand(place: number, r: number): boolean {
    const [isUp, cell] = [place >= LEVEL, place % LEVEL];
    if (isUp && this.deck[cell] === 0) return false;
    const [x, z, level] = [xOf(cell) + 0.5, zOf(cell) + 0.5, this.levelOf(place)];
    if (x < r || z < r || x > MAP_W - r || z > MAP_D - r) return false;
    for (let cz = zOf(cell) - 2; cz <= zOf(cell) + 2; cz++) {
      for (let cx = xOf(cell) - 2; cx <= xOf(cell) + 2; cx++) {
        const away = distanceToCell(x, z, cx, cz);
        if (away < r && cx >= 0 && cx < MAP_W && cz >= 0 && cz < MAP_D && this.isBad(cz * MAP_W + cx, level, away, isUp)) return false;
      }
    }
    return true;
  }

  /** The place that it comes to from this one on the cell beside it, whether it fits there or not; -1 for none. */
  private next(place: number, cell: number): number {
    const level = this.levelOf(place);
    const isNear = (height: number) => Math.abs(height - level) <= 1;
    if (place < LEVEL && isNear(this.ground(cell)) && !(this.under[cell] > 0 && this.under[cell] - this.ground(cell) < HEADROOM)) return cell;
    if (this.deck[cell] > 0 && isNear(this.deck[cell])) return cell + LEVEL;
    return isNear(this.ground(cell)) ? cell : -1;
  }

  /** The places to which one leads, or, with `back`, from which one leads to it: 1 for each. */
  ways(start: number, width: number, back = false): Uint8Array {
    const key = `${start} ${width} ${back}`;
    let found = this.known.get(key);
    if (found) return found;
    found = new Uint8Array(2 * LEVEL);
    found[start] = 1;
    const queue = [start];
    for (const place of queue) {
      for (const cell of besideOf(place % LEVEL)) {
        for (const to of [cell, cell + LEVEL]) {
          if (found[to] || !this.fits(to, width) || (back ? this.next(to, place % LEVEL) !== place : this.next(place, cell) !== to)) continue;
          found[to] = 1;
          queue.push(to);
        }
      }
    }
    this.known.set(key, found);
    return found;
  }
}

/**
 * Null when nobody is ever shut in: whoever has driven anywhere in one state, or has come to the ground with a deck, still gets to a start
 * in each that comes after it, on the ground past all that then stands. So does who is on a deck, once what stands on the decks is
 * shot away: that is another state, and looked at from each. Nor does any deck hang that has no way off, or fall while it has one. A span that
 * sinks may part the starts and shut in who is on the ground, by itself: that is for the map. It takes the way of no deck, and of nobody who
 * comes to the ground with one, nor that of who is on a part of a deck that something on it shuts off: with all of that still there who had
 * a way off has one. And nobody gets onto a dormant building, in any state, nor by the rubble of what is shot down then.
 */
export function enumerate({ world, laid }: Laid): string | null {
  const [first, second] = [startsOf(world).player, startsOf(world).computer].map(({ x, z }) => cellAt(x, z));
  const decks = laid.flatMap(({ slabs = [] }, i) => (slabs[0]?.deck ? [i] : []));
  const riders = laid.flatMap(({ on }, i) => (on !== undefined ? [i] : []));
  const tables = laid.flatMap(({ drop }, i) => (drop ? [i] : []));
  const dormantsOf = (table: number, from: number) => laid.filter(({ rises }, i) => rises?.from === from && (rises.by ?? i) === tables[table]);
  const covers = tables.map((of, table) => stagesOf(laid[of]).map((_, i) => {
    const cells = dormantsOf(table, i + 1).flatMap((one) => one.cells);
    return cells.length > 0 ? isCoveredBy(cells) : null;
  }));
  const wallsOf = ({ come }: State) => come.flatMap(({ stage, risen }, table) => (
    risen.flatMap((from) => dormantsOf(table, from).filter(({ rises }) => rises!.to > stage).flatMap(({ cells }) => cells))
  ));
  const { spans = [] } = world;
  const passing = spans.flatMap(({ unbreakable }, i) => (unbreakable ? [] : [i]));
  const waterOf = (sunk: ReadonlySet<number>) => new Set([...sunk].flatMap((i) => spans[i].cells));
  /** To the starts, or from them: the one is as good as the other once a span is down. */
  const waysOf = (look: Look, width: number, back: boolean, sunk: ReadonlySet<number>): Uint8Array => {
    const ways = look.ways(first, width, back);
    return sunk.size === 0 ? ways : ways.map((isWay, place) => isWay | look.ways(second, width, back)[place]);
  };
  const looks = new Map<string, Look>();
  const climbs = new Map<string, number>();
  const built = [...world.terrain.height.keys()].filter((cell) => world.terrain.height[cell] > world.ground[cell] && world.terrain.kind[cell] !== Block.Leaf);
  const everDormant = new Set(laid.flatMap(({ cells, rises }) => (rises ? cells : [])));
  const dice = mulberry32(1);
  /** Heights that these cells can have as rubble once all on them has been shot down: up to 2 blocks, and up to 1 beside open ground. */
  const heapOn = (cells: readonly number[], roll: () => number): Map<number, number> => {
    const isLow = (cell: number) => besideOf(cell).some((to) => world.terrain.height[to] <= world.ground[to] && !everDormant.has(to));
    return new Map(cells.map((cell) => [cell, world.ground[cell] + Math.min(isLow(cell) ? 1 : 2, roll())]));
  };
  /** The first cell of what a stage has let stand onto which the narrowest hull gets, over its real height; -1 for none. */
  const climbedIn = (state: State): number => {
    const walls = wallsOf(state);
    if (walls.length === 0) return -1;
    const key = lookKey(state);
    let cell = climbs.get(key);
    if (cell === undefined) {
      const up = state.come.flatMap(({ stage, risen }, table) => risen.flatMap((from) => dormantsOf(table, from).filter(({ rises }) => rises!.to > stage)));
      /** Onto any of these cells, with rubble there. */
      const isDriven = (on: readonly number[], heaps: ReadonlyMap<number, number> = new Map()) => {
        const tops = new Map([...up.flatMap(({ cells, rises }) => cells.map((of) => [of, rises!.height] as const)), ...heaps]);
        const ways = waysOf(new Look(world, hangingIn(state), [], waterOf(state.sunk), tops), WIDTHS.length - 1, false, state.sunk);
        return on.find((of) => ways[of]);
      };
      cell = isDriven(walls);
      for (const one of up) {
        // The buildings alone, and with them all others that a shot can break: each as high as it gets, and by chance.
        const all = [...built, ...up.filter((other) => other !== one && other.rises!.by !== null).flatMap(({ cells }) => cells)];
        for (const heaps of [heapOn(built, () => 2), heapOn(all, () => 2), heapOn(all, () => randInt(dice, 0, 2))]) cell ??= isDriven(one.cells, heaps);
      }
      climbs.set(key, cell ??= -1);
    }
    return cell;
  };
  const hangingIn = (state: State) => laid.flatMap(({ slabs = [], drop }, i) => {
    if (drop) return drop.slice(state.come[tables.indexOf(i)].stage).flatMap((stage) => stage.slabs.map((of) => ({ slab: slabs[of], of: i })));
    return state.down.has(i) ? [] : slabs.map((slab) => ({ slab, of: i }));
  });
  const lookKey = (state: State) => (
    `${wallsOf(state).sort((a, b) => a - b).join()} ${hangingIn(state).map(({ slab, of }) => [of, slabs(slab)].join(':')).join()} ${[...state.sunk].sort((a, b) => a - b).join()}`
  );
  const lookAt = (state: State): Look => {
    const key = lookKey(state);
    let look = looks.get(key);
    if (!look) looks.set(key, look = new Look(world, hangingIn(state), wallsOf(state).sort((a, b) => a - b), waterOf(state.sunk)));
    return look;
  };
  const slabs = ({ cells, top }: { cells: readonly number[]; top: number }) => `${cells[0]}-${top}`;
  const keyOf = ({ sunk, down, come }: State) => `${sunk.size > 0 ? `sunk ${[...sunk].sort((a, b) => a - b)}, ` : ''}${[...down].sort((a, b) => a - b)} ${come.map(({ stage, risen }) => [stage, ...risen]).join(' ')}`;
  const sizeOf = ({ sunk, down, come }: State) => sunk.size + down.size + come.reduce((sum, { stage }) => sum + stage, 0);
  const cellsOf = (deck: number) => laid[deck].slabs![0].cells;
  const untouched = tables.map(() => ({ stage: 0, risen: [] }));

  const known = new Map<string, Seen>();
  const queue: Seen[] = [];
  const enter = (state: State, been: readonly Uint8Array[] | null, falls: readonly number[], cover: Uint8Array | null): string | null => {
    const key = keyOf(state);
    let seen = known.get(key);
    if (!seen) {
      seen = { state, been: WIDTHS.map(() => new Uint8Array(2 * LEVEL)) };
      known.set(key, seen);
      queue.push(seen);
      queue.sort((a, b) => sizeOf(a.state) - sizeOf(b.state));
    }
    const look = lookAt(state);
    if (state.sunk.size === 0 && !look.ways(first, 0)[second]) return `starts cut off in ${key}`;
    const climbed = climbedIn(state);
    if (climbed >= 0) return `climbed at ${climbed} in ${key}`;
    const cleared = riders.length > 0 ? lookAt({ ...state, down: new Set([...state.down, ...riders]) }) : look;
    for (const [width, all] of seen.been.entries()) {
      const [reached, home] = [waysOf(look, width, false, state.sunk), waysOf(look, width, true, state.sunk)];
      const left: number[] = [];
      for (const deck of falls) {
        const landing = cellsOf(deck).filter((cell) => look.fits(cell, width));
        if (landing.length === 0) return `no room under ${deck} in ${key}`;
        left.push(...landing.filter((cell) => !home[cell]));
      }
      if (been) {
        for (let cell = 0; cell < LEVEL; cell++) if (been[width][cell] && !cover?.[cell]) all[cell] = 1;
        for (const deck of decks) if (!state.down.has(deck)) for (const cell of cellsOf(deck)) all[cell + LEVEL] ||= been[width][cell + LEVEL];
      }
      for (let place = 0; place < reached.length; place++) if (reached[place]) all[place] = 1;
      for (let cell = 0; cell < LEVEL; cell++) if (all[cell] && !home[cell]) left.push(cell);
      const shut = left.length > 0 ? stuck([...new Set(left)], look, home, width) : null;
      if (shut !== null) return `shut in at ${shut} for width ${width} in ${key}`;
      // Who is on a deck gets off it by what is left; one that is half over a new rail drives away from that first.
      const off = waysOf(cleared, width, true, state.sunk);
      for (const deck of decks) {
        if (state.down.has(deck)) continue;
        for (const cell of cellsOf(deck)) {
          if (!all[cell + LEVEL] || off[cell + LEVEL]) continue;
          if (!drivesOff(cleared, cell, (to) => off[to + LEVEL] === 1, WIDTHS[width])) return `stranded on ${deck} at ${cell} for width ${width} in ${key}`;
        }
      }
    }
    return null;
  };
  /**
   * The decks that hang by nothing once these are down: from no place on one does the widest vehicle get to the ground of the starts, by the
   * ways that last. Whether the spans are down by then or not is all the same to the fall of one.
   */
  const hangsOn = (down: ReadonlySet<number>): number[] => {
    const sunk = new Set(passing);
    const home = waysOf(lookAt({ sunk, down: new Set([...down, ...riders]), come: untouched }), 0, true, sunk);
    return decks.filter((deck) => !down.has(deck) && !cellsOf(deck).some((cell) => home[cell + LEVEL]));
  };

  const start: State = { sunk: new Set(), down: new Set(), come: untouched };
  const why = enter(start, null, [], null);
  if (why) return why;
  const alone = lookAt({ sunk: new Set(), down: new Set(riders), come: untouched }).ways(first, 0);
  if (decks.some((deck) => cellsOf(deck).every((cell) => !alone[cell + LEVEL]))) return 'no way on';
  for (let seen = queue.shift(); seen; seen = queue.shift()) {
    const { state, been } = seen;
    for (const deck of decks) {
      if (state.down.has(deck)) continue;
      const falls = [deck, ...strandedBy(laid, (i) => i === deck || state.down.has(i))];
      const down = new Set([...state.down, ...falls, ...riders.filter((rider) => falls.includes(laid[rider].on!))]);
      const others = hangsOn(new Set([...state.down, deck]));
      if (others.some((of) => !falls.includes(of))) return `deck ${others} hangs with no way off after ${deck} in ${keyOf(state)}`;
      if (falls.slice(1).some((of) => !others.includes(of))) return `deck ${falls.slice(1)} falls with a way off after ${deck} in ${keyOf(state)}`;
      const harm = enter({ ...state, down }, been, falls, null);
      if (harm) return harm;
    }
    for (const span of passing) {
      if (state.sunk.has(span)) continue;
      const after = { ...state, sunk: new Set([...state.sunk, span]) };
      const [before, then] = [lookAt(state), lookAt(after)];
      for (const [width, all] of been.entries()) {
        const [had, has] = [waysOf(before, width, true, state.sunk), waysOf(then, width, true, after.sunk)];
        for (const deck of decks) {
          if (state.down.has(deck)) continue;
          for (const cell of cellsOf(deck)) {
            if (!all[cell + LEVEL] || !had[cell + LEVEL] || has[cell + LEVEL]) continue;
            if (!drivesOff(then, cell, (to) => has[to + LEVEL] === 1, WIDTHS[width])) return `shut off on ${deck} at ${cell} for width ${width} in ${keyOf(after)}`;
          }
        }
      }
      const onDecks = been.map((all) => all.map((has, place) => (place < LEVEL ? 0 : has))); // the ground is for the map
      const harm = enter(after, onDecks, [], null);
      if (harm) return harm;
    }
    for (const rider of riders) {
      if (state.down.has(rider)) continue;
      const harm = enter({ ...state, down: new Set([...state.down, rider]) }, been, [], null);
      if (harm) return harm;
    }
    for (const [table, { stage, risen }] of state.come.entries()) {
      if (stage === covers[table].length) continue;
      const cover = covers[table][stage];
      const then = (what: readonly number[]) => ({
        ...state, come: state.come.map((one, i) => (i === table ? { stage: stage + 1, risen: what.filter((from) => dormantsOf(table, from).some(({ rises }) => rises!.to > stage + 1)) } : one)),
      });
      const harm = enter(then(risen), been, [], null) ?? (cover && enter(then([...risen, stage + 1]), been, [], cover));
      if (harm) return harm;
    }
  }
  return null;
}

/** Blocks that a vehicle drives in a tick, and the directions in which it is tried. */
const STEP = 0.1;
const WAYS = 72;

/**
 * Whether a hull in the middle of this cell of a deck gets to one that is `out`, by steps as long as those of a tick: as in the match, over
 * nothing in its way that this brings nearer.
 */
function drivesOff(look: Look, from: number, isOut: (cell: number) => boolean, radius: number): boolean {
  const { of } = look;
  const [deck, level] = [of[from], look.levelOf(from + LEVEL)];
  /** Not over anything in its way, or no nearer to that than from where it comes. */
  const mayStep = (x: number, z: number, x0 = x, z0 = z, isFree = false): boolean => {
    for (let cz = Math.floor(z) - 2; cz <= Math.floor(z) + 2; cz++) {
      for (let cx = Math.floor(x) - 2; cx <= Math.floor(x) + 2; cx++) {
        const away = distanceToCell(x, z, cx, cz);
        if (away < radius && (isFree || away < distanceToCell(x0, z0, cx, cz)) && look.isBad(cz * MAP_W + cx, level, away, true)) return false;
      }
    }
    return true;
  };
  const queue = [[(from % MAP_W) + 0.5, Math.floor(from / MAP_W) + 0.5]];
  const seen = new Set<string>();
  for (const [x, z] of queue) {
    const cell = Math.floor(z) * MAP_W + Math.floor(x);
    if (isOut(cell) && mayStep(x, z, x, z, true)) return true;
    for (let way = 0; way < WAYS; way++) {
      const [nx, nz] = [x + STEP * Math.cos((way * 2 * Math.PI) / WAYS), z + STEP * Math.sin((way * 2 * Math.PI) / WAYS)];
      const key = [nx, nz].map((at) => Math.round(at * 16)).join();
      if (seen.has(key) || of[Math.floor(nz) * MAP_W + Math.floor(nx)] !== deck || !mayStep(nx, nz, x, z)) continue;
      seen.add(key);
      queue.push([nx, nz]);
    }
  }
  return false;
}

/**
 * One of these cells from which a hull gets nowhere, or null: from the middle of a cell where it fits to that of the next, or over places half
 * a block apart at which the widest is over none of the walls.
 */
function stuck(left: readonly number[], look: Look, home: Uint8Array, width: number): number | null {
  const { walls } = look;
  if (walls.length === 0) return left[0];
  const out = new Set<number>();
  const free = (cell: number) => [0, 0.5, 1].flatMap((dx) => [0, 0.5, 1].map((dz) => [(cell % MAP_W) + dx, Math.floor(cell / MAP_W) + dz]))
    .filter(([x, z]) => walls.every((wall) => distanceToCell(x, z, wall % MAP_W, Math.floor(wall / MAP_W)) >= WIDEST_RADIUS)).map(String);
  const isOut = (cell: number) => home[cell] === 1 || out.has(cell);
  for (let before = -1; before !== out.size;) {
    before = out.size;
    for (const cell of left) {
      if (isOut(cell)) continue;
      const own = free(cell);
      const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
      const around = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dz) => [x + dx, z + dz])).filter(([nx, nz]) => nx >= 0 && nx < MAP_W && nz >= 0 && nz < MAP_D)
        .map(([nx, nz]) => nz * MAP_W + nx).filter((to) => to !== cell && isOut(to));
      const beside = besideOf(cell);
      if (around.some((to) => (beside.includes(to) && look.fits(cell, width) && look.fits(to, width)) || free(to).some((place) => own.includes(place)))) out.add(cell);
    }
  }
  return left.find((cell) => !isOut(cell)) ?? null;
}
