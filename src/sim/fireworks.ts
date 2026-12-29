// Fireworks that go up from beyond a map and come down on it: a barrage (barrage.ts) that `fires`. They have no blast. They
// hurt nobody, dig nothing and break nothing that stands; each sets alight the grass where it comes down and right beside that.
import { MAP_D, MAP_W } from '../contract';
import type { MatchState, Salvo, VehicleState } from '../contract';
import { isGrass, lightGround } from './burning';
import type { Stage } from './damage';
import { cellAt, inMap } from './terrain';

/** The cells that one lights when it comes down on this one, as far as they are of grass: itself and the four beside it. */
export function litBy(cell: number): number[] {
  const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
  return [[0, 0], [0, -1], [-1, 0], [1, 0], [0, 1]].map(([dx, dz]) => [x + dx, z + dz])
    .filter(([cx, cz]) => cx >= 0 && cx < MAP_W && cz >= 0 && cz < MAP_D).map(([cx, cz]) => cz * MAP_W + cx);
}

/** They come down as a turn begins, after the fires of that turn have burnt: whoever stands there may still leave. */
export function landFireworks(stage: Stage, { barrage, cells }: Salvo): void {
  stage.emit({ type: 'salvoLanded', barrage, cells: [...cells], fires: true });
  for (const cell of cells.flatMap(litBy)) lightGround(stage, cell);
}

/** Whether the grass here is about to be lit by any that are on their way; `all`: also by those that nobody is told of. */
export function isUnderFireworks({ salvos, terrain }: Pick<MatchState, 'salvos' | 'terrain'>, { x, z, deck }: VehicleState, all: boolean): boolean {
  if (salvos.length === 0 || deck !== undefined || !inMap(x, z)) return false; // asked at every place that the computer considers
  const at = cellAt(x, z);
  return salvos.some((salvo) => salvo.fires && (all || !salvo.hidden) && salvo.cells.some((cell) => litBy(cell).includes(at))) && isGrass(terrain, at);
}
