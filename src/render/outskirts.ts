// What lies around each map: how the ground goes on beyond the border, and the plain scenery on it.
// Every choice comes from the noise in Land, which is seeded by the map, so a match always looks the same.
// Nothing taller than a fence stands within CLEAR blocks of the border: the camera behind a gun at the
// edge of the map is there.
import { Block, MAP_D, MAP_W } from '../contract';
import type { FirstMaps } from '../sim/maps';
import { OPEN_GROUND } from '../sim/terrain';
import { outBy } from './beyond';
import { type Skin, skin, SNOW_CAP, waves } from './skins';
import { Tile } from './textures';

/** Ground of a place: its kind and height in blocks, a multiple of a quarter. */
export interface Spot { kind: Block; h: number }

export interface Land {
  /** For the voxel terrain; the plain one gets far less. */
  fine: boolean;
  seed: number;
  /** Snow lies on the ground, the roofs and the trees. */
  snow: boolean;
  /** Noise in [0, 1) per whole position. */
  chance(x: number, z: number, salt: number): number;
}

/** What scenery is made with. Sizes are multiples of 1/16 block. */
export interface Kit extends Land {
  /** Height of the ground or water at a point, without scenery. */
  ground(x: number, z: number): number;
  box(
    x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, side: Skin, roof?: Skin, bottom?: boolean,
  ): void;
  flat(x0: number, x1: number, y: number, z0: number, z1: number, look: Skin): void;
  /** Shots come down on this footprint at `top`. */
  stops(x0: number, x1: number, z0: number, z1: number, top: number, kind: Block): void;
}

export interface Outskirts {
  /** The ground at a point `d` blocks past the border; `edge` is the map's own ground next to it. */
  land(x: number, z: number, d: number, edge: Spot, noise: Land): Spot;
  dress(kit: Kit): void;
}

/** Nothing tall stands closer to the border than this. */
export const CLEAR = 16;
/** Scenery ends here: from the border the fog has swallowed it. */
export const FAR = 100;
const FAR_LOW = 64;
/** Beyond this distance the ground is level. */
const LEVEL = 160;
export const G = OPEN_GROUND;

export const mod = (v: number, n: number) => ((v % n) + n) % n;
/** 0 up to `from`, 1 from `to` on. */
export const ramp = (v: number, from: number, to: number) => Math.max(0, Math.min(1, (v - from) / (to - from)));
export const quarter = (v: number) => Math.round(v * 4) / 4;

/** Rise of open country: low hills, and a higher ridge far off. */
export function hills(x: number, z: number, d: number, noise: Land, amount: number, from = CLEAR): number {
  if (d <= from || d > LEVEL) return 0;
  const low = ramp(d, from, from + 24) * waves(x, z, 18, 200 + noise.seed) * amount;
  const ridge = ramp(d, 48, 90) * ramp(waves(x, z, 44, 201 + noise.seed), 0.35, 0.9) * 9;
  // Taller steps where the fog leaves little of them.
  const step = (noise.fine ? 0.5 : 1) * (d > 48 ? 2 : 1);
  return Math.round((low + ridge) / step) * step;
}

// ---------- scenery shared by the maps ----------

/** Calls `make` at a random place of every `step` by `step` square between two distances from the border. */
export function scatter(
  kit: Kit, step: number, from: number, to: number, salt: number,
  make: (x: number, z: number, d: number, r: number) => void,
): void {
  const end = kit.fine ? to : Math.min(to, FAR_LOW);
  for (let j = Math.floor(-end / step); j * step < MAP_D + end; j++) {
    for (let i = Math.floor(-end / step); i * step < MAP_W + end; i++) {
      const x = quarter((i + 0.2 + kit.chance(i, j, salt) * 0.6) * step);
      const z = quarter((j + 0.2 + kit.chance(i, j, salt + 1) * 0.6) * step);
      const d = outBy(x, z);
      if (d >= from && d < end) make(x, z, d, kit.chance(i, j, salt + 2));
    }
  }
}

export const LEAVES = [[0x3c7c34, 0x4f9440], [0x5a8f34, 0x73a844], [0x2c6a42, 0x3a7f4e], [0x2f7040, 0x46884a]]
  .map((set) => set.map((c) => skin(c, 2)));
const LEAF_TILE = skin(0xf0f0f0, 0, Tile.Leaf);
export const BARK = skin(0x6a4628, 2);

