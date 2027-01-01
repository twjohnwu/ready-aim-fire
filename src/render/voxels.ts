// The terrain at high quality: merged meshes of quarter-block voxels, one per chunk of 16 by 20
// cells, and one sheet of water. A chunk is built again when a cell in or next to it changes;
// changes during play are spread over frames.
import * as THREE from 'three';
import { Block, MAP_D, MAP_W, type Terrain, type VehicleState } from '../contract';
import type { Res } from './res';
import { Sculptor } from './sculpt';
import { CELLS, SWAY_REACH, SWAY_STEP, TerrainView, WIND_X, WIND_Z } from './terrain';
import { FACE_GLINT, paintTiles, Tile, VERTEX_UNIT, voxelMaterial, type VoxelUniforms } from './textures';
import { CHUNK_D, CHUNK_W, MAP_VX, MAP_VZ, PER, quadIndex, Quads, Volume } from './volume';

const CHUNKS_X = MAP_W / CHUNK_W;
const CHUNKS_Z = MAP_D / CHUNK_D;
const CHUNKS = CHUNKS_X * CHUNKS_Z;
/** No more chunks are started in a frame after this many milliseconds; one is always built. */
const BUILD_MS = 4;
/** A chunk rests this long between two builds, so a turning gun does not rebuild it every frame. */
const REST = 0.05;
/** The look of a crater reaches two cells out and bowls look two cells back: with the ring, three. */
const DUG_REACH = 3;
/** A cut column changes the faces and overhangs of the cells next to it. */
const CUT_REACH = 1;
/** Surface of the water below its bank, in vertex units: a little less than a voxel. */
const WATER_DROP = 3;

/** One mesh whose buffers are kept while they are large enough. */
class Sheet {
  readonly mesh: THREE.Mesh;
  private room = 0;

  constructor(material: THREE.Material, private bounds: THREE.Sphere) {
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.scale.setScalar(VERTEX_UNIT);
    this.mesh.visible = false;
  }

  /** Shows these quads. */
  fill(quads: Quads): void {
    const n = quads.count;
    this.mesh.visible = n > 0;
    if (n === 0) return;
    if (n > this.room) this.grow(Math.ceil(n * 1.25) + 500);
    const { attributes } = this.mesh.geometry;
    copy(attributes.position as THREE.BufferAttribute, quads.position, n * 16);
    copy(attributes.aColor as THREE.BufferAttribute, quads.color, n * 16);
    copy(attributes.aFace as THREE.BufferAttribute, quads.face, n * 16);
    this.mesh.geometry.setDrawRange(0, n * 6);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }

  private grow(room: number): void {
    this.room = room;
    this.mesh.geometry.dispose();
    const shape = new THREE.BufferGeometry();
    const dynamic = (array: THREE.TypedArray, normalized: boolean) => (
      new THREE.BufferAttribute(array, 4, normalized).setUsage(THREE.DynamicDrawUsage)
    );
    shape.setAttribute('position', dynamic(new Int16Array(room * 16), false));
    shape.setAttribute('aColor', dynamic(new Uint8Array(room * 16), true));
    shape.setAttribute('aFace', dynamic(new Uint8Array(room * 16), false));
    shape.setIndex(new THREE.BufferAttribute(quadIndex(room), 1));
    shape.boundingSphere = this.bounds;
    this.mesh.geometry = shape;
  }
}

/** Copies the first `count` components and has only those uploaded; words are taken as bytes. */
function copy(to: THREE.BufferAttribute, from: Int16Array | Uint32Array, count: number): void {
  if (from instanceof Uint32Array) (to.array as Uint8Array).set(new Uint8Array(from.buffer, 0, count));
  else (to.array as Int16Array).set(from.subarray(0, count));
  to.clearUpdateRanges();
  to.addUpdateRange(0, count);
  to.needsUpdate = true;
}

export class VoxelTerrain extends TerrainView {
  readonly fine = true;
  private volume = new Volume();
  private quads = new Quads(24000);
  private sculptor = new Sculptor(this.volume, this.buildings, this.lane, this.cut, this.cracked);
  private chunks: Sheet[] = [];
  private water: Sheet;
  private solid: THREE.Material;
  private uniforms: VoxelUniforms = {
    uTime: { value: 0 }, uWind: { value: new THREE.Vector3(WIND_X, WIND_Z, SWAY_REACH) },
  };
  /** Chunks that must be built again, and the seconds each still rests. */
  private dirty = new Uint8Array(CHUNKS);
  private rest = new Float32Array(CHUNKS);
  /** Where the camera looks from; the chunks around it are built first. */
  private eyeX = MAP_W / 2;
  private eyeZ = MAP_D / 2;
  private windTime = 0;
  private windWait = 0;
  /** Water has come or gone since the sheet of it was made. */
  private flooded = false;

