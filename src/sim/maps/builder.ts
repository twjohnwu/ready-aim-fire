import { Block, MAP_D, MAP_W } from '../../contract';
import type { Scenery, SceneryKind, Slab, Span } from '../../contract';
import { randInt } from '../rng';
import type { Barrage, Scheduled } from '../barrage';
import type { ScheduledFountain } from '../fountain';
import type { Rng } from '../rng';
import type { Starts, World3 } from '../terrain';
import type { Track } from '../train';

export const OPEN_GROUND = 3;
/** Top of a decorated Christmas tree: no other tree on a map that has them is as tall, which tells them apart. */
export const CHRISTMAS_TREE = OPEN_GROUND + 7;

type Area = readonly [x0: number, x1: number, z0: number, z1: number];

/** So many small things of one kind at random places of an area, both ends of each side included. */
export interface Strewn { kind: SceneryKind; count: number; area: readonly [x0: number, x1: number, z0: number, z1: number] }

/** The points of a span that declares none, as many as a building has, and the most that one may declare. */
export const SPAN_POINTS = 3;
export const SPAN_POINTS_MAX = 9;

/** What a span is like; its deck lies at the height of open ground unless told otherwise. */
export interface SpanStyle { kind: Block; height?: number; points?: number; unbreakable?: true }

/** So high the grid that shots are checked against can tell of a slab (Terrain.roof). */
const HIGHEST = 255;

/**
 * What a slab is like: its underside is 4 blocks over open ground, and it is 1 block thick, unless told otherwise. `points`: only
 * of one that falls by itself; the stages of a drop table have their own. `model`: see Slab. `deck`: vehicles stand and drive on it too.
 */
export interface SlabStyle { kind: Block; bottom?: number; top?: number; points?: number; model?: string; deck?: true }

/** What stands on a deck; `height` is the top of it, as that of fill(). `points`: as many as a building has when left out. */
export interface RiderStyle { kind: Block; height: number; points?: number }

/**
 * `footprint`: that of the structure of which it is a part, by a number of newFootprint(); one of its own when left out. `points`: those
 * that the structure starts with, from 1, for a stall that one shell brings down; as many as a building has when left out. `openable`: it may
 * stand across the way between the starts, which then has to be shot open: see waysThrough() in slabplan.ts.
 */
export interface FillStyle { footprint?: number; points?: number; openable?: true }

/**
 * `height`: the top of its columns. `wreck`: it is what is left of the thing itself, so that the next stage breaks it. A pile of rubble
 * may be one as well: that is driven over only where it is low enough. `points`: as many as a building has when left out; a wreck has those of its stages.
 */
export interface DormantStyle { kind: Block; height: number; wreck?: true; points?: number }

/** One stage of what comes down in stages. The slabs and dormant buildings go by the numbers that slab() and dormant() give. */
export interface StageStyle {
  /** So many points bring it on, after the stage before; 1 when left out. */
  points?: number;
  /** Any shot that strikes it takes a point, the beam and the sword too: for what one hit brings down, whatever it is. */
  any?: true;
  /** The slabs that fall. */
  falls?: readonly number[];
  /**
   * What it does to a vehicle under what falls, and where something then stands: so much damage, or 'kill' for all that it has. As
   * a slab falls it kills when this is left out, and else it does nothing.
   */
  harm?: number | 'kill';
  /**
   * The dormant buildings that stand from then on, all of them whole, or none at all when a vehicle is at any part of one. One under a slab
   * that falls later is crushed by that.
   */
  stands?: readonly number[];
  /** Those of the stages before that are gone from then on, so that others may stand there. A wreck goes with the stage after its own in any case. */
  clears?: readonly number[];
  /** The cells that fuel tanks fall onto, each where nothing is in its way then: see mayFallOn() in fuel.ts. */
  tanks?: readonly number[];
}

/** The stages of one thing, the first one first. */
export type DropPlan = readonly (StageStyle & { points: number })[];

/** The boats of a drawbridge. Their lane leads across the road, over water with water on both sides of it. */
export interface BoatStyle {
  /** The cells along the road that a boat takes, both ends included: between the two raised halves. */
  lane: readonly [first: number, last: number];
  /** Across the road: the cell that its stern is on as the bridge opens, and the one that its bow never goes beyond. */
  from: number;
  to: number;
  /** In cells; 6 when left out. */
  length?: number;
  /** What it takes to sink one: as many as a building has when left out. */
  points?: number;
}

/** A drawbridge: its middle part is as a span, and `along` is the axis of the road over it. */
export interface DrawbridgeStyle extends SpanStyle, Pick<Scheduled, 'rounds' | 'modes'> {
  along: 'x' | 'z';
  boat: BoatStyle;
}

