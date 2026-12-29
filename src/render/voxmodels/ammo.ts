// The fine-voxel ammunition: each shell centred on the origin, pointing along +z, in one or two
// animation frames. The beam is an effect of its own in a match; its emitter is only for its picture.
import type { ShellId } from '../../contract';
import { Grid, hash, mesh, speckle, timber, type V3, type VoxelMesh } from './kit';

/** Edge of one ammunition voxel, in world units. */
export const AMMO_VOXEL = 0.08;
/** How much brighter than its paint a flame or spark is drawn. */
const GLOWING = 1.6;

export type AmmoKind = Exclude<ShellId, 'beam'>;

/** `frame` 0 or 1; what is drawn into `glow` is shown brighter than lit paint. */
interface Ammo { frames: number; draw: (body: Grid, glow: Grid, frame: number) => void }

const IRON = 0x5a5f66;
const RED = 0xc8342a;

/** A ball of radius r, its surface pushed in and out by up to `rough`. */
function ball(g: Grid, r: number, paint: number | ReturnType<typeof speckle>, rough = 0): void {
  const e = r + rough;
  g.where([-e, e, -e, e, -e, e], paint, (x, y, z) => (
    Math.hypot(x, y, z) <= r + rough * (hash(Math.round(x * 7), Math.round(y * 7), Math.round(z * 7)) * 2 - 1)
  ));
}

const lance: Ammo = {
  frames: 1,
  draw: (g) => {
    g.box(-0.04, 0.04, -0.04, 0.04, -0.92, 0.52, timber('z', [0x8a5a2e, 0x7d5029, 0x966434]));
    g.box(-0.08, 0.08, -0.08, 0.08, -0.96, -0.86, IRON);
    // Red binding under the blade, with its two loose ends.
    g.box(-0.08, 0.08, -0.08, 0.08, 0.28, 0.52, (_, __, z) => (Math.floor(z / AMMO_VOXEL) & 1 ? RED : 0x8f1f1a));
    for (const x of [-0.12, 0.12]) g.box(x, x, -0.04, -0.04, 0.12, 0.36, RED);
    // Leaf blade with a raised midrib.
    g.where([-0.24, 0.24, -0.04, 0.04, 0.52, 1.24], 0xd8dde6, (x, _, z) => (
      Math.abs(x) <= 0.04 + 0.19 * Math.sin(Math.PI * Math.min(1, (z - 0.52) / 0.66))
    ));
    g.box(-0.04, 0.04, -0.08, 0.08, 0.52, 1.04, 0xf4f6fb);
    g.tint([-0.04, 0.04, -0.1, 0.1, 1.04, 1.24], 0xf4f6fb);
  },
};

const boulder: Ammo = {
  frames: 1,
  draw: (g) => {
    ball(g, 0.34, speckle([0x8d8577, 0x837b6e, 0x9a9284, 0x756e62]), 0.05);
    // Two crooked cracks running round the rock.
    const jag = (x: number, y: number, z: number) => 0.07 * (hash(Math.round(x * 6), Math.round(y * 6), Math.round(z * 6)) - 0.5);
    for (const [a, b, c, off] of [[0.8, 0.55, 0.2, 0.06], [-0.3, 0.45, 0.85, -0.12]]) {
      g.tint([-0.45, 0.45, -0.45, 0.45, -0.45, 0.45], 0x3f3a33, (x, y, z) => (
        Math.abs(a * x + b * y + c * z - off + jag(x, y, z)) < 0.035
      ));
    }
  },
};

