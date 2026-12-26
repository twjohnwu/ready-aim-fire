// Arcs of electricity: straight pieces from instanced boxes, a pale core inside a blue halo.
import * as THREE from 'three';
import type { Res } from './res';

const CORE = 0xeaf8ff;
const HALO = 0x3f8dff;
const CORE_WIDTH = 0.07;
const HALO_WIDTH = 0.2;
const AHEAD = new THREE.Vector3(0, 0, 1);

export class Arcs {
  private core: THREE.InstancedMesh;
  private halo: THREE.InstancedMesh;
  private middle = new THREE.Vector3();
  private turn = new THREE.Quaternion();
  private size = new THREE.Vector3();
  private m = new THREE.Matrix4();

  /** `cap`: the most pieces in the picture at once. */
  constructor(res: Res, parent: THREE.Object3D, private cap: number) {
    const make = (material: THREE.Material) => {
      const mesh = res.own(new THREE.InstancedMesh(res.box, material, cap));
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.count = 0;
      parent.add(mesh);
      return mesh;
    };
    // Not additive: in daylight the blue would be lost.
    this.halo = make(res.own(new THREE.MeshBasicMaterial({ color: HALO, transparent: true, opacity: 0.5, depthWrite: false })));
    this.core = make(res.flat(CORE));
  }

  /** Pieces in the picture. */
  get live(): number {
    return this.core.count;
  }

  /** Takes them all away, before the frame draws its own. */
  clear(): void {
    this.core.count = this.halo.count = 0;
  }

  /** After the last piece of a frame. */
  commit(): void {
    this.core.instanceMatrix.needsUpdate = this.halo.instanceMatrix.needsUpdate = true;
  }

  piece(a: THREE.Vector3, b: THREE.Vector3, zoom: number): void {
    const i = this.core.count;
    if (i === this.cap) return;
    this.core.count = this.halo.count = i + 1;
    const length = this.middle.copy(b).sub(a).length();
    this.turn.setFromUnitVectors(AHEAD, this.middle.divideScalar(Math.max(length, 1e-6)));
    this.middle.copy(a).add(b).multiplyScalar(0.5);
    for (const [mesh, width] of [[this.core, CORE_WIDTH], [this.halo, HALO_WIDTH]] as const) {
      this.size.set(width * zoom, width * zoom, length + width * 0.5);
      mesh.setMatrixAt(i, this.m.compose(this.middle, this.turn, this.size));
    }
  }
}
