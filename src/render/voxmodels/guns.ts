// Howitzer and Stokes mortar.
import { FULL_REACH, speckle, timber, type V3 } from './kit';
import type { Model } from './index';
import { BLACK, crate, DARK_IRON, DARK_OAK, GLASS, IRON, NAIL, spokedWheel } from './parts';

const BRASS = 0xc7a13a;

export const howitzer: Model = ({ hull, turret, barrel, wheel }) => {
  const green = speckle([0x5c6b3c, 0x576538, 0x627140]);
  const shade = 0x45522c;
  const shield = speckle([0x6f8048, 0x6a7a44, 0x75864d]);

  // Carriage body and axle.
  hull.box(-0.56, 0.56, 0.55, 1.06, -0.52, 0.52, green);
  hull.carve([-0.18, 0.18, 0.95, 1.1, -0.55, 0.55]);
  for (const z of [-0.36, 0.36]) hull.tint([-0.6, 0.6, 0.5, 1.1, z, z], shade);
  hull.box(-0.68, 0.68, 0.6, 0.72, -0.07, 0.07, DARK_IRON);
  for (const side of [-1, 1]) {
    // Split trail: legs, cross strap, spade and lifting handle.
    hull.box(side * 0.28, side * 0.54, 0.36, 0.64, -2.16, -0.4, green);
    hull.tint([side * 0.28, side * 0.54, 0.6, 0.66, -2.16, -0.4], shade);
    hull.rivets([side * 0.52, 0.5, -1.9], [side * 0.52, 0.5, -0.7], 0.3, NAIL);
    hull.box(side * 0.22, side * 0.6, 0.24, 0.66, -2.3, -2.16, IRON);
    hull.box(side * 0.3, side * 0.52, 0.66, 0.74, -2.16, -2.08, DARK_IRON);
    // Shells strapped along the trail.
    hull.box(side * 0.34, side * 0.46, 0.66, 0.74, -1.45, -1.05, BRASS);
    hull.box(side * 0.34, side * 0.46, 0.66, 0.74, -1.05, -0.92, DARK_IRON);
    hull.box(side * 0.3, side * 0.5, 0.66, 0.74, -1.3, -1.26, DARK_OAK[0]);
  }
  hull.box(-0.45, 0.45, 0.5, 0.6, -1.8, -1.72, IRON);
  if (FULL_REACH) {
    hull.free(() => {
      crate(hull, 0.75, 1.15, 0, 0.38, -1.85, -1.25);
      for (const x of [0.86, 1.04]) hull.box(x - 0.05, x + 0.05, 0.38, 0.5, -1.8, -1.3, BRASS);
    });
  }

  // Gun shield in two riveted plates with rolled edges and a sight slot.
  for (const side of [-1, 1]) {
    turret.box(side * 0.2, side * 0.92, 0.94, 2.06, 0.4, 0.52, shield);
    turret.box(side * 0.2, side * 0.92, 2.06, 2.14, 0.3, 0.52, green);
    turret.box(side * 0.25, side * 0.86, 0.84, 0.95, 0.5, 0.6, green);
    turret.tint([side * 0.2, side * 0.92, 1.45, 1.5, 0.4, 0.55], shade);
    for (const y of [1.0, 1.95]) turret.rivets([side * 0.28, y, 0.58], [side * 0.84, y, 0.58], 0.19, NAIL);
    turret.rivets([side * 0.86, 1.15, 0.58], [side * 0.86, 1.8, 0.58], 0.22, NAIL);
    turret.box(side * 0.2, side * 0.3, 1.05, 1.55, 0.3, 0.42, IRON);
  }
  turret.carve([-0.62, -0.4, 1.7, 1.82, 0.38, 0.66]);
  turret.box(-0.36, -0.24, 1.7, 2.0, 0.24, 0.34, BLACK);
  turret.box(-0.36, -0.24, 1.9, 2.0, 0.34, 0.38, GLASS);
  if (FULL_REACH) {
    turret.free(() => turret.cyl('x', -0.46, -0.38, 1.15, -0.1, 0.2, IRON, 0.1));
  }

  // Tube with reinforcing hoops, recoil cylinder above and recuperator below.
  // The tube slides in its cradle when it fires.
  const breech: V3 = [0, 1.3, 0];
  barrel.part('tube', breech, () => {
    barrel.cyl('z', -0.3, 2.3, 0, 1.3, 0.22, speckle([0x3f4838, 0x3b4434]));
    barrel.cyl('z', 0.1, 0.9, 0, 1.3, 0.27, 0x4a5440);
    for (const z of [0.9, 1.5]) barrel.cyl('z', z, z + 0.1, 0, 1.3, 0.27, DARK_IRON);
    barrel.cyl('z', 2.14, 2.3, 0, 1.3, 0.3, IRON);
  });
  barrel.cyl('z', -0.3, 1.35, 0, 1.56, 0.13, IRON);
  barrel.cyl('z', 1.35, 1.5, 0, 1.56, 0.08, BRASS);
  barrel.cyl('z', -0.2, 1.1, 0, 1.06, 0.13, DARK_IRON);
  barrel.part('tube', breech, () => {
    barrel.cyl('z', -0.76, -0.25, 0, 1.3, 0.33, IRON);
    barrel.cyl('z', -0.76, -0.66, 0, 1.3, 0.22, DARK_IRON);
    barrel.box(-0.04, 0.04, 1.26, 1.34, -0.8, -0.72, BRASS);
    barrel.box(0.28, 0.34, 1.15, 1.45, -0.55, -0.45, BLACK);
  });
  barrel.carve([-0.08, 0.08, 1.22, 1.38, 2.18, 2.3]);
  barrel.tint([-0.08, 0.08, 1.22, 1.38, 2.0, 2.2], BLACK);

  for (const side of [-1, 1]) spokedWheel(wheel(side < 0 ? 0 : 1), side, side * 0.9, 0.67, 0, 0.69, [0x8c6038, 0x7d5431, 0x9a6c42], 10);
};

