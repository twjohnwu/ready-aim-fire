// Tiger II, Abrams and Quarryback.
import { camo, FULL_REACH, speckle } from './kit';
import type { Model } from './index';
import {
  antenna, BLACK, bedroll, crate, DARK_IRON, GLASS, IRON, LAMP, NAIL, numberPlate, RED, STEEL, track,
} from './parts';

export const tiger2: Model = ({ hull, turret, barrel, wheel }) => {
  const paint = camo([0xc4a768, 0x7d5a34, 0xa3874b], 3);
  const seam = 0x6b5530;

  // Lower hull, then a glacis stepping back up to the deck.
  hull.where([-0.9, 0.9, 0.45, 1.4, -1.96, 1.96], paint, (_, y, z) => (
    z <= (y > 0.85 ? 1.98 - (y - 0.85) * 1.25 : 1.98 - (0.85 - y) * 0.9)
  ));
  // Sponsons over the tracks, with the same slope.
  hull.where([-1.27, 1.27, 1.13, 1.47, -1.86, 1.5], paint, (_, y, z) => z <= 1.5 - (y - 1.13) * 0.9);
  for (const z of [-0.95, 0.35]) hull.tint([-1.3, 1.3, 1.4, 1.47, z, z], seam);
  hull.tint([-0.9, 0.9, 0.86, 0.92, 1.5, 2], seam);
  // Engine deck: two round fan intakes and slatted grilles.
  hull.tint([-0.75, 0.75, 1.4, 1.47, -1.75, -1.15], (x, _, z) => (Math.floor(z * 8) & 1 || Math.abs(x) < 0.1 ? BLACK : IRON));
  for (const x of [-0.5, 0.5]) {
    hull.cyl('y', 1.45, 1.53, x, -1.0, 0.24, DARK_IRON);
    hull.cyl('y', 1.45, 1.53, x, -1.0, 0.13, BLACK);
  }
  // Driver's and gunner's hatches with periscopes.
  for (const x of [-0.45, 0.45]) {
    hull.cyl('y', 1.4, 1.53, x, 0.95, 0.22, 0x9c8247);
    hull.box(x - 0.1, x + 0.1, 1.48, 1.53, 1.18, 1.22, DARK_IRON);
    hull.tint([x - 0.05, x + 0.05, 1.45, 1.55, 1.2, 1.22], GLASS);
  }
  // Exhausts in armoured sleeves.
  for (const x of [-0.5, 0.5]) {
    hull.cyl('y', 0.8, 1.45, x, -1.97, 0.13, speckle([0x7a3f28, 0x633220, 0x8c4c30]));
    hull.cyl('y', 1.38, 1.5, x, -1.97, 0.13, BLACK, 0.06);
  }
  // Spare links on the nose, hull machine gun, headlight, tow eyes.
  for (const x of [-0.56, -0.31, -0.06, 0.19, 0.44]) hull.box(x, x + 0.14, 0.62, 0.82, 1.98, 2.0, STEEL[0]);
  hull.cyl('z', 1.55, 1.72, 0.45, 1.12, 0.1, DARK_IRON);
  hull.box(0.45, 0.45, 1.12, 1.12, 1.72, 1.86, BLACK);
  hull.box(-0.55, -0.45, 1.47, 1.55, 1.3, 1.36, LAMP);
  for (const x of [-0.7, 0.7]) hull.box(x, x + 0.06, 0.55, 0.72, 1.9, 2.02, DARK_IRON);
  // Shovel and tow cable along the deck edges.
  hull.box(1.14, 1.2, 1.49, 1.53, -0.9, 0.5, 0x8a5c30);
  hull.box(1.08, 1.26, 1.49, 1.53, 0.5, 0.75, IRON);
  hull.box(-1.2, -1.14, 1.49, 1.53, -1.5, 0.7, DARK_IRON);
  hull.rivets([-0.8, 1.14, 1.62], [0.8, 1.14, 1.62], 0.25, NAIL);

  // Turret: sides leaning in, flat face, long bustle.
  turret.where([-0.9, 0.9, 1.47, 2.42, -1.32, 0.74], paint, (x, y, z) => (
    Math.abs(x) <= 0.9 - Math.max(0, y - 1.65) * 0.28 - Math.max(0, z - 0.2) * 0.35
  ));
  turret.tint([-0.9, 0.9, 1.47, 1.55, -1.32, 0.74], seam);
  turret.box(-0.56, 0.56, 1.62, 2.28, -1.44, -1.3, paint);
  turret.tint([-0.56, 0.56, 1.93, 1.98, -1.44, -1.38], seam);
  // Saukopf mantlet, rounded about the gun.
  turret.cyl('z', 0.68, 0.84, 0, 1.95, 0.36, 0x9c8247);
  turret.cyl('z', 0.76, 0.84, 0, 1.95, 0.22, 0x8a7240);
  turret.box(-0.3, -0.24, 2.0, 2.06, 0.82, 0.84, BLACK);
  // Commander's cupola with a ring of periscopes, loader's hatch, fan.
  turret.cyl('y', 2.4, 2.56, 0.36, -0.55, 0.3, paint);
  turret.cyl('y', 2.5, 2.56, 0.36, -0.55, 0.3, (x, _, z) => ((Math.floor(x * 8) + Math.floor(z * 8)) & 1 ? GLASS : DARK_IRON), 0.19);
  turret.cyl('y', 2.42, 2.56, 0.36, -0.55, 0.17, 0x8a7240);
  turret.box(-0.55, -0.2, 2.42, 2.52, -0.75, -0.35, 0x9c8247);
  turret.box(-0.42, -0.3, 2.52, 2.55, -0.6, -0.5, DARK_IRON);
  turret.cyl('y', 2.42, 2.5, 0, 0.1, 0.16, DARK_IRON);
  // Spare links hung on the sides, and the tactical number.
  for (const side of [-1, 1]) {
    for (const z of [-0.05, 0.2]) turret.box(side * 0.82, side * 0.89, 1.66, 2.0, z, z + 0.14, STEEL[1]);
    numberPlate(turret, '222', side, side * 0.66, side * 0.9, 2.18, -0.7, RED);
  }
  bedroll(turret, -0.5, 0.5, 2.36, -1.3, 0.11);
  antenna(turret, FULL_REACH, -0.55, -1.1, 2.42, 3.4);

  // The long gun and its double-baffle brake.
  barrel.cyl('z', 0.6, 2.75, 0, 1.95, 0.2, paint);
  barrel.cyl('z', 0.75, 1.3, 0, 1.95, 0.25, paint);
  barrel.cyl('z', 1.3, 1.4, 0, 1.95, 0.25, seam);
  barrel.cyl('z', 2.7, 3.1, 0, 1.95, 0.27, DARK_IRON);
  barrel.carve([-0.3, 0.3, 1.9, 2.0, 2.84, 2.96], (x) => Math.abs(x) > 0.1);
  barrel.tint([-0.3, 0.3, 1.9, 2.0, 2.84, 2.96], BLACK);
  barrel.carve([-0.08, 0.08, 1.87, 2.03, 3.0, 3.1]);
  barrel.tint([-0.08, 0.08, 1.87, 2.03, 2.9, 3.0], BLACK);

  for (const side of [-1, 1]) {
    const w = wheel(side < 0 ? 0 : 1);
    track(w, {
      side, inner: 0.9, outer: 1.45, height: 1.02, z: 0, half: 1.98,
      wheels: [-1.0, -0.6, -0.2, 0.2, 0.6, 1.0], radius: 0.34, paint, overlap: true,
    });
    // Fenders with flaps and a shallow skirt.
    w.box(side * 0.92, side * 1.53, 1.02, 1.1, -1.95, 1.95, paint);
    w.box(side * 1.46, side * 1.53, 0.82, 1.02, -1.45, 1.45, paint);
    for (const z of [-0.95, -0.45, 0.05, 0.55, 1.05]) w.carve([side * 1.46, side * 1.55, 0.8, 1.0, z, z]);
    for (const z of [-1.92, 1.92]) w.box(side * 0.92, side * 1.53, 0.92, 1.1, z, z, seam);
    w.rivets([side * 1.5, 0.95, -1.35], [side * 1.5, 0.95, 1.35], 0.375, NAIL);
  }
};

