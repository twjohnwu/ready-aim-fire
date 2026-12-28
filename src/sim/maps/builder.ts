import { Block, MAP_D, MAP_W } from '../../contract';
import type { Scenery, SceneryKind, Span } from '../../contract';
import { randInt } from '../rng';
import type { Barrage, Scheduled } from '../barrage';
import type { Rng } from '../rng';
import type { Starts, World3 } from '../terrain';
import type { Track } from '../train';

export const OPEN_GROUND = 3;
/** Top of a decorated Christmas tree: no other tree on a map that has them is as tall, which tells them apart. */
export const CHRISTMAS_TREE = OPEN_GROUND + 7;

/** So many small things of one kind at random places of an area, both ends of each side included. */
export interface Strewn { kind: SceneryKind; count: number; area: readonly [x0: number, x1: number, z0: number, z1: number] }

/** The points of a span that declares none, as many as a building has, and the most that one may declare. */
export const SPAN_POINTS = 3;
export const SPAN_POINTS_MAX = 9;

/** What a span is like; its deck lies at the height of open ground unless told otherwise. */
export interface SpanStyle { kind: Block; height?: number; points?: number; unbreakable?: true }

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

export class Builder {
  readonly world: World3;
  /** Which structure each cell was built as; 0 for ground and trees. */
  readonly footprint = new Uint16Array(MAP_W * MAP_D);
  /** Set by a map whose vehicles do not start at the usual places. */
  starts?: Starts;
  /** What fires at the map itself, in the order in which it is drawn. */
  readonly barrages: Barrage[] = [];
  /** The tracks that trains run on, in the order in which their schedules are drawn. */
  readonly tracks: Track[] = [];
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
  /** The spans of its bridges; see span(). */
  readonly spans: Span[] = [];
  /** See drawbridge(). */
  bridge?: BridgePlan;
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

  /** A number for a structure that takes more than one fill(). */
  newFootprint(): number {
    return ++this.footprints;
  }

  /** Something standing on the ground: height is the top of the column. */
  fill(
    x0: number, x1: number, z0: number, z1: number, height: number, kind: Block, footprint = this.newFootprint(),
  ): void {
    for (let z = Math.max(0, z0); z <= Math.min(MAP_D - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(MAP_W - 1, x1); x++) {
        this.world.terrain.height[z * MAP_W + x] = height;
        this.world.terrain.kind[z * MAP_W + x] = kind;
        this.footprint[z * MAP_W + x] = kind === Block.Leaf ? 0 : footprint;
      }
    }
  }
}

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
