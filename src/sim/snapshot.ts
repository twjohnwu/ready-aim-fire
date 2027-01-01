// A whole match as plain data, to be sent to the other device and compared with it.
import type { MatchState, Terrain } from '../contract';
import type { ShotsRecord } from './projectile';

/** One character for each cell, from CELL_BASE up. */
export interface PackedTerrain { height: string; kind: string; crater: string }

/** The events of the last step have to be taken out before; the ground never changes. */
export interface Snapshot {
  terrain: PackedTerrain;
  /**
   * Without the cracks, which follow from `lost`, the landmarks, the objects, the spans, the deep water, the drawbridge, the ferry and the
   * barges, which are those of the map, and the `fuel` of the projectiles, which is in `shots`.
   */
  state: Omit<MatchState, 'terrain' | 'cracked' | 'landmarks' | 'objects' | 'spans' | 'deep' | 'drawbridge' | 'ferry' | 'barges'>;
  rng: number;
  hpLost: boolean;
  beamFired: boolean;
  beamReflected: boolean;
  settleLeft: number;
  /** Whether the side that may drive has moved since it began to, and has yet to stop. */
  driven: boolean;
  shots: ShotsRecord;
  /** The buildings that came down, by their place in the generated list. */
  collapsed: number[];
  /** The points taken off each building in the generated list: all of them exactly when it came down. */
  lost: number[];
  /** The same as the turn began, after the salvo that landed with it: all that came since was taken by the throw of this turn. */
  lostBefore: number[];
  /** The points taken off each span of a bridge, in the order of the map, and the same as the turn began. */
  spans: number[];
  spansBefore: number[];
  /** For each barrage that fires in this match the turn as which begins its next salvo is drawn. */
  nextSalvos: number[];
  /** The same for each track on which trains run in this match. */
  nextTrains: number[];
  /**
   * Of a match with a drawbridge, and only of one: the turn as which begins the next opening is drawn, null when it opens no
   * more, the points taken off its boat as the turn began, 0 without a boat, and the turn as which began the last opening that
   * was skipped as somebody on the bridge had nowhere to go, null before there is one.
   */
  nextOpening?: number | null;
  boatBefore?: number;
  skipped?: number | null;
  /** Of a match with barges, and only of one: what each of their stacks had lost as the turn began. */
  stacksBefore?: readonly number[];
  /** Of a match with sandstorms, and only of one: the turn as which begins the next one is drawn. */
  nextStorm?: number;
  /** The same of a match with fountain shows. */
  nextFountain?: number;
}

const CELL_BASE = 48; // '0', the first of a run of printable characters
export const CELL_MAX = 78; // up to '~'

const pack = (cells: Uint8Array): string => String.fromCharCode(...cells.map((n) => CELL_BASE + n));

export function packTerrain({ height, kind, crater }: Terrain): PackedTerrain {
  return { height: pack(height), kind: pack(kind), crater: pack(crater) };
}

export function unpackTerrain(packed: PackedTerrain, terrain: Terrain): void {
  for (const layer of ['height', 'kind', 'crater'] as const) {
    for (let i = 0; i < terrain[layer].length; i++) terrain[layer][i] = packed[layer].charCodeAt(i) - CELL_BASE;
  }
}

/** Whether the text holds one cell value, from 0 to `max`, for each of `cells` cells. */
export function isPacked(text: unknown, cells: number, max: number): text is string {
  if (typeof text !== 'string' || text.length !== cells) return false;
  for (let i = 0; i < cells; i++) {
    const n = text.charCodeAt(i) - CELL_BASE;
    if (n < 0 || n > max) return false;
  }
  return true;
}

/** FNV-1a over the terrain and the rest as JSON. */
export function fingerprint(terrain: Terrain, rest: object): number {
  let hash = 0x811c9dc5;
  const add = (n: number) => void (hash = Math.imul(hash ^ n, 0x01000193));
  for (const layer of [terrain.height, terrain.kind, terrain.crater]) for (let i = 0; i < layer.length; i++) add(layer[i]);
  const text = JSON.stringify(rest);
  for (let i = 0; i < text.length; i++) add(text.charCodeAt(i));
  return hash >>> 0;
}
