// An instanced mesh whose instances each have their own opacity. One draw call, none while
// count is 0.
import * as THREE from 'three';
import type { Res } from './res';

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

export class FadeMesh {
  readonly mesh: THREE.InstancedMesh;
  private fade: THREE.InstancedBufferAttribute;
  private moved = true;

  /** `shape` gains a per-instance attribute, so it must not be shared with anything else. */
  constructor(res: Res, shape: THREE.BufferGeometry, max: number, params: THREE.MeshBasicMaterialParameters = {}) {
    this.fade = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
    res.own(shape).setAttribute('aFade', this.fade);
    const material = res.own(new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, ...params }));
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = 'attribute float aFade;\nvarying float vFade;\n' + shader.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFade = aFade;');
      shader.fragmentShader = 'varying float vFade;\n' + shader.fragmentShader
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vFade;');
    };
    this.mesh = res.own(new THREE.InstancedMesh(shape, material, max));
    this.mesh.frustumCulled = false; // instances change after the bounds are cached
    for (let i = 0; i < max; i++) this.mesh.setMatrixAt(i, ZERO);
    this.mesh.setColorAt(0, new THREE.Color(0xffffff)); // allocates the colours now rather than in play
    this.mesh.count = 0;
  }

  place(i: number, m: THREE.Matrix4): void {
    this.mesh.setMatrixAt(i, m);
    this.moved = true;
  }

  tint(i: number, color: THREE.Color): void {
    this.mesh.setColorAt(i, color);
    this.mesh.instanceColor!.needsUpdate = true;
  }

  opacity(i: number, value: number): void {
    this.fade.array[i] = value;
  }

  hide(i: number): void {
    this.fade.array[i] = 0;
    this.place(i, ZERO);
  }

  /** Call once a frame, with the number of slots to draw. */
  commit(count: number): void {
    this.mesh.count = count;
    if (this.moved) this.mesh.instanceMatrix.needsUpdate = true;
    this.moved = false;
    if (count > 0) this.fade.needsUpdate = true;
  }
}
