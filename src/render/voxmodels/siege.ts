// Ballista, mangonel and trebuchet.
import { FULL_REACH, type Grid, timber, twist, type V3 } from './kit';
import type { Model } from './index';
import {
  band, BLACK, DARK_IRON, DARK_OAK, IRON, NAIL, OAK, PALE_OAK, RED, ropeDrum, spokedWheel, stones,
} from './parts';

/** Draws the full-size form outside the hit boxes, or the compact one inside them. */
function reach(g: Grid, full: () => void, compact: () => void): void {
  if (FULL_REACH) g.free(full);
  else compact();
}

/** The right half of the ballista's bow, cocked: where the arm turns, its tip, and the drawn string's middle. */
export const BOW: Record<'hinge' | 'tip' | 'nock', V3> = {
  hinge: [0.26, 1.6, 1.66], tip: [1.45, 1.72, 1.15], nock: [0, 1.78, -0.45],
};

export const ballista: Model = ({ hull, turret, barrel, wheel }) => {
  const oak = timber('z', OAK);
  const dark = timber('x', DARK_OAK);

  // Carriage: two side beams, cross members and a plank floor.
  for (const side of [-1, 1]) hull.box(side * 0.38, side * 0.68, 0.52, 0.98, -1.62, 1.44, oak);
  hull.box(-0.38, 0.38, 0.62, 0.8, -1.5, 1.3, timber('z', DARK_OAK));
  for (const z of [-1.45, -0.55, 0.55, 1.3]) hull.box(-0.62, 0.62, 0.8, 0.98, z - 0.1, z + 0.1, dark);
  for (const z of [-1.2, 1.05]) band(hull, -0.73, 0.73, 0.5, 1.05, z);
  hull.box(-0.72, 0.72, 0.55, 0.66, -0.06, 0.06, DARK_IRON);
  // Trail block with a ring, and a quiver of spare bolts.
  hull.box(-0.18, 0.18, 0.45, 0.66, -1.74, -1.3, timber('z', DARK_OAK));
  hull.box(-0.06, 0.06, 0.52, 0.6, -1.74, -1.7, IRON);
  for (const x of [-0.25, 0, 0.25]) {
    hull.box(x, x, 1.02, 1.02, -0.4, 0.45, PALE_OAK[0]);
    hull.box(x, x, 1.02, 1.02, 0.45, 0.62, IRON);
    hull.box(x, x, 1.02, 1.02, -0.52, -0.4, RED);
  }

  // Turntable and yoke.
  turret.cyl('y', 0.98, 1.14, 0, 0, 0.42, DARK_IRON);
  turret.cyl('y', 1.14, 1.45, 0, 0, 0.24, timber('y', DARK_OAK));
  for (const x of [-0.34, 0.34]) turret.box(x - 0.05, x + 0.05, 1.14, 1.52, -0.18, 0.18, IRON);
  turret.rivets([-0.34, 1.34, 0], [0.34, 1.34, 0], 0.68, NAIL);

  // Stock with a bolt channel.
  barrel.box(-0.19, 0.19, 1.45, 1.74, -1.0, 2.1, timber('z', OAK));
  for (const z of [-0.45, 0.3, 1.05]) band(barrel, -0.26, 0.26, 1.42, 1.76, z);
  // Bolt: shaft, leaf-shaped head at the muzzle and red fletching.
  barrel.part('bolt', [0, 1.8, 0.8], () => {
    barrel.box(-0.02, 0.02, 1.8, 1.82, -0.35, 2.02, 0xe8e2d0);
    barrel.box(-0.1, 0.1, 1.72, 1.84, 1.92, 2.07, IRON);
    barrel.box(-0.07, 0.07, 1.62, 1.72, 2.05, 2.2, NAIL);
    barrel.box(-0.14, 0.14, 1.8, 1.82, -0.42, -0.2, RED);
    barrel.box(-0.02, 0.02, 1.8, 1.9, -0.42, -0.2, RED);
  });
  // Winch drum, crank and trigger claw.
  barrel.part('crank', [0, 1.6, -0.9], () => {
    barrel.cyl('x', -0.3, 0.3, 1.6, -0.9, 0.15, twist());
    for (const x of [-0.31, 0.31]) {
      barrel.cyl('x', x - 0.02, x + 0.02, 1.6, -0.9, 0.2, IRON);
      barrel.box(x, x, 1.4, 1.82, -0.9, -0.9, DARK_IRON);
      barrel.box(x, x, 1.82, 1.82, -0.9, -0.78, PALE_OAK[0]);
    }
  });
  barrel.box(-0.06, 0.06, 1.74, 1.86, -0.5, -0.4, DARK_IRON);
  // Torsion bundles of twisted rope between iron washers.
  for (const side of [-1, 1]) {
    barrel.box(side * 0.19, side * 0.32, 1.34, 1.86, 1.52, 1.8, twist());
    for (const y of [1.34, 1.86]) barrel.box(side * 0.17, side * 0.33, y, y, 1.48, 1.84, IRON);
  }
  // Bow arms, red-lacquered with iron tips, and the drawn string.
  const half = (side: number, x: number, z: number, limb: () => void) => {
    const name = side < 0 ? 'Right' : 'Left'; // the driver's right is -x
    barrel.part(`bow${name}`, [side * BOW.hinge[0], BOW.hinge[1], BOW.hinge[2]], () => {
      limb();
      barrel.box(side * x - 0.05, side * x + 0.05, 1.52, 1.72, z - 0.05, z + 0.05, IRON);
    });
    barrel.part(`string${name}`, [side * x, BOW.tip[1], z], () => barrel.rope([side * x, BOW.tip[1], z], BOW.nock));
  };
  const lacquer = (_: number, y: number) => (y > 1.6 ? RED : 0x9c2c24);
  reach(barrel, () => {
    for (const side of [-1, 1]) {
      half(side, BOW.tip[0], BOW.tip[2], () => {
        barrel.beam([side * 0.26, 1.6, 1.66], [side * 0.97, 1.6, 1.55], 0.16, lacquer);
        barrel.beam([side * 0.97, 1.6, 1.55], [side * 1.45, 1.6, 1.15], 0.12, timber('x', DARK_OAK));
      });
    }
  }, () => {
    // Inside the boxes there is room only for a short bow ahead of the torsion bundles.
    barrel.box(-0.31, 0.31, 1.5, 1.72, 1.84, 1.96, lacquer);
    for (const side of [-1, 1]) half(side, 0.28, 1.82, () => {});
  });

  for (const side of [-1, 1]) spokedWheel(wheel(side < 0 ? 0 : 1), side, side * 0.85, 0.62, 0, 0.64, DARK_OAK);
};

