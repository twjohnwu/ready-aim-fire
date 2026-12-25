// The fine-voxel model of each vehicle, built once and meshed per attach group.
import type { VehicleId } from '../../contract';
import { VEHICLES } from '../../sim/data';
import { Grid, type GroupKey, hitBoxesOf, mesh, type V3, VOXEL, type VoxelMesh } from './kit';
import { howitzer, mortar } from './guns';
import { runner, runnerBike } from './runners';
import { ballista, mangonel, trebuchet } from './siege';
import { abrams, quarryback, tiger2 } from './tanks';

/** The grids a model draws into: one per attach group and one per wheel zone. */
export interface Groups {
  hull: Grid;
  turret: Grid;
  barrel: Grid;
  wheel(index: number): Grid;
}

export type Model = (groups: Groups) => void;

const MODELS: Record<VehicleId, Model> = {
  ballista, mangonel, trebuchet, howitzer, mortar, tiger2, abrams, runner, runnerBike, quarryback,
};

const built = new Map<VehicleId, VoxelMesh[]>();

export function voxelModel(id: VehicleId): VoxelMesh[] {
  let meshes = built.get(id);
  if (meshes) return meshes;
  const def = VEHICLES[id];
  const grids = new Map<GroupKey, { grid: Grid; origin: V3 }>();
  const grid = (key: GroupKey, origin: V3, anchor: V3 = origin): Grid => {
    let entry = grids.get(key);
    if (!entry) grids.set(key, (entry = { grid: new Grid(anchor, hitBoxesOf(def, key)), origin }));
    return entry.grid;
  };
  const [px, py, pz] = def.pivot;
  MODELS[id]({
    hull: grid('hull', [0, 0, 0]),
    turret: grid('turret', [px, py, pz]),
    // The barrel's cells end flush with the rules muzzle.
    barrel: grid('barrel', [px, py, pz], [px, py, pz + (def.muzzleLen % VOXEL)]),
    wheel: (index) => grid(index, hitBoxesOf(def, index)[0].center),
  });
  // Each group is followed by its movable pieces, a piece after the one it is fixed to.
  meshes = [...grids].flatMap(([key, { grid: g, origin }]) => {
    const boxes = hitBoxesOf(def, key);
    return [
      mesh(g, key, origin, boxes),
      ...[...g.joints].map(([name, { pivot }]) => mesh(g, key, pivot, boxes, name)),
    ];
  });
  built.set(id, meshes);
  return meshes;
}