const BOAT_LENGTH = 6;

/** What the map has declared of its drawbridge; the two halves are the spans with these places. */
export interface BridgePlan extends Pick<Scheduled, 'rounds' | 'modes'> {
  along: 'x' | 'z';
  area: readonly [x0: number, x1: number, z0: number, z1: number];
  spans: readonly [number, number];
  boat: Required<BoatStyle>;
}

/** What a ferry is like; its deck lies at the height of open ground unless told otherwise. */
export interface FerryStyle { kind: Block; height?: number }

/** What the map has declared of its ferry. */
export interface FerryPlan extends Required<FerryStyle> {
  area: readonly [x0: number, x1: number, z0: number, z1: number];
  along: 'x' | 'z';
  by: number;
}

/** What barges are like: how high the deck of each is and the top of its stacks, and when they come (see bargeplan.ts); a stack has the points of a building unless told otherwise. */
export interface BargeStyle extends Pick<Scheduled, 'rounds' | 'modes'> { deck?: number; top: number; points?: number }

/** What the map has declared of its barges: the cells of each hull, and those of each stack. */
export interface BargePlan extends Required<BargeStyle> {
  hulls: readonly (readonly number[])[];
  stacks: readonly (readonly number[])[];
}

export class Builder {
  readonly world: World3;
  /** Which structure each cell was built as; 0 for ground and trees. */
  readonly footprint = new Uint16Array(MAP_W * MAP_D);
  /** What the structures start with that have other points than a building, by their footprints; see fill(). */
  readonly points = new Map<number, number>();
  /** The footprints of those that may bar the way between the starts; see fill(). */
  readonly openable = new Set<number>();
  /** Set by a map whose vehicles do not start at the usual places. */
  starts?: Starts;
  /** What fires at the map itself, in the order in which it is drawn. */
  readonly barrages: Barrage[] = [];
  /** The tracks that trains run on, in the order in which their schedules are drawn. */
  readonly tracks: Track[] = [];
  /** When its sandstorms come, at least two rounds from one to the next. */
  storm?: Scheduled;
  /** The same of a fountain show; its wall is to stand on water, where no vehicle can be. */
  fountain?: ScheduledFountain;
  /** The cells of its fuel tanks, for a map that lays them out itself; an empty list for none at all. */
  fuel?: readonly number[];
  /** Cells that the scattered cover keeps clear of: none of it stands on one or right beside it, corner to corner too. */
  readonly keepClear: number[] = [];
  /** The small things that are driven through, at most one to a cell, where the map wants them. */
  readonly scenery: Scenery[] = [];
  /** And those that are laid out by chance once all else is there: on free ground, off the tracks, tanks and starts. */
  readonly strewn: Strewn[] = [];
  /** Names for buildings, each with any one cell of its building. */
  readonly landmarks: Record<string, number> = {};
  /** The cell of a tree that breaks the fuel tanks up to 2 cells from its cell as it is felled. */
  bigTree?: number;
  /** The cells of its fire hydrants, on open ground. */
  readonly hydrants: number[] = [];
  /** The spans of its bridges; see span(). */
  readonly spans: Span[] = [];
  /** See drawbridge(). */
  bridge?: BridgePlan;
  /** See ferry(). */
  ferryPlan?: FerryPlan;
  /** See barges(). */
  bargePlan?: BargePlan;
  /** What hangs over its ground; see slab(). */
  readonly slabs: (Slab & { points?: number })[] = [];
  /** See on(). */
  readonly riders: ({ deck: number; cells: number[] } & RiderStyle)[] = [];
  /** See hold(). */
  readonly holds: { deck: number; cells: readonly number[] }[] = [];
  /** See drop(). */
  readonly drops: DropPlan[] = [];
  /** See dormant(). */
  readonly dormants: ({ cells: number[] } & DormantStyle)[] = [];
  /** The cells of deep water; see deepWater(). */
  readonly deep = new Set<number>();
  private footprints = 0;

  constructor(top: Block) {
    const size = MAP_W * MAP_D;
    this.world = {
      terrain: {
        height: new Uint8Array(size).fill(OPEN_GROUND),
        kind: new Uint8Array(size).fill(top),
        crater: new Uint8Array(size),
      },
      ground: new Uint8Array(size).fill(OPEN_GROUND),
    };
  }

