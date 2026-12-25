// Parts several vehicles share: spoked wheels, tyres, tank tracks and small fittings.
import { type Grid, hash, type Paint, speckle, timber, twist, VOXEL } from './kit';

export const IRON = 0x5a5f66;
export const DARK_IRON = 0x34383e;
export const NAIL = 0x9aa0a8;
export const BLACK = 0x17181a;
export const GLASS = 0x8fd0e8;
export const LAMP = 0xffe9a0;
export const RED = 0xc8342a;
export const RUBBER = 0x2a2c30;
export const STEEL = [0x5d5a54, 0x6b6760, 0x524f4a];
export const OAK = [0x9c6b3a, 0x8f6033, 0xa97744];
export const DARK_OAK = [0x6b4423, 0x5f3c1f, 0x754c29];
export const PALE_OAK = [0xb98a54, 0xae804c, 0xc4965f];

/** An iron strap round a beam, with nail heads on its top. */
export function band(g: Grid, x0: number, x1: number, y0: number, y1: number, z: number): void {
  g.box(x0, x1, y0, y1, z - 0.05, z + 0.05, DARK_IRON);
  g.tint([x0, x0, y1, y1, z, z], NAIL);
  g.tint([x1, x1, y1, y1, z, z], NAIL);
}

/** A round wooden wheel with an iron tyre, `spoke` count spokes and a hub, in the y-z plane. */
export function spokedWheel(
  g: Grid, side: number, x: number, y: number, z: number, r: number, wood: number[], spokes = 8,
): void {
  const inner = x - side * 0.1;
  const outer = x + side * 0.12;
  g.cyl('x', inner, outer, y, z, r, speckle([DARK_IRON, IRON, DARK_IRON]), r - 0.11);
  g.cyl('x', inner, outer, y, z, r - 0.09, timber('x', wood), r - 0.22);
  const face = x + side * 0.02;
  for (let s = 0; s < spokes; s++) {
    const a = (s / spokes) * Math.PI * 2;
    g.beam([face, y, z], [face, y + Math.sin(a) * (r - 0.15), z + Math.cos(a) * (r - 0.15)], 0.08, wood[s % wood.length]);
  }
  g.cyl('x', inner, x + side * 0.2, y, z, 0.17, timber('x', wood));
  g.cyl('x', x, x + side * 0.26, y, z, 0.1, IRON);
  g.box(x + side * 0.26, x + side * 0.26, y, y, z, z, NAIL);
}

/** A chunky tyre with a tread pattern and a dished hub, in the y-z plane from x0 (inner) to x1. */
export function tyre(g: Grid, x0: number, x1: number, y: number, z: number, r: number, cap: Paint): void {
  const side = Math.sign(x1 - x0) || 1;
  g.cyl('x', x0, x1, y, z, r, RUBBER);
  // Tread blocks: every other wedge of the outer ring is cut back.
  g.carve([x0, x1, y - r, y + r, z - r, z + r], (px, py, pz) => {
    const d = Math.hypot(py - y, pz - z);
    const step = Math.floor((Math.atan2(py - y, pz - z) / Math.PI) * 9);
    const chevron = Math.floor(Math.abs(px - (x0 + x1) / 2) / 0.19);
    return d > r - 0.1 && ((step + chevron) & 1) === 1;
  });
  g.carve([x1 - side * 0.05, x1, y - r, y + r, z - r, z + r], (_, py, pz) => {
    const d = Math.hypot(py - y, pz - z);
    return d < r * 0.6;
  });
  g.cyl('x', x1 - side * 0.16, x1 - side * 0.07, y, z, r * 0.6, cap);
  g.cyl('x', x1 - side * 0.07, x1, y, z, r * 0.22, DARK_IRON);
  for (let s = 0; s < 6; s++) {
    const a = (s / 6) * Math.PI * 2;
    const at: [number, number] = [y + Math.sin(a) * r * 0.42, z + Math.cos(a) * r * 0.42];
    g.tint([x1 - side * 0.12, x1 - side * 0.12, at[0], at[0], at[1], at[1]], NAIL);
  }
}

export interface Track {
  side: number;
  /** |x| of the inner and outer face of the belt. */
  inner: number;
  outer: number;
  /** Height and middle of the belt, and half its length. */
  height: number;
  z: number;
  half: number;
  /** z of the road wheels, and their radius and colour. */
  wheels: number[];
  radius: number;
  paint: Paint;
  /** Road wheels of the Tiger II overlap in two layers. */
  overlap?: boolean;
}

