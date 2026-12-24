// Dotted aim path and the ring at the landing point.
import * as THREE from 'three';
import type { AimPreview } from '../contract';
import type { Res } from './res';

const MAX_DOTS = 240;
const SPACING = 0.85;

export class AimLine {
  readonly root = new THREE.Group();
  private dots: THREE.InstancedMesh;
  private ring: THREE.Mesh;
  private m = new THREE.Matrix4();

  constructor(res: Res) {
    const mat = res.own(new THREE.MeshBasicMaterial({
      color: 0xfff45c, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, fog: false,
      side: THREE.DoubleSide,
    }));
    this.dots = res.own(new THREE.InstancedMesh(res.box, mat, MAX_DOTS));
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 5;
    this.dots.count = 0;
    this.ring = new THREE.Mesh(res.own(new THREE.RingGeometry(0.75, 1.15, 16)), mat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.renderOrder = 5;
    this.ring.visible = false;
    this.root.add(this.dots, this.ring);
  }

  set(preview: AimPreview | null): void {
    let n = 0;
    if (preview) {
      const pts = preview.points;
      // Resample so the dots are evenly spaced whatever the sim's sampling is.
      let next = SPACING;
      let walked = 0;
      for (let i = 1; i < pts.length && n < MAX_DOTS; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        while (next <= walked + len && n < MAX_DOTS) {
          const k = (next - walked) / len;
          this.m.makeScale(0.22, 0.22, 0.22).setPosition(
            a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k,
          );
          this.dots.setMatrixAt(n++, this.m);
          next += SPACING;
        }
        walked += len;
      }
    }
    this.dots.count = n;
    this.dots.instanceMatrix.needsUpdate = true;
    const landing = preview?.landing;
    this.ring.visible = !!landing;
    if (landing) this.ring.position.set(landing.x, landing.y + 0.12, landing.z);
  }

  update(time: number): void {
    if (this.ring.visible) this.ring.scale.setScalar(1 + Math.sin(time * 6) * 0.15);
  }
}