/** A tree in steps like those on the map; plainer the farther off it is. */
export function tree(kit: Kit, x: number, z: number, d: number, r: number): void {
  const y = kit.ground(x, z);
  const conical = r * 7 % 1 < 0.45;
  const tall = quarter(4 + (r * 31 % 1) * 3.5 + (d > 40 ? 1 : 0));
  const [dark, light] = kit.fine ? LEAVES[(conical ? 2 : 0) + (r * 13 % 1 < 0.5 ? 0 : 1)] : [LEAF_TILE, LEAF_TILE];
  const far = !kit.fine || d > 30;
  const foot = y + quarter(tall * (conical ? 0.22 : 0.34));
  const crown = y + tall - foot;
  const tiers = far ? [[0, 0.6, 1], [0.6, 1, 0.55]]
    : conical ? [[0, 0.36, 1], [0.36, 0.7, 0.68], [0.7, 1, 0.34]] : [[0, 0.3, 0.72], [0.3, 0.75, 1], [0.75, 1, 0.6]];
  const wide = quarter(1 + tall * 0.14);
  if (!far) kit.box(x - 0.25, x + 0.25, y, foot, z - 0.25, z + 0.25, BARK);
  tiers.forEach(([from, to, w], n) => {
    const half = Math.max(0.25, quarter(wide * w));
    // Far trees stand on their crowns: the trunks would not be seen.
    const low = far && n === 0 ? y : foot + quarter(crown * from);
    kit.box(x - half, x + half, low, foot + quarter(crown * to), z - half, z + half, n === 1 ? light : dark, kit.snow ? SNOW_CAP : light, !far && n === 0);
  });
  kit.stops(x - wide, x + wide, z - wide, z + wide, y + tall, Block.Leaf);
}

export function trees(kit: Kit, step: number, share: number, salt: number, fits: (x: number, z: number) => boolean = () => true): void {
  scatter(kit, kit.fine ? step : step * 2, CLEAR + 3, FAR, salt, (x, z, d, r) => {
    if (r < share && fits(x, z)) tree(kit, x, z, d, r / share);
  });
}

/** Knee-high growth and stones in the strip along the border that is kept open. */
export function undergrowth(kit: Kit, step: number, looks: Skin[], salt: number): void {
  if (!kit.fine) return;
  scatter(kit, step, 2, CLEAR + 6, salt, (x, z, _d, r) => {
    const y = kit.ground(x, z);
    const half = r < 0.5 ? 0.25 : 0.375;
    kit.box(x - half, x + half, y - 0.25, y + (r < 0.4 ? 0.25 : 0.5), z - half, z + half, looks[Math.floor(r * looks.length)]);
  });
}

const FACADES: [Tile, number[], Block][] = [
  [Tile.Brownstone, [0xffffff, 0xe4c8b4, 0xcfc8c4], Block.Brick],
  [Tile.Deco, [0xffffff, 0xe8e0d0, 0xd0ccc8], Block.Concrete],
  [Tile.Glass, [0xffffff, 0xd8e8f0, 0xc4d4e0], Block.Metal],
];
const ROOF = skin(0xe6ded4, 1, Tile.Roof);
const HUT = skin(0x9a7564, 1);
const TANK = skin(0xa0744a, 3);

/** A plain house block or tower with painted windows; `style` as in FACADES. */
export function building(
  kit: Kit, x0: number, x1: number, z0: number, z1: number, storeys: number, style: number, r: number, walls: readonly number[] = [],
): void {
  const [tile, tones, kind] = FACADES[style];
  // Own colours go on a pale facade.
  const wall = walls.length === 0 ? skin(tones[Math.floor(r * 3)], 0, tile)
    : skin(walls[Math.floor(r * walls.length)], 0, style === 0 ? Tile.Deco : tile);
  const top = G + storeys;
  const roof = kit.snow ? SNOW_CAP : ROOF;
  // A tall tower is drawn in near its top.
  const step = kit.fine && style === 1 && storeys > 8 && x1 - x0 > 4 && z1 - z0 > 4;
  if (step) {
    kit.box(x0, x1, G, top - 3, z0, z1, wall, roof);
    kit.box(x0 + 1, x1 - 1, top - 3, top, z0 + 1, z1 - 1, wall, roof);
  } else kit.box(x0, x1, G, top, z0, z1, wall, roof);
  kit.stops(x0, x1, z0, z1, top, kind);
  if (!kit.fine || r * 5 % 1 < 0.5 || x1 - x0 < 4 || z1 - z0 < 4) return;
  const [x, z] = [Math.floor(x0 + 1.5), Math.floor(z0 + 1.5)];
  if (style === 0 && walls.length === 0) kit.box(x, x + 1, top, top + 1.75, z, z + 1, TANK);
  else kit.box(x, x + 1.5, top, top + 1, z, z + 1, HUT);
}

const PAINT = [0xb93a32, 0x2c5a94, 0xd8d8d2, 0x3a3d42, 0xc98a2c, 0x2f6f52];
export const TYRE = skin(0x1f2226, 0);
export const GLASS = skin(0x39475a, 0);

/** A parked car or, with `load`, a truck, along x or along z. */
export function car(kit: Kit, x: number, z: number, alongX: boolean, r: number, load = false): void {
  const y = kit.ground(x, z);
  const paint = skin(PAINT[Math.floor(r * PAINT.length)], 0);
  const part = (a0: number, a1: number, y0: number, y1: number, half: number, side: Skin, roof = side) => {
    if (alongX) kit.box(x + a0, x + a1, y + y0, y + y1, z - half, z + half, side, roof);
    else kit.box(x - half, x + half, y + y0, y + y1, z + a0, z + a1, side, roof);
  };
  if (load) {
    part(-2.5, 1.25, 0, 0.375, 0.625, TYRE);
    part(-2.5, 1.25, 0.375, 2.25, 0.75, skin(0xd8d8d2, 1));
    part(1.375, 2.5, 0, 1.75, 0.6875, paint);
    return;
  }
  part(-1.125, 1.125, 0, 0.1875, 0.4375, TYRE);
  part(-1.25, 1.25, 0.1875, 0.625, 0.5, paint);
  part(-0.75, 0.5, 0.625, 1, 0.4375, GLASS, paint);
}

