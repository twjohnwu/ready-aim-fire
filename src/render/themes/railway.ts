// The goods yard in the rain: the two embankments and the river run on to the horizon, and each of the four ends of the
// lines goes into a hill through a dark tunnel mouth. A train is drawn from just outside one edge to just outside the
// other (mapscene.ts), so the mouths stand there and the hills behind them hide the whole length of it.
import { Block, MAP_D, MAP_W } from '../../contract';
import { CROSS_LANES, embankmentAt, MAIN_LANES, RIVER } from '../../sim/maps/railway';
import { outBy } from '../beyond';
import {
  CLEAR, G, hills, type Kit, LEAVES, POLE, ramp, scatter, shed, SHEET, SHRUBS, TYRE, trees,
} from '../outskirts';
import { skin } from '../skins';
import { Tile } from '../textures';
import { slab, type Theme } from './parts';

const GRASS = skin(0x4f7a3a, 2);
const EARTH = skin(0x6e5a44, 3);
const ROCK = skin(0x767b80, 2);
const PORTAL = skin(0x9a9488, 1, Tile.Brick);
const DARK = skin(0x0b0a0c, 0);
const SLEEPER = skin(0x5f442d, 2);
const RAIL = skin(0xb9bec6, 0);
const RUST = skin(0x8a5a40, 1);
const SHEET_TILE = skin(0xffffff, 0, Tile.Metal);

/** How far outside the field a train starts, and so where a mouth is. */
export const MOUTH = 2;
/** How far outside the field the top of the hill over a tunnel is, and how high over the ground. */
const SUMMIT = 24;
const PEAK = 12;
/** The hill over a tunnel is this far to each side of its middle. */
const HALF = 8;

/** One end of a line: the axis it runs on, the edge it leaves by, and the middle of its lanes. */
interface Exit { along: 'x' | 'z'; far: boolean; mid: number }

const middle = ([first, last]: readonly [number, number]) => (first + last + 1) / 2;
/** On the side of the river the hill, and the pier of the mouth, end at the bank, which leaves the water its way. */
const BANK = RIVER[0] - 0.25 - middle(CROSS_LANES);
export const EXITS: readonly Exit[] = [
  { along: 'x', far: false, mid: middle(MAIN_LANES) },
  { along: 'x', far: true, mid: middle(MAIN_LANES) },
  { along: 'z', far: false, mid: middle(CROSS_LANES) },
  { along: 'z', far: true, mid: middle(CROSS_LANES) },
];

/** The place so far outside the edge of an exit and so far across from the middle of its line. */
export function at({ along, far, mid }: Exit, d: number, a: number): { x: number; z: number } {
  const out = far ? (along === 'x' ? MAP_W : MAP_D) + d : -d;
  return along === 'x' ? { x: out, z: mid + a } : { x: mid + a, z: out };
}

/** The sides of the hill of an exit, across its line. */
const sides = ({ along }: Exit): [number, number] => [-HALF, along === 'z' ? BANK : HALF];

/** The top of each hill, on the side of the line away from the river. */
export const SUMMITS = EXITS.map((exit) => {
  const [from, to] = sides(exit);
  return at(exit, SUMMIT, (from + to) / 2);
});

/** Whether a place outside the field is on the line, a hill over it or the river, where nothing else stands. */
function taken(x: number, z: number): boolean {
  if ((z < 0 || z >= MAP_D) && x > RIVER[0] - 2 && x < RIVER[1] + 3) return true;
  return EXITS.some((exit) => {
    const { along, far, mid } = exit;
    const out = along === 'x' ? x : z;
    const d = far ? out - (along === 'x' ? MAP_W : MAP_D) : -out;
    const across = (along === 'x' ? z : x) - mid;
    const [from, to] = sides(exit);
    return d > 0 && d < SUMMIT + 14 && across > from - 3 && across < to + 3;
  });
}

/** A box by its distances outside the edge of an exit and across from its line. */
function block(kit: Kit, exit: Exit, d: [number, number], a: [number, number], y: [number, number], side = EARTH, roof = GRASS): void {
  const [p, q] = [at(exit, d[0], a[0]), at(exit, d[1], a[1])];
  kit.box(Math.min(p.x, q.x), Math.max(p.x, q.x), y[0], y[1], Math.min(p.z, q.z), Math.max(p.z, q.z), side, roof);
}

/** Shots come down on it, as on the box of the same measures. */
function stops(kit: Kit, exit: Exit, d: [number, number], a: [number, number], top: number): void {
  const [p, q] = [at(exit, d[0], a[0]), at(exit, d[1], a[1])];
  kit.stops(Math.min(p.x, q.x), Math.max(p.x, q.x), Math.min(p.z, q.z), Math.max(p.z, q.z), top, Block.Dirt);
}