const rooster: Ammo = {
  frames: 2,
  draw: (g, _, frame) => {
    const white = speckle([0xf4efe2, 0xece5d4, 0xfaf6ec]);
    const gold = 0xf2a522;
    // Plump body, breast forward.
    g.where([-0.2, 0.2, -0.16, 0.2, -0.28, 0.24], white, (x, y, z) => (
      (x / 0.21) ** 2 + ((y - 0.01) / 0.19) ** 2 + ((z + 0.02) / 0.29) ** 2 <= 1
    ));
    // Neck and head, with golden hackles.
    g.box(-0.08, 0.08, 0.08, 0.36, 0.12, 0.28, white);
    g.box(-0.12, 0.12, 0.1, 0.16, 0.12, 0.28, 0xd9822b);
    g.box(-0.08, 0.08, 0.28, 0.44, 0.2, 0.36, white);
    for (const x of [-0.04, 0.04]) g.tint([x, x, 0.36, 0.36, 0.28, 0.28], 0x17181a);
    // Comb in three points, wattle and beak.
    g.box(-0.04, 0.04, 0.44, 0.52, 0.2, 0.36, RED);
    for (const z of [0.2, 0.36]) g.box(-0.04, 0.04, 0.6, 0.6, z, z, RED);
    g.box(-0.04, 0.04, 0.52, 0.52, 0.28, 0.28, RED);
    g.box(-0.04, 0.04, 0.12, 0.24, 0.36, 0.36, RED);
    g.box(-0.04, 0.04, 0.28, 0.32, 0.44, 0.52, gold);
    // Arched tail feathers.
    for (const [x, rise, color] of [[-0.08, 0.34, 0x2f7a57], [0, 0.46, 0x1d4f5c], [0.08, 0.28, 0x243b2c]]) {
      g.beam([x, 0.06, -0.26], [x, rise, -0.4], 0.07, color);
      g.beam([x, rise, -0.4], [x, rise - 0.14, -0.6], 0.07, color);
    }
    // Legs and three-toed feet.
    for (const x of [-0.12, 0.12]) {
      g.box(x, x, -0.34, -0.16, -0.04, -0.04, gold);
      g.box(x, x, -0.36, -0.36, -0.12, 0.12, gold);
      for (const toe of [-0.08, 0.08]) g.box(x + toe, x + toe, -0.36, -0.36, 0.04, 0.04, gold);
    }
    // Wings, up in one frame and down in the other.
    const tip = frame === 0 ? 0.26 : -0.18;
    for (const side of [-1, 1]) {
      for (const [z, color] of [[-0.12, 0xc46f1f], [-0.04, 0xd9822b], [0.04, 0xd9822b]]) {
        g.beam([side * 0.22, 0.04, z], [side * 0.46, tip, z - 0.06], 0.07, color);
      }
    }
  },
};

const shell: Ammo = {
  frames: 1,
  draw: (g) => {
    const steel = speckle([0x4b525c, 0x444b54, 0x525a64]);
    g.cyl('z', -0.44, 0.12, 0, 0, 0.17, steel);
    g.cyl('z', -0.44, -0.4, 0, 0, 0.17, 0x2c3036);
    // Ogive nose down to a pale fuse tip.
    g.where([-0.17, 0.17, -0.17, 0.17, 0.12, 0.52], steel, (x, y, z) => (
      Math.hypot(x, y) <= 0.17 * (1 - ((z - 0.12) / 0.46) ** 2) + 0.01
    ));
    g.box(-0.04, 0.04, -0.04, 0.04, 0.52, 0.6, 0xd8dde6);
    g.cyl('z', -0.28, -0.16, 0, 0, 0.21, speckle([0xc9a227, 0xd9b23a]));
  },
};

const bomb1910: Ammo = {
  frames: 3, // two of the fuse that burns, and one before that
  draw: (g, glow, frame) => {
    ball(g, 0.34, speckle([0x23252b, 0x1e2025, 0x292c33]));
    g.tint([-0.3, -0.08, 0.1, 0.3, 0.05, 0.3], 0x4a4f5a);
    // Iron collar and the cord fuse.
    g.box(-0.08, 0.08, 0.32, 0.4, -0.08, 0.08, IRON);
    g.beam([0, 0.42, 0], [0, 0.54, -0.08], 0.05, 0x8b7a55);
    if (frame === 2) return;
    if (frame !== 0) {
      glow.box(-0.04, 0.04, 0.58, 0.62, -0.12, -0.04, 0xff8a1e);
      return;
    }
    glow.box(-0.04, 0.04, 0.6, 0.68, -0.12, -0.04, 0xffd23c);
    for (const [x, y, z] of [[-0.12, 0.64, -0.08], [0.12, 0.64, -0.08], [0, 0.76, -0.08], [0, 0.64, -0.2], [0, 0.64, 0.04]] as V3[]) {
      glow.box(x, x, y, y, z, z, 0xff8a1e);
    }
  },
};