export const mangonel: Model = ({ hull, turret, barrel, wheel }) => {
  const long = timber('z', OAK);
  const cross = timber('x', DARK_OAK);
  const post = timber('y', OAK);

  // Low frame of heavy beams, open in the middle.
  for (const side of [-1, 1]) {
    hull.box(side * 0.52, side * 0.9, 0.45, 0.98, -1.66, 1.66, long);
    hull.box(side * 0.56, side * 0.82, 0.98, 1.06, -1.6, 1.6, long);
  }
  for (const z of [-1.52, -0.7, 0.7, 1.52]) hull.box(-0.9, 0.9, 0.55, 0.9, z - 0.11, z + 0.11, cross);
  hull.box(-0.52, 0.52, 0.45, 0.55, -1.45, 1.45, timber('z', DARK_OAK));
  for (const z of [-1.25, -0.4, 0.4, 1.25]) band(hull, -0.93, 0.93, 0.42, 0.98, z);
  for (const z of [-0.72, 0.72]) hull.box(-0.97, 0.97, 0.45, 0.56, z - 0.05, z + 0.05, DARK_IRON);
  // Uprights with iron caps.
  for (const side of [-1, 1]) {
    const x = side * 0.7;
    hull.box(x - 0.14, x + 0.14, 0.9, 1.94, -0.26, 0.26, post);
    for (const y of [1.2, 1.6]) hull.box(x - 0.18, x + 0.18, y, y + 0.06, -0.3, 0.3, DARK_IRON);
    hull.box(x - 0.18, x + 0.18, 1.88, 2.0, -0.3, 0.3, IRON);
    hull.rivets([side * 0.9, 1.22, -0.12], [side * 0.9, 1.22, 0.12], 0.24, NAIL);
  }
  // Braces in front, and the crossbar that stops the arm, padded on the side the arm comes from:
  // between the uprights a shot passes through.
  if (FULL_REACH) {
    hull.free(() => {
      for (const side of [-1, 1]) hull.beam([side * 0.7, 1.0, 1.05], [side * 0.7, 1.75, 0.22], 0.2, timber('y', DARK_OAK));
      hull.box(-0.86, 0.86, 1.88, 2.14, 0.1, 0.36, cross);
      hull.box(-0.36, 0.36, 1.86, 2.16, -0.02, 0.1, twist());
    });
  }
  // Winch at the back, low enough for the loaded spoon to sit over it.
  ropeDrum(hull, -0.5, 0.5, 0.82, -1.2, 0.13);
  for (const side of [-1, 1]) {
    hull.box(side * 0.6, side * 0.76, 0.79, 0.9, -1.31, -1.09, IRON);
    hull.box(side * 0.86, side * 0.92, 0.66, 1.06, -1.23, -1.17, DARK_IRON);
  }

  // The twisted skein that drives the arm, with its ratchet washers.
  turret.cyl('x', -0.55, 0.55, 1.15, 0, 0.3, twist(0xd9c38a, 0x9d8450));
  for (const x of [-0.24, 0.24]) turret.cyl('x', x - 0.04, x + 0.04, 1.15, 0, 0.32, 0xc2a96a);
  for (const side of [-1, 1]) {
    turret.cyl('x', side * 0.46, side * 0.56, 1.15, 0, 0.4, DARK_IRON);
    turret.cyl('x', side * 0.5, side * 0.58, 1.15, 0, 0.2, IRON);
    turret.rivets([side * 0.56, 1.45, 0], [side * 0.56, 0.95, 0], 0.25, NAIL);
  }

  // The loaded throwing arm: pulled back and down to the winch, spoon of stones at the rear. It is
  // drawn with the turret, which turns with the aim but does not tip: a tipping rear arm would dig in.
  const foot: V3 = [0, 1.2, 0];
  const arm = () => {
    turret.part('arm', foot, () => {
      turret.beam([0, 1.24, 0], [0, 1.12, -1.45], 0.28, timber('z', OAK));
      for (const z of [-0.5, -0.95]) band(turret, -0.21, 0.21, 1.0, 1.36, z);
    });
    turret.rope([0, 0.95, -1.2], [0, 1.05, -1.2]);
    turret.part('arm', foot, () => {
      turret.box(-0.44, 0.44, 0.98, 1.12, -2.0, -1.4, timber('z', DARK_OAK));
      for (const side of [-1, 1]) turret.box(side * 0.36, side * 0.48, 1.12, 1.36, -2.0, -1.4, timber('z', DARK_OAK));
      turret.box(-0.44, 0.44, 1.12, 1.36, -1.5, -1.4, timber('x', DARK_OAK));
      turret.box(-0.48, 0.48, 1.06, 1.36, -2.04, -1.98, IRON);
      turret.rivets([-0.4, 1.21, -2.01], [0.4, 1.21, -2.01], 0.25, NAIL);
      turret.part('load', [0, 1.2, -1.7], () => stones(turret, -0.3, 0.3, 1.14, 1.44, -1.9, -1.52));
    });
  };
  reach(turret, arm, arm);
  // A thin sighting rod shows the elevation. The barrel group has no hit box to be trimmed to.
  barrel.free(() => {
    barrel.box(-0.02, 0.02, 1.28, 1.32, 0.45, 2.2, DARK_IRON);
    barrel.box(-0.02, 0.02, 1.28, 1.32, 2.2, 2.3, RED);
  });

  for (const [index, side, z] of [[0, -1, 0.72], [1, 1, 0.72], [2, -1, -0.72], [3, 1, -0.72]]) {
    spokedWheel(wheel(index), side, side * 1.05, 0.5, z, 0.52, PALE_OAK, 6);
  }
};

