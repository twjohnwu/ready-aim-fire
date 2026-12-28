// Flat open ground with box-shaped buildings, in place of a generated map.
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Vec3, VehicleState } from '../src/contract';
import { BOMB_POINTS, standingCells, strikeBuildings } from '../src/sim/collapse';
import type { Rng } from '../src/sim/rng';
import { digCrater, LARGE_CRATER_RADIUS } from '../src/sim/terrain';
import type { Building, GeneratedMap, World3 } from '../src/sim/terrain';

export type Rect = [x0: number, z0: number, w: number, d: number, rise: number];

export function townOf(rects: Rect[]): GeneratedMap {
  const size = MAP_W * MAP_D;
  const terrain = {
    height: new Uint8Array(size).fill(3), kind: new Uint8Array(size).fill(Block.Grass), crater: new Uint8Array(size),
  };
  const buildings: Building[] = rects.map(([x0, z0, w, d, rise]) => {
    const cells: number[] = [];
    for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) cells.push(z * MAP_W + x);
    for (const cell of cells) {
      terrain.height[cell] = 3 + rise;
      terrain.kind[cell] = Block.Brick;
    }
    return { cells, collapsed: false };
  });
  return { terrain, ground: new Uint8Array(size).fill(3), cover: [], buildings, fuel: [] };
}

/** What the single 1910 does to the ground and the buildings around it. */
export function blastBuildings(
  world: World3, buildings: readonly Building[], pos: Vec3, vehicles: readonly VehicleState[], rng: Rng,
): { crater: number[]; fallen: number[][] } {
  const crater = digCrater(world, pos.x, pos.z, true, LARGE_CRATER_RADIUS, new Set(standingCells(world, buildings)));
  const { fallen } = strikeBuildings(world, buildings, pos, LARGE_CRATER_RADIUS, BOMB_POINTS, new Set(), vehicles, rng);
  return { crater, fallen };
}