  /** Drivable ground (or water): x0..x1 and z0..z1, both ends included. */
  land(x0: number, x1: number, z0: number, z1: number, height: number, kind: Block): void {
    this.fill(x0, x1, z0, z1, height, kind);
    for (let z = Math.max(0, z0); z <= Math.min(MAP_D - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(MAP_W - 1, x1); x++) {
        this.world.ground[z * MAP_W + x] = height;
      }
    }
  }

  /** Water in which a vehicle drowns; that of land() only blocks the way. Ground laid over it later is ground again. */
  deepWater(x0: number, x1: number, z0: number, z1: number, height = OPEN_GROUND - 1): void {
    this.land(x0, x1, z0, z1, height, Block.Water);
    for (const cell of cellsIn(x0, x1, z0, z1)) this.deep.add(cell);
  }

  /**
   * A span of a bridge over the water that is there by now, deep or not, which shows again when the span falls. Other
   * ground, such as rails, may be laid on it afterwards, at the height of its deck.
   */
  span(x0: number, x1: number, z0: number, z1: number, { kind, height = OPEN_GROUND, points = SPAN_POINTS, unbreakable }: SpanStyle): void {
    const { terrain } = this.world;
    const cells = cellsIn(x0, x1, z0, z1);
    const under = cells.map((cell) => terrain.height[cell]);
    if (cells.length === 0 || cells.some((cell) => terrain.kind[cell] !== Block.Water)) throw new Error('a span has to be over water');
    if (kind === Block.Water || under.some((level) => level >= height)) throw new Error('the deck of a span has to be above the water');
    if (!Number.isInteger(points) || points < 1 || points > SPAN_POINTS_MAX) throw new Error(`a span cannot have ${points} points`);
    this.land(x0, x1, z0, z1, height, kind);
    this.spans.push({ cells, under, points, lost: 0, ...(unbreakable && { unbreakable }) });
  }

  /**
   * The middle part of a bridge that opens for boats, over the water that is there by now: two spans, one for each half, that
   * are raised about their outer ends. The road leads on from both ends; one to a map. What else it asks for tells layBridge()
   * in bridgeplan.ts.
   */
  drawbridge(x0: number, x1: number, z0: number, z1: number, { along, rounds, modes, boat, ...deck }: DrawbridgeStyle): void {
    if (this.bridge) throw new Error('a map can have one drawbridge');
    const [first, last] = along === 'x' ? [x0, x1] : [z0, z1];
    const long = last - first + 1;
    if (long < 4 || long % 2 !== 0) throw new Error('the two halves of a drawbridge have to be of one length, at least 2 cells');
    const middle = first + long / 2;
    if (along === 'x') {
      this.span(x0, middle - 1, z0, z1, deck);
      this.span(middle, x1, z0, z1, deck);
    } else {
      this.span(x0, x1, z0, middle - 1, deck);
      this.span(x0, x1, middle, z1, deck);
    }
    const { length } = this.spans;
    this.bridge = {
      along, rounds, modes, area: [x0, x1, z0, z1], spans: [length - 2, length - 1],
      boat: { length: BOAT_LENGTH, points: SPAN_POINTS, ...boat },
    };
  }

  /**
   * A ferry that takes one vehicle at a time over water. x0..x1 and z0..z1, both ends included, are its deck at the first pier, and at the
   * second one that is `by` cells farther along the axis; one to a map. Every check of the map takes it for a way. What else it asks for
   * tells layFerry() in ferryplan.ts.
   */
  ferry(x0: number, x1: number, z0: number, z1: number, along: 'x' | 'z', by: number, { kind, height = OPEN_GROUND }: FerryStyle): void {
    if (this.ferryPlan) throw new Error('a map can have one ferry');
    this.ferryPlan = { area: [x0, x1, z0, z1], along, by, kind, height };
  }

  /**
   * Barges with stacks on them that lie in the water for one round, now and then: the areas of the hulls and those of the stacks, both ends
   * of each side included. One row of them to a map. What else it asks for tells layBarges() in bargeplan.ts.
   */
  barges(hulls: readonly Area[], stacks: readonly Area[], { deck = OPEN_GROUND, points = SPAN_POINTS, ...style }: BargeStyle): void {
    if (this.bargePlan) throw new Error('a map can have one row of barges');
    this.bargePlan = { hulls: hulls.map((area) => cellsIn(...area)), stacks: stacks.map((area) => cellsIn(...area)), deck, points, ...style };
  }

