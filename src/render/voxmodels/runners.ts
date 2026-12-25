// Rampart Runner and the bike it leaves behind.
import { FULL_REACH, speckle } from './kit';
import type { Model } from './index';
import { antenna, BLACK, DARK_IRON, GLASS, IRON, LAMP, NAIL, RED, tyre } from './parts';

const FLAME = 0xff8c2e;
/** One paint scheme for the car and the bike that comes out of it. */
const BODY = [0x6e2f26, 0x682b23, 0x743329];
const UPPER = [0x83392d, 0x7c352a];
const TURRET = [0x4a1f19, 0x451c17];
const SHADOW = 0x4a1f19;
const TRIM = 0x2b1310;
const HUB = 0x9aa0a6;

export const runner: Model = ({ hull, turret, barrel, wheel }) => {
  const dark = speckle(BODY);
  const upper = speckle(UPPER);
  const shadow = SHADOW;
  const trim = TRIM;

  // Stepped armoured body: low nose, cab, then the roof.
  hull.where([-0.8, 0.8, 0.4, 1.1, -1.68, 1.74], dark, (_, y, z) => (
    z <= 1.76 - Math.max(0, y - 0.75) * 1.2 && z >= -1.7 + Math.max(0, y - 0.9) * 0.8
  ));
  hull.where([-0.68, 0.68, 1.02, 1.4, -1.32, 0.76], upper, (x, y, z) => (
    z <= 0.78 - (y - 1.02) * 0.9 && Math.abs(x) <= 0.72 - Math.max(0, y - 1.2) * 0.5
  ));
  hull.tint([-0.85, 0.85, 0.66, 0.72, -1.75, 1.8], shadow);
  for (const z of [-0.55, 0.15]) hull.tint([-0.85, 0.85, 0.4, 1.42, z, z], trim);
  // Vision slits, windscreen, doors.
  hull.tint([-0.56, 0.56, 1.14, 1.24, 0.5, 0.8], (x) => (Math.abs(x) < 0.07 ? trim : GLASS));
  hull.tint([-0.75, 0.75, 1.14, 1.24, -0.4, 0.05], GLASS);
  hull.rivets([-0.6, 1.0, 1.42], [0.6, 1.0, 1.42], 0.2, NAIL);
  // Nose grille, ram bar, headlights.
  hull.box(-0.5, 0.5, 0.48, 0.82, 1.68, 1.74, (x) => (Math.floor(x * 8) & 1 ? BLACK : DARK_IRON));
  hull.box(-0.85, 0.85, 0.44, 0.58, 1.68, 1.74, IRON);
  for (const x of [-0.6, 0.6]) hull.box(x - 0.06, x + 0.06, 0.4, 0.7, 1.68, 1.74, IRON);
  for (const x of [-0.55, 0.55]) {
    hull.box(x - 0.14, x + 0.14, 0.84, 1.02, 1.52, 1.64, DARK_IRON);
    hull.tint([x - 0.08, x + 0.08, 0.86, 1.0, 1.56, 1.66], LAMP);
  }
  // Side armour between the wheels.
  for (const side of [-1, 1]) {
    hull.box(side * 0.78, side * 0.88, 0.66, 1.1, -0.5, 0.58, IRON);
    hull.rivets([side * 0.85, 1.02, -0.42], [side * 0.85, 1.02, 0.5], 0.23, NAIL);
    hull.box(side * 0.79, side * 0.88, 0.42, 0.52, -0.5, 0.5, DARK_IRON);
  }
  // Booster nozzles with their flames, exhaust stacks, tail lamps.
  for (const x of [-0.4, 0.4]) {
    hull.cyl('z', -1.74, -1.62, x, 0.95, 0.2, IRON);
    hull.cyl('z', -1.74, -1.68, x, 0.95, 0.12, (px, py) => (Math.hypot(px - x, py - 0.95) < 0.08 ? 0xffd23c : FLAME));
  }
  for (const x of [-0.56, 0.56]) {
    hull.cyl('y', 1.05, 1.52, x, -1.34, 0.11, IRON);
    hull.box(x - 0.05, x + 0.05, 1.46, 1.52, -1.38, -1.3, BLACK);
  }
  for (const x of [-0.72, 0.66]) hull.box(x, x + 0.06, 0.78, 0.86, -1.72, -1.66, RED);

  // Small turret with a shield face and hatch.
  turret.where([-0.47, 0.47, 1.38, 1.94, -0.56, 0.36], speckle(TURRET), (x, y) => (
    Math.abs(x) <= 0.54 - Math.max(0, y - 1.6) * 0.45
  ));
  turret.box(-0.42, 0.42, 1.48, 1.92, 0.34, 0.46, upper);
  turret.rivets([-0.36, 1.86, 0.44], [0.36, 1.86, 0.44], 0.24, NAIL);
  turret.tint([-0.4, -0.18, 1.74, 1.8, 0.38, 0.5], GLASS);
  turret.cyl('y', 1.92, 2.05, 0, -0.14, 0.27, IRON);
  turret.box(-0.08, 0.08, 2.02, 2.06, -0.18, -0.1, DARK_IRON);
  antenna(turret, FULL_REACH, -0.36, -0.45, 1.9, 2.8);

  barrel.cyl('z', 0.3, 1.7, 0, 1.75, 0.2, 0x3a3f45);
  barrel.box(-0.25, 0.25, 1.62, 1.88, 0.45, 0.75, DARK_IRON);
  for (const z of [0.9, 1.1, 1.3]) barrel.cyl('z', z, z + 0.05, 0, 1.75, 0.25, 0x1d201d);
  barrel.cyl('z', 1.55, 1.7, 0, 1.75, 0.25, 0x1d201d);
  barrel.carve([-0.08, 0.08, 1.67, 1.83, 1.6, 1.7]);
  barrel.tint([-0.08, 0.08, 1.67, 1.83, 1.45, 1.6], BLACK);

  for (const [index, side, z] of [[0, -1, 1.2], [1, 1, 1.2], [2, -1, -1.2], [3, 1, -1.2]]) {
    const w = wheel(index);
    const front = z > 0;
    const r = front ? 0.57 : 0.67;
    const y = front ? 0.55 : 0.65;
    tyre(w, side * (front ? 0.88 : 0.82), side * (front ? 1.52 : 1.58), y, z, r, HUB);
    // Wheel arch.
    const top = y + r - 0.04;
    w.box(side * 0.84, side * 1.56, top, top + 0.14, z - r * 0.55, z + r * 0.55, shadow);
    for (const end of [-1, 1]) {
      w.beam([side * 1.2, top + 0.02, z + end * r * 0.55], [side * 1.2, top - 0.16, z + end * r * 0.86], 0.1, shadow);
    }
    w.tint([side * 1.45, side * 1.6, top + 0.05, top + 0.14, z - r * 0.55, z + r * 0.55], trim);
  }
};

