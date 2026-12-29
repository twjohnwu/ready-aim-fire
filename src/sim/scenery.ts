// The small things of a map that are driven through: at most one to a cell, in MatchState.scenery. They stop, slow, cover and
// hurt nothing, and the computer does not look at them; only the fuse of a 1910 shell that touches one begins to burn. The hazards among them
// (kinds.ts) are in MatchState.obstacles instead: they stand there as swords do, and besides are broken by all that breaks the others.
import type { MatchState, Obstacle, Scenery, SceneryCause, Side, Terrain, Vec3, VehicleState } from '../contract';
import type { Stage } from './damage';
import { VEHICLES } from './data';
import { deckTop, isHeldUp, isLevelWith } from './deck';
import { isHazard, SCENERY } from './kinds';
import { entry, exit } from './obstacles';
import { cellAt, inMap, middleOf, withinBlast } from './terrain';
import type { Spot, World3 } from './terrain';
import * as trig from './trig';

export { SCENERY };

type Pieces = Pick<MatchState, 'scenery' | 'obstacles'>;

/** What a map has laid out, as a match begins with it. */
export function settled(laid: readonly Scenery[] = []): Pieces {
  const obstacles = laid.flatMap(({ kind, cell }): Obstacle[] => (isHazard(kind) ? [{ kind, cell }] : []));
  return { scenery: laid.filter(({ kind }) => !isHazard(kind)), obstacles };
}

const isPiece = (one: Obstacle): one is Obstacle & Scenery => one.kind !== 'sword';

/** All that is left of what the map has laid out, the hazards last. */
export const piecesOf = ({ scenery, obstacles }: Pieces): readonly Scenery[] => (
  obstacles.length === 0 ? scenery : [...scenery, ...obstacles.filter(isPiece)] // asked for every fireball and blast
);

export const hasAnimals = (state: Pieces): boolean => piecesOf(state).some(({ kind }) => SCENERY[kind].animal);

/** The piece on this cell of a list, which has them in the order of the cells. */
function pieceOn(scenery: readonly Scenery[], cell: number): Scenery | null {
  let [lo, hi] = [0, scenery.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (scenery[mid].cell < cell) lo = mid + 1;
    else hi = mid;
  }
  return scenery[lo]?.cell === cell ? scenery[lo] : null;
}

/** The share of a straight way of less than a block at which something first comes into one of these pieces, each as wide as its cell; null when it does not. */
export function sceneryMet(terrain: Terrain, scenery: readonly Scenery[], from: Vec3, to: Vec3): number | null {
  if (scenery.length === 0) return null; // asked at every step of a 1910 shell in the air
  let first: number | null = null;
  const [dx, dy, dz] = [to.x - from.x, to.y - from.y, to.z - from.z];
  const [x1, z1] = [Math.floor(Math.max(from.x, to.x)), Math.floor(Math.max(from.z, to.z))];
  for (let z = Math.floor(Math.min(from.z, to.z)); z <= z1; z++) {
    for (let x = Math.floor(Math.min(from.x, to.x)); x <= x1; x++) {
      const piece = inMap(x, z) ? pieceOn(scenery, cellAt(x, z)) : null;
      if (!piece) continue;
      const base = isHeldUp(terrain, piece.cell) ? deckTop(terrain, piece.cell) : terrain.height[piece.cell];
      const top = base + SCENERY[piece.kind].height;
      const enters = Math.max(0, entry(from.x, dx, x, x + 1), entry(from.y, dy, base, top), entry(from.z, dz, z, z + 1));
      const leaves = Math.min(1, exit(from.x, dx, x, x + 1), exit(from.y, dy, base, top), exit(from.z, dz, z, z + 1));
      if (enters <= leaves && (first === null || enters < first)) first = enters;
    }
  }
  return first;
}

/** Those whose middle is within `radius` of an explosion. */
export const sceneryInBlast = (world: World3, scenery: readonly Scenery[], pos: Vec3, radius: number): number[] => (
  withinBlast(world, scenery.map(({ cell }) => cell), pos, radius)
);

function tell({ emit }: Stage, broken: readonly Scenery[], cause: SceneryCause, by: Side | null): void {
  for (const { cell, kind } of broken) emit({ type: 'sceneryBroken', ...(by && { side: by }), cell, kind, cause });
}

function breakWhere(stage: Stage, isMet: (piece: Scenery) => boolean, cause: SceneryCause, by: Side | null): void {
  const { state } = stage;
  if (state.scenery.length === 0) return; // asked at every step of a drive
  const [left, broken]: [Scenery[], Scenery[]] = [[], []];
  for (const one of state.scenery) (isMet(one) ? broken : left).push(one);
  if (broken.length === 0) return;
  state.scenery = left;
  tell(stage, broken, cause, by);
}

/** Breaks what is on these cells, a hazard too. `by`: the side whose doing it is, null when it is the map's. */
export function breakScenery(stage: Stage, cells: readonly number[], cause: SceneryCause, by: Side | null): void {
  if (cells.length === 0) return;
  const { state } = stage;
  const met = new Set(cells);
  breakWhere(stage, ({ cell }) => met.has(cell), cause, by);
  const broken = state.obstacles.filter(isPiece).filter(({ cell }) => met.has(cell));
  if (broken.length === 0) return;
  state.obstacles = state.obstacles.filter((one) => !isPiece(one) || !met.has(one.cell));
  tell(stage, broken, cause, by);
}

/**
 * After a vehicle has moved straight on from a place, by whatever moved it: breaks all whose middle its hull has come over,
 * on its own level of a deck, but for a kind that is not `driven` over and the hazards, which are for trample() in obstacles.ts.
 */
export function driveThrough(stage: Stage, v: VehicleState, from: Spot, by: Side | null): void {
  const [dx, dz] = [v.x - from.x, v.z - from.z];
  const length2 = dx * dx + dz * dz;
  const { radius } = VEHICLES[v.id];
  breakWhere(stage, ({ kind, cell }) => {
    if (!SCENERY[kind].driven || !isLevelWith(stage.state.terrain, cell, v.y)) return false;
    const { x, z } = middleOf(cell);
    const share = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - from.x) * dx + (z - from.z) * dz) / length2));
    return trig.hypot(from.x + dx * share - x, from.z + dz * share - z) <= radius;
  }, 'vehicle', by);
}
