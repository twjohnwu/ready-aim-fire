import { Block, MAP_W } from '../../contract';
import { BARK, G, hills, type Kit, LEAVES, trees, undergrowth } from '../outskirts';
import { skin } from '../skins';
import { slab, solid, steps, type Theme } from './parts';

/** A wooden watchtower on a rise to the east, and a great old tree on another to the west. */
export const TOWER = { x: MAP_W + 22, z: 11 };
export const OLD_TREE = { x: -23, z: 29 };
/** How high the two rises are, and how wide: nothing else grows on them, so that both show. */
const RISE = 2;
const KNOLL = 7;
const OPEN = 10;
const TOWER_TALL = 16;
const TREE_TALL = 16;
const TIMBER = skin(0x8a6238, 2);
const BOARDS = skin(0xa8804a, 1);
const SHINGLE = skin(0x6e3d2a, 2);
const FERNS = [LEAVES[0][0], LEAVES[1][0], LEAVES[1][1], LEAVES[3][1], BARK];

const fromMarks = (x: number, z: number) => Math.min(...[TOWER, OLD_TREE].map((at) => Math.hypot(x - at.x, z - at.z)));

function watchtower(kit: Kit): void {
  const { x, z } = TOWER;
  const y = kit.ground(x, z);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) slab(kit, x + sx * 1.75, z + sz * 1.75, y, y + 9, 0.25, 0.25, TIMBER);
  // Braces around the legs.
  for (const up of [3, 6]) {
    for (const s of [-1, 1]) {
      slab(kit, x, z + s * 1.75, y + up, y + up + 0.25, 1.75, 0.125, TIMBER, TIMBER, true);
      slab(kit, x + s * 1.75, z, y + up, y + up + 0.25, 0.125, 1.75, TIMBER, TIMBER, true);
    }
  }
  // The deck with its rail, the hut and a roof in steps.
  solid(kit, x, z, y + 9, y + 9.5, 2.5, 2.5, BOARDS, BOARDS, true);
  for (const s of [-1, 1]) {
    slab(kit, x, z + s * 2.375, y + 10.25, y + 10.5, 2.5, 0.125, TIMBER, TIMBER, true);
    slab(kit, x + s * 2.375, z, y + 10.25, y + 10.5, 0.125, 2.5, TIMBER, TIMBER, true);
  }
  solid(kit, x, z, y + 9.5, y + 11.5, 1.5, 1.5, BOARDS);
  steps(kit, x, z, y + 11.5, [[0.75, 2.25], [1.5, 1.5], [TOWER_TALL - RISE - 11.5, 0.75]], SHINGLE);
}

function oldTree(kit: Kit): void {
  const { x, z } = OLD_TREE;
  const y = kit.ground(x, z);
  const [dark, light] = kit.fine ? LEAVES[0] : LEAVES[1];
  solid(kit, x, z, y - 1, y + 7, 1.25, 1.25, BARK);
  const crown: [number, number, number][] = [[6, 8, 3.5], [8, 11, 5], [11, TREE_TALL - RISE - 1.5, 3.5], [TREE_TALL - RISE - 1.5, TREE_TALL - RISE, 2]];
  crown.forEach(([low, high, half], n) => solid(kit, x, z, y + low, y + high, half, half, n % 2 ? light : dark, light, true));
}

export const forest: Theme = {
  mood: [0x9fd0c8, 0xf4ffd8, 1.9, 0x3f5a34],
  weather: 'leaves',
  landmarks: [{ ...TOWER, top: G + TOWER_TALL }, { ...OLD_TREE, top: G + TREE_TALL }],
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    const from = fromMarks(x, z);
    if (from < KNOLL) return { kind: Block.Grass, h: G + RISE };
    return { kind: Block.Grass, h: G + (from < OPEN ? 1 : hills(x, z, d, noise, 3.5)) };
  },
  dress(kit) {
    watchtower(kit);
    oldTree(kit);
    undergrowth(kit, 3, FERNS, 40);
    trees(kit, 5.5, 0.55, 41, (x, z) => fromMarks(x, z) > OPEN);
  },
};