  constructor(res: Res) {
    super(res);
    const tiles = res.own(paintTiles());
    this.solid = voxelMaterial(res, tiles, this.uniforms);
    for (let c = 0; c < CHUNKS; c++) {
      const middle = new THREE.Vector3(
        ((c % CHUNKS_X) + 0.5) * CHUNK_W, 16, (Math.floor(c / CHUNKS_X) + 0.5) * CHUNK_D,
      );
      // Wide enough for the tallest roof and a leaning crown at the edge.
      this.chunks.push(res.own(new Sheet(this.solid, sphere(middle, Math.hypot(CHUNK_W / 2 + 1, 16, CHUNK_D / 2 + 1)))));
    }
    const wet = voxelMaterial(res, tiles, this.uniforms, { transparent: true, depthWrite: false });
    this.water = res.own(new Sheet(wet, sphere(new THREE.Vector3(MAP_W / 2, 0, MAP_D / 2), Math.hypot(MAP_W, MAP_D) / 2 + 4)));
    for (const sheet of [...this.chunks, this.water]) this.group.add(sheet.mesh);
  }

  protected build(t: Terrain): void {
    this.tell(t);
    for (let c = 0; c < CHUNKS; c++) this.buildChunk(t, c);
    this.rest.fill(0);
    this.pour(t);
  }

  protected tell(t: Terrain): void {
    this.sculptor.load(t, this.layout);
  }

  protected redraw(t: Terrain, cells: readonly number[], dug: boolean): void {
    const reach = dug ? DUG_REACH : CUT_REACH;
    for (const i of cells) {
      if (i < 0 || i >= CELLS) continue;
      if (dug) {
        this.flooded ||= (this.kinds[i] === Block.Water) !== (t.kind[i] === Block.Water);
        this.kinds[i] = t.kind[i];
      }
      const x = i % MAP_W;
      const z = Math.floor(i / MAP_W);
      const x1 = Math.min(CHUNKS_X - 1, Math.floor((x + reach) / CHUNK_W));
      const z1 = Math.min(CHUNKS_Z - 1, Math.floor((z + reach) / CHUNK_D));
      for (let cz = Math.max(0, Math.floor((z - reach) / CHUNK_D)); cz <= z1; cz++) {
        for (let cx = Math.max(0, Math.floor((x - reach) / CHUNK_W)); cx <= x1; cx++) this.dirty[cz * CHUNKS_X + cx] = 1;
      }
    }
  }

  override clearView(
    t: Terrain, eye: THREE.Vector3 | null, at: THREE.Vector3, player: VehicleState, computer: VehicleState,
  ): void {
    if (eye) {
      this.eyeX = eye.x;
      this.eyeZ = eye.z;
    }
    super.clearView(t, eye, at, player, computer);
  }

  /** Builds the chunks that are owed, nearest to the camera first, and moves the wind on. */
  animate(t: Terrain, dt: number): void {
    if (this.flooded) this.pour(t);
    for (let c = 0; c < CHUNKS; c++) this.rest[c] = Math.max(0, this.rest[c] - dt);
    const start = performance.now();
    for (let c = this.nextChunk(); c >= 0; c = this.nextChunk()) {
      this.buildChunk(t, c);
      if (performance.now() - start > BUILD_MS) break;
    }
    // The shader leans the crowns; the clock it reads moves at most 30 times a second.
    this.windTime += dt;
    this.windWait += dt;
    if (this.windWait < SWAY_STEP) return;
    this.windWait %= SWAY_STEP;
    this.uniforms.uTime.value = this.windTime;
  }

  surface(t: Terrain, x: number, z: number): number {
    const i = this.cellAt(x, z);
    if (this.bare[i] === 1 || (t.kind[i] === Block.Leaf && t.crater[i] === 0)) return -1; // no voxels of its column to mark
    const gx = Math.max(0, Math.min(MAP_VX - 1, Math.floor(x * PER)));
    const gz = Math.max(0, Math.min(MAP_VZ - 1, Math.floor(z * PER)));
    return this.sculptor.tops[gz * MAP_VX + gx] / PER;
  }

  tree(i: number, height: number): THREE.Object3D {
    const { quads } = this;
    const foot = this.sculptor.lone(i, height * PER) / PER;
    quads.count = 0;
    this.volume.mesh(quads);
    const n = quads.count;
    const shape = new THREE.BufferGeometry();
    const face = new Uint8Array(quads.face.slice(0, n * 4).buffer);
    for (let k = 3; k < face.length; k += 4) face[k] = 0; // torn from its roots it no longer sways
    shape.setAttribute('position', new THREE.BufferAttribute(quads.position.slice(0, n * 16), 4));
    shape.setAttribute('aColor', new THREE.BufferAttribute(new Uint8Array(quads.color.slice(0, n * 4).buffer), 4, true));
    shape.setAttribute('aFace', new THREE.BufferAttribute(face, 4));
    shape.setIndex(new THREE.BufferAttribute(quadIndex(n), 1));
    // Its vertices stay where they were on the map, which its shades and textures go by.
    const mesh = new THREE.Mesh(shape, this.solid);
    mesh.scale.setScalar(VERTEX_UNIT);
    mesh.position.set(-(i % MAP_W) - 0.5, -foot, -Math.floor(i / MAP_W) - 0.5);
    return new THREE.Group().add(mesh);
  }