export const abrams: Model = ({ hull, turret, barrel, wheel }) => {
  const paint = camo([0x98a0a4, 0x606a70, 0x7b858b], 11);
  const seam = 0x474f54;

  hull.where([-0.9, 0.9, 0.38, 1.18, -1.92, 1.92], paint, (_, y, z) => (
    z <= (y > 0.72 ? 1.96 - (y - 0.72) * 0.55 : 1.96 - (0.72 - y) * 1.3)
  ));
  hull.where([-1.33, 1.33, 1.0, 1.22, -1.85, 1.6], paint, (_, y, z) => z <= 1.6 - (y - 1.0) * 1.1);
  hull.tint([-1.35, 1.35, 1.15, 1.25, 0.6, 0.6], seam);
  hull.tint([-1.35, 1.35, 1.15, 1.25, -0.95, -0.95], seam);
  // Turbine exhaust: a slatted rear panel.
  hull.box(-0.6, 0.6, 0.62, 1.08, -1.98, -1.9, (_, y) => (Math.floor(y * 8) & 1 ? BLACK : DARK_IRON));
  for (const x of [-0.82, 0.74]) hull.box(x, x + 0.1, 0.9, 1.0, -1.98, -1.9, RED);
  hull.tint([-0.95, 0.95, 1.15, 1.25, -1.75, -1.15], (x, _, z) => (Math.floor(z * 8) & 1 && Math.abs(x) > 0.08 ? BLACK : DARK_IRON));
  // Driver's hatch and periscopes on the glacis, headlight clusters, tow hooks.
  hull.cyl('y', 1.18, 1.3, 0, 1.15, 0.24, 0x6d767c);
  hull.box(-0.18, 0.18, 1.22, 1.3, 1.34, 1.4, GLASS);
  for (const x of [-0.82, 0.66]) {
    hull.box(x, x + 0.16, 1.0, 1.12, 1.78, 1.9, DARK_IRON);
    hull.tint([x + 0.03, x + 0.1, 1.0, 1.12, 1.84, 1.9], LAMP);
  }
  for (const x of [-0.6, 0.54]) hull.box(x, x + 0.06, 0.55, 0.68, 1.86, 2.0, DARK_IRON);
  hull.box(-1.26, -1.14, 1.22, 1.3, -1.2, 0.2, 0x55603f);
  hull.box(1.12, 1.24, 1.22, 1.3, -0.6, 0.6, DARK_IRON);

  // Wedge turret: cheeks raked back from the gun, roof stepping down to the bustle.
  turret.where([-1.12, 1.12, 1.23, 1.9, -1.18, 0.82], paint, (x, y, z) => (
    z <= 0.86 - Math.max(0, Math.abs(x) - 0.45) * 0.75 - Math.max(0, y - 1.55) * 0.7
    && Math.abs(x) <= 1.14 - Math.max(0, y - 1.6) * 0.45
  ));
  turret.box(-0.68, 0.68, 1.3, 1.72, 0.6, 1.18, paint);
  turret.carve([-0.7, 0.7, 1.6, 1.75, 1.05, 1.2], (x) => Math.abs(x) > 0.3);
  turret.tint([-0.24, 0.24, 1.3, 1.75, 1.08, 1.2], seam);
  turret.tint([-1.15, 1.15, 1.23, 1.3, -1.2, 0.9], seam);
  turret.tint([-0.02, 0.02, 1.8, 1.95, -0.9, 0.2], seam);
  // Bustle rack of rails with stowage inside.
  for (const y of [1.45, 1.78]) {
    turret.box(-0.98, 0.98, y, y, -1.3, -1.3, DARK_IRON);
    for (const x of [-0.98, 0.98]) turret.box(x, x, y, y, -1.3, -1.15, DARK_IRON);
  }
  for (const x of [-0.98, -0.5, 0, 0.5, 0.98]) turret.box(x, x, 1.45, 1.78, -1.3, -1.3, DARK_IRON);
  crate(turret, -0.8, -0.3, 1.45, 1.7, -1.3, -1.18);
  bedroll(turret, 0.05, 0.85, 1.62, -1.22, 0.12);
  // Commander's and loader's hatches, sight head, remote weapon station.
  turret.cyl('y', 1.85, 2.0, -0.5, -0.1, 0.28, 0x6d767c);
  turret.cyl('y', 1.95, 2.0, -0.5, -0.1, 0.28, (x, _, z) => ((Math.floor(x * 8) + Math.floor(z * 8)) & 1 ? GLASS : DARK_IRON), 0.19);
  turret.box(0.3, 0.8, 1.88, 2.0, -0.35, 0.15, DARK_IRON);
  turret.box(0.42, 0.68, 1.95, FULL_REACH ? 2.2 : 2.0, -0.25, 0.1, 0x3f464b);
  turret.tint([0.45, 0.65, 1.9, 2.25, 0.05, 0.1], GLASS);
  turret.box(0.55, 0.55, 1.95, 2.0, 0.1, 0.65, BLACK);
  turret.box(-0.82, -0.62, 1.85, 2.0, 0.05, 0.3, 0x3f464b);
  turret.tint([-0.8, -0.65, 1.9, 2.0, 0.26, 0.3], GLASS);
  // Smoke grenade tubes and a side number.
  for (const side of [-1, 1]) {
    for (const z of [0.2, 0.38, 0.56]) turret.box(side * 1.02, side * 1.17, 1.66, 1.8, z, z + 0.08, DARK_IRON);
    numberPlate(turret, '13', side, side * 0.85, side * 1.15, 1.82, -0.75, 0x2c3236);
  }
  antenna(turret, FULL_REACH, -0.85, -1.05, 1.88, 3.0);

  barrel.cyl('z', 0.9, 2.9, 0, 1.6, 0.19, 0x687176);
  barrel.cyl('z', 1.4, 1.95, 0, 1.6, 0.26, paint);
  for (const z of [1.4, 1.9]) barrel.cyl('z', z, z + 0.06, 0, 1.6, 0.26, seam);
  barrel.cyl('z', 2.62, 2.9, 0, 1.6, 0.24, DARK_IRON);
  barrel.box(0, 0, 1.78, 1.82, 2.66, 2.74, IRON);
  barrel.carve([-0.08, 0.08, 1.52, 1.68, 2.78, 2.9]);
  barrel.tint([-0.08, 0.08, 1.52, 1.68, 2.65, 2.8], BLACK);

  for (const side of [-1, 1]) {
    const w = wheel(side < 0 ? 0 : 1);
    track(w, {
      side, inner: 0.9, outer: 1.42, height: 0.92, z: 0, half: 1.88,
      wheels: [-0.99, -0.66, -0.33, 0, 0.33, 0.66, 0.99], radius: 0.24, paint,
    });
    // Side skirts in separate armour panels over a fender.
    w.box(side * 0.92, side * 1.5, 0.9, 1.0, -1.85, 1.85, paint);
    w.box(side * 1.44, side * 1.53, 0.5, 0.92, -1.45, 1.45, paint);
    for (const z of [-0.85, -0.25, 0.35, 0.95]) {
      w.tint([side * 1.4, side * 1.55, 0.5, 1.0, z, z], seam);
      w.carve([side * 1.44, side * 1.55, 0.5, 0.56, z, z]);
    }
    w.rivets([side * 1.5, 0.85, -1.35], [side * 1.5, 0.85, 1.35], 0.3, NAIL);
    w.box(side * 1.1, side * 1.45, 0.66, 0.9, 1.86, 1.93, seam);
  }
};

