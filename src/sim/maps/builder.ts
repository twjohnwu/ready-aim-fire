import { Block, MAP_D, MAP_W } from '../../contract';
import { randInt } from '../rng';
import type { Rng } from '../rng';
import type { World3 } from '../terrain';

export const OPEN_GROUND = 3;
/** Top of a decorated Christmas tree: no other tree on a map that has them is as tall, which tells them apart. */
export const CHRISTMAS_TREE = OPEN_GROUND + 7;

export class Builder {
  readonly world: World3;
  /** Which structure each cell was built as; 0 for ground and trees. */
  readonly footprint = new Uint16Array(MAP_W * MAP_D);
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

/** Puts up to `count` small things of `w` by `d` cells at random free places of an area, a clear cell around each. */
export function strew(
  b: Builder, rng: Rng, count: number, [x0, x1, z0, z1]: readonly number[], w: number, d: number,
  put: (x: number, z: number) => void,
): void {
  for (let tries = 0, done = 0; done < count && tries < count * 20; tries++) {
    const x = randInt(rng, x0, x1 - w + 1);
    const z = randInt(rng, z0, z1 - d + 1);
    if (!isFree(b, x, z, w, d)) continue;
    put(x, z);
    done++;
  }
}