export const POLE = skin(0x4a4038, 1);
export const STEEL = skin(0x8f979f, 1);
export const CONCRETE = skin(0xb5b3aa, 1);

function lamp(kit: Kit, x: number, z: number, towardX: number): void {
  const y = kit.ground(x, z);
  kit.box(x - 0.0625, x + 0.0625, y, y + 3.5, z - 0.0625, z + 0.0625, STEEL);
  kit.box(Math.min(x, x + towardX), Math.max(x, x + towardX), y + 3.375, y + 3.5, z - 0.125, z + 0.125, STEEL, STEEL, true);
}

/** A long shed with a stepped roof. */
export function shed(kit: Kit, x0: number, x1: number, z0: number, z1: number, walls: number, wall: Skin, roof: Skin): void {
  const y = kit.ground((x0 + x1) / 2, (z0 + z1) / 2);
  kit.box(x0, x1, y - 1, y + walls, z0, z1, wall, roof);
  const alongX = x1 - x0 > z1 - z0;
  const steps = kit.fine ? 3 : 1;
  const span = Math.min(x1 - x0, z1 - z0) / 2;
  for (let n = 1; n <= steps; n++) {
    const inset = quarter((span * n) / (steps + 1));
    const [ix, iz] = alongX ? [0, inset] : [inset, 0];
    kit.box(x0 + ix, x1 - ix, y + walls + (n - 1) * 0.5, y + walls + n * 0.5, z0 + iz, z1 - iz, roof);
  }
  kit.stops(x0, x1, z0, z1, y + walls + 0.5, Block.Metal);
}

const BOXES = [0x9c4a3a, 0x3f6f8a, 0x5b7a4a, 0xb08a3c];

/** Shipping containers, up to three high. */
function containers(kit: Kit, x: number, z: number, high: number, alongX: boolean, r: number): void {
  const y = kit.ground(x, z);
  const [w, d] = alongX ? [3, 1.25] : [1.25, 3];
  for (let n = 0; n < high; n++) {
    const wall = skin(BOXES[Math.floor(r * 4 + n) % 4], 1, kit.fine ? Tile.Plain : Tile.Metal);
    kit.box(x - w, x + w, y + n * 2.5, y + n * 2.5 + 2.4375, z - d, z + d, wall);
  }
  kit.stops(x - w, x + w, z - d, z + d, y + high * 2.5, Block.Metal);
}

// ---------- the towns ----------

/** Side of a block of houses with the street beside it, and of the block alone. */
export const BLOCK = 16;
export const LOT = 12;

/** Position within the pattern of blocks and streets along one axis; it starts at the edge of the open strip. */
function inBlock(v: number, size: number): number {
  if (v < -CLEAR) return mod(-CLEAR - v, BLOCK);
  if (v >= size + CLEAR) return mod(v - size - CLEAR, BLOCK);
  return mod(v + CLEAR, BLOCK);
}

/** Streets of the open strip run on from those of the map; around it goes a ring road, then come the blocks. */
export function town(streets: (x: number) => boolean): Outskirts['land'] {
  return (x, z, d, edge) => {
    if (d < 1) return edge;
    if (d >= CLEAR) {
      const street = inBlock(x, MAP_W) >= LOT || inBlock(z, MAP_D) >= LOT;
      return { kind: street ? Block.Road : Block.Concrete, h: G };
    }
    if (d >= CLEAR - 4) return { kind: Block.Road, h: G };
    if (d >= CLEAR - 5) return { kind: Block.Concrete, h: G };
    if (edge.kind === Block.Grass || x < 0 || x >= MAP_W) return edge;
    return { kind: streets(x) ? Block.Road : Block.Concrete, h: G };
  };
}

/** What a town differs in from New York: wall colours, and where nothing may be built. */
export interface TownLook {
  walls?: readonly number[];
  /** Whether houses, or cars on the ring road, may stand on this area. */
  free?(x0: number, x1: number, z0: number, z1: number): boolean;
}

