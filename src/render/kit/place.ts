// The two ways a model of the kit gets into the picture: into the merged scenery of outskirts.ts,
// or as an object of its own, one mesh with its colours on the vertices, for what stands on the map.
// A yaw turns as rotation.y does: at PI / 2 the front, +x, looks towards -z.
import * as THREE from 'three';
import type { Kit } from '../outskirts';
import type { Res } from '../res';
import type { Skin } from '../skins';
import { allParts, bounds, type Model, type Part } from './model';

/**
 * Adds the model to the scenery, on the ground at (x, z). The scenery has no slant, so `yaw` is
 * rounded to a quarter turn. Sails are drawn at rest.
 */
export function stamp(kit: Kit, model: Model, x: number, z: number, yaw = 0): void {
  const y = kit.ground(x, z);
  const turns = ((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4;
  const turned = (x0: number, x1: number, z0: number, z1: number): [number, number, number, number] => {
    for (let n = 0; n < turns; n++) [x0, x1, z0, z1] = [z0, z1, -x1, -x0];
    return [x + x0, x + x1, z + z0, z + z1];
  };
  for (const p of allParts(model)) {
    const [x0, x1, z0, z1] = turned(p.x0, p.x1, p.z0, p.z1);
    kit.box(x0, x1, y + p.y0, y + p.y1, z0, z1, p.side, p.roof, p.y0 > 0);
  }
  if (model.stops === undefined) return;
  const { min, max } = bounds({ parts: model.parts });
  kit.stops(...turned(min.x, max.x, min.z, max.z), y + max.y, model.stops);
}

/** The parts about (x, y, z), after so many quarter turns: with one, the front, +x, looks towards -z. */
export function placed(parts: readonly Part[], x: number, y: number, z: number, turns = 0): Part[] {
  return parts.map((p) => {
    let { x0, x1, z0, z1 } = p;
    for (let n = 0; n < turns; n++) [x0, x1, z0, z1] = [z0, z1, -x1, -x0];
    return { ...p, x0: x + x0, x1: x + x1, y0: y + p.y0, y1: y + p.y1, z0: z + z0, z1: z + z1 };
  });
}

/** Order of the faces of BoxGeometry: +x -x +y -y +z -z, four vertices each. */
const TOP_FACE = 2;

/** All parts as one geometry, made of copies of the shared unit box. */
function merge(res: Res, parts: readonly Part[]): THREE.BufferGeometry {
  const unit = res.box;
  const from = unit.getAttribute('position');
  const faces = unit.getAttribute('normal');
  const corners = unit.getIndex()!;
  const n = from.count;
  const position = new Float32Array(parts.length * n * 3);
  const normal = new Float32Array(parts.length * n * 3);
  const color = new Float32Array(parts.length * n * 3);
  const index: number[] = [];
  const paint = new THREE.Color();
  const tint = ({ rgba }: Skin) => paint.setRGB((rgba & 255) / 255, ((rgba >> 8) & 255) / 255, ((rgba >> 16) & 255) / 255, THREE.SRGBColorSpace);
  parts.forEach((p, i) => {
    for (let v = 0; v < n; v++) {
      const at = (i * n + v) * 3;
      position[at] = from.getX(v) * (p.x1 - p.x0) + (p.x0 + p.x1) / 2;
      position[at + 1] = from.getY(v) * (p.y1 - p.y0) + (p.y0 + p.y1) / 2;
      position[at + 2] = from.getZ(v) * (p.z1 - p.z0) + (p.z0 + p.z1) / 2;
      normal.set([faces.getX(v), faces.getY(v), faces.getZ(v)], at);
      tint(Math.floor(v / 4) === TOP_FACE ? p.roof : p.side).toArray(color, at);
    }
    for (let k = 0; k < corners.count; k++) index.push(i * n + corners.getX(k));
  });
  const shape = res.own(new THREE.BufferGeometry());
  shape.setAttribute('position', new THREE.BufferAttribute(position, 3));
  shape.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  shape.setAttribute('color', new THREE.BufferAttribute(color, 3));
  shape.setIndex(index);
  shape.computeBoundingSphere();
  return shape;
}

/**
 * The model as an object at its own origin: the caller sets its position to the middle of a cell on
 * the ground, and rotation.y. Sails are a child named 'sails' at their hub, turned by rotation.x.
 * For many of one kind, clone() the group: the copies share the geometry.
 */
export function object(res: Res, model: Model): THREE.Group {
  const group = new THREE.Group().add(new THREE.Mesh(merge(res, model.parts), res.voxel()));
  if (model.sails) {
    const sails = new THREE.Group().add(new THREE.Mesh(merge(res, model.sails.parts), res.voxel()));
    sails.name = 'sails';
    sails.position.set(model.sails.hub.x, model.sails.hub.y, model.sails.hub.z);
    group.add(sails);
  }
  return group;
}
