// A vehicle: hull, turret and barrel groups, ring marker and flames. Drawn from its fine-voxel
// model, or as the plain boxes of VehicleDef.parts on weak devices.
import { pickQuality } from './quality';
import * as THREE from 'three';
import type { PartBox, Side, VehicleId, VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { Res } from './res';
import { voxelModel } from './voxmodels';
import { hitBoxesOf, type VoxelMesh } from './voxmodels/kit';

const SIDE_COLOR: Record<Side, number> = { player: 0x35c8ff, computer: 0xff5a4a };
const WRECKED_WHEEL = 0x1c1a19;
const FLAME_COLORS = [0xffd23c, 0xff8a1e, 0xff4a12];
const FLAMES = 12; // 4 per burn stack
/** Share of its brightness a sooty box keeps. */
const SOOT = 0.42;

/**
 * A hit box as built. `mesh` is a unit cube fitted to it (hidden under a voxel model);
 * `blacken` draws the box sooty.
 */
interface HitBox { mesh: THREE.Mesh; role: PartBox['role']; blacken: () => void }

/** One wheel or track: its hit box and the deco on it move and darken together. */
interface Wheel {
  group: THREE.Group;
  index: number;
  y: number;
  size: number;
  meshes: { mesh: THREE.Mesh; mat: THREE.Material | THREE.Material[] }[];
}

/** How far outside a wheel box the centre of a deco box may be and still belong to that wheel. */
const ON_WHEEL = [0.25, 0.15, 0.15];

function onWheel(deco: PartBox, wheel: PartBox): boolean {
  return deco.center.every((c, axis) => Math.abs(c - wheel.center[axis]) <= wheel.size[axis] / 2 + ON_WHEEL[axis]);
}

/** Voxel models follow the same quality rule as the terrain. */
function useVoxels(): boolean {
  return pickQuality() === 'high';
}

export class VehicleView {
  readonly root = new THREE.Group();
  id: VehicleId | null = null;
  private hull = new THREE.Group();
  private turret = new THREE.Group();
  private barrel = new THREE.Group();
  private flames = new THREE.Group();
  private ring: THREE.Mesh;
  private wheels: Wheel[] = [];
  private boxes: HitBox[] = [];
  /** Voxel geometry of this view: soot repaints it, so it is not shared between views. */
  private geometries: THREE.BufferGeometry[] = [];
  private voxels = useVoxels();
  private probe = new THREE.Vector3();
  private nearest = new THREE.Vector3();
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
    for (const group of [this.hull, this.turret, this.barrel]) {
      group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
      group.clear();
    }
    for (const g of this.geometries) this.res.release(g);
    this.geometries.length = 0;
    this.wheels.length = 0;
    this.boxes.length = 0;
    const def = VEHICLES[id];
    const r = def.radius + 0.35;
    this.ring.scale.set(r, r, 1);
    if (this.voxels) this.buildVoxels(id);
    else this.buildBoxes(id);
  }

  private buildVoxels(id: VehicleId): void {
    const def = VEHICLES[id];
    for (const data of voxelModel(id)) {
      const { key, origin } = data;
      const boxes = hitBoxesOf(def, key);
      const parent = key === 'turret' ? this.turret : key === 'barrel' ? this.barrel : new THREE.Group();
      if (parent !== this.turret && parent !== this.barrel) {
        if (typeof key === 'number') parent.position.set(...origin);
        this.hull.add(parent);
      }
      const geometry = this.voxelGeometry(data);
      const mesh = new THREE.Mesh(geometry, this.res.voxel());
      parent.add(mesh);
      boxes.forEach((p, i) => {
        const [x, y, z] = p.center;
        const proxy = this.res.cube(parent, this.res.voxel(), ...p.size, x - origin[0], y - origin[1], z - origin[2]);
        proxy.visible = false;
        this.boxes.push({ mesh: proxy, role: p.role, blacken: () => this.sootVertices(geometry, data, i) });
      });
      if (typeof key === 'number') {
        this.wheels.push({
          group: parent, index: key, y: parent.position.y, size: boxes[0].size[1],
          meshes: [{ mesh, mat: mesh.material }],
        });
      }
    }
  }

  private voxelGeometry(data: VoxelMesh): THREE.BufferGeometry {
    const colors = new Float32Array(data.colors.length);
    const c = new THREE.Color();
    for (let i = 0; i < colors.length; i += 3) {
      c.setRGB(data.colors[i], data.colors[i + 1], data.colors[i + 2], THREE.SRGBColorSpace).toArray(colors, i);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.setIndex(new THREE.BufferAttribute(data.index, 1));
    g.userData.sooty = new Set<number>();
    this.geometries.push(this.res.own(g));
    return g;
  }

  /** Darkens the vertices belonging to one hit box, once. */
  private sootVertices(geometry: THREE.BufferGeometry, data: VoxelMesh, box: number): void {
    const done = geometry.userData.sooty as Set<number>;
    if (done.has(box)) return;
    done.add(box);
    const color = geometry.getAttribute('color') as THREE.BufferAttribute;
    for (let v = 0; v < data.owner.length; v++) {
      if (data.owner[v] === box) color.setXYZ(v, color.getX(v) * SOOT, color.getY(v) * SOOT, color.getZ(v) * SOOT);
    }
    color.needsUpdate = true;
  }

  private buildBoxes(id: VehicleId): void {
    const def = VEHICLES[id];
    const [px, py, pz] = def.pivot;

    const zones: { part: PartBox; group: THREE.Group }[] = [];
    for (const p of def.parts) {
      if (p.role !== 'wheel' || p.wheel === undefined) continue;
      const group = new THREE.Group();
      group.position.set(...p.center);
      this.hull.add(group);
      zones.push({ part: p, group });
    }

    // Deco is visual only, so boxes of one colour in one group are drawn as a single instanced mesh.
    const batches = new Map<THREE.Group, Map<number, THREE.Matrix4[]>>();
    const at = new THREE.Vector3();
    const size = new THREE.Vector3();
    const straight = new THREE.Quaternion();
    for (const p of def.parts) {
      const onHull = p.attach === 'hull';
      let parent = onHull ? this.hull : p.attach === 'turret' ? this.turret : this.barrel;
      const [cx, cy, cz] = p.center;
      at.set(onHull ? cx : cx - px, onHull ? cy : cy - py, onHull ? cz : cz - pz);
      if (p.role === 'wheel') continue;
      if (p.role !== 'deco') {
        this.hitBox(this.res.cube(parent, this.res.solid(p.color), ...p.size, at.x, at.y, at.z), p);
        continue;
      }
      const zone = onHull ? zones.find((z) => onWheel(p, z.part)) : undefined;
      if (zone) {
        parent = zone.group;
        at.sub(zone.group.position);
      }
      let colors = batches.get(parent);
      if (!colors) batches.set(parent, (colors = new Map()));
      let boxes = colors.get(p.color);
      if (!boxes) colors.set(p.color, (boxes = []));
      boxes.push(new THREE.Matrix4().compose(at, straight, size.set(...p.size)));
    }
    for (const [parent, colors] of batches) {
      for (const [color, boxes] of colors) {
        const mesh = new THREE.InstancedMesh(this.res.box, this.res.solid(color), boxes.length);
        boxes.forEach((m, i) => mesh.setMatrixAt(i, m));
        parent.add(mesh);
      }
    }

    for (const { part, group } of zones) {
      this.hitBox(this.res.cube(group, this.res.solid(part.color), ...part.size), part);
      this.wheels.push({
        group, index: part.wheel!, y: group.position.y, size: part.size[1],
        meshes: (group.children as THREE.Mesh[]).map((mesh) => ({ mesh, mat: mesh.material })),
      });
    }
  }

  private hitBox(mesh: THREE.Mesh, p: PartBox): void {
    const dark = new THREE.Color(p.color).multiplyScalar(SOOT).getHex();
    const soot = this.res.solid(dark);
    this.boxes.push({
      mesh,
      role: p.role,
      blacken: () => {
        mesh.material = soot;
        // Wheels are repainted every frame from what they remember.
        for (const w of this.wheels) {
          for (const m of w.meshes) if (m.mesh === mesh) m.mat = soot;
        }
      },
    });
  }

  /**
   * Blackens the hit box nearest to the world point `at`, of the given role if there is one; the
   * soot stays until the model is rebuilt. `out` gets the point on top of that box to burn at.
   */
  soot(at: THREE.Vector3, role: PartBox['role'] | null, out: THREE.Vector3): void {
    out.copy(at);
    const ofRole = this.boxes.some((b) => b.role === role);
    let best: HitBox | null = null;
    let bestD = Infinity;
    for (const b of this.boxes) {
      if (ofRole && b.role !== role) continue;
      b.mesh.updateWorldMatrix(true, false);
      // In the box's own space it is a unit cube; back in the world, that is its nearest point.
      b.mesh.worldToLocal(this.probe.copy(at)).clampScalar(-0.5, 0.5);
      const d = b.mesh.localToWorld(this.probe).distanceToSquared(at);
      if (d >= bestD) continue;
      bestD = d;
      best = b;
      this.nearest.copy(this.probe);
    }
    if (!best) return;
    best.blacken();
    best.mesh.worldToLocal(this.probe.copy(this.nearest)).y = 0.5;
    out.copy(best.mesh.localToWorld(this.probe));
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
      for (const m of w.meshes) m.mesh.material = hit ? this.res.solid(WRECKED_WHEEL) : m.mat;
      w.group.position.y = hit ? w.y - w.size * 0.18 : w.y;
      w.group.rotation.z = hit ? 0.25 : 0;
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