export function townhouses(kit: Kit, low: number, high: number, styles: number[], look: TownLook = {}): void {
  const reach = kit.fine ? FAR : FAR_LOW;
  // The lower corner of every block, outwards from the open strip on both sides.
  const corners = (size: number) => {
    const list: number[] = [];
    for (let v = -CLEAR; v < size + CLEAR; v += BLOCK) list.push(v);
    for (let d = 0; d < reach - CLEAR; d += BLOCK) list.push(-CLEAR - d - LOT, size + CLEAR + d);
    return list;
  };
  for (const z0 of corners(MAP_D)) {
    for (const x0 of corners(MAP_W)) {
      if (outBy(x0 + LOT / 2, z0 + LOT / 2) < CLEAR) continue;
      const r = kit.chance(x0, z0, 1);
      // The last block beside the open strip may be cut short by the ring of streets.
      const x1 = x0 < MAP_W + CLEAR ? Math.min(x0 + LOT, MAP_W + CLEAR) : x0 + LOT;
      const z1 = z0 < MAP_D + CLEAR ? Math.min(z0 + LOT, MAP_D + CLEAR) : z0 + LOT;
      if (look.free && !look.free(x0, x1, z0, z1)) continue;
      if (r < 0.1 && kit.fine) {
        for (let n = 0; n < 4; n++) {
          tree(kit, x0 + 3 + (n & 1) * 5, Math.min(z1 - 2, z0 + 3 + (n >> 1) * 5), outBy(x0, z0), kit.chance(x0 + n, z0, 2));
        }
        continue;
      }
      const parts = !kit.fine || r > 0.8 ? 1 : 2;
      const across = z1 - z0 >= x1 - x0 && r * 9 % 1 < 0.5;
      for (let n = 0; n < parts; n++) {
        const q = kit.chance(x0 + n, z0, 3);
        const [w, dz] = [(x1 - x0) / parts, (z1 - z0) / parts];
        const [bx0, bx1] = across ? [x0, x1] : [x0 + n * w, x0 + (n + 1) * w];
        const [bz0, bz1] = across ? [z0 + n * dz, z0 + (n + 1) * dz] : [z0, z1];
        const inset = n + 1 < parts && q > 0.6 ? 1 : 0;
        const storeys = low + Math.floor(kit.chance(x0, z0 + n, 4) ** 1.6 * (high - low + 1));
        building(
          kit, bx0 + 1, bx1 - (across || n + 1 === parts ? 1 : inset), bz0 + 1, bz1 - (across && n + 1 < parts ? inset : 1),
          storeys, styles[Math.floor(q * styles.length)], kit.chance(x0 + n, z0 + n, 5), look.walls,
        );
      }
    }
  }
}

export const DASH = skin(0xd9c65a, 0);

/** Lane dashes, lamps and parked cars of the ring road, and shrubs on the grass. */
export function ringRoad(kit: Kit, { free = () => true }: TownLook = {}): void {
  const [near, middle, far] = [CLEAR - 3.25, CLEAR - 2, CLEAR - 0.75];
  if (!kit.fine) return;
  for (const [size, other, alongX] of [[MAP_W, MAP_D, true], [MAP_D, MAP_W, false]] as const) {
    for (const outer of [-middle, other + middle]) {
      const out = outer < 0 ? -1 : 1;
      for (let a = -CLEAR + 4; a < size + CLEAR - 4; a += 2) {
        if (!(alongX ? free(a, a + 1, outer, outer) : free(outer, outer, a, a + 1))) continue;
        if (alongX) kit.flat(a, a + 1.25, G + 0.0625, outer - 0.125, outer + 0.125, DASH);
        else kit.flat(outer - 0.125, outer + 0.125, G + 0.0625, a, a + 1.25, DASH);
      }
      for (let a = -8; a < size + 8; a += 8) {
        if (!(alongX ? free(a - 3, a + 3, outer, outer) : free(outer, outer, a - 3, a + 5))) continue;
        const r = kit.chance(a, outer, 6);
        const lane = outer + out * (r < 0.25 ? near - middle : far - middle);
        if (r < 0.5) car(kit, alongX ? a : lane, alongX ? lane : a, alongX, r * 2, r > 0.42);
        if (!alongX && mod(a, 16) === 0) lamp(kit, outer - out * 2.5, a + 4, out);
      }
    }
  }
  scatter(kit, 6, 2, CLEAR - 6, 7, (x, z, _d, r) => {
    if (r < 0.5 && (x < 0 || x >= MAP_W) && free(x, x, z, z)) kit.box(x - 0.5, x + 0.5, G, G + 0.75, z - 0.5, z + 0.5, LEAVES[0][r < 0.25 ? 0 : 1]);
  });
}

// ---------- open country ----------

const RUIN = skin(0xffffff, 0, Tile.Brick);
const SANDBAG = skin(0xa6905f, 2);
const WIRE = skin(0x5b5a58, 0);
const CHARRED = skin(0x3a2f28, 2);