export const quarryback: Model = ({ hull, turret, barrel, wheel }) => {
  const slate = speckle([0x5a6a82, 0x56657a, 0x61718a]);
  const deep = speckle([0x445168, 0x46536a, 0x404c61]);
  const seam = 0x2c333e;
  const gold = 0xe0b040;
  const hazard = (x: number, y: number) => ((Math.floor((x + y) * 4) & 1) ? gold : 0x22262d);

  hull.where([-0.9, 0.9, 0.6, 1.45, -1.62, 1.66], slate, (_, y, z) => (
    z <= 1.68 - Math.max(0, y - 1.0) * 0.8 - Math.max(0, 0.85 - y) * 0.9
  ));
  hull.box(-1.0, 1.0, 1.32, 1.72, -1.6, 0.2, deep);
  // Heavy plate lines and rivet rows.
  for (const z of [-0.8, 0.0, 0.85]) hull.tint([-1.05, 1.05, 0.6, 1.75, z, z], seam);
  hull.tint([-1.05, 1.05, 1.02, 1.08, -1.65, 1.7], seam);
  for (const x of [-0.93, 0.93]) hull.rivets([x, 1.18, -1.4], [x, 1.18, 1.3], 0.3, NAIL);
  // Ram plate with hazard stripes, lamps in cages.
  hull.box(-0.6, 0.6, 0.98, 1.22, 1.56, 1.66, (x, y) => hazard(x, y));
  for (const x of [-0.66, 0.52]) {
    hull.box(x, x + 0.14, 1.24, 1.38, 1.4, 1.54, seam);
    hull.tint([x + 0.03, x + 0.1, 1.27, 1.34, 1.48, 1.54], LAMP);
  }
  // Engine deck grille and twin stacks.
  hull.tint([-0.7, 0.7, 1.65, 1.75, -1.5, -0.95], (x, _, z) => (Math.floor(z * 8) & 1 || Math.abs(x) < 0.07 ? BLACK : IRON));
  for (const x of [-0.56, 0.56]) {
    hull.cyl('y', 1.2, 1.84, x, -1.63, 0.14, IRON);
    hull.cyl('y', 1.74, 1.84, x, -1.63, 0.14, BLACK, 0.06);
    hull.cyl('y', 1.5, 1.56, x, -1.63, 0.14, DARK_IRON);
  }
  // A winch drum at the nose.
  hull.cyl('x', -0.4, 0.4, 0.7, 1.58, 0.13, (x) => (Math.floor(x * 8) & 1 ? STEEL[0] : STEEL[2]));

  // Crew block to the left, gun cradle to the right.
  turret.where([-1.1, 0.18, 1.6, 2.32, -1.0, 0.6], speckle([0x6b7c94, 0x667690, 0x718299]), (x, y, z) => (
    z <= 0.62 - Math.max(0, y - 1.9) * 0.6 && x >= -1.12 + Math.max(0, y - 2.0) * 0.5
  ));
  turret.tint([-1.12, 0.2, 1.6, 1.68, -1.0, 0.62], seam);
  turret.tint([-1.12, 0.2, 1.6, 2.35, -0.35, -0.35], seam);
  turret.tint([-0.9, -0.2, 2.0, 2.1, 0.45, 0.62], GLASS);
  turret.box(0.1, 0.62, 1.65, 2.15, -0.78, 0.2, deep);
  turret.rivets([0.58, 2.1, -0.7], [0.58, 2.1, 0.15], 0.2, NAIL);
  turret.box(-0.82, -0.55, 2.3, 2.45, -0.5, 0.05, gold);
  turret.tint([-0.82, -0.55, 2.35, 2.45, 0, 0.05], GLASS);
  turret.cyl('y', 2.3, 2.42, -0.3, -0.55, 0.22, deep);
  turret.box(-0.36, -0.24, 2.42, 2.44, -0.6, -0.5, seam);
  for (const z of [-0.8, -0.55]) turret.box(-1.18, -1.08, 1.75, 2.1, z, z + 0.14, 0x55603f);
  bedroll(turret, -0.95, -0.05, 2.0, -1.0, 0.12);
  antenna(turret, FULL_REACH, -0.9, -0.85, 2.3, 3.2);

  barrel.cyl('z', 0.3, 2.7, 0, 1.9, 0.22, 0x3a4557);
  for (const z of [0.55, 1.2, 1.85]) barrel.cyl('z', z, z + 0.12, 0, 1.9, 0.28, seam);
  barrel.cyl('z', 2.45, 2.7, 0, 1.9, 0.31, seam);
  barrel.cyl('z', 2.45, 2.5, 0, 1.9, 0.31, gold);
  barrel.carve([-0.08, 0.08, 1.82, 1.98, 2.58, 2.7]);
  barrel.tint([-0.08, 0.08, 1.82, 1.98, 2.45, 2.6], BLACK);

  for (const [index, side, z] of [[0, -1, 1.25], [1, 1, 1.25], [2, -1, -1.25], [3, 1, -1.25]]) {
    const w = wheel(index);
    track(w, {
      side, inner: 0.82, outer: 1.62, height: 1.0, z, half: 0.74,
      wheels: [z - 0.15, z + 0.15], radius: 0.24, paint: 0x8793a6,
    });
    // Armoured cover over each pod.
    w.box(side * 0.86, side * 1.7, 1.0, 1.12, z - 0.62, z + 0.62, slate);
    w.tint([side * 0.86, side * 1.7, 1.0, 1.15, z - 0.04, z + 0.04], seam);
    w.box(side * 1.62, side * 1.7, 0.82, 1.0, z - 0.45, z + 0.45, slate);
    w.tint([side * 1.6, side * 1.75, 0.82, 0.9, z - 0.5, z + 0.5], (x, y, pz) => hazard(pz, y));
    w.rivets([side * 1.66, 1.1, z - 0.5], [side * 1.66, 1.1, z + 0.5], 0.25, NAIL);
  }
};
