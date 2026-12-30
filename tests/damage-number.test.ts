import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Effects } from '../src/render/effects';
import type { GroundMarks } from '../src/render/ground';
import { Res } from '../src/render/res';

/** The upper limit of a number on a screen wider than tall, as effects.ts has it. */
const TOP = 0.44;

describe('a damage number above the highest place it may take', () => {
  // A landscape screen, looking straight ahead at a vehicle near its upper edge.
  const camera = new THREE.PerspectiveCamera(50, 2, 0.5, 200);
  camera.position.set(0, 0, 20);

  /** The highest point of its digits and their outline on the screen: 1 is the upper edge. */
  function upperEdge(number: THREE.Object3D): number {
    number.updateMatrixWorld(true);
    let top = -Infinity;
    const m = new THREE.Matrix4();
    const corner = new THREE.Vector3();
    for (const mesh of number.children as THREE.InstancedMesh[]) {
      mesh.geometry.computeBoundingBox();
      const { min, max } = mesh.geometry.boundingBox!;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m);
        for (const x of [min.x, max.x]) {
          for (const z of [min.z, max.z]) {
            top = Math.max(top, corner.set(x, max.y, z).applyMatrix4(m).applyMatrix4(mesh.matrixWorld).project(camera).y);
          }
        }
      }
    }
    return top;
  }

  it.each([['a critical hit', true], ['an ordinary one', false]])('%s stays under the words of the HUD as it pops in', (_, crit) => {
    const effects = new Effects(new Res(), {} as GroundMarks);
    effects.number({ x: 0, y: 8, z: 0 }, 1500, crit);
    const number = effects.root.children.find((o) => o.visible && o.children.length === 2 && o.position.y === 8)!;
    for (let frame = 0; frame < 30; frame++) {
      effects.update(1 / 60, camera);
      expect(upperEdge(number), `frame ${frame}`).toBeLessThanOrEqual(TOP + 0.005);
    }
  });
});
