// Voxel models of small figures: the shield squad and the roof machine gun of the slow-motion
// scenes, and the crew that loads the older machines.
// All face along +z. A coarser voxel gives the simpler figures of the low setting.
import { Grid, mesh, type VoxelMesh } from './kit';

export const FINE = 0.07;
export const COARSE = 0.14;

/** Height of a soldier's shoulder; the shield model turns about it. */
export const SHOULDER = 0.3;
/** Length of a gunner's arms. */
export const ARM = 0.22;
/** From the machine gun's swivel to its muzzle, and from the swivel down to its foot. */
export const GUN_LENGTH = 0.84;
export const GUN_FOOT = 0.28;

const SKIN = 0xd9a47a;
const BOOT = 0x3a2c22;
const RIM = 0xe6edf5;
const STUD = 0x7fd4ff;
const STEEL = 0x3a3f45;
const DARK = 0x1d201d;

function model(voxel: number, draw: (g: Grid) => void): VoxelMesh {
  const g = new Grid([0, 0, 0], [], voxel);
  // Nothing here has hit boxes to be trimmed to.
  g.free(() => draw(g));
  return mesh(g, 'hull', [0, 0, 0], []);
}

/** A soldier 0.56 blocks tall standing on the origin, without the shield. */
export function soldierModel(voxel: number, armor: number): VoxelMesh {
  return model(voxel, (g) => {
    for (const side of [-1, 1]) g.box(side * 0.07, side * 0.14, 0, 0.13, -0.07, 0.07, BOOT);
    g.box(-0.14, 0.14, 0.13, 0.34, -0.07, 0.07, armor);
    g.tint([-0.14, 0.14, 0.15, 0.2, -0.07, 0.07], BOOT);
    g.box(-0.08, 0.08, 0.34, 0.48, -0.07, 0.07, SKIN);
    g.box(-0.08, 0.08, 0.48, 0.56, -0.07, 0.07, armor);
    g.tint([-0.08, 0.08, 0.36, 0.48, -0.07, -0.01], armor);
  });
}

/** A gunner in a tunic of colour `coat` and a flat cap, as tall as a soldier; the arms are separate. */
export function crewModel(voxel: number, coat: number): VoxelMesh {
  return model(voxel, (g) => {
    for (const side of [-1, 1]) g.box(side * 0.07, side * 0.14, 0, 0.13, -0.07, 0.07, BOOT);
    g.box(-0.14, 0.14, 0.13, 0.34, -0.07, 0.07, coat);
    g.tint([-0.14, 0.14, 0.2, 0.22, -0.07, 0.07], BOOT);
    g.box(-0.08, 0.08, 0.34, 0.48, -0.07, 0.07, SKIN);
    g.box(-0.08, 0.08, 0.48, 0.54, -0.07, 0.14, BOOT);
  });
}

/** Both arms of a gunner about the shoulders, held out in front. */
export function crewArmsModel(voxel: number, coat: number): VoxelMesh {
  return model(voxel, (g) => {
    for (const side of [-1, 1]) {
      g.box(side * 0.15, side * 0.2, -0.07, 0, -0.07, 0.14, coat);
      g.box(side * 0.15, side * 0.2, -0.07, 0, 0.14, ARM, SKIN);
    }
  });
}

/** Shield and forearms, about the shoulder. */
export function shieldModel(voxel: number, armor: number): VoxelMesh {
  return model(voxel, (g) => {
    g.box(-0.11, 0.11, 0, 0, 0.04, 0.16, SKIN);
    g.box(-0.18, 0.18, -0.24, 0.1, 0.19, 0.19, RIM);
    g.tint([-0.13, 0.13, -0.2, 0.05, 0.14, 0.24], armor);
    g.tint([-0.05, 0.05, -0.13, -0.01, 0.14, 0.24], STUD);
  });
}

/** A small machine gun about its swivel, its foot GUN_FOOT below. */
export function gunModel(voxel: number): VoxelMesh {
  return model(voxel, (g) => {
    g.box(-0.07, 0.07, -0.07, 0.07, -0.28, 0.21, STEEL);
    g.box(0, 0, 0, 0, 0.21, GUN_LENGTH, DARK);
    g.box(-0.07, 0.07, -0.07, 0.07, 0.63, 0.7, STEEL);
    g.box(0.09, 0.25, -0.12, 0.08, -0.14, 0.07, 0x55603f);
    g.box(0.1, 0.16, 0.1, 0.13, -0.07, 0, 0xc9a227);
  });
}

/** The post it turns on. */
export function gunPostModel(voxel: number): VoxelMesh {
  return model(voxel, (g) => {
    g.box(-0.07, 0.07, -GUN_FOOT, -0.07, -0.07, 0.07, STEEL);
    g.box(-0.14, 0.14, -GUN_FOOT, -0.22, -0.14, 0.14, DARK);
  });
}
