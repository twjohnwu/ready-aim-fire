// A vehicle: hull, turret and barrel groups, ring marker and flames. Drawn from its fine-voxel
// model, or as the plain boxes of VehicleDef.parts on weak devices.
import { pickQuality } from './quality';
import * as THREE from 'three';
import type { PartBox, Side, VehicleId, VehicleState } from '../contract';
import { VEHICLES } from '../sim/data';
import type { Res } from './res';
import { voxelModel } from './voxmodels';
import { hitBoxesOf, type Joint, type V3, type VoxelMesh } from './voxmodels/kit';

const SIDE_COLOR: Record<Side, number> = { player: 0x35c8ff, computer: 0xff5a4a };
const WRECKED_WHEEL = 0x1c1a19;
const FLAME_COLORS = [0xffd23c, 0xff8a1e, 0xff4a12];
const FLAMES = 12; // 4 per burn stack
/** Share of its brightness a sooty box keeps. */
const SOOT = 0.42;
const UPRIGHT = new THREE.Quaternion();
/** Colour of the stones in the box models. */
const STONE = 0x8b8b8b;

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

/** A piece of a box model that can move by itself; `has` picks its boxes. */
interface BoxPiece extends Joint { name: string; has(p: PartBox): boolean }

/** The box models have few such pieces; the first that takes a box gets it, a parent comes before its child. */
const BOX_PIECES: Partial<Record<VehicleId, BoxPiece[]>> = {
  ballista: [
    { name: 'bolt', pivot: [0, 1.8, 0.8], has: ({ attach, center: [x, y] }) => attach === 'barrel' && x === 0 && y > 1.8 },
  ],
  mangonel: [
    { name: 'arm', pivot: [0, 1.2, 0], has: ({ attach, center: [, y, z] }) => attach === 'turret' && z < -0.3 && y < 1.5 },
    { name: 'load', parent: 'arm', pivot: [0, 1.2, -1.7], has: ({ attach, center: [, y] }) => attach === 'turret' && y > 1.5 },
  ],
  trebuchet: [
    { name: 'weight', pivot: [0, 2.86, -1.3], has: ({ attach, center: [, , z] }) => attach === 'barrel' && z < -1 },
    { name: 'sling', pivot: [0, 2.7, 2.95], has: ({ attach, color, center: [, , z] }) => attach === 'barrel' && z > 2.9 && color !== STONE },
    { name: 'load', parent: 'sling', pivot: [0, 2.3, 2.95], has: ({ attach, center: [, , z] }) => attach === 'barrel' && z > 2.9 },
  ],
};

/** Voxel models follow the same quality rule as the terrain. */
function useVoxels(): boolean {
  return pickQuality() === 'high';
}

export class VehicleView {
  readonly root = new THREE.Group();
  id: VehicleId | null = null;
  /** Counts the models built, so that what moves one can tell that it is gone. */
  model = 0;
  /** The model, without the ring and the flames: it rocks as a tank fires, and has the identity transform at rest. */
  private body = new THREE.Group();
  private hull = new THREE.Group();
  private turret = new THREE.Group();
  private barrel = new THREE.Group();
  /**
   * What can move by itself while the vehicle fires, by name: the contents of the turret and barrel
   * groups, and the pieces of the model. At rest each has the identity transform.
   */
  private pieces = new Map<string, { node: THREE.Group; pivot: V3 }>();
  private flames = new THREE.Group();
  private ring: THREE.Mesh;
  private wheels: Wheel[] = [];
  private boxes: HitBox[] = [];
  /** Voxel geometry of this view: soot repaints it, so it is not shared between views. */
  private geometries: THREE.BufferGeometry[] = [];
  private voxels = useVoxels();
  private probe = new THREE.Vector3();
  private nearest = new THREE.Vector3();
  private axis = new THREE.Vector3();
  private y = 0;
  private snap = true;

  constructor(private res: Res, side: Side, ringGeo: THREE.BufferGeometry) {
    this.barrel.rotation.order = 'YXZ';
    this.ring = new THREE.Mesh(ringGeo, res.flat(SIDE_COLOR[side]));
    this.ring.rotation.x = -Math.PI / 2;
    for (let i = 0; i < FLAMES; i++) res.cube(this.flames, res.flat(FLAME_COLORS[i % 3]), 0.3, 0.3, 0.3);
    this.body.add(this.hull, this.turret, this.barrel);
    this.root.add(this.body, this.flames, this.ring);
  }

  build(id: VehicleId): void {
    this.id = id;
    this.model++;
    this.settle();
    this.snap = true;
    for (const group of [this.hull, this.turret, this.barrel]) {
      group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
      group.clear();
    }
    for (const g of this.geometries) this.res.release(g);
    this.geometries.length = 0;
    this.wheels.length = 0;
    this.boxes.length = 0;
    this.pieces.clear();
    const def = VEHICLES[id];
    for (const [name, group] of [['turret', this.turret], ['barrel', this.barrel]] as const) {
      const node = new THREE.Group();
      group.add(node);
      this.pieces.set(name, { node, pivot: def.pivot });
    }
    const r = def.radius + 0.35;
    this.ring.scale.set(r, r, 1);
    if (this.voxels) this.buildVoxels(id);
    else this.buildBoxes(id);
  }

  /** The movable piece `name`; undefined when this model does not have it. */
  piece(name: string): THREE.Group | undefined {
    return this.pieces.get(name)?.node;
  }

