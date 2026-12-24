// A vehicle built from VehicleDef.parts: hull, turret and barrel groups, ring marker and flames.
import * as THREE from 'three';
import type { Side, VehicleId, VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { Res } from './res';

const SIDE_COLOR: Record<Side, number> = { player: 0x35c8ff, computer: 0xff5a4a };
const WRECKED_WHEEL = 0x1c1a19;
const FLAME_COLORS = [0xffd23c, 0xff8a1e, 0xff4a12];
const FLAMES = 12; // 4 per burn stack

interface Wheel { mesh: THREE.Mesh; index: number; y: number; mat: THREE.Material; size: number }

export class VehicleView {
  readonly root = new THREE.Group();
  id: VehicleId | null = null;
  private hull = new THREE.Group();
  private turret = new THREE.Group();
  private barrel = new THREE.Group();
  private flames = new THREE.Group();
  private ring: THREE.Mesh;
  private wheels: Wheel[] = [];
  private y = 0;
  private snap = true;

  constructor(private res: Res, side: Side, ringGeo: THREE.BufferGeometry) {
    this.barrel.rotation.order = 'YXZ';
    this.ring = new THREE.Mesh(ringGeo, res.flat(SIDE_COLOR[side]));
    this.ring.rotation.x = -Math.PI / 2;
    for (let i = 0; i < FLAMES; i++) res.cube(this.flames, res.flat(FLAME_COLORS[i % 3]), 0.3, 0.3, 0.3);
    this.root.add(this.hull, this.turret, this.barrel, this.flames, this.ring);
  }

  build(id: VehicleId): void {
    this.id = id;
    this.snap = true;
    this.hull.clear();
    this.turret.clear();
    this.barrel.clear();
    this.wheels.length = 0;
    const def = VEHICLES[id];
    const [px, py, pz] = def.pivot;
    for (const p of def.parts) {
      const onHull = p.attach === 'hull';
      const parent = onHull ? this.hull : p.attach === 'turret' ? this.turret : this.barrel;
      const [cx, cy, cz] = p.center;
      const mat = this.res.solid(p.color);
      const mesh = this.res.cube(
        parent, mat, p.size[0], p.size[1], p.size[2],
        onHull ? cx : cx - px, onHull ? cy : cy - py, onHull ? cz : cz - pz,
      );
      if (p.role === 'wheel' && p.wheel !== undefined) {
        this.wheels.push({ mesh, index: p.wheel, y: mesh.position.y, mat, size: p.size[1] });
      }
    }
    const r = def.radius + 0.35;
    this.ring.scale.set(r, r, 1);
  }

  update(s: VehicleState, dt: number, time: number): void {
    if (s.id !== this.id) this.build(s.id);
    const def = VEHICLES[s.id];
    // Smooth the one-block steps of climbing.
    this.y = this.snap ? s.y : this.y + (s.y - this.y) * Math.min(1, dt * 14);
    this.snap = false;

    this.hull.position.set(s.x, this.y, s.z);
    this.hull.rotation.y = s.heading;
    const [px, py, pz] = def.pivot;
    const sin = Math.sin(s.heading);
    const cos = Math.cos(s.heading);
    this.turret.position.set(s.x + px * cos + pz * sin, this.y + py, s.z - px * sin + pz * cos);
    this.turret.rotation.y = s.yaw;
    this.barrel.position.copy(this.turret.position);
    this.barrel.rotation.set(-s.pitch, s.yaw, 0);
    this.ring.position.set(s.x, this.y + 0.06, s.z);

    for (const w of this.wheels) {
      const hit = s.wheelsHit[w.index] === true;
      w.mesh.material = hit ? this.res.solid(WRECKED_WHEEL) : w.mat;
      w.mesh.position.y = hit ? w.y - w.size * 0.18 : w.y;
      w.mesh.rotation.z = hit ? 0.25 : 0;
    }

    this.flames.visible = s.burnStacks > 0;
    if (!this.flames.visible) return;
    this.flames.position.set(s.x, this.y, s.z);
    const lit = Math.min(FLAMES, s.burnStacks * 4);
    for (let i = 0; i < FLAMES; i++) {
      const f = this.flames.children[i];
      f.visible = i < lit;
      const cycle = (time * 1.6 + i * 0.37) % 1;
      const a = i * 2.4;
      const r = def.radius * (0.25 + (i % 4) * 0.17);
      f.position.set(Math.sin(a) * r, py * 0.6 + cycle * 1.4, Math.cos(a) * r);
      f.scale.setScalar(0.45 * (1 - cycle) + 0.08);
      f.rotation.y = time * 3 + i;
    }
  }
}