const battlefield: Outskirts = {
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    // Grass and mud, cell by cell near the map as on it, in patches farther out.
    const size = !noise.fine ? 12 : d < 6 ? 1 : d < CLEAR ? 2 : 8;
    const kind = noise.chance(Math.floor(x / size), Math.floor(z / size), 10) < 0.45 ? Block.Grass : Block.Dirt;
    const rise = hills(x, z, d, noise, 3, 8);
    const square = 13;
    const [i, j] = [Math.floor(x / square), Math.floor(z / square)];
    const reach = 2 + noise.chance(i, j, 11) * 2.5;
    const cx = (i + 0.35 + noise.chance(i, j, 12) * 0.3) * square;
    const cz = (j + 0.35 + noise.chance(i, j, 13) * 0.3) * square;
    if (d >= 3 && d < (noise.fine ? FAR : CLEAR) && Math.hypot(x - cx, z - cz) < reach) return { kind: Block.Scorched, h: G - 1 + rise };
    return { kind, h: G + rise };
  },
  dress(kit) {
    // Rows of wire with gaps in them.
    for (const [size, other, alongX] of [[MAP_W, MAP_D, true], [MAP_D, MAP_W, false]] as const) {
      for (const line of kit.fine ? [-7, other + 7] : []) {
        for (let a = -4; a < size + 4; a += 2) {
          if (kit.chance(a, line, 14) < 0.25) continue;
          const y = alongX ? kit.ground(a, line) : kit.ground(line, a);
          const place = (a0: number, a1: number, y0: number, y1: number, half: number, look: Skin) => (
            alongX ? kit.box(a0, a1, y + y0, y + y1, line - half, line + half, look, look, true)
              : kit.box(line - half, line + half, y + y0, y + y1, a0, a1, look, look, true)
          );
          place(a, a + 0.125, 0, 1, 0.0625, BARK);
          for (const up of [0.375, 0.75]) place(a, a + 2, up, up + 0.0625, 0.0625, WIRE);
        }
      }
    }
    scatter(kit, 11, CLEAR + 4, FAR, 15, (x, z, d, r) => {
      const y = kit.ground(x, z);
      if (r < 0.4) {
        // What is left of a tree.
        const tall = quarter(2 + r * 6);
        kit.box(x - 0.25, x + 0.25, y, y + tall, z - 0.25, z + 0.25, CHARRED);
        if (d < 50) kit.box(x + 0.25, x + 1.25, y + tall - 1, y + tall - 0.75, z - 0.125, z + 0.125, CHARRED, CHARRED, true);
      } else if (r < 0.55) {
        kit.box(x - 2, x + 2, y - 0.5, y + 1, z - 0.5, z + 0.5, SANDBAG);
        kit.box(x - 1.5, x + 1.5, y + 1, y + 1.5, z - 0.25, z + 0.25, SANDBAG);
        kit.stops(x - 2, x + 2, z - 0.5, z + 0.5, y + 1.25, Block.Sand);
      } else if (r < 0.7) {
        // The corner of a house.
        const tall = 3 + Math.floor(r * 40) % 4;
        kit.box(x - 3, x + 3, y - 1, y + tall, z - 3, z - 2.5, RUIN);
        kit.box(x - 3, x - 2.5, y - 1, y + tall - 1.5, z - 2.5, z + 3, RUIN);
        kit.box(x + 1, x + 3, y - 1, y + 0.75, z - 1, z + 1, RUIN);
        kit.stops(x - 3, x + 3, z - 3, z - 2.5, y + tall, Block.Brick);
        kit.stops(x - 3, x - 2.5, z - 2.5, z + 3, y + tall - 1.5, Block.Brick);
      }
    });
  },
};

export const SHRUBS = [LEAVES[0][0], LEAVES[1][1], LEAVES[3][1], skin(0x8b8f94, 2)];
export const SHEET = skin(0x8fa0b2, 1);
const SHEET_TILE = skin(0xffffff, 0, Tile.Metal);
const RUST = skin(0x8a5a40, 1);
const SLEEPER = skin(0x5f442d, 2);
const RAIL = skin(0xb9bec6, 0);
/** First cell of the two tracks; each embankment is 6 wide around it. */
const TRACKS = [23, 39];
const fromTracks = (x: number) => Math.min(...TRACKS.map((t) => Math.abs(x - t - 1)));