  /** Where a point of the model, given as at rest in hull-local space, is in the world as its piece moves. */
  spot(name: string, at: V3, out: THREE.Vector3): THREE.Vector3 {
    const { node, pivot } = this.pieces.get(name) ?? this.pieces.get('barrel')!;
    node.updateWorldMatrix(true, false);
    return node.localToWorld(out.set(at[0] - pivot[0], at[1] - pivot[1], at[2] - pivot[2]));
  }

  /** Where a point of the hull, given in hull-local space, is in the world as the hull is drawn. */
  onHull(at: V3, out: THREE.Vector3): THREE.Vector3 {
    this.hull.updateWorldMatrix(true, false);
    return this.hull.localToWorld(out.set(at[0], at[1], at[2]));
  }

  /**
   * Draws the model pushed `back` blocks away from `yaw`, and tipped that way by `tilt` radians over the edge it stands
   * on there, until the next call, settle() or rest(). Where the vehicle is does not change.
   */
  rock(yaw: number, back: number, tilt: number): void {
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    const edge = this.id === null ? 0 : VEHICLES[this.id].radius;
    const { body, probe } = this;
    body.quaternion.setFromAxisAngle(this.axis.set(cos, 0, -sin), -tilt);
    probe.copy(this.hull.position);
    probe.x -= sin * edge;
    probe.z -= cos * edge;
    body.position.copy(probe).sub(probe.applyQuaternion(body.quaternion));
    body.position.x -= sin * back;
    body.position.z -= cos * back;
  }

  /** Ends the rocking: the model stands where the vehicle is. */
  settle(): void {
    this.body.position.set(0, 0, 0);
    this.body.rotation.set(0, 0, 0);
  }

  /** Puts `obj`, which is in nothing that is moved, where the hull is drawn, rocking and all. */
  carry(obj: THREE.Object3D): void {
    const { body, hull, root } = this;
    obj.position.copy(hull.position);
    obj.rotation.set(0, hull.rotation.y, 0);
    if (!body.quaternion.equals(UPRIGHT)) obj.quaternion.premultiply(body.quaternion);
    obj.position.applyQuaternion(body.quaternion).add(body.position).add(root.position);
  }

  /**
   * A copy of the model as it is drawn now, all in `material`. It shares the geometry; its instanced
   * meshes are its own, to be disposed of.
   */
  shadow(material: THREE.Material): THREE.Group {
    const copy = new THREE.Group().add(this.hull.clone(), this.turret.clone(), this.barrel.clone());
    const unseen: THREE.Object3D[] = [];
    copy.traverse((o) => {
      if (!o.visible) unseen.push(o);
      else if (o instanceof THREE.Mesh) o.material = material;
    });
    for (const o of unseen) o.removeFromParent();
    return copy;
  }

  /** Puts the model and every movable piece of it back in place. */
  rest(): void {
    this.settle();
    for (const { node } of this.pieces.values()) {
      node.position.set(0, 0, 0);
      node.rotation.set(0, 0, 0);
      node.scale.setScalar(1);
      node.visible = true;
      node.matrixAutoUpdate = true;
      node.updateMatrix();
    }
  }

  /** A new movable piece in its group, or in the piece it is fixed to. */
  private addPiece(name: string, group: 'turret' | 'barrel', { pivot, parent }: Joint): THREE.Group {
    const base = this.pieces.get(parent ?? group)!;
    const mount = new THREE.Group();
    mount.position.set(pivot[0] - base.pivot[0], pivot[1] - base.pivot[1], pivot[2] - base.pivot[2]);
    const node = new THREE.Group();
    mount.add(node);
    base.node.add(mount);
    this.pieces.set(name, { node, pivot });
    return node;
  }

  private buildVoxels(id: VehicleId): void {
    const def = VEHICLES[id];
    const model = voxelModel(id).map((data) => ({ data, geometry: this.voxelGeometry(data) }));
    for (const { data, geometry } of model) {
      const { key, origin, part } = data;
      const mesh = new THREE.Mesh(geometry, this.res.voxel());
      if (part) {
        if (key === 'turret' || key === 'barrel') this.addPiece(part.name, key, { pivot: origin, parent: part.parent }).add(mesh);
        continue;
      }
      const boxes = hitBoxesOf(def, key);
      const parent = key === 'turret' || key === 'barrel' ? this.pieces.get(key)!.node : new THREE.Group();
      if (key !== 'turret' && key !== 'barrel') {
        if (typeof key === 'number') parent.position.set(...origin);
        this.hull.add(parent);
      }
      parent.add(mesh);
      const sameGroup = model.filter((m) => m.data.key === key);
      boxes.forEach((p, i) => {
        const [x, y, z] = p.center;
        const proxy = this.res.cube(parent, this.res.voxel(), ...p.size, x - origin[0], y - origin[1], z - origin[2]);
        proxy.visible = false;
        this.boxes.push({ mesh: proxy, role: p.role, blacken: () => {
          for (const m of sameGroup) this.sootVertices(m.geometry, m.data, i);
        } });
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
    const pieces = BOX_PIECES[id] ?? [];
    for (const p of pieces) this.addPiece(p.name, def.parts.find((box) => p.has(box))!.attach as 'turret' | 'barrel', p);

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
      const name = pieces.find((piece) => piece.has(p))?.name ?? p.attach;
      let parent = onHull ? this.hull : this.pieces.get(name)!.node;
      const [cx, cy, cz] = p.center;
      const [ox, oy, oz] = onHull ? [0, 0, 0] : this.pieces.get(name)!.pivot;
      at.set(cx - ox, cy - oy, cz - oz);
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
