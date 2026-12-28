// The decks: slabs on which vehicles stand and drive, over a ground on which others do. Which of the two a vehicle is on is a part of
// the match (VehicleState.deck): it changes only where the top of the deck meets the ground, or another deck, within one block. Every
// other edge of a deck has a rail, which no hull gets over.
import type { Terrain, VehicleState } from '../contract';
import { HEADROOM, hasRoom } from './roof';
import { cellAt, surfaceOf } from './terrain';
import type { World3 } from './terrain';

/** What it costs a vehicle to fall with its deck. */
export const FALL_DAMAGE = 2000;

/** What a vehicle stands on: that deck, or the ground. */
export type Level = Pick<VehicleState, 'y' | 'deck'>;

type Roofed = Pick<Terrain, 'roof'>;

/** The height on which a vehicle stands on the deck over this cell; 0 where there is none. */
export const deckTop = ({ roof }: Roofed, cell: number): number => roof?.decks?.top[cell] ?? 0;

/** Whether something at this height is on the deck over the cell, or above it, and not on the ground under that. */
export const isOverDeck = (terrain: Roofed, cell: number, y: number): boolean => deckTop(terrain, cell) > 0 && y >= terrain.roof!.bottom[cell];

/** Whether the fuel tank or the piece of scenery of this cell is on a deck. */
export const isHeldUp = ({ roof }: Roofed, cell: number): boolean => roof?.decks?.holds[cell] === 1;

/** The height on which what lies on this cell does: the deck that holds it, or the top of the ground. */
export const lyingOn = (world: World3, cell: number): number => (
  isHeldUp(world.terrain, cell) ? deckTop(world.terrain, cell) : surfaceOf(world, cell)
);

/** Whether what lies on this cell is on the level of something at this height over it: both on the deck, or both on the ground. */
export const isLevelWith = (terrain: Roofed, cell: number, y: number): boolean => isHeldUp(terrain, cell) === isOverDeck(terrain, cell, y);

/**
 * What a vehicle comes to stand on that moves from one level onto this cell. It stays on the one that it is on while that goes on; else it
 * gets onto a deck whose top is no more than a block higher or lower.
 */
export function levelAt(terrain: Terrain, cell: number, { y, deck }: Level): Level {
  const [ground, top] = [terrain.height[cell], deckTop(terrain, cell)];
  if (!(top > 0)) return { y: ground };
  const of = terrain.roof!.decks!.of[cell];
  const staysDown = deck === undefined && Math.abs(ground - y) <= 1 && hasRoom(terrain, cell, ground);
  return deck === of || (Math.abs(top - y) <= 1 && !staysDown) ? { y: top, deck: of } : { y: ground };
}

/**
 * Whether what is on this cell is too high for a hull at such a level to be over it, or, for one on a deck, so low that there is a rail:
 * `rise` is how far up, or down, a slope may lead under it so far from its middle.
 */
export function isBarred({ height, roof }: Pick<Terrain, 'height' | 'roof'>, cell: number, level: number, rise: number, onDeck: boolean): boolean {
  if (roof !== undefined && roof.top[cell] > 0 && roof.decks) { // only under a slab is there a deck to ask for
    const top = roof.decks.top[cell];
    if (top > 0 && Math.abs(top - level) <= rise) return roof.top[cell] > level + rise;
  }
  return height[cell] > level + rise || (onDeck && height[cell] < level - rise);
}

/** Whether a hull at this level has too little room over this cell: under what hangs there, but for a deck that it could drive onto. */
export function isTooLow(terrain: Roofed, cell: number, level: number, rise: number): boolean {
  if (hasRoom(terrain, cell, level)) return false; // as on nearly every cell
  const top = deckTop(terrain, cell);
  return !(top > 0 && Math.abs(top - level) <= rise);
}

/** Whether one of the two is so far above the other, on a deck, that their hulls are not in each other's way. */
export const isApart = (a: Level, b: Level): boolean => (
  (a.deck !== undefined || b.deck !== undefined) && Math.abs(a.y - b.y) >= HEADROOM
);

/** Whether it is on this deck: a vehicle that a forecast has taken off the map is on none. */
export const isOnDeck = ({ roof }: Roofed, v: Pick<VehicleState, 'x' | 'z' | 'deck'>, deck: number): boolean => (
  v.deck === deck && roof?.decks?.of[cellAt(v.x, v.z)] === deck
);