const railway: Outskirts = {
  land(x, z, d, edge, noise) {
    if (edge.kind !== Block.Grass) return edge; // the embankments run on to the horizon
    return { kind: Block.Grass, h: G + hills(x, z, d, noise, 2.5) * ramp(fromTracks(x), 4, 14) };
  },
  dress(kit) {
    const bed = G + 2;
    for (const x of TRACKS) {
      for (const [from, to] of [[-300, 0], [MAP_D, MAP_D + 300]]) {
        if (!kit.fine) continue; // painted on the ground there
        kit.box(x + 0.25, x + 0.5, bed - 0.25, bed + 0.25, from, to, RAIL);
        kit.box(x + 1.5, x + 1.75, bed - 0.25, bed + 0.25, from, to, RAIL);
        const near = from < 0 ? -48 : MAP_D;
        for (let z = near; z < near + 48; z++) kit.box(x, x + 2, bed - 0.25, bed, z, z + 0.5, SLEEPER);
      }
    }
    // A goods train waits on each line, on opposite sides of the map.
    TRACKS.forEach((x, n) => {
      const wagons = kit.fine ? 5 : 3;
      for (let k = 0; k < wagons; k++) {
        const z0 = n === 0 ? -34 - k * 9 : MAP_D + 26 + k * 9;
        const wall = [RUST, SHEET, skin(0x5b6b4a, 1)][(k + kit.seed) % 3];
        kit.box(x - 0.25, x + 2.25, bed + 0.25, bed + 0.75, z0 + 0.5, z0 + 7.5, TYRE, TYRE, true);
        kit.box(x - 0.5, x + 2.5, bed + 0.75, bed + 3.25, z0, z0 + 8, wall, ROOF, true);
        kit.stops(x - 0.5, x + 2.5, z0, z0 + 8, bed + 3.25, Block.Metal);
      }
    });
    // Telegraph poles between the lines.
    for (let z = -96; z < MAP_D + 96; z += 12) {
      if (outBy(32, z) < 6 || (!kit.fine && outBy(32, z) > 40)) continue;
      const y = kit.ground(32, z);
      kit.box(31.875, 32.125, y, y + 6, z - 0.125, z + 0.125, POLE);
      kit.box(31, 33, y + 5.25, y + 5.5, z - 0.125, z + 0.125, POLE, POLE, true);
    }
    for (const [x0, z0] of [[-34, 6], [MAP_W + 22, 14], [6, -44]]) {
      shed(kit, x0, x0 + 12, z0, z0 + 8, 4, kit.fine ? SHEET : SHEET_TILE, RUST);
    }
    undergrowth(kit, 4, SHRUBS, 20);
    trees(kit, 8, 0.45, 21, (x) => fromTracks(x) > 6);
  },
};

export const RAILING = skin(0xc9ccd0, 0);
const SIGN = skin(0x2f6f52, 0);
const BOARD = [0xb93a32, 0x2c5a94, 0xe0b64a];
const [DECK0, DECK1] = [15, 25];

const highway: Outskirts = {
  land(x, z, d, edge, noise) {
    // The broken road begins again outside, and runs to the horizon.
    if ((x < -CLEAR || x >= MAP_W + CLEAR) && z >= DECK0 && z < DECK1) {
      return z < DECK0 + 1 || z >= DECK1 - 1 ? { kind: Block.Concrete, h: G + 1 } : { kind: Block.Road, h: G + 2 };
    }
    if (d < 1) return edge;
    return { kind: Block.Grass, h: G + hills(x, z, d, noise, 3) * ramp(Math.abs(z - 20), 7, 18) };
  },
  dress(kit) {
    const deck = G + 2;
    const reach = kit.fine ? 72 : 40;
    for (const side of [-1, 1]) {
      const at = (d: number) => (side < 0 ? -CLEAR - d : MAP_W + CLEAR + d);
      const span = (d0: number, d1: number): [number, number] => (side < 0 ? [at(d1), at(d0)] : [at(d0), at(d1)]);
      const [x0, x1] = span(0, 280);
      for (const z of [DECK0 + 1.125, DECK1 - 1.25]) {
        kit.box(x0, x1, deck + 0.375, deck + 0.625, z, z + 0.125, RAILING, RAILING, true);
        for (let d = 0; kit.fine && d < reach; d += 4) kit.box(...span(d, d + 0.125), deck, deck + 0.375, z, z + 0.125, RAILING);
      }
      for (let d = 0; d < reach; d += 2) kit.flat(...span(d, d + 1.25), deck + 0.0625, 19.5, 19.75, DASH);
      // Lumps of the broken end.
      for (let n = 0; kit.fine && n < 9; n++) {
        const r = kit.chance(n, side, 30);
        const [bx0, bx1] = span(-1 - r * 3, -0.25 - r * 2);
        const z = quarter(15.5 + n);
        kit.box(quarter(bx0), quarter(bx1) + 0.25, G - 0.25, G + 0.25 + quarter(r * 0.75), z, z + 0.75, CONCRETE);
      }
      for (let n = 0; n < (kit.fine ? 9 : 3); n++) {
        const r = kit.chance(n, side, 31);
        car(kit, at(6 + n * 7 + quarter(r * 3)), r < 0.5 ? 17.75 : 21.75, true, r, n % 3 === 1);
      }
      const [g0, g1] = span(34, 34.25);
      for (const z of [14.5, 25.25]) kit.box(g0, g1, G, deck + 5, z, z + 0.25, STEEL);
      kit.box(g0, g1, deck + 4.5, deck + 5, 14.5, 25.5, STEEL, STEEL, true);
      for (const z of [16.5, 20.75]) kit.box(g0 - 0.125, g1 + 0.125, deck + 3.5, deck + 5.25, z, z + 3, SIGN, SIGN, true);
      const [b0, b1] = span(20, 20.25);
      for (const [z, n] of [[2, 0], [32, 1]]) {
        const y = kit.ground(b0, z + 3);
        for (const p of [z + 1, z + 5]) kit.box(b0, b1, y - 1, y + 3, p, p + 0.25, STEEL);
        kit.box(b0 - 0.125, b1 + 0.125, y + 3, y + 6, z, z + 6.25, skin(BOARD[(n + kit.seed) % 3], 0), STEEL, true);
      }
    }
    undergrowth(kit, 4, SHRUBS, 32);
    trees(kit, 8, 0.4, 33, (x, z) => (x >= -CLEAR && x < MAP_W + CLEAR) || z < DECK0 - 4 || z > DECK1 + 4);
  },
};