export const mortar: Model = ({ hull, turret, barrel }) => {
  const steel = speckle([0x4b4f55, 0x464a50, 0x51555c]);
  const olive = speckle([0x56632f, 0x4f5c2a]);

  // Eight-sided base plate with ribs, socket and spikes.
  hull.where([-0.76, 0.76, 0, 0.26, -0.88, 0.88], steel, (x, _, z) => Math.abs(x) + Math.abs(z) <= 1.36);
  for (const x of [-0.31, 0.31]) hull.box(x - 0.05, x + 0.05, 0.26, 0.36, -0.72, 0.72, IRON);
  hull.box(-0.55, 0.55, 0.26, 0.36, -0.1, 0.0, IRON);
  for (const x of [-0.68, 0.68]) {
    for (const z of [-0.74, 0.74]) hull.box(x - 0.06, x + 0.06, 0.2, 0.38, z - 0.06, z + 0.06, DARK_IRON);
  }
  hull.rivets([-0.6, 0.3, 0.6], [0.6, 0.3, 0.6], 0.24, NAIL);
  // Ammunition boxes, lids open, three bombs each.
  for (const side of [-1, 1]) {
    hull.box(side * 0.4, side * 0.72, 0.26, 0.7, -0.76, -0.24, timber('z', [0x8a6a3b, 0x7d5f34]));
    hull.tint([side * 0.4, side * 0.75, 0.3, 0.7, -0.66, -0.62], DARK_IRON);
    hull.tint([side * 0.4, side * 0.75, 0.3, 0.7, -0.38, -0.34], DARK_IRON);
    hull.box(side * 0.74, side * 0.8, 0.45, 0.82, -0.72, -0.28, timber('z', [0x6b5230]));
    for (const z of [-0.66, -0.5, -0.34]) {
      hull.box(side * 0.48, side * 0.64, 0.7, 0.76, z, z, olive);
      hull.box(side * 0.56, side * 0.56, 0.76, 0.84, z, z, BRASS);
    }
  }

  // Trunnion block and the bipod that rests on the plate's edge.
  turret.box(-0.28, 0.28, 0.26, 0.45, -0.3, 0.3, 0x2f3338);
  turret.cyl('x', -0.34, 0.34, 0.45, 0, 0.14, IRON);
  const foot = FULL_REACH ? 0.56 : 0.38;
  const bipod = () => {
    for (const side of [-1, 1]) {
      turret.beam([side * 0.36, 0.16, foot], [side * 0.22, 0.6, foot - 0.04], 0.1, 0x2f3338);
      turret.box(side * 0.26, side * 0.44, 0.14, 0.2, foot - 0.1, foot + 0.06, IRON);
    }
    turret.box(-0.32, 0.32, 0.34, 0.38, foot - 0.02, foot, IRON);
    turret.box(-0.04, 0.04, 0.3, 0.42, foot - 0.04, foot + 0.04, BRASS);
  };
  if (FULL_REACH) turret.free(bipod);
  else bipod();
  // Sight on the left.
  turret.box(-0.44, -0.3, 0.66, 0.8, 0.14, 0.28, 0x1d201d);
  turret.box(-0.4, -0.36, 0.74, 0.8, 0.28, 0.32, GLASS);
  turret.box(-0.34, -0.22, 0.55, 0.66, 0.16, 0.24, IRON);

  barrel.cyl('z', -0.1, 1.6, 0, 0.6, 0.23, speckle([0x73808c, 0x6c7884, 0x7a8794]));
  barrel.cyl('z', -0.1, 0.1, 0, 0.6, 0.18, DARK_IRON);
  for (const z of [0.3, 0.95]) barrel.cyl('z', z, z + 0.1, 0, 0.6, 0.29, 0x2f3338);
  barrel.cyl('z', 1.4, 1.6, 0, 0.6, 0.29, BRASS);
  barrel.carve([-0.14, 0.14, 0.46, 0.74, 1.45, 1.6], (x, y) => Math.hypot(x, y - 0.6) < 0.15);
  barrel.tint([-0.14, 0.14, 0.46, 0.74, 1.3, 1.45], BLACK, (x, y) => Math.hypot(x, y - 0.6) < 0.15);
};
