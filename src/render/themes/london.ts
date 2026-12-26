import { Block, MAP_D, MAP_W } from '../../contract';
import { outBy } from '../beyond';
import { G, type Kit, ringRoad, town, townhouses } from '../outskirts';
import { skin } from '../skins';
import { clearOf, slab, solid, steps, type Theme, wheel } from './parts';

const CLOCK = { x: 45, z: -22 };
const WHEEL = { x: 20, z: MAP_D + 21 };
/** The bridge spans the river, which widens before it. */
const BRIDGE = { x: MAP_W + 25, z: 32.5 };
const SAND_STONE = skin(0xc4a468, 1);
const GOTHIC = skin(0xa88a50, 2);
const FACE = skin(0xf4f0dc, 0);
const HAND = skin(0x2a2c30, 0);
const SLATE = skin(0x46565e, 1);
const GREY = skin(0xb4ae9e, 1);
const BLUE = skin(0x5f9ac0, 0);
const WHITE = skin(0xe8ecee, 0);
const WALLS = [0xa8764c, 0x9a5a44, 0xc8b48c, 0xe0dccc];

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
  // The long hall beside it.
  solid(kit, x - 9, z, y, y + 7, 6.5, 2.5, SAND_STONE, SLATE);
  for (let n = 0; kit.fine && n < 6; n++) slab(kit, x - 15 + n * 2.4, z + 2.5, y, y + 8.5, 0.25, 0.25, GOTHIC);
}

function towerBridge(kit: Kit): void {
  const { x, z } = BRIDGE;
  const deck = G + 2.5;
  slab(kit, x, z, deck, deck + 0.5, 1.5, 17, GREY, GREY, true);
  for (const s of [-1, 1]) {
    const at = z + s * 5;
    solid(kit, x, at, 1, deck + 13, 2, 1.75, GREY, SLATE);
    for (const [a, b] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      slab(kit, x + a * 2, at + b * 1.75, 1, deck + 14, 0.5, 0.5, GREY);
      slab(kit, x + a * 2, at + b * 1.75, deck + 14, deck + 16, 0.25, 0.25, SLATE);
    }
    steps(kit, x, at, deck + 13, [[1.5, 1.375], [3, 0.875], [5, 0.25]], SLATE);
    // The chains hang down to the banks.
    for (let k = 0; k < 5; k++) {
      const high = deck + 9 - k * 2 + k * k * 0.2;
      for (const side of [-1, 1]) slab(kit, x + side * 1.375, at + s * (3 + k * 2), high - 1, high, 0.125, 1.0625, BLUE, BLUE, true);
    }
  }
  for (const up of [9.5, 11]) slab(kit, x, z, deck + up, deck + up + 0.5, 0.75, 3.5, BLUE, WHITE, true);
  kit.stops(x - 1.5, x + 1.5, z - 17, z + 17, deck + 0.5, Block.Concrete);
}

/** Half the width of the river at a distance from the border. */
const halfRiver = (x: number, d: number) => (x > MAP_W && d > 14 ? Math.min(9, 2.5 + Math.floor((d - 14) / 2) * 2) : 2.5);

const free = clearOf(
  [CLOCK.x - 18, CLOCK.x + 6, CLOCK.z - 6, 0], [WHEEL.x - 14, WHEEL.x + 14, MAP_D, WHEEL.z + 5],
  [-300, 0, 26, 39], [MAP_W, 400, 22, 43], [BRIDGE.x - 3, BRIDGE.x + 3, 12, 53],
);
const streets = town((x) => x >= 29 && x < 35);

export const london: Theme = {
  mood: [0x949ea8, 0xdce2ea, 1.4, 0x55565a],
  weather: 'rain',
  landmarks: [{ ...CLOCK, top: G + 33 }, { ...WHEEL, top: G + 23.5 }, { ...BRIDGE, top: G + 20.5 }],
  look: {
    weathering: 'wet',
    walls: { [Block.Brick]: WALLS.slice(0, 3), [Block.Concrete]: [0xe0dccc, 0xd0c8b4] },
    roofs: [0x5a6068, 0x6c5a50], plain: true,
    low: { [Block.Brick]: { body: 0xc4231f, band: 0x26303a, top: [0xc4231f, 0xb01e1a] } },
  },
  land(x, z, d, edge, noise) {
    if (x < 0 || x >= MAP_W) {
      const off = Math.abs(z - 32.5);
      const half = halfRiver(x, outBy(x, 20));
      if (off < half) return { kind: Block.Water, h: G - 1 };
      if (off < half + 2) return { kind: Block.Stone, h: G };
    }
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    clockTower(kit);
    towerBridge(kit);
    wheel(kit, WHEEL.x, WHEEL.z, G, 11, WHITE, BLUE);
    townhouses(kit, 4, 7, [0, 0, 1], { walls: WALLS, free });
    ringRoad(kit, { free: clearOf([-300, 0, 24, 41], [MAP_W, 400, 20, 45]) });
  },
};
