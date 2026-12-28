import { Block, MAP_D, MAP_W } from '../../contract';
import { FOREST_X, HILL_TOP, hillAt } from '../../sim/maps/beach';
import { KIT } from '../kit';
import { stamp } from '../kit/place';
import { CLEAR, FAR, G, type Kit, palm, ramp, SAIL, scatter, trees } from '../outskirts';
import { skin, waves } from '../skins';
import { Tile } from '../textures';
import type { Theme } from './parts';

/** The battleships lie off the western shore, the coastal guns stand on a ridge behind the eastern edge. */
export const SHIPS = [{ x: -26, z: 9 }, { x: -26, z: 31 }] as const;
export const GUNS = [{ x: MAP_W + 19.5, z: 12 }, { x: MAP_W + 19.5, z: 28 }] as const;
/** The ridge of the guns, above the hilltop of the field. */
const RIDGE = HILL_TOP + 5;
/** Middle of the island, and its size. */
const ISLET = { x: -62, z: MAP_D + 30, reach: 11 };
const HULL = skin(0x6b3a26, 1);
const PLANKS = skin(0x9a6a3c, 1, Tile.Plain);
const HUTS = [0x3d86cc, 0xe0b64a, 0xd8534a, 0xf4f1e4];

function sailingBoats(kit: Kit): void {
  for (let n = 0; n < (kit.fine ? 7 : 3); n++) {
    const x = -44 - Math.floor(kit.chance(n, 0, 72) * 44);
    const z = -30 + n * 15;
    if (Math.hypot(x - ISLET.x, z - ISLET.z) < ISLET.reach + 5) continue;
    const y = kit.ground(x, z);
    kit.box(x - 2, x + 2, y - 0.25, y + 0.5, z - 0.625, z + 0.625, HULL, PLANKS);
    kit.box(x - 0.0625, x + 0.0625, y + 0.5, y + 5, z - 0.0625, z + 0.0625, HULL);
    for (let k = 0; k < 4; k++) kit.box(x + 0.125, x + 2 - k * 0.5, y + 1 + k, y + 2 + k, z - 0.0625, z + 0.0625, SAIL, SAIL, true);
    kit.stops(x - 2, x + 2, z - 0.625, z + 0.625, y + 0.5, Block.Wood);
  }
}

export const beach: Theme = {
  mood: [0x8bd8f5, 0xfff0c0, 2.3, 0x9a8660],
  weather: 'clear',
  landmarks: SHIPS.map(({ x, z }) => ({ x, z, top: G + 5 })),
  land(x, z, d, edge, noise) {
    // The hill runs on beside the field.
    const hill = hillAt(Math.max(0, Math.min(MAP_W - 1, Math.floor(x))), Math.max(0, Math.min(MAP_D - 1, Math.floor(z))));
    if (d < 1) {
      // Under a tree at the border the edge is given as open ground, which here would be a hole in the hill.
      const felled = edge.h === G && hill > G && (edge.kind === Block.Grass || edge.kind === Block.Concrete);
      return felled ? { kind: Block.Grass, h: hill } : edge;
    }
    const isle = Math.hypot(x - ISLET.x, z - ISLET.z) / ISLET.reach;
    if (isle < 1) return { kind: isle < 0.6 ? Block.Grass : Block.Sand, h: isle < 0.6 ? G : G - 1 };
    // The shore and the sea go on to the north, the south and the horizon.
    if (x < -5) return { kind: Block.Water, h: G - 1 };
    if (x < -2) return { kind: Block.Sand, h: G - 0.5 };
    if (x < 0) return { kind: Block.Sand, h: G };
    if (x >= MAP_W) return { kind: Block.Grass, h: d < CLEAR ? HILL_TOP : d < CLEAR + 2 ? (HILL_TOP + RIDGE) / 2 : RIDGE };
    if (x >= FOREST_X) return { kind: Block.Grass, h: hill };
    const dune = ramp(d, CLEAR, 40) * ramp(FOREST_X - x, 0, 10) * waves(x, z, 13, 70 + noise.seed) * 5;
    return { kind: Block.Sand, h: G + (noise.fine ? Math.round(dune * 2) / 2 : Math.round(dune)) };
  },
  dress(kit) {
    for (const { x, z } of SHIPS) stamp(kit, KIT.battleship.build(kit.fine), x, z);
    for (const { x, z } of GUNS) stamp(kit, KIT.coastalGun.build(kit.fine), x, z, Math.PI);
    sailingBoats(kit);
    const y = kit.ground(ISLET.x, ISLET.z);
    for (let n = 0; n < 4; n++) palm(kit, ISLET.x - 4 + n * 2.5, ISLET.z - 2 + (n & 1) * 4, kit.chance(n, 2, 72));
    kit.stops(ISLET.x - 1, ISLET.x + 1, ISLET.z - 1, ISLET.z + 1, y, Block.Sand);
    // Bathing huts in rows behind the sands, to the north and the south.
    for (let n = 0; n < (kit.fine ? 8 : 4); n++) {
      const x = 2 + (n >> 1) * 6;
      const z = n % 2 === 0 ? -CLEAR - 4 : MAP_D + CLEAR + 2;
      const floor = kit.ground(x + 1, z + 1);
      const wall = skin(HUTS[(n >> 1) % 4], 1);
      kit.box(x, x + 2, floor - 1, floor + 2, z, z + 2, wall, SAIL);
      kit.box(x + 0.5, x + 1.5, floor + 2, floor + 2.5, z, z + 2, wall, SAIL);
      kit.stops(x, x + 2, z, z + 2, floor + 2.25, Block.Wood);
    }
    scatter(kit, 9, CLEAR + 1, FAR, 73, (x, z, _d, r) => {
      if (r < 0.4 && x >= 0 && x < FOREST_X - 2) palm(kit, x, z, r);
    });
    // The forest goes on around the hill; nothing stands before the guns.
    trees(kit, 6, 0.5, 74, (x, z) => x > FOREST_X + 2 && (x < MAP_W || x > MAP_W + 26 || z < -4 || z > MAP_D + 4));
    if (!kit.fine) return;
    scatter(kit, 4, 3, 60, 75, (x, z, _d, r) => {
      if (x < 0 || x >= FOREST_X || r >= 0.4) return;
      const floor = kit.ground(x, z);
      kit.box(x - 0.25, x + 0.25, floor - 0.25, floor + 0.5, z - 0.25, z + 0.25, r < 0.2 ? skin(0x93b355, 2) : skin(0xb8b06a, 2));
    });
  },
};