const FERNS = [LEAVES[0][0], LEAVES[1][0], LEAVES[1][1], LEAVES[3][1], BARK];

const forest: Outskirts = {
  land(x, z, d, edge, noise) {
    return d < 1 ? edge : { kind: Block.Grass, h: G + hills(x, z, d, noise, 3.5) };
  },
  dress(kit) {
    undergrowth(kit, 3, FERNS, 40);
    trees(kit, 5.5, 0.55, 41);
  },
};

const warehouse: Outskirts = {
  land(_x, _z, d, edge) {
    if (d < 1) return edge;
    return { kind: d >= CLEAR - 4 && d < CLEAR ? Block.Road : Block.Concrete, h: G };
  },
  dress(kit) {
    ringRoad(kit);
    // Halls and stacks of containers, one or the other to a yard.
    const [wide, deep] = [24, 20];
    const reach = kit.fine ? 92 : 48;
    for (let z0 = -CLEAR - deep * 4; z0 < MAP_D + reach; z0 += deep) {
      for (let x0 = -CLEAR - wide * 4; x0 < MAP_W + reach; x0 += wide) {
        const [cx, cz] = [x0 + wide / 2, z0 + deep / 2];
        const d = outBy(cx, cz);
        const inside = x0 < MAP_W + CLEAR && x0 + wide > -CLEAR && z0 < MAP_D + CLEAR && z0 + deep > -CLEAR;
        if (inside || d > reach) continue;
        const r = kit.chance(x0, z0, 50);
        if (r < 0.55) {
          const walls = 4 + Math.floor(r * 100) % 4;
          shed(kit, x0 + 2, x0 + 20, z0 + 3, z0 + 15, walls, kit.fine ? SHEET : SHEET_TILE, r < 0.25 ? RUST : skin(0x74859a, 1));
          const y = kit.ground(cx, cz);
          for (let n = 0; kit.fine && d < 60 && n < 3; n++) {
            // Loading doors on both long sides.
            for (const z of [z0 + 2.9375, z0 + 15]) kit.box(x0 + 4 + n * 5, x0 + 7 + n * 5, y, y + 3, z, z + 0.0625, skin(0x4b5866, 2));
          }
          continue;
        }
        if (r > 0.94) {
          kit.box(cx - 1, cx + 1, G, G + 16, cz - 1, cz + 1, skin(0xe8c8b8, 0, Tile.Brick));
          kit.stops(cx - 1, cx + 1, cz - 1, cz + 1, G + 16, Block.Brick);
        }
        for (let n = 0; n < (kit.fine ? 6 : 2); n++) {
          const q = kit.chance(x0 + n, z0, 51);
          if (q < 0.8) containers(kit, x0 + 5 + (n % 2) * 9, z0 + 4 + (n >> 1) * 5, 1 + Math.floor(q * 3.7), true, q);
        }
      }
    }
  },
};

export const PLANKS = skin(0xa57443, 2);
const PILE = skin(0x5f4329, 3);
const PLASTER = skin(0xe4dcc8, 1);
const THATCH = skin(0x9a4a36, 2);

const river: Outskirts = {
  land(x, z, d, edge, noise) {
    if (d < 1 || edge.kind !== Block.Grass) return edge; // water and banks run on
    return { kind: Block.Grass, h: G + hills(x, z, d, noise, 3) * ramp(Math.abs(x - 32), 7, 18) };
  },
  dress(kit) {
    // A wooden bridge upstream and one downstream, off the map.
    for (const z of [-30, MAP_D + 26]) {
      kit.box(27, 37, G, G + 0.25, z, z + 4, PLANKS, PLANKS, true);
      for (const zr of [z, z + 3.875]) kit.box(27, 37, G + 0.75, G + 0.875, zr, zr + 0.125, PILE, PILE, true);
      for (let x = 27; x <= 36; x += 3) {
        for (const zp of [z, z + 3.75]) kit.box(x, x + 0.25, 1, G + 1, zp, zp + 0.25, PILE);
      }
      kit.stops(27, 37, z, z + 4, G + 0.25, Block.Wood);
    }
    // Reeds along the banks.
    for (let n = 0; kit.fine && n < 80; n++) {
      const r = kit.chance(n, 0, 60);
      const z = quarter(n % 2 === 0 ? -2 - r * 60 : MAP_D + 2 + r * 60);
      const x = kit.chance(n, 1, 60) < 0.5 ? 28.75 : 35.25;
      kit.box(x - 0.125, x + 0.125, G - 0.25, G + 0.5 + quarter(r), z, z + 0.25, LEAVES[1][n % 2]);
    }
    for (const [x, z] of [[8, -34], [48, -46], [46, MAP_D + 30], [-34, 12], [MAP_W + 26, 24]]) {
      shed(kit, x, x + 7, z, z + 5, 2.5, PLASTER, THATCH);
    }
    undergrowth(kit, 4, SHRUBS, 61);
    trees(kit, 7, 0.5, 62, (x) => Math.abs(x - 32) > 8);
  },
};

