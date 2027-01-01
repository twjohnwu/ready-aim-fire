// What the terrain shows on each cell, read from its meshes alone, so that it does not matter how the renderer came to draw it.
import * as THREE from 'three';
import { MAP_D, MAP_W } from '../src/contract';
import type { TerrainView } from '../src/render/terrain';
import { Tile, VERTEX_UNIT } from '../src/render/textures';
import { PER } from '../src/render/volume';

/** A box of low quality: its size and middle, its colour, and its tiles on top and at the side. */
export interface Box { mesh: number; size: number[]; at: number[]; color: number[]; top: Tile; side: Tile }
/** One side of a voxel of high quality: where it looks (0..5: +x -x +y -y +z -z), its voxel, its colour and the rest of its look. */
export interface Face { dir: number; x: number; y: number; z: number; rgba: number; look: number }

const cellAt = (x: number, z: number) => (
  Math.max(0, Math.min(MAP_D - 1, Math.floor(z))) * MAP_W + Math.max(0, Math.min(MAP_W - 1, Math.floor(x)))
);
const perCell = <T>(): T[][] => Array.from({ length: MAP_W * MAP_D }, () => []);

/** The boxes by the cell that their middle is on. How far the wind leans a crown is left out. */
export function boxesOf(view: TerrainView): Box[][] {
  const cells = perCell<Box>();
  let n = 0;
  view.group.traverse((mesh) => {
    if (!(mesh instanceof THREE.InstancedMesh) || !mesh.geometry.getAttribute('aTile')) return;
    const tile = mesh.geometry.getAttribute('aTile');
    const [m, mine] = [new THREE.Matrix4(), n++];
    for (let k = 0; k < mesh.count; k++) {
      mesh.getMatrixAt(k, m);
      const e = m.elements;
      cells[cellAt(e[12], e[14])].push({
        mesh: mine, size: [e[0], e[5], e[10]], at: [e[12], e[13], e[14]], color: [0, 1, 2].map((c) => mesh.instanceColor!.array[k * 3 + c]),
        top: tile.getX(k), side: tile.getY(k),
      });
    }
  });
  return cells;
}

/** The sides of voxels by the cell of the voxel, one by one: how they are merged into larger ones depends on what is beside. */
export function facesOf(view: TerrainView): Face[][] {
  const cells = perCell<Face>();
  view.group.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh) || mesh instanceof THREE.InstancedMesh || !mesh.visible || !mesh.geometry.getAttribute('aFace')) return;
    const { position, aColor, aFace } = mesh.geometry.attributes;
    const colors = new Uint32Array((aColor.array as Uint8Array).buffer);
    const looks = new Uint32Array((aFace.array as Uint8Array).buffer);
    for (let quad = 0; quad < mesh.geometry.drawRange.count / 6; quad++) {
      const [low, high] = [[0, 1, 2], [0, 1, 2]].map((axes, end) => axes.map((axis) => {
        const all = [0, 1, 2, 3].map((k) => position.array[(quad * 4 + k) * 4 + axis] * VERTEX_UNIT * PER);
        return end === 0 ? Math.min(...all) : Math.max(...all);
      }));
      const look = looks[quad * 4] & 0xffffff; // without the share of the lean, which goes by the ends of the whole quad
      const dir = (look >> 8) & 255;
      const axis = dir >> 1;
      low[axis] -= dir % 2 === 0 ? 1 : 0; // the voxel behind it
      high[axis] = low[axis] + 1;
      for (let x = low[0]; x < high[0]; x++) {
        for (let z = low[2]; z < high[2]; z++) {
          const cell = cells[cellAt(x / PER, z / PER)];
          for (let y = low[1]; y < high[1]; y++) cell.push({ dir, x, y, z, rgba: colors[quad * 4], look });
        }
      }
    }
  });
  return cells;
}

/** The same for either quality, as a text for each cell: equal where the picture is. */
export const pictureOf = (view: TerrainView): string[] => (
  (view.fine ? facesOf(view) : boxesOf(view)).map((all: (Box | Face)[]) => all.map((one) => JSON.stringify(one)).sort().join('\n'))
);