const molotov: Ammo = {
  frames: 2,
  draw: (g, glow, frame) => {
    const green = speckle([0x3f8f5a, 0x37804f, 0x489c65]);
    g.cyl('z', -0.4, 0.08, 0, 0, 0.16, green);
    g.cyl('z', 0.08, 0.16, 0, 0, 0.11, green);
    g.cyl('z', 0.16, 0.36, 0, 0, 0.07, green);
    g.cyl('z', -0.24, -0.08, 0, 0, 0.17, 0xe0d3ae);
    // Rag stuffed in the neck, one end hanging.
    g.box(-0.08, 0.08, -0.08, 0.08, 0.36, 0.44, 0xe8e1cf);
    g.box(0.04, 0.04, -0.2, -0.08, 0.36, 0.36, 0xb8ad92);
    glow.box(-0.08, 0.08, -0.08, 0.08, 0.48, 0.56, 0xff6a14);
    glow.box(-0.04, 0.04, -0.04, 0.04, 0.6, frame === 0 ? 0.76 : 0.64, 0xffc23c);
    glow.box(0, 0, 0.12, frame === 0 ? 0.12 : 0.2, 0.52, 0.52, 0xff8a1e);
  },
};

/** A war hammer: a heavy head across the front, on a short wrapped handle. */
const mjolnir: Ammo = {
  frames: 1,
  draw: (g) => {
    const steel = speckle([0x8b929c, 0x818893, 0x969da6]);
    g.box(-0.24, 0.24, -0.16, 0.16, 0.08, 0.36, steel);
    // Darker rims and a pale band round the two striking faces.
    for (const x of [-0.24, 0.24]) g.tint([x, x, -0.16, 0.16, 0.08, 0.36], 0x5a5f66);
    for (const x of [-0.16, 0.16]) g.tint([x, x, -0.16, 0.16, 0.08, 0.36], 0xb9c2cc);
    // Handle with its leather grip, ending in an iron pommel and the loop of the strap.
    g.box(-0.04, 0.04, -0.04, 0.04, -0.4, 0.04, timber('z', [0x8a5a2e, 0x7d5029, 0x966434]));
    g.box(-0.04, 0.04, -0.04, 0.04, -0.4, -0.2, (_, __, z) => (Math.floor(z / AMMO_VOXEL) & 1 ? 0x4a2e1a : 0x5d3c22));
    g.box(-0.08, 0.08, -0.08, 0.08, -0.48, -0.44, IRON);
    g.box(0.08, 0.08, 0, 0, -0.56, -0.48, 0x5d3c22);
  },
};

/** A Chinese straight sword: a slim blade with pale cyan edges, a jade guard, a dark grip and a red tassel. */
const sword: Ammo = {
  frames: 1,
  draw: (g, glow) => {
    const jade = speckle([0x2fa06f, 0x279162, 0x3bb37f]);
    // The blade, narrowing to its point.
    g.box(-0.04, 0.04, -0.04, 0.04, -0.24, 0.84, speckle([0xdfe6ee, 0xd5dde7, 0xe9eef4]));
    g.box(-0.04, 0.04, -0.04, -0.04, 0.84, 0.92, 0xf4f8ff);
    for (const x of [-0.12, 0.12]) glow.box(x, x, -0.04, -0.04, -0.24, 0.68, 0x74c4bc);
    // Guard, with its two ends turned towards the point.
    g.box(-0.2, 0.2, -0.08, 0.08, -0.36, -0.28, jade);
    for (const x of [-0.2, 0.2]) g.box(x, x, -0.04, 0.04, -0.2, -0.2, jade);
    g.box(-0.04, 0.04, -0.04, 0.04, -0.68, -0.36, (_, __, z) => (Math.floor(z / AMMO_VOXEL) & 1 ? 0x241813 : 0x3d2a20));
    g.box(-0.08, 0.08, -0.04, 0.04, -0.76, -0.68, jade);
    // The tassel, and the strand that hangs from it.
    g.box(-0.08, 0.08, -0.08, 0.08, -0.92, -0.84, speckle([RED, 0xb32b22]));
    g.box(0.04, 0.04, -0.2, -0.12, -0.92, -0.92, 0x8f1f1a);
  },
};