  private nextChunk(): number {
    let best = -1;
    let least = Infinity;
    for (let c = 0; c < CHUNKS; c++) {
      if (this.dirty[c] === 0 || this.rest[c] > 0) continue;
      const dx = ((c % CHUNKS_X) + 0.5) * CHUNK_W - this.eyeX;
      const dz = (Math.floor(c / CHUNKS_X) + 0.5) * CHUNK_D - this.eyeZ;
      if (dx * dx + dz * dz >= least) continue;
      least = dx * dx + dz * dz;
      best = c;
    }
    return best;
  }

  private buildChunk(t: Terrain, c: number): void {
    this.dirty[c] = 0;
    this.rest[c] = REST;
    const cx = c % CHUNKS_X;
    const cz = Math.floor(c / CHUNKS_X);
    const x0 = Math.max(0, cx * CHUNK_W - 1);
    const x1 = Math.min(MAP_W - 1, (cx + 1) * CHUNK_W);
    const z0 = Math.max(0, cz * CHUNK_D - 1);
    const z1 = Math.min(MAP_D - 1, (cz + 1) * CHUNK_D);
    this.volume.begin(cx, cz);
    const cutTop = Math.round(this.cutLevel * PER);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const i = z * MAP_W + x;
      this.asGround(t, i, () => this.sculptor.body(t, i, cutTop));
    }
    // Second, because these hang over cells that the first pass fills.
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) this.sculptor.extras(z * MAP_W + x);
    this.quads.count = 0;
    this.volume.mesh(this.quads);
    this.chunks[c].fill(this.quads);
  }

  // ---------- water ----------

  /** One sheet over all water cells, with a pale line of foam along the banks. */
  private pour(t: Terrain): void {
    this.flooded = false;
    const { quads } = this;
    quads.count = 0;
    const look = new Uint32Array(MAP_VX * MAP_VZ);
    for (let gz = 0; gz < MAP_VZ; gz++) {
      for (let gx = 0; gx < MAP_VX; gx++) {
        const cell = (gz >> 2) * MAP_W + (gx >> 2);
        if (t.kind[cell] === Block.Water) look[gz * MAP_VX + gx] = this.sculptor.water(t, gx, gz, this.deep[cell] === 1);
      }
    }
    for (let gz = 0; gz < MAP_VZ; gz++) {
      for (let gx = 0; gx < MAP_VX; gx++) {
        const k = gz * MAP_VX + gx;
        const rgba = look[k];
        if (rgba === 0) continue;
        const cell = (gz >> 2) * MAP_W + (gx >> 2);
        const h = t.height[cell];
        const joins = (j: number) => look[j] === rgba && t.height[((j / MAP_VX) >> 2) * MAP_W + ((j % MAP_VX) >> 2)] === h;
        let w = 1;
        while (gx + w < MAP_VX && joins(k + w)) w++;
        let d = 1;
        grow: for (; gz + d < MAP_VZ; d++) for (let n = 0; n < w; n++) if (!joins(k + d * MAP_VX + n)) break grow;
        for (let j = 0; j < d; j++) look.fill(0, k + j * MAP_VX, k + j * MAP_VX + w);
        const unit = 1 / (PER * VERTEX_UNIT);
        const top = h / VERTEX_UNIT - WATER_DROP;
        const bed = Math.max(1, h * PER - 3) * unit;
        const [x0, x1, z0, z1] = [gx * unit, (gx + w) * unit, gz * unit, (gz + d) * unit];
        quads.add(2, top, x0, x1, z0, z1, rgba, Tile.Plain, 2 | FACE_GLINT);
        // The cut face of the water at the edge of the map.
        if (gx + w === MAP_VX) quads.add(0, x1, z0, z1, bed, top, rgba, Tile.Plain, 1);
        if (gx === 0) quads.add(1, x0, z0, z1, bed, top, rgba, Tile.Plain, 1);
        if (gz + d === MAP_VZ) quads.add(4, z1, x0, x1, bed, top, rgba, Tile.Plain, 1);
        if (gz === 0) quads.add(5, z0, x0, x1, bed, top, rgba, Tile.Plain, 1);
      }
    }
    this.water.fill(quads);
  }
}

function sphere(centre: THREE.Vector3, radius: number): THREE.Sphere {
  // In the mesh's own units.
  return new THREE.Sphere(centre.divideScalar(VERTEX_UNIT), radius / VERTEX_UNIT);
}