export const trebuchet: Model = ({ hull, turret, barrel, wheel }) => {
  const long = timber('z', DARK_OAK);
  const oak = timber('z', OAK);
  const post = timber('y', PALE_OAK);

  // Sled: two deep runners, cross timbers and a plank deck.
  for (const side of [-1, 1]) hull.box(side * 0.6, side * 0.98, 0.32, 0.86, -2.02, 2.02, oak);
  hull.box(-0.6, 0.6, 0.55, 0.72, -1.85, 1.85, long);
  for (const z of [-1.7, -0.85, 0, 0.85, 1.7]) hull.box(-0.98, 0.98, 0.72, 0.86, z - 0.11, z + 0.11, timber('x', OAK));
  for (const z of [-1.45, -0.45, 0.45, 1.45]) band(hull, -1.0, 1.0, 0.36, 0.9, z);
  // Winch drum with spoked cranks, and coiled rope.
  ropeDrum(hull, -0.5, 0.5, 0.95, -1.15, 0.16);
  for (const side of [-1, 1]) {
    hull.box(side * 0.55, side * 0.72, 0.85, 1.06, -1.3, -1.0, DARK_OAK[1]);
    hull.beam([side * 0.78, 0.75, -1.15], [side * 0.78, 1.14, -1.15], 0.06, DARK_IRON);
    hull.beam([side * 0.78, 0.95, -1.34], [side * 0.78, 0.95, -0.96], 0.06, DARK_IRON);
  }
  hull.cyl('y', 0.86, 0.95, 0.25, 1.35, 0.3, twist(), 0.1);
  stones(hull, -0.5, -0.05, 0.9, 1.08, 1.05, 1.5);

  // The A-frame, one each side.
  const frame = (foot: number, from: number, to: number) => {
    for (const side of [-1, 1]) {
      const x = side * 0.8;
      for (const z of [-1, 1]) hull.beam([x, from, z * foot], [x, 2.75, z * 0.14], 0.26, post);
      hull.box(x - 0.16, x + 0.16, to, to + 0.14, -foot * 0.62, foot * 0.62, timber('z', OAK));
      hull.box(x - 0.18, x + 0.18, 2.66, 2.92, -0.3, 0.3, IRON);
      hull.box(x - 0.14, x + 0.14, 0.86, 1.02, -foot - 0.1, foot + 0.1, DARK_IRON);
      hull.rivets([side * 0.98, 2.78, -0.2], [side * 0.98, 2.78, 0.2], 0.4, NAIL);
    }
  };
  reach(hull, () => frame(1.6, 0.85, 1.55), () => {
    for (const side of [-1, 1]) hull.box(side * 0.68, side * 0.92, 0.86, 2.8, -0.12, 0.12, post);
    frame(0.42, 0.9, 1.7);
  });

  // Axle through both frames, with the beam's collar.
  turret.cyl('x', -0.7, 0.7, 2.8, 0, 0.19, DARK_IRON);
  turret.box(-0.28, 0.28, 2.58, 3.02, -0.22, 0.22, IRON);
  for (const x of [-0.5, 0.5]) turret.cyl('x', x - 0.06, x + 0.06, 2.8, 0, 0.26, IRON);

  // Throwing beam, tapering towards the tip.
  barrel.box(-0.19, 0.19, 2.62, 2.98, -1.15, 1.2, oak);
  barrel.box(-0.13, 0.13, 2.68, 2.93, 1.2, 2.9, oak);
  for (const z of [0.45, 1.2, 2.05]) band(barrel, -0.23, 0.23, 2.62, 3.0, z);
  barrel.box(-0.06, 0.06, 2.75, 2.85, 2.82, 2.9, IRON);
  // Counterweight: a planked box of stones hung in iron straps.
  barrel.part('weight', [0, 2.86, -1.3], () => {
    barrel.box(-0.5, 0.5, 2.1, 2.72, -1.72, -0.9, timber('x', DARK_OAK));
    barrel.tint([-0.55, 0.55, 2.35, 2.4, -1.75, -0.85], 0x3f2a18);
    for (const side of [-1, 1]) {
      for (const z of [-1.6, -1.02]) barrel.box(side * 0.42, side * 0.56, 2.08, 2.9, z - 0.06, z + 0.06, DARK_IRON);
      barrel.cyl('x', side * 0.2, side * 0.58, 2.86, -1.3, 0.09, IRON);
      barrel.rivets([side * 0.53, 2.2, -1.6], [side * 0.53, 2.6, -1.6], 0.2, NAIL);
    }
    stones(barrel, -0.42, 0.42, 2.72, 3.12, -1.68, -0.95);
  });
  // Sling: two ropes and a leather pouch with the stone.
  const sling = (y: number) => {
    barrel.part('sling', [0, 2.7, 2.8], () => {
      for (const side of [-1, 1]) barrel.rope([side * 0.14, 2.7, 2.8], [side * 0.24, y, 2.8]);
      barrel.box(-0.27, 0.27, y - 0.04, y + 0.02, 2.6, 2.9, 0x8a5a36);
      barrel.part('load', [0, y, 2.8], () => stones(barrel, -0.16, 0.16, y + 0.02, y + 0.22, 2.64, 2.88));
    });
    barrel.box(0, 0, 2.6, 2.65, 2.86, 2.9, BLACK);
  };
  reach(barrel, () => sling(2.25), () => sling(2.53));

  for (const [index, side, z] of [[0, -1, 1.3], [1, 1, 1.3], [2, -1, -1.3], [3, 1, -1.3]]) {
    spokedWheel(wheel(index), side, side * 1.11, 0.42, z, 0.44, PALE_OAK, 6);
  }
};
