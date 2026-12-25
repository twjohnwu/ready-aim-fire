// Shared geometry and materials of one renderer; everything here is freed by dispose().
import * as THREE from 'three';

export interface Disposable { dispose(): void }

export class Res {
  private owned: Disposable[] = [];
  private solids = new Map<number, THREE.MeshLambertMaterial>();
  private flats = new Map<number, THREE.MeshBasicMaterial>();
  private adds = new Map<number, THREE.MeshBasicMaterial>();
  /** Unit cube; every voxel is this, scaled. */
  readonly box = this.own(new THREE.BoxGeometry(1, 1, 1));

  private painted: THREE.MeshLambertMaterial | null = null;

  own<T extends Disposable>(r: T): T {
    this.owned.push(r);
    return r;
  }

  /** Frees one owned resource before the renderer goes. */
  release(r: Disposable): void {
    const i = this.owned.indexOf(r);
    if (i >= 0) this.owned.splice(i, 1);
    r.dispose();
  }

  /** Lit material. */
  solid(color: number): THREE.MeshLambertMaterial {
    let m = this.solids.get(color);
    if (!m) this.solids.set(color, (m = this.own(new THREE.MeshLambertMaterial({ color }))));
    return m;
  }

  /** Unlit material, for fire and lights. */
  flat(color: number): THREE.MeshBasicMaterial {
    let m = this.flats.get(color);
    if (!m) this.flats.set(color, (m = this.own(new THREE.MeshBasicMaterial({ color }))));
    return m;
  }

  /** Translucent additive material, for glows. */
  add(color: number): THREE.MeshBasicMaterial {
    let m = this.adds.get(color);
    if (!m) {
      m = this.own(new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      this.adds.set(color, m);
    }
    return m;
  }

  /** Lit material that takes its colour from the vertices, for the voxel models. */
  voxel(): THREE.MeshLambertMaterial {
    return (this.painted ??= this.own(new THREE.MeshLambertMaterial({ vertexColors: true })));
  }

  cube(
    parent: THREE.Object3D, mat: THREE.Material,
    sx: number, sy: number, sz: number, x = 0, y = 0, z = 0,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.box, mat);
    mesh.scale.set(sx, sy, sz);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }

  dispose(): void {
    for (const r of this.owned) r.dispose();
    this.owned.length = 0;
    this.solids.clear();
    this.flats.clear();
    this.adds.clear();
    this.painted = null;
  }
}