export const SAIL = skin(0xf4f1e4, 0);
const HULL = skin(0x6b3a26, 1);
const PALM = skin(0x4f9440, 2);
const HUTS = [0x3d86cc, 0xe0b64a, 0xd8534a, 0xf4f1e4];
/** Middle of the island, and its size. */
const ISLET = { x: 14, z: MAP_D + 58, reach: 11 };

export function palm(kit: Kit, x: number, z: number, r: number): void {
  const y = kit.ground(x, z);
  const tall = quarter(4 + r * 2);
  kit.box(x - 0.125, x + 0.125, y, y + tall, z - 0.125, z + 0.125, BARK);
  kit.box(x - 1.75, x + 1.75, y + tall, y + tall + 0.25, z - 0.375, z + 0.375, PALM, PALM, true);
  kit.box(x - 0.375, x + 0.375, y + tall, y + tall + 0.25, z - 1.75, z + 1.75, PALM, PALM, true);
  kit.box(x - 0.5, x + 0.5, y + tall + 0.25, y + tall + 0.5, z - 0.5, z + 0.5, LEAVES[0][0]);
}

const beach: Outskirts = {
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    const isle = Math.hypot(x - ISLET.x, z - ISLET.z) / ISLET.reach;
    if (isle < 1) return { kind: isle < 0.6 ? Block.Grass : Block.Sand, h: isle < 0.6 ? G : G - 1 };
    if (z >= 26) return edge; // shore and sea go on to both sides and to the horizon
    // Dunes behind the beach.
    const back = z < 0 ? ramp(-z, 5, 24) : ramp(d, CLEAR, 40) * ramp(26 - z, 0, 14);
    const dune = d > LEVEL ? 0 : back * waves(x, z, 13, 70 + noise.seed) * 5;
    const h = G + (noise.fine ? Math.round(dune * 2) / 2 : Math.round(dune));
    if (z >= 0) return { kind: edge.kind, h };
    return { kind: ramp(-z, 2, 14) * waves(x, z, 8, 71 + noise.seed) > 0.4 ? Block.Sand : Block.Grass, h };
  },
  dress(kit) {
    for (let n = 0; n < (kit.fine ? 9 : 3); n++) {
      const x = quarter(-40 + n * 18 + kit.chance(n, 0, 72) * 8);
      const z = quarter(MAP_D + 24 + kit.chance(n, 1, 72) * 50);
      if (Math.hypot(x - ISLET.x, z - ISLET.z) < ISLET.reach + 5) continue;
      const y = kit.ground(x, z);
      kit.box(x - 2, x + 2, y - 0.25, y + 0.5, z - 0.625, z + 0.625, HULL, PLANKS);
      kit.box(x - 0.0625, x + 0.0625, y + 0.5, y + 5, z - 0.0625, z + 0.0625, BARK);
      for (let k = 0; k < 4; k++) kit.box(x + 0.125, x + 2 - k * 0.5, y + 1 + k, y + 2 + k, z - 0.0625, z + 0.0625, SAIL, SAIL, true);
      kit.stops(x - 2, x + 2, z - 0.625, z + 0.625, y + 0.5, Block.Wood);
    }
    for (let n = 0; n < 4; n++) palm(kit, ISLET.x - 4 + n * 2.5, ISLET.z - 2 + (n & 1) * 4, kit.chance(n, 2, 72));
    // Bathing huts in a row on both sides, behind the beach.
    for (let n = 0; n < (kit.fine ? 12 : 4); n++) {
      const x = n % 2 === 0 ? -CLEAR - 4 - n * 2 : MAP_W + CLEAR + 2 + n * 2;
      const y = kit.ground(x + 1, 21);
      const wall = skin(HUTS[(n >> 1) % 4], 1);
      kit.box(x, x + 2, y - 1, y + 2, 20, 22, wall, SAIL);
      kit.box(x + 0.5, x + 1.5, y + 2, y + 2.5, 20, 22, wall, SAIL);
      kit.stops(x, x + 2, 20, 22, y + 2.25, Block.Wood);
    }
    scatter(kit, 9, CLEAR + 1, FAR, 73, (x, z, _d, r) => {
      if (r < 0.4 && z < 17) palm(kit, x, z, r);
    });
    if (!kit.fine) return;
    scatter(kit, 4, 3, 60, 74, (x, z, _d, r) => {
      const y = kit.ground(x, z);
      if (z < 18 && r < 0.6) kit.box(x - 0.25, x + 0.25, y - 0.25, y + 0.5, z - 0.25, z + 0.25, r < 0.3 ? skin(0x93b355, 2) : skin(0xb8b06a, 2));
    });
  },
};

/** Of the first nine maps but New York's two; the others have theirs in themes/. */
export const OUTSKIRTS: Record<Exclude<FirstMaps, 'city' | 'downtown'>, Outskirts> = {
  battlefield, railway, highway, forest, warehouse, river, beach,
};