  /**
   * A roof over the ground that is there: x0..x1 and z0..z1, both ends included. It is a building of its own that falls as a
   * whole, and needs nothing to carry it, unless a drop() says how it falls. What stands beside it is laid out as on any other
   * map. Returns its number for drop(). What else it asks for tells laySlabs() in slabplan.ts.
   * With `deck` it is a part of a raised road: vehicles get onto its top from ground, or from another deck, that is no more than a
   * block higher or lower right beside it, and on all other sides it has a rail. Each one falls by itself, with what is on it, and with
   * the pieces from which no way leads off then. The widest vehicle has to get onto it, all by itself between what it leads to, and to
   * have a way out from under it once all of them are down. It hangs clear of who is under it or beside it, and over no way onto another one.
   */
  slab(x0: number, x1: number, z0: number, z1: number, { kind, bottom = OPEN_GROUND + 4, top = bottom + 1, points, model, deck }: SlabStyle): number {
    const cells = cellsIn(x0, x1, z0, z1);
    if (cells.length === 0) throw new Error('a slab has to be on the map');
    if (!Number.isInteger(bottom) || !Number.isInteger(top) || top <= bottom || top > HIGHEST) throw new Error(`a slab cannot lie from ${bottom} up to ${top}`);
    if (points !== undefined && !isCount(points)) throw new Error(`a slab cannot have ${points} points`);
    this.slabs.push({ cells, bottom, top, kind, ...(points !== undefined && { points }), ...(model && { model }), ...(deck && { deck }) });
    return this.slabs.length - 1;
  }

  /**
   * Something that stands on a deck, by the number that slab() gave: a car, which is only in the way, or a truck, which is cover as
   * well. It is a building of its own with the points of any other, and is gone with the deck.
   */
  on(deck: number, x0: number, x1: number, z0: number, z1: number, { kind, height, points }: RiderStyle): void {
    const cells = cellsIn(x0, x1, z0, z1);
    if (cells.length === 0) throw new Error('what stands on a deck has to be on the map');
    if (NOT_BUILT.includes(kind)) throw new Error('what stands on a deck has to be of something that is built');
    if (!Number.isInteger(height) || height > HIGHEST) throw new Error(`what stands on a deck cannot be ${height} high`);
    if (points !== undefined && !isCount(points)) throw new Error(`what stands on a deck cannot have ${points} points`);
    this.riders.push({ deck, cells, height, kind, ...(points !== undefined && { points }) });
  }

  /** The fuel tanks (`fuel`) and the scenery that the map declares on these cells are on that deck, and not on the ground under it. */
  hold(deck: number, cells: readonly number[]): void {
    this.holds.push({ deck, cells });
  }

  /**
   * A building that is not there yet: a stage of a drop() lets it stand on this open ground, where nobody can climb it: see climbedOf() in
   * slabplan.ts. Returns its number for that.
   */
  dormant(x0: number, x1: number, z0: number, z1: number, { kind, height, wreck, points }: DormantStyle): number {
    const cells = cellsIn(x0, x1, z0, z1);
    if (cells.length === 0) throw new Error('a dormant building has to be on the map');
    if (NOT_BUILT.includes(kind)) throw new Error('a dormant building has to be of something that is built');
    if (!Number.isInteger(height) || height > HIGHEST) throw new Error(`a dormant building cannot be ${height} high`);
    if (points !== undefined && (wreck || !isCount(points))) throw new Error(`a dormant building${wreck ? ' that is a wreck' : ''} cannot have ${points} points`);
    this.dormants.push({ cells, height, kind, ...(wreck && { wreck }), ...(points !== undefined && { points }) });
    return this.dormants.length - 1;
  }

  /**
   * How slabs come down in stages, each brought on by points of its own, and what they leave there. All that is named in one table is
   * one thing: a shot that reaches any slab of it, or its wreck, takes points off the whole. In any order in which its tables can
   * come about, the map has to leave the way from start to start open, and one out of every place that a vehicle can have driven to. One
   * slab of a table at most has a `model`.
   */
  drop(stages: readonly StageStyle[]): void {
    if (stages.length === 0) throw new Error('a drop table has to have a stage');
    const plan = stages.map((stage) => ({ points: 1, ...stage }));
    for (const { points, harm = 0 } of plan) {
      if (!isCount(points)) throw new Error(`a stage cannot take ${points} points`);
      if (harm !== 'kill' && !(harm >= 0 && Number.isFinite(harm))) throw new Error(`a stage cannot do ${harm} damage`);
    }
    this.drops.push(plan);
  }

  /** A number for a structure that takes more than one fill(). */
  newFootprint(): number {
    return ++this.footprints;
  }

