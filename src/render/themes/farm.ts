import { Block, MAP_D, MAP_W } from '../../contract';
import { ROAD_COLS, ROAD_ROWS } from '../../sim/maps/farm';
import { CLEAR, G, hills, type Kit, SHRUBS, shed, trees, undergrowth } from '../outskirts';
import { skin } from '../skins';
import { solid, slab, steps, type Theme } from './parts';

const MILL = { x: 44, z: -22 };
const STONE = skin(0xd9cfba, 2);
const CAP = skin(0x5a4a42, 2);
const SAIL = skin(0xf4f1e4, 0);
const BARN = skin(0x9c3b2e, 1);
const ROOF = skin(0x5b5f66, 1);
/** The middles of the two roads, and whether a point is on one of them as they run on past the border. */
const ROAD_X = (ROAD_COLS[0] + ROAD_COLS[1] + 1) / 2;
const ROAD_Z = (ROAD_ROWS[0] + ROAD_ROWS[1] + 1) / 2;
const onRoad = (x: number, z: number) => (
  (x >= ROAD_COLS[0] && x <= ROAD_COLS[1]) || (z >= ROAD_ROWS[0] && z <= ROAD_ROWS[1])
);

function windmill(kit: Kit): void {
  const { x, z } = MILL;
  const y = kit.ground(x, z);
  steps(kit, x, z, y, [[3, 3], [6, 2.625], [9, 2.25], [12, 1.875]], STONE);
  solid(kit, x, z, y + 12, y + 14, 2, 2, CAP, CAP, true);
  // Four sails face the fields.
  const hub = y + 12.5;
  const front = z + 2.5;
  for (const s of [-1, 1]) {
    slab(kit, x, front, hub + (s < 0 ? -8 : 0.5), hub + (s < 0 ? -0.5 : 8), 0.125, 0.125, CAP);
    slab(kit, x + s * 0.6, front, hub + (s < 0 ? -8 : 2), hub + (s < 0 ? -2 : 8), 0.5, 0.0625, SAIL);
    slab(kit, x + s * 4.25, front, hub - 0.125, hub + 0.125, 3.75, 0.125, CAP, CAP, true);
    slab(kit, x + s * 5, front, hub - (s < 0 ? -0.125 : 1.125), hub + (s < 0 ? 1.125 : -0.125), 3, 0.0625, SAIL, SAIL, true);
  }
  slab(kit, x, front, hub - 0.5, hub + 0.5, 0.5, 0.5, CAP, CAP, true);
}

export const farm: Theme = {
  mood: [0x9fd4f4, 0xfff2c8, 2.2, 0x6a6a3c],
  weather: 'clear',
  landmarks: [{ ...MILL, top: G + 14 }],
  // Barns and the mill with no name: models without windows, not the columns with a town's facades.
  stands: { [Block.Brick]: 'barn', [Block.Concrete]: 'mill' },
  look: {
    walls: { [Block.Brick]: [0x9c3b2e, 0x8a3428], [Block.Concrete]: [0xe8dfc8], [Block.Metal]: [0xb4bcc4] },
    roofs: [0x5b5f66, 0x6a4a3c], mansard: 0x8a4a36, plain: true, sheds: true, dry: true,
  },
  land(x, z, d, edge, noise) {
    if (onRoad(x, z)) return { kind: Block.Dirt, h: G + (x < 0 || x >= MAP_W || z < 0 || z >= MAP_D ? 0 : edge.h - G) };
    if (d < CLEAR) return edge; // the pastures and yards run on
    // Beyond them, fields of all sizes on rolling ground.
    const crop = noise.chance(Math.floor(x / 18), Math.floor(z / 14), 100);
    const kind = crop < 0.3 ? Block.Sand : crop < 0.5 ? Block.Dirt : Block.Grass;
    const flat = Math.min(1, Math.max(0, (Math.min(Math.abs(x - ROAD_X), Math.abs(z - ROAD_Z)) - 4) / 10));
    const mill = Math.hypot(x - MILL.x, z - MILL.z) < 7 ? 0 : 1;
    return { kind, h: G + Math.round(hills(x, z, d, noise, 4) * flat * mill * 2) / 2 };
  },
  dress(kit) {
    windmill(kit);
    for (const [x, z] of [[-36, 2], [MAP_W + 24, 28], [10, MAP_D + 26]]) shed(kit, x, x + 10, z, z + 7, 4, BARN, ROOF);
    undergrowth(kit, 5, SHRUBS, 101);
    trees(kit, 11, 0.4, 102, (x, z) => Math.abs(x - ROAD_X) > 5 && Math.abs(z - ROAD_Z) > 5 && Math.hypot(x - MILL.x, z - MILL.z) > 9 && (z > -40 || x < 30 || x > 58));
  },
};