/** A faceted crystal held in a basalt mount, its light leaving at the front. */
const emitter: Ammo = {
  frames: 1,
  draw: (g, glow) => {
    const basalt = speckle([0x3a3d46, 0x32353d, 0x444852, 0x2b2d34]);
    const rim = 0x6b7080;
    // Eight-sided block at the back, with a collar towards the crystal.
    const round = (r: number) => (x: number, y: number) => Math.max(Math.abs(x), Math.abs(y), (Math.abs(x) + Math.abs(y)) * 0.72) <= r;
    g.where([-0.28, 0.28, -0.28, 0.28, -0.56, -0.32], basalt, round(0.29));
    g.where([-0.32, 0.32, -0.32, 0.32, -0.32, -0.24], rim, round(0.33));
    // Short claws at the corners, gripping the back of the crystal.
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      g.beam([x * 0.22, y * 0.22, -0.24], [x * 0.2, y * 0.2, -0.04], 0.07, basalt);
      g.beam([x * 0.2, y * 0.2, -0.04], [x * 0.13, y * 0.13, 0.04], 0.07, rim);
    }
    // The crystal, two points end to end; each facet has its own shade of the beam's colour.
    const reach = (z: number) => 0.38 * (1 - Math.abs(z - 0.12) / 0.48);
    const facet = (x: number, y: number, z: number) => {
      const side = (x > 0 ? 1 : 0) + (y > 0 ? 2 : 0);
      return (z > 0.12 ? [0x8a35d8, 0xb45cff, 0xc47dff, 0xdcaeff] : [0x55209a, 0x7a2fc4, 0x8c3cd8, 0xa24bff])[side];
    };
    g.where([-0.36, 0.36, -0.36, 0.36, -0.24, 0.52], facet, (x, y, z) => Math.abs(x) + Math.abs(y) <= reach(z) + 0.01);
    // The core shines through along the upper and outer ridges.
    glow.where([-0.36, 0.36, -0.36, 0.36, 0.04, 0.2], 0xc090f0, (x, y, z) => (
      Math.min(Math.abs(x), Math.abs(y)) < 0.05 && Math.abs(x) + Math.abs(y) > reach(z) - 0.1
      && Math.abs(x) + Math.abs(y) <= reach(z) + 0.05
    ));
    // Short beam stub: a bright heart, and sparks in the beam's colour round its end.
    glow.box(-0.04, 0.04, -0.04, 0.04, 0.52, 0.92, 0xc4a0e8);
    for (const [x, y] of [[-0.12, 0], [0.12, 0], [0, -0.12], [0, 0.12]]) glow.box(x, x, y, y, 0.68, 0.68, 0x7a3cb8);
  },
};

const AMMO: Record<AmmoKind, Ammo> = { lance, boulder, rooster, shell, bomb1910, molotov, mjolnir, sword };

export function isAmmo(kind: ShellId | 'fragment'): kind is AmmoKind {
  return kind in AMMO;
}

/** Two meshes as one; the second is brightened. */
function join(a: VoxelMesh, b: VoxelMesh): VoxelMesh {
  const floats = (x: Float32Array, y: Float32Array) => new Float32Array([...x, ...y]);
  const first = a.positions.length / 3;
  return {
    key: a.key,
    origin: a.origin,
    positions: floats(a.positions, b.positions),
    normals: floats(a.normals, b.normals),
    colors: floats(a.colors, b.colors.map((c) => c * GLOWING)),
    index: new Uint32Array([...a.index, ...b.index.map((i) => i + first)]),
    owner: new Uint8Array([...a.owner, ...b.owner]),
  };
}

const built = new Map<AmmoKind, VoxelMesh[]>();

/** The animation frames of one kind, each a single mesh. */
export function ammoFrames(kind: AmmoKind): VoxelMesh[] {
  let meshes = built.get(kind);
  if (meshes) return meshes;
  const { frames, draw } = AMMO[kind];
  meshes = Array.from({ length: frames }, (_, frame) => meshed(draw, frame));
  built.set(kind, meshes);
  return meshes;
}

function meshed(draw: Ammo['draw'], frame: number): VoxelMesh {
  const body = new Grid([0, 0, 0], [], AMMO_VOXEL);
  const glow = new Grid([0, 0, 0], [], AMMO_VOXEL);
  // Ammunition has no hit boxes to be trimmed to.
  body.free(() => glow.free(() => draw(body, glow, frame)));
  return join(mesh(body, 'hull', [0, 0, 0], []), mesh(glow, 'hull', [0, 0, 0], []));
}

let emitterMesh: VoxelMesh | undefined;

/** The picture of the beam on the selection card. */
export function beamEmitter(): VoxelMesh {
  return (emitterMesh ??= meshed(emitter.draw, 0));
}
