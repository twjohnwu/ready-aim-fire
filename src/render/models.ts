// Small blocky models: one per shell kind, the rooster, and the shield soldier. All point along +z.
import * as THREE from 'three';
import type { ShellId, VehicleId } from '../contract';
import type { Res } from './res';

export type ShotKind = ShellId | 'fragment';

export function buildRooster(res: Res): THREE.Group {
  const g = new THREE.Group();
  res.cube(g, res.solid(0xf4efe2), 0.42, 0.38, 0.56); // body
  res.cube(g, res.solid(0xf4efe2), 0.26, 0.34, 0.24, 0, 0.3, 0.3); // head
  res.cube(g, res.solid(0xe03a2a), 0.08, 0.14, 0.2, 0, 0.53, 0.3); // comb
  res.cube(g, res.solid(0xf2a522), 0.12, 0.1, 0.16, 0, 0.3, 0.49); // beak
  res.cube(g, res.solid(0x2f7a57), 0.2, 0.36, 0.18, 0, 0.2, -0.34); // tail
  res.cube(g, res.solid(0xd9822b), 0.54, 0.1, 0.3, 0, 0.04, -0.02); // wings
  res.cube(g, res.solid(0xf2a522), 0.08, 0.2, 0.08, -0.1, -0.28, 0);
  res.cube(g, res.solid(0xf2a522), 0.08, 0.2, 0.08, 0.1, -0.28, 0);
  return g;
}

export function buildShot(res: Res, kind: ShotKind): THREE.Group {
  if (kind === 'rooster') return buildRooster(res);
  const g = new THREE.Group();
  switch (kind) {
    case 'lance':
      res.cube(g, res.solid(0x8a5a2e), 0.12, 0.12, 1.5);
      res.cube(g, res.solid(0xd8dde6), 0.3, 0.1, 0.34, 0, 0, 0.82);
      res.cube(g, res.solid(0xf4f6fb), 0.14, 0.08, 0.26, 0, 0, 1.08);
      res.cube(g, res.solid(0xc22b2b), 0.2, 0.2, 0.14, 0, 0, 0.55);
      break;
    case 'boulder':
      res.cube(g, res.solid(0x8d8577), 0.7, 0.62, 0.66);
      res.cube(g, res.solid(0x6f675b), 0.5, 0.5, 0.5, 0.18, 0.16, -0.14);
      res.cube(g, res.solid(0xa29a8a), 0.4, 0.4, 0.4, -0.2, -0.14, 0.2);
      break;
    case 'shell':
      res.cube(g, res.solid(0x3f444c), 0.34, 0.34, 0.6);
      res.cube(g, res.solid(0xc9a227), 0.38, 0.38, 0.12, 0, 0, -0.24);
      res.cube(g, res.solid(0x596069), 0.22, 0.22, 0.22, 0, 0, 0.4);
      break;
    case 'bomb1910':
      res.cube(g, res.solid(0x23252b), 0.74, 0.6, 0.6);
      res.cube(g, res.solid(0x23252b), 0.6, 0.74, 0.6);
      res.cube(g, res.solid(0x23252b), 0.6, 0.6, 0.74);
      res.cube(g, res.solid(0x8b7a55), 0.08, 0.26, 0.08, 0, 0.48, 0);
      res.cube(g, res.flat(0xffd23c), 0.2, 0.2, 0.2, 0, 0.66, 0).name = 'spark';
      break;
    case 'molotov':
      res.cube(g, res.solid(0x3f8f5a), 0.3, 0.3, 0.5);
      res.cube(g, res.solid(0x3f8f5a), 0.14, 0.14, 0.24, 0, 0, 0.36);
      res.cube(g, res.solid(0xe8e1cf), 0.18, 0.18, 0.1, 0, 0, 0.52);
      res.cube(g, res.flat(0xff8a1e), 0.22, 0.22, 0.22, 0, 0, 0.68);
      break;
    case 'mjolnir':
      res.cube(g, res.solid(0x8b929c), 0.56, 0.32, 0.3, 0, 0, 0.22);
      res.cube(g, res.solid(0x7d5029), 0.1, 0.1, 0.52, 0, 0, -0.19);
      res.cube(g, res.solid(0x5a5f66), 0.16, 0.16, 0.08, 0, 0, -0.49);
      break;
    case 'sword':
      res.cube(g, res.solid(0xdfe6ee), 0.14, 0.08, 1.2, 0, 0, 0.28);
      res.cube(g, res.flat(0xa8f0e6), 0.24, 0.03, 1.08, 0, 0, 0.22); // the glow along its edges
      res.cube(g, res.solid(0x2fa06f), 0.44, 0.16, 0.12, 0, 0, -0.32);
      res.cube(g, res.solid(0x2e201a), 0.1, 0.1, 0.38, 0, 0, -0.57);
      res.cube(g, res.solid(0xc8342a), 0.18, 0.18, 0.16, 0, 0, -0.84);
      break;
    case 'fragment':
      res.cube(g, res.flat(0xff6a14), 0.34, 0.34, 0.34);
      res.cube(g, res.flat(0xffd23c), 0.24, 0.24, 0.42);
      break;
    case 'beam':
      res.cube(g, res.flat(0xb45cff), 0.3, 0.3, 0.8);
      break;
  }
  return g;
}

/** What a vehicle's shield soldiers wear: leather, rattan or iron. */
export function armorColor(vehicle: VehicleId): number {
  return vehicle === 'ballista' ? 0x8a5530 : vehicle === 'mangonel' ? 0xb7a04a : 0xb9c2cc;
}

export interface Soldier {
  group: THREE.Group;
  armor: THREE.Mesh[];
  /** Arm and shield; raised by rotating about the shoulder. */
  arm: THREE.Group;
}

export function buildSoldier(res: Res): Soldier {
  const group = new THREE.Group();
  const skin = res.solid(0xd9a47a);
  const iron = res.solid(0xc3cad2);
  const armor = [
    res.cube(group, iron, 0.56, 0.66, 0.32, 0, 0.92, 0), // torso
    res.cube(group, iron, 0.5, 0.16, 0.5, 0, 1.73, 0), // helmet
    res.cube(group, iron, 0.22, 0.6, 0.26, -0.15, 0.3, 0), // legs
    res.cube(group, iron, 0.22, 0.6, 0.26, 0.15, 0.3, 0),
  ];
  res.cube(group, skin, 0.42, 0.4, 0.42, 0, 1.46, 0);
  const arm = new THREE.Group();
  arm.position.set(0, 1.15, 0.05);
  res.cube(arm, skin, 0.18, 0.18, 0.5, 0.24, 0, 0.24);
  res.cube(arm, res.solid(0x7a4a24), 0.95, 1.15, 0.12, 0, 0, 0.55);
  res.cube(arm, res.solid(0xd8b25a), 0.26, 0.26, 0.08, 0, 0, 0.65);
  group.add(arm);
  return { group, armor, arm };
}
