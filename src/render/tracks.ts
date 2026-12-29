// The tracks and the big tree of a map, for the picture: the match's state does not have them, they are of the map itself.
// A map has them at the same places whatever it draws by chance (tests/map-scenes.test.ts and tests/scenery-view.test.ts hold it to that).
import type { MapId } from '../contract';
import { mulberry32 } from '../sim/rng';
import { generatorOf } from '../sim/terrain';
import type { Wall } from '../sim/fountain';
import type { Track } from '../sim/train';

export const tracksOf = (map: MapId): readonly Track[] => generatorOf(map)(mulberry32(0)).tracks;
/** Where the water of its fountain show stands, null on a map without one. */
export const fountainOf = (map: MapId): Wall | null => generatorOf(map)(mulberry32(0)).fountain?.wall ?? null;

/** The cell of the big tree of a map, which the state does not have either; undefined when it has none. */
export const bigTreeOf = (map: MapId): number | undefined => generatorOf(map)(mulberry32(0)).bigTree;
