// The ground under what stands on it, for the picture: the match's state has the top of each column only.
import { Block, MAP_W, type Terrain } from '../contract';
import { deckTop, isHeldUp } from '../sim/deck';
import { inMap, OPEN_GROUND } from '../sim/terrain';

/** What a tree, a building or a cover object can be of. Some ground is of concrete too, next to a road of its height. */
const STANDING: ReadonlySet<Block> = new Set([Block.Leaf, Block.Wood, Block.Brick, Block.Concrete, Block.Metal]);

const stands = ({ kind, height }: Terrain, cell: number): boolean => height[cell] > OPEN_GROUND && STANDING.has(kind[cell]);

/**
 * How high the ground is on a cell, under a tree or building that stands there. A tree stands on the open ground of every
 * map; a building may stand on a hill, so it is taken to be on the highest of what is nearest to it in a straight line.
 */
export function footOf(terrain: Terrain, cell: number): number {
  const { kind, height } = terrain;
  if (!stands(terrain, cell)) return height[cell];
  if (kind[cell] === Block.Leaf) return Math.min(OPEN_GROUND, height[cell] - 1);
  const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
  for (let far = 1; far < MAP_W; far++) {
    const around = [[x + far, z], [x - far, z], [x, z + far], [x, z - far]]
      .filter(([nx, nz]) => inMap(nx, nz)).map(([nx, nz]) => nz * MAP_W + nx)
      // Water is no ground to stand on: a bus at the side of a bridge stands on the deck.
      .filter((next) => !stands(terrain, next) && kind[next] !== Block.Water);
    if (around.length > 0) return Math.min(height[cell], Math.max(...around.map((next) => height[next])));
  }
  return OPEN_GROUND;
}

/** The cells whose fuel tank or piece of scenery is on a deck, with the height of that. */
export type Held = ReadonlyMap<number, number>;

/** They are there until the deck falls, and gone with it, so that one look as the match is loaded is enough. */
export const heldIn = (terrain: Terrain): Held => (
  new Map([...terrain.height.keys()].filter((cell) => isHeldUp(terrain, cell)).map((cell) => [cell, deckTop(terrain, cell)]))
);
