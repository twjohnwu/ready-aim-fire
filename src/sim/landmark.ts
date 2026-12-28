// Buildings that a map has given a name (Builder.landmarks), so that what is shown and heard can go by how one of them is.
// No rule does.
import { Block } from '../contract';
import type { MatchState } from '../contract';

/** Whole, with cracks, with a part gone, or down: what the points it has lost have made of it. */
export type LandmarkStage = 'whole' | 'cracked' | 'bitten' | 'fallen';

/**
 * How the building of this name is by now; null when the map has none. One of a single cell never loses a part: it is
 * 'cracked' until it falls. It must not be built of Rubble, which is what a fallen one is told by.
 */
export function landmarkStage(
  { landmarks, terrain: { kind, crater }, cracked }: Pick<MatchState, 'landmarks' | 'terrain' | 'cracked'>, name: string,
): LandmarkStage | null {
  const cells = landmarks && Object.hasOwn(landmarks, name) ? landmarks[name] : null;
  if (!cells) return null;
  const damaged = cells.filter((cell) => cracked.includes(cell)).length; // of those that still stand
  if (damaged > 0) return damaged === cells.length ? 'cracked' : 'bitten';
  // A shell may have dug up the rubble since, or a bridge have taken it down with it.
  return cells.every((cell) => kind[cell] === Block.Rubble || kind[cell] === Block.Water || (kind[cell] === Block.Scorched && crater[cell])) ? 'fallen' : 'whole';
}
