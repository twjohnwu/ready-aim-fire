import { Block, MAP_W } from '../../contract';
import { DECK, ROADWAY, SPANS } from '../../sim/maps/london';
import { outBy } from '../beyond';
import { G, type Kit, ringRoad, town, townhouses } from '../outskirts';
import { type Skin, skin } from '../skins';
import { clearOf, slab, solid, steps, type Theme, wheel } from './parts';

/** On the right bank, behind the field. */
const CLOCK = { x: MAP_W + 6, z: -20 };
/** On the left bank. */
const WHEEL = { x: -18, z: -16 };
const SAND_STONE = skin(0xc4a468, 1);
const GOTHIC = skin(0xa88a50, 2);
const FACE = skin(0xf4f0dc, 0);
const HAND = skin(0x2a2c30, 0);
const SLATE = skin(0x46565e, 1);
const BLUE = skin(0x5f9ac0, 0);
const WHITE = skin(0xe8ecee, 0);
const WALLS = [0xa8764c, 0x9a5a44, 0xc8b48c, 0xe0dccc];
/** The road of the bridge runs on into the town on both banks. */
const ROAD = [ROADWAY[0], ROADWAY[1] + 1] as const;
/** How wide the stone embankment along each bank is. */
const EMBANKMENT = 3;
/** The middles of the stone piers under the bridge: 4 clear blocks from bank to pier, pier to pier and pier to bank, and none under the part that opens. */
export const PIERS = [SPANS[0][1], SPANS[1][1], SPANS[2][0], SPANS[3][0]].map((column) => column + 0.5);
const PIER_STONE = skin(0x8f897c, 2);
const PIER_CAP = skin(0xaaa496, 1);

function clockTower(kit: Kit): void {
  const { x, z } = CLOCK;
  const y = kit.ground(x, z);
  steps(kit, x, z, y, [[2, 2.5], [18, 2]], SAND_STONE);
  for (let up = 5; kit.fine && up < 18; up += 4) slab(kit, x, z, y + up, y + up + 0.5, 2.125, 2.125, GOTHIC, GOTHIC, true);
  solid(kit, x, z, y + 18, y + 23, 2.5, 2.5, SAND_STONE, GOTHIC, true);
  for (const s of [-1, 1]) {
    slab(kit, x, z + s * 2.5, y + 18.75, y + 22.25, 1.75, 0.125, FACE, FACE, true);
    slab(kit, x + s * 2.5, z, y + 18.75, y + 22.25, 0.125, 1.75, FACE, FACE, true);
    slab(kit, x, z + s * 2.6875, y + 20.5, y + 22, 0.125, 0.0625, HAND);
    slab(kit, x + 0.5, z + s * 2.6875, y + 20.375, y + 20.625, 0.625, 0.0625, HAND);
    slab(kit, x + s * 2.6875, z, y + 20.5, y + 22, 0.0625, 0.125, HAND);
  }
  steps(kit, x, z, y + 23, [[1.5, 2.25], [3, 1.5], [4.5, 1.625], [6, 1.125], [7.5, 0.625], [10, 0.1875]], SLATE);
  // The long hall beside it, away from the river.
  solid(kit, x + 9, z, y, y + 7, 6.5, 2.5, SAND_STONE, SLATE);
  for (let n = 0; kit.fine && n < 6; n++) slab(kit, x + 3 + n * 2.4, z + 2.5, y, y + 8.5, 0.25, 0.25, GOTHIC);
}

/**
 * The piers, picture only: a shaft from the bed under all of the deck, and at each side of that a cutwater with a cap, which is
 * what shows for as long as the deck lies over it. The shaft is a little less than a block, so that no face of it lies in one of the deck.
 */
function piers(kit: Kit): void {
  const [north, south] = [DECK[0], DECK[1] + 1];
  for (const x of PIERS) {
    kit.box(x - 0.4375, x + 0.4375, G - 2, G - 0.25, north - 1, south + 1, PIER_STONE);
    for (const [edge, way] of [[north, -1], [south, 1]] as const) {
      const box = (from: number, to: number, half: number, y0: number, y1: number, look: Skin, bottom = false) => {
        const [z0, z1] = [edge + way * from, edge + way * to].sort((a, b) => a - b);
        kit.box(x - half, x + half, y0, y1, z0, z1, look, look, bottom);
      };
      box(1, 1.5, 0.25, G - 2, G - 0.5, PIER_STONE); // the nose that parts the water
      box(0, 1.125, 0.5, G - 0.25, G - 0.0625, PIER_CAP, true);
    }
  }
}

/** The river flows under the whole field and on past it, upstream and down. */
const RIVER = [-1, MAP_W + 1, -300, 400] as const;
const ROADS = [[-300, 0, ROAD[0] - 2, ROAD[1] + 2], [MAP_W, 400, ROAD[0] - 2, ROAD[1] + 2]] as const;
const free = clearOf(
  RIVER, ...ROADS, [CLOCK.x - 6, CLOCK.x + 17, CLOCK.z - 6, CLOCK.z + 6], [WHEEL.x - 13, WHEEL.x + 13, WHEEL.z - 5, WHEEL.z + 5],
);
const streets = town((x) => x >= 29 && x < 35);

export const london: Theme = {
  mood: [0x949ea8, 0xdce2ea, 1.4, 0x55565a],
  weather: 'rain',
  landmarks: [{ ...CLOCK, top: G + 33 }, { ...WHEEL, top: G + 23.5 }],
  tolls: 'clock',
  // The buses are all that is built: models in place of their columns.
  stands: { [Block.Brick]: 'bus' },
  look: {
    weathering: 'wet',
    deepWater: 0x35484a,
    walls: { [Block.Brick]: WALLS.slice(0, 3), [Block.Concrete]: [0xe0dccc, 0xd0c8b4] },
    roofs: [0x5a6068, 0x6c5a50], plain: true,
    low: { [Block.Brick]: { body: 0xc4231f, band: 0x26303a, top: [0xc4231f, 0xb01e1a] } },
  },
  land(x, z, d, edge, noise) {
    // Against the border the ground is as on the field: water, or the deck of the bridge.
    if (d < 1) return edge;
    if (x >= 0 && x < MAP_W) return { kind: Block.Water, h: G - 1 };
    if (z >= ROAD[0] && z < ROAD[1]) return { kind: Block.Road, h: G };
    if (outBy(x, 0) < EMBANKMENT) return { kind: Block.Stone, h: G };
    // Not the edge of the field, which is the river here.
    return streets(x, z, d, { kind: Block.Concrete, h: G }, noise);
  },
  dress(kit) {
    piers(kit);
    clockTower(kit);
    wheel(kit, WHEEL.x, WHEEL.z, G, 11, WHITE, BLUE);
    townhouses(kit, 4, 7, [0, 0, 1], { walls: WALLS, free });
    ringRoad(kit, { free: clearOf(RIVER, ...ROADS) });
  },
};