export const runnerBike: Model = ({ hull, turret, barrel, wheel }) => {
  const body = speckle(BODY);
  const upper = speckle(UPPER);

  // Frame, tank and tail.
  hull.where([-0.3, 0.3, 0.5, 1.04, -0.68, 0.68], body, (x, y, z) => (
    Math.abs(x) <= 0.34 - Math.max(0, y - 0.85) * 0.7 && y >= 0.5 + Math.max(0, -z - 0.4) * 0.5
  ));
  hull.tint([-0.4, 0.4, 0.72, 0.78, -0.7, 0.7], SHADOW);
  hull.tint([-0.4, 0.4, 0.9, 0.95, 0.1, 0.55], upper);
  // Engine block with cooling fins, and twin exhaust on the right.
  hull.box(-0.27, 0.27, 0.36, 0.66, -0.34, 0.34, (_, y) => (Math.floor(y * 8) & 1 ? DARK_IRON : IRON));
  hull.cyl('x', -0.32, 0.32, 0.5, 0.05, 0.14, HUB);
  hull.cyl('z', -0.85, 0.2, 0.34, 0.5, 0.09, HUB);
  hull.cyl('z', -0.9, -0.55, 0.34, 0.5, 0.11, HUB);
  hull.tint([0.25, 0.45, 0.44, 0.56, -0.9, -0.85], BLACK);
  // Seat, pannier and tool roll.
  hull.box(-0.22, 0.22, 0.98, 1.16, -1.22, -0.4, TRIM);
  hull.tint([-0.25, 0.25, 1.05, 1.2, -0.85, -0.75], SHADOW);
  hull.box(-0.38, -0.27, 0.62, 0.95, -0.7, -0.2, SHADOW);
  hull.tint([-0.4, -0.25, 0.8, 0.85, -0.7, -0.2], NAIL);
  // Handlebars and headlamp.
  const bars = (half: number, z: number, y: number) => {
    hull.box(-half, half, y - 0.02, y + 0.02, z, z, HUB);
    for (const side of [-1, 1]) hull.box(side * (half - 0.12), side * half, y - 0.02, y + 0.02, z, z, BLACK);
  };
  if (FULL_REACH) hull.free(() => bars(0.55, 0.76, 1.19));
  else bars(0.4, 0.7, 1.08);
  hull.box(-0.16, 0.16, 0.86, 1.08, 0.66, 0.78, DARK_IRON);
  hull.box(-0.08, 0.08, 0.9, 1.04, 0.72, 0.8, LAMP);

  // Gun mount and its little shield.
  turret.box(-0.22, 0.22, 0.98, 1.32, -0.25, 0.25, speckle(TURRET));
  turret.box(-0.3, 0.3, 1.1, 1.44, 0.26, 0.34, upper);
  turret.tint([-0.3, 0.3, 1.38, 1.46, 0.25, 0.35], TRIM);
  turret.rivets([-0.2, 1.16, 0.33], [0.2, 1.16, 0.33], 0.4, NAIL);
  turret.box(-0.32, -0.24, 1.0, 1.18, -0.12, 0.14, DARK_IRON);

  barrel.cyl('z', 0.1, 1.5, 0, 1.25, 0.16, 0x3a3f45);
  barrel.cyl('z', 0.35, 0.6, 0, 1.25, 0.2, IRON);
  barrel.cyl('z', 1.3, 1.5, 0, 1.25, 0.2, 0x1d201d);
  barrel.carve([-0.07, 0.07, 1.18, 1.32, 1.42, 1.5]);
  barrel.tint([-0.07, 0.07, 1.18, 1.32, 1.3, 1.42], BLACK);

  for (const [index, z] of [[0, 1.1], [1, -1.1]]) {
    const w = wheel(index);
    tyre(w, -0.22, 0.26, 0.5, z, 0.53, HUB);
    // Spoked face on the left too.
    w.cyl('x', -0.3, -0.2, 0.5, z, 0.3, HUB);
    w.cyl('x', -0.36, -0.3, 0.5, z, 0.11, IRON);
    // Mudguard following the tyre.
    w.where([-0.22, 0.22, 0.6, 1.16, z - 0.56, z + 0.56], speckle(TURRET), (_, y, pz) => {
      const d = Math.hypot(y - 0.5, pz - z);
      return d > 0.53 && d <= 0.66;
    });
    if (z < 0) w.box(-0.08, 0.08, 0.92, 1.04, z - 0.56, z - 0.48, RED);
    else {
      for (const side of [-1, 1]) {
        w.beam([side * 0.32, 0.5, z], [side * 0.32, 1.1, 0.8], 0.08, HUB);
        w.box(side * 0.28, side * 0.38, 0.46, 0.54, z - 0.04, z + 0.04, DARK_IRON);
      }
    }
  }
};