  /** Something standing on the ground: height is the top of the column. Its style, or the number of its footprint alone. */
  fill(
    x0: number, x1: number, z0: number, z1: number, height: number, kind: Block, style: number | FillStyle = {},
  ): void {
    const { footprint = this.newFootprint(), points, openable } = typeof style === 'number' ? { footprint: style } as FillStyle : style;
    if (points !== undefined) {
      if (!isCount(points) || kind === Block.Leaf) throw new Error(`${kind === Block.Leaf ? 'a tree' : 'a building'} cannot have ${points} points`);
      this.points.set(footprint, points);
    }
    if (openable) {
      if (kind === Block.Leaf) throw new Error('a tree cannot be openable');
      this.openable.add(footprint);
    }
    for (let z = Math.max(0, z0); z <= Math.min(MAP_D - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(MAP_W - 1, x1); x++) {
        this.world.terrain.height[z * MAP_W + x] = height;
        this.world.terrain.kind[z * MAP_W + x] = kind;
        this.footprint[z * MAP_W + x] = kind === Block.Leaf ? 0 : footprint;
      }
    }
  }
}

/** What a dormant building cannot be of: that is ground, or a tree. */
const NOT_BUILT = [Block.Water, Block.Scorched, Block.Leaf, Block.Grass]; // on grass a fire would burn on, on top of what has risen under it

const isCount = (points: number): boolean => Number.isInteger(points) && points >= 1 && points <= SPAN_POINTS_MAX;

/** The cells of an area that are on the map, both ends of each side included. */
function cellsIn(x0: number, x1: number, z0: number, z1: number): number[] {
  const cells: number[] = [];
  for (let z = Math.max(0, z0); z <= Math.min(MAP_D - 1, z1); z++) {
    for (let x = Math.max(0, x0); x <= Math.min(MAP_W - 1, x1); x++) cells.push(z * MAP_W + x);
  }
  return cells;
}

/** Whether an area of `w` by `d` cells has any on the lanes of a track. */
export function reachesTrack({ along, lanes: [first, last] }: Track, x: number, z: number, w = 1, d = 1): boolean {
  const [lane, wide] = along === 'x' ? [z, d] : [x, w];
  return lane <= last && lane + wide > first;
}

/** Width along the row and height above the ground, both from and to. */
interface Row { kinds: readonly Block[]; wide: [number, number]; high: [number, number]; gap?: number; base?: number }

/** A row of buildings along the long side of an area, each as deep as the area; `gap` is the chance of a lane after one. */
export function houses(b: Builder, rng: Rng, [x0, x1, z0, z1]: readonly number[], row: Row): void {
  const { kinds, wide, high, gap = 0, base = OPEN_GROUND } = row;
  const alongX = x1 - x0 >= z1 - z0;
  const to = alongX ? x1 : z1;
  for (let at = alongX ? x0 : z0; at <= to;) {
    let end = at + randInt(rng, ...wide) - 1;
    if (end >= to - 1) end = to;
    const top = base + randInt(rng, ...high);
    const kind = kinds[randInt(rng, 0, kinds.length - 1)];
    if (alongX) b.fill(at, end, z0, z1, top, kind);
    else b.fill(x0, x1, at, end, top, kind);
    at = end + (rng() < gap ? 3 : 1);
  }
}

export function christmasTree(b: Builder, x: number, z: number): void {
  b.fill(x, x, z, z, CHRISTMAS_TREE, Block.Leaf);
}

/** Whether nothing stands on an area of `w` by `d` cells or right beside it, and none of that is water. */
export function isFree({ world: { terrain, ground } }: Builder, x: number, z: number, w: number, d: number): boolean {
  for (let cz = Math.max(0, z - 1); cz <= Math.min(MAP_D - 1, z + d); cz++) {
    for (let cx = Math.max(0, x - 1); cx <= Math.min(MAP_W - 1, x + w); cx++) {
      const cell = cz * MAP_W + cx;
      if (terrain.height[cell] !== ground[cell] || terrain.kind[cell] === Block.Water) return false;
    }
  }
  return true;
}

/**
 * Puts up to `count` small things of `w` by `d` cells, trees among them, at random free places of an area, a clear cell around
 * each. None is put on a track that the map has declared by then.
 */
export function strew(
  b: Builder, rng: Rng, count: number, [x0, x1, z0, z1]: readonly number[], w: number, d: number,
  put: (x: number, z: number) => void,
): void {
  for (let tries = 0, done = 0; done < count && tries < count * 20; tries++) {
    const x = randInt(rng, x0, x1 - w + 1);
    const z = randInt(rng, z0, z1 - d + 1);
    if (!isFree(b, x, z, w, d) || b.tracks.some((track) => reachesTrack(track, x, z, w, d))) continue;
    put(x, z);
    done++;
  }
}