function tunnel(kit: Kit, exit: Exit): void {
  const [from, to] = sides(exit);
  // The rails from the edge into the mouth.
  for (const a of [-0.875, 0.75]) block(kit, exit, [0, MOUTH + 0.25], [a, a + 0.125], [G, G + 0.1875], RAIL, RAIL);
  for (let d = 0.25; d < MOUTH; d += 0.5) block(kit, exit, [d, d + 0.25], [-1.25, 1.25], [G, G + 0.0625], SLEEPER, SLEEPER);
  // The mouth: two piers and an arch over a dark hole, a little higher than the roof of the cab.
  const edge = Math.min(2.25, to);
  for (const pier of [[-2.25, -1.375], [1.375, edge]] as const) block(kit, exit, [MOUTH, MOUTH + 1], [...pier], [G, G + 4], PORTAL, PORTAL);
  block(kit, exit, [MOUTH, MOUTH + 1], [-1.375, 1.375], [G + 3.375, G + 4], PORTAL, PORTAL);
  block(kit, exit, [MOUTH + 0.25, MOUTH + 1], [-1.375, 1.375], [G, G + 3.375], DARK, DARK);
  // Behind it the hill stays low as far as the camera behind a gun may stand; shots come down a block under its top.
  block(kit, exit, [MOUTH + 1, CLEAR], [-2.25, edge], [G, G + 4]);
  if (to > BANK) block(kit, exit, [MOUTH + 2, CLEAR], [2.25, 3.5], [G, G + 2]);
  block(kit, exit, [MOUTH + 2, CLEAR], [-3.5, -2.25], [G, G + 2]);
  stops(kit, exit, [MOUTH, CLEAR], [-2.25, edge], G + 3);
  // Beyond that it rises in steps to its top.
  const summit = (from + to) / 2;
  const half = (to - from) / 2;
  const tiers: [deep: number, wide: number, low: number, high: number][] = [[10, 1, 0, 6], [7, 0.7, 6, 9], [3, 0.45, 9, PEAK]];
  tiers.forEach(([deep, wide, low, high], n) => {
    const d: [number, number] = [Math.max(CLEAR, SUMMIT - deep), SUMMIT + deep];
    const a: [number, number] = [summit - half * wide, summit + half * wide];
    block(kit, exit, d, a, [G + low, G + high], n === 2 ? ROCK : EARTH, n === 2 ? ROCK : GRASS);
    stops(kit, exit, d, a, G + high);
  });
}

export const railway: Theme = {
  mood: [0x98a2ae, 0xdfe6f0, 1.6, 0x5c564e],
  weather: 'rain',
  landmarks: SUMMITS.map(({ x, z }) => ({ x, z, top: G + PEAK })),
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    const column = Math.floor(x);
    if (z < 0 || z >= MAP_D) {
      // The river and the embankments run on to the north and the south.
      if (column >= RIVER[0] && column <= RIVER[1]) return { kind: Block.Water, h: G - 1 };
      if (column === RIVER[0] - 1 || column === RIVER[1] + 1) return { kind: Block.Sand, h: G };
      if (column >= CROSS_LANES[0] && column <= CROSS_LANES[1]) return { kind: Block.Stone, h: G };
      const rise = embankmentAt(column);
      if (rise > 0) return { kind: Block.Stone, h: G + rise };
    } else if (z >= MAIN_LANES[0] && z < MAIN_LANES[1] + 1) return { kind: Block.Stone, h: G };
    if (taken(x, z)) return { kind: Block.Grass, h: G };
    const fromRiver = Math.abs(x - middle(RIVER));
    return { kind: Block.Grass, h: G + hills(x, z, d, noise, 2.5) * ramp(fromRiver, 8, 18) };
  },
  dress(kit) {
    for (const exit of EXITS) tunnel(kit, exit);
    // Telegraph poles along the line between the starts, beyond the hills over it.
    for (let d = SUMMIT + 16; d < 96; d += 12) {
      for (const exit of EXITS.slice(0, 2)) {
        const { x, z } = at(exit, d, 3.5);
        if (!kit.fine && d > 48) continue;
        const y = kit.ground(x, z);
        slab(kit, x, z, y, y + 6, 0.125, 0.125, POLE);
        slab(kit, x, z, y + 5.25, y + 5.5, 0.125, 1, POLE, POLE, true);
      }
    }
    for (const [x, z] of [[-42, -30], [MAP_W + 22, MAP_D + 12], [-34, MAP_D + 24]]) {
      shed(kit, x, x + 12, z, z + 8, 4, kit.fine ? SHEET : SHEET_TILE, RUST);
      // A few drums beside each.
      for (let n = 0; kit.fine && n < 3; n++) slab(kit, x + 13, z + 1 + n * 1.5, G, G + 1, 0.5, 0.5, TYRE);
    }
    if (kit.fine) {
      scatter(kit, 4, 2, CLEAR + 6, 20, (x, z, _d, r) => {
        if (taken(x, z)) return;
        const y = kit.ground(x, z);
        const half = r < 0.5 ? 0.25 : 0.375;
        const look = r < 0.15 ? LEAVES[1][0] : SHRUBS[Math.floor(r * SHRUBS.length)];
        kit.box(x - half, x + half, y - 0.25, y + (r < 0.4 ? 0.25 : 0.5), z - half, z + half, look);
      });
    }
    trees(kit, 8, 0.45, 21, (x, z) => !taken(x, z) && outBy(x, z) > CLEAR);
  },
};