/** One track run: separate links round a stadium, road wheels, a toothed sprocket and an idler. */
export function track(g: Grid, t: Track): void {
  const { side, inner, outer, height, z, half, radius } = t;
  const r = height / 2;
  const straight = half - r;
  const at = (px: number) => side * px;
  const reach = (py: number, pz: number) => Math.hypot(py - r, Math.max(0, Math.abs(pz - z) - straight));
  /** Distance along the belt, to number the links. */
  const along = (py: number, pz: number) => {
    const d = pz - z;
    if (Math.abs(d) <= straight) return py > r ? d : -d;
    return Math.sign(d) * straight + Math.atan2(Math.abs(d) - straight, py - r) * r * Math.sign(d);
  };
  const link = (py: number, pz: number) => Math.floor(along(py, pz) / VOXEL + 64);
  g.where([at(inner), at(outer), 0, height, z - half, z + half], (x, py, pz) => {
    const n = link(py, pz);
    if (n % 3 === 0) return BLACK;
    return Math.abs(x) > outer - VOXEL ? STEEL[2] : STEEL[n % 2];
  }, (_, py, pz) => reach(py, pz) <= r && reach(py, pz) > r - 0.14);
  // Every third link is cut back at the outer edges, so the links read as separate shoes.
  g.carve([at(outer - 0.06), at(outer), 0, height, z - half, z + half], (_, py, pz) => (
    link(py, pz) % 3 === 0 && reach(py, pz) > r - 0.14
  ));
  // Guide horns and the dark inside of the run.
  g.where([at(inner), at(inner + 0.12), 0, height, z - half, z + half], BLACK,
    (_, py, pz) => reach(py, pz) <= r - 0.14);

  const face = outer - 0.06;
  t.wheels.forEach((wz, i) => {
    const deep = t.overlap && i % 2 === 1 ? 0.13 : 0;
    const x0 = at(face - 0.16 - deep);
    const x1 = at(face - deep);
    g.cyl('x', x0, x1, r - 0.08, wz, radius, RUBBER);
    g.cyl('x', x0, x1, r - 0.08, wz, radius - 0.09, t.paint);
    g.cyl('x', x1, x1 + side * 0.06, r - 0.08, wz, 0.09, DARK_IRON);
    g.box(x1 + side * 0.08, x1 + side * 0.08, r - 0.08, r - 0.08, wz, wz, NAIL);
  });
  for (const [end, teeth] of [[-1, 10], [1, 0]]) {
    const wz = z + end * straight;
    g.cyl('x', at(outer - 0.14), at(outer + 0.02), r, wz, r * 0.52, teeth ? IRON : t.paint, r * 0.18);
    g.cyl('x', at(outer - 0.14), at(outer + 0.09), r, wz, r * 0.22, DARK_IRON);
    for (let s = 0; s < teeth; s++) {
      const a = (s / teeth) * Math.PI * 2;
      const [py, pz] = [r + Math.sin(a) * r * 0.66, wz + Math.cos(a) * r * 0.66];
      g.box(at(outer + 0.05), at(outer + 0.05), py, py, pz, pz, NAIL);
    }
  }
}

/** A thin mast with a tip, cut short unless the model may reach outside its hit boxes. */
export function antenna(g: Grid, full: boolean, x: number, z: number, base: number, top: number): void {
  const mast = () => {
    g.box(x, x, base, full ? top : base + 0.14, z, z, BLACK);
    if (full) {
      g.box(x, x, top, top + 0.1, z, z, RED);
    } else {
      g.tint([x, x, base + 0.12, base + 0.14, z, z], RED);
    }
  };
  if (full) g.free(mast);
  else mast();
}

/** 3 x 5 digits, for the numbers painted on turrets. */
const DIGITS: Record<string, string> = {
  1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001',
  7: '111001001001001',
};

/** Paints a number on the plate at `x`, running towards -z times `side`, over whatever is there. */
export function numberPlate(g: Grid, text: string, side: number, x0: number, x1: number, y: number, z: number, color: number): void {
  [...text].forEach((ch, c) => {
    DIGITS[ch]?.split('').forEach((bit, i) => {
      if (bit !== '1') return;
      const col = c * 4 + (i % 3);
      const py = y - Math.floor(i / 3) * VOXEL;
      const pz = z + side * (text.length * 2 - col) * VOXEL;
      g.tint([x0, x1, py, py, pz, pz], color);
    });
  });
}

/** A rolled tarpaulin lashed with two straps. */
export function bedroll(g: Grid, x0: number, x1: number, y: number, z: number, r: number): void {
  g.cyl('x', x0, x1, y, z, r, speckle([0x6e6a45, 0x66623f, 0x78744d]));
  for (const x of [x0 + (x1 - x0) * 0.22, x0 + (x1 - x0) * 0.78]) g.tint([x, x, y - r, y + r, z - r, z + r], 0x3a2d1c);
}

/** A crate with corner irons. */
export function crate(g: Grid, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
  g.box(x0, x1, y0, y1, z0, z1, timber('x', PALE_OAK));
  for (const x of [x0 + 0.06, x1 - 0.06]) g.tint([x - 0.05, x + 0.05, y0, y1, z0, z1], DARK_OAK[0]);
}

/** A pile of round stones. */
export function stones(g: Grid, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
  const mx = (x0 + x1) / 2;
  const mz = (z0 + z1) / 2;
  g.where([x0, x1, y0, y1, z0, z1], speckle([0x8b8880, 0x76736c, 0x9d9a91]), (x, y, z) => (
    y < y0 + VOXEL || (Math.abs(x - mx) + Math.abs(z - mz) < (x1 - x0) * 0.55 && hash(x * 16, y * 16, z * 16) > 0.2)
  ));
}

/** A drum wound with rope, along x. */
export function ropeDrum(g: Grid, x0: number, x1: number, y: number, z: number, r: number): void {
  g.cyl('x', x0, x1, y, z, r, twist());
  for (const x of [x0, x1]) g.cyl('x', x - 0.04, x + 0.04, y, z, r + 0.05, IRON);
}
