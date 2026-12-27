// Still pictures of the vehicle and shell models, for the selection screens. They are drawn by a small
// renderer of their own, one per frame, which is freed with its models as soon as none is waiting. One that
// nobody waits for any more is not drawn.
import * as THREE from 'three';
import type { ShellId, VehicleId } from '../contract';
import { voxelGeometry } from './projectiles';
import { Res } from './res';
import { voxelModel } from './voxmodels';
import { ammoFrames, beamEmitter, isAmmo } from './voxmodels/ammo';
import type { VoxelMesh } from './voxmodels/kit';

export type PortraitKind = 'vehicle' | 'shell';

/** Width and height of a picture, in device pixels. */
const SIZE: Record<PortraitKind, [number, number]> = { vehicle: [256, 192], shell: [160, 160] };
/** The view: this far round from the front (+z) towards the side, and this far above. */
const AZIMUTH = THREE.MathUtils.degToRad(40);
const ELEVATION = THREE.MathUtils.degToRad(20);
/** Room around the model, as a share of its own size. */
const MARGIN = 1.06;

/** As much of THREE.WebGLRenderer as the pictures need. */
export interface PortraitRenderer {
  domElement: { toDataURL(): string };
  setSize(width: number, height: number, updateStyle: boolean): void;
  render(scene: THREE.Scene, camera: THREE.Camera): void;
  dispose(): void;
  forceContextLoss(): void;
}

export interface PortraitDeps {
  renderer(): PortraitRenderer;
  nextFrame(run: () => void): void;
}

const BROWSER: PortraitDeps = {
  renderer: () => new THREE.WebGLRenderer({ antialias: true, alpha: true }),
  // A frame apart, on a timer: the game's own animation frames are left to the game.
  nextFrame: (run) => void setTimeout(run, 16),
};

interface Studio { gl: PortraitRenderer; res: Res; scene: THREE.Scene }

interface Job {
  kind: PortraitKind;
  id: VehicleId | ShellId;
  wanted?(): boolean;
  done(url: string | null | undefined): void;
}

function voxelMesh(res: Res, data: VoxelMesh): THREE.Mesh {
  const mesh = new THREE.Mesh(res.own(voxelGeometry(data)), res.voxel());
  mesh.position.set(...data.origin);
  return mesh;
}

/**
 * The model the match draws, at the fine detail, at rest and pointing along +z. The beam is drawn as
 * light in a match; its picture is of what sends it out.
 */
function build(res: Res, kind: PortraitKind, id: VehicleId | ShellId): THREE.Group {
  const group = new THREE.Group();
  if (kind === 'vehicle') {
    for (const data of voxelModel(id as VehicleId)) group.add(voxelMesh(res, data));
    return group;
  }
  const shell = id as ShellId;
  group.add(voxelMesh(res, isAmmo(shell) ? ammoFrames(shell)[0] : beamEmitter()));
  return group;
}

/** A camera on the front three-quarter view that holds the whole bounding box of the model. */
function frame(model: THREE.Object3D, aspect: number): THREE.OrthographicCamera {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const centre = box.getCenter(new THREE.Vector3());
  const distance = box.getSize(new THREE.Vector3()).length() + 1;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, distance * 2);
  camera.position.set(
    Math.sin(AZIMUTH) * Math.cos(ELEVATION), Math.sin(ELEVATION), Math.cos(AZIMUTH) * Math.cos(ELEVATION),
  ).multiplyScalar(distance).add(centre);
  camera.lookAt(centre);
  camera.updateMatrixWorld();

  let wide = 0;
  let high = 0;
  const corner = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z)
      .applyMatrix4(camera.matrixWorldInverse);
    wide = Math.max(wide, Math.abs(corner.x));
    high = Math.max(high, Math.abs(corner.y));
  }
  const half = Math.max(high, wide / aspect) * MARGIN;
  Object.assign(camera, { left: -half * aspect, right: half * aspect, top: half, bottom: -half });
  camera.updateProjectionMatrix();
  return camera;
}

/**
 * Returns the maker of pictures; null stands for a picture this device could not draw, and undefined for one
 * that was not drawn, as `wanted` said no when its turn came.
 */
export function createPortraits(deps: PortraitDeps = BROWSER) {
  const queue: Job[] = [];
  let studio: Studio | null = null;
  /** No renderer to be had: not tried again. */
  let broken = false;

  function openStudio(): Studio {
    const gl = deps.renderer();
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(0.2, 1, 0.7);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 1.6), sun);
    return { gl, scene, res: new Res() };
  }

  function take({ gl, res, scene }: Studio, { kind, id }: Job): string {
    const model = build(res, kind, id);
    const [width, height] = SIZE[kind];
    scene.add(model);
    try {
      gl.setSize(width, height, false);
      gl.render(scene, frame(model, width / height));
      return gl.domElement.toDataURL(); // in the same task, while the drawing is still there
    } finally {
      scene.remove(model);
    }
  }

  function closeStudio(): void {
    if (!studio) return;
    const { gl, res } = studio;
    studio = null;
    res.dispose();
    try {
      gl.dispose();
      gl.forceContextLoss(); // browsers allow only a few contexts, and the match needs one
    } catch (error) {
      console.warn(error); // the pictures are made; the menus go on
    }
  }

  function draw(job: Job): void {
    let url: string | null = null;
    if (!broken) {
      try {
        studio ??= openStudio();
        url = take(studio, job);
      } catch (error) {
        broken = studio === null;
        console.warn(error); // the card stays text only
      }
    }
    job.done(url);
  }

  function step(): void {
    // Passed over at once, so that what is on screen does not wait behind what has left it.
    while (queue[0]?.wanted?.() === false) queue.shift()!.done(undefined);
    const job = queue.shift();
    if (job) draw(job);
    if (queue.length > 0) deps.nextFrame(step);
    else closeStudio();
  }

  return (
    kind: PortraitKind, id: VehicleId | ShellId, wanted?: () => boolean,
  ): Promise<string | null | undefined> => new Promise((done) => {
    queue.push({ kind, id, wanted, done });
    if (queue.length === 1) deps.nextFrame(step);
  });
}
