// Shanghai at night: the river across the field and on past it, the tall towers of the new bank behind the top one, the old city's
// roofs behind the bottom one. The ferry and the barges lie moored out on the river: they are part of the picture only.
import { Block, MAP_D, MAP_W } from '../../contract';
import { FALLEN, PEARL, PROMENADES, RIVER as WATER } from '../../sim/maps/shanghai';
import { KIT, placed, stamp } from '../kit';
import { type Part, Parts } from '../kit/model';
import { LANDMARKS } from '../kit/landmarks';
import { G, type Kit, ringRoad, town, townhouses } from '../outskirts';
import { skin } from '../skins';
import { Tile } from '../textures';
import { clearOf, skyline, slab, solid, type Theme } from './parts';

/** The river runs across, from and to, at the rows of the field's own water. */
export const RIVER = { z0: WATER[0], z1: WATER[1] + 1 } as const;
const PROMENADE = PROMENADES[0][1] + 1 - PROMENADES[0][0];
/** Behind the new bank: the tower that turns as it climbs, and the one with a window through its top. */
export const TWIST = { x: 20, z: -32 } as const;
export const OPENER = { x: 46, z: -30 } as const;
/** Where a ferry at its mooring and moored barges lie, along the banks: down the middle of the river go those of the match. */
export const FERRY = { x: -12, z: 16.5 } as const;
export const BARGES = [MAP_W + 10, MAP_W + 22, MAP_W + 34] as const;

const GLASS = skin(0x9ab8c8, 0);
const DEEP = skin(0x7a9cb0, 0);
const LAMP = skin(0xffe2a0, 0);
const NEON = skin(0x6ad8ff, 0);
const POLE = skin(0x2a2c30, 1);
const HULL = skin(0x5a4038, 1);
const BOXES = [skin(0xb4552d, 1), skin(0x4c7d4a, 1), skin(0x3a6a9c, 1)];
const TOWERS = [skin(0xffffff, 0, Tile.Glass), skin(0xd0e0ec, 0, Tile.Glass), skin(0xe0dcd0, 0, Tile.Deco)];

/** A supertall tower that turns as it climbs: every step leans a little further round, and is slimmer. */
function twist(kit: Kit): void {
  const { x, z } = TWIST;
  const n = kit.fine ? 14 : 7;
  for (let i = 0; i < n; i++) {
    const f = i / n;
    const half = 4 - f * 1.75;
    const turn = f * Math.PI * 0.9;
    const [y0, y1] = [G + (44 * i) / n, G + (44 * (i + 1)) / n];
    solid(kit, x, z, y0, y1, half, half * 0.8, GLASS, DEEP, true);
    // Its rounded corner travels around the core.
    slab(kit, x + Math.cos(turn) * half * 0.55, z + Math.sin(turn) * half * 0.55, y0, y1, half * 0.6, half * 0.6, DEEP, GLASS, true);
  }
  slab(kit, x + 0.75, z, G + 44, G + 46, 1.25, 1.75, GLASS, DEEP);
  for (let up = 6; kit.fine && up < 44; up += 8) slab(kit, x, z, G + up, G + up + 0.25, 4.25 - up / 26, 3.5 - up / 30, NEON, NEON, true);
}

/** A slim tower, open near its top, with a lit edge under and over the window. */
function opener(kit: Kit): void {
  const { x, z } = OPENER;
  solid(kit, x, z, G, G + 30, 3, 2, DEEP, GLASS);
  for (const s of [-1, 1]) solid(kit, x + s * 2.25, z, G + 30, G + 36, 0.75, 1.5, DEEP);
  solid(kit, x, z, G + 36, G + 38, 3, 1.5, DEEP, GLASS, true);
  for (const up of [29.75, 36]) slab(kit, x, z + 2, G + up, G + up + 0.25, 1.5, 0.125, LAMP, LAMP, true);
}

/** Lamps along both banks, on past the field. */
function lamps(kit: Kit): void {
  for (let x = -40; x < MAP_W + 40; x += 6) {
    if (x > -2 && x < MAP_W + 2) continue;
    for (const z of [RIVER.z0 - 1, RIVER.z1 + 1]) {
      const y = kit.ground(x, z);
      slab(kit, x, z, y, y + 2, 0.0625, 0.0625, POLE);
      slab(kit, x, z, y + 2, y + 2.5, 0.1875, 0.1875, LAMP, LAMP, true);
    }
  }
}

/** The ferry at its mooring, and barges stacked with containers. */
function boats(kit: Kit): void {
  stamp(kit, KIT.riverBoat.build(kit.fine), FERRY.x, FERRY.z);
  for (const [n, x] of BARGES.entries()) {
    const z = n % 2 ? RIVER.z1 - 1.5 : RIVER.z0 + 1.5;
    const y = kit.ground(x, z);
    slab(kit, x, z, y - 0.25, y + 0.75, 4, 1, HULL);
    for (let k = 0; k < (kit.fine ? 3 : 1); k++) slab(kit, x - 2 + k * 2, z, y + 0.75, y + 1.75 + (k % 2), 0.875, 0.75, BOXES[(n + k) % 3]);
    kit.stops(x - 4, x + 4, z - 1, z + 1, y + 0.75, Block.Wood);
  }
}

/** The colours of the Pearl Tower at night: brighter than those of the kit, which the dim moon leaves nearly black. */
const PINK = 0xe8609a;
const PALE = 0xe4e8f0;
const GLOW = 0xfff0c0;
const ROSE = 0xffa8cc;
const CYAN = 0x8ae8ff;
/** The shaded sides of the fallen sphere, and the grey of the rings about the fallen shafts. */
const SHADE = 0xa83c6c;
const RING = 0x8a9098;
/** How thick the lit seams on its roof are. */
const SEAM = 0.0625;

/** Lit bands round the spheres and lit edges up the legs and the shafts of the standing tower, about its middle. */
function lights(fine: boolean): Part[] {
  const parts = new Parts();
  /** A ring of light on the four faces of a layer of a sphere, `half` wide. */
  const ring = (y: number, half: number, color: number) => {
    const out = half + 0.0625;
    for (const [w, d] of fine ? [[out, half * 0.625], [half * 0.625, out]] : [[half, half]]) parts.slab(0, 0, y, y + 0.1875, w, d, color, color, 'lit');
  };
  ring(5.8125, 1.75, ROSE);
  ring(7.4375, 1.75, GLOW);
  ring(11.9375, 1.375, ROSE);
  ring(14.4375, 0.5, GLOW);
  // Up the middle shaft and the mast, and up each leg.
  for (const [x, z] of fine ? [[-0.5, -0.375], [0.5, -0.375], [0, 0.5]] : [[0, 0]]) {
    parts.slab(x, z, 9, 11, fine ? 0.0625 : 0.5625, 0.25, CYAN, CYAN, 'lit');
  }
  parts.slab(0, 0, 14.875, 16, 0.125, 0.125, GLOW, GLOW, 'lit');
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    for (const [y0, y1, at] of [[0, 1.75, 1.8125], [1.75, 3.5, 1.4375], [3.5, 4.75, 1.0625]]) parts.slab(x * at, z * (at + 0.1875), y0, y1, 0.0625, 0.0625, CYAN, CYAN, 'lit');
  }
  return parts.list;
}

function tower(fine: boolean): Part[] {
  const { pearl } = LANDMARKS.pearlTower;
  const built = KIT.pearlTower.build(fine).parts;
  const bright = new Parts();
  for (const p of built) {
    const is = p.side === skin(pearl, 1) ? PINK : p.side === skin(LANDMARKS.pearlTower.concrete, 1) ? PALE : null;
    if (is === null) bright.list.push(p);
    else bright.box(p.x0, p.x1, p.y0, p.y1, p.z0, p.z1, is, is, p.tag);
  }
  return [...bright.list, ...lights(fine)];
}

/** The great sphere where it came to lie, squashed into the four by two cells of the rules: stepped round, a lit band about it. */
function sphere(fine: boolean): Part[] {
  const [[x0, x1, z0, z1], high] = [FALLEN[0][0], FALLEN[0][1]];
  const [x, z] = [(x0 + x1 + 1) / 2, (z0 + z1 + 1) / 2];
  const parts = new Parts();
  const [dark, light] = [SHADE, PINK];
  const layers: [number, number, number, number, number][] = [ // y0, y1, half along x, half along z, colour
    [0, 0.5, 1, 0.625, dark], [0.5, 1.25, 1.5, 0.875, dark], [1.25, 2.75, 2, 0.9375, light], [2.75, 3.5, 1.5, 0.8125, light], [3.5, high - SEAM, 1, 0.625, ROSE],
  ];
  for (const [y0, y1, w, d, color] of layers) parts.slab(x, z, y0, y1, w, d, color, color, 'pearl');
  // Windows along both sides, and lit seams on the steps and over the top, which show from high above.
  for (const at of fine ? [-1.25, 0, 1.25] : [0]) parts.slab(x + at, z, 1.875, 2.125, 0.25, 1, GLOW, GLOW, 'lit');
  for (const s of [-1, 1]) parts.box(x + s * 1.75 - 0.0625, x + s * 1.75 + 0.0625, 2.75, 2.8125, z - 0.75, z + 0.75, ROSE, ROSE, 'lit');
  // The top of the roof: the lit seams and what is left of the roof around them, side by side, so that no two faces lie in one another.
  const roof = (ax: number, bx: number, az: number, bz: number, color: number, tag: string) => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      parts.box(x + Math.min(sx * ax, sx * bx), x + Math.max(sx * ax, sx * bx), high - SEAM, high, z + Math.min(sz * az, sz * bz), z + Math.max(sz * az, sz * bz), color, color, tag);
    }
  };
  roof(0, 0.125, 0, 0.625, GLOW, 'lit');
  if (fine) {
    roof(0.125, 0.875, 0, 0.0625, GLOW, 'lit');
    roof(0.125, 0.875, 0.0625, 0.625, ROSE, 'pearl');
    roof(0.875, 1, 0, 0.625, ROSE, 'pearl');
  } else roof(0.125, 1, 0, 0.625, ROSE, 'pearl');
  return parts.list;
}

/** The shafts where they came to lie: three round columns along the bank, two below and one on them, rings about them and the small sphere at the end. */
function shafts(fine: boolean): Part[] {
  const [[x0, x1, z0, z1], high] = [FALLEN[1][0], FALLEN[1][1]];
  const [end, z] = [x1 + 1, (z0 + z1 + 1) / 2];
  const parts = new Parts();
  const half = high / 2;
  /** A column along x, round in section. */
  const column = (at: number, y: number, wide: number, color: number) => {
    parts.box(x0, end - 1.25, y + 0.1875, y + half - 0.1875, at - wide, at + wide, color, color, 'shaft');
    parts.box(x0, end - 1.25, y, y + half, at - wide + 0.1875, at + wide - 0.1875, color, color, 'shaft');
  };
  column(z - 0.5625, 0, 0.4375, PALE);
  column(z + 0.5625, 0, 0.4375, PALE);
  column(z, half, 0.5, PALE);
  parts.box(x0 + 0.25, end - 1.75, high - 0.0625, high, z - 0.0625, z + 0.0625, CYAN, CYAN, 'lit');
  for (const at of fine ? [x0 + 0.5, x0 + 2] : [x0 + 1]) parts.box(at, at + 0.25, 0, half + 0.0625, z - 1, z + 1, RING, RING, 'shaft');
  // The upper sphere, at the far end.
  parts.box(end - 1.5, end, 0.5, half + 0.5, z - 1, z + 1, PINK, PINK, 'pearl');
  parts.box(end - 1.25, end - 0.25, 0, high, z - 0.625, z + 0.625, PINK, ROSE, 'pearl');
  parts.box(end - 1.5, end, 1.375, 1.625, z - 1, z + 1, GLOW, GLOW, 'lit');
  return parts.list;
}

const streets = town((x) => x >= 16 && x < 48 && Math.floor(x) % 10 === 0);
/** The river and its embankments, on past both sides of the field. */
const WATERFRONT = [-300, 400, RIVER.z0 - PROMENADE, RIVER.z1 + PROMENADE] as const;
const north = clearOf(WATERFRONT, [-300, 400, RIVER.z0, 400]);
const south = clearOf(WATERFRONT, [-300, 400, -300, RIVER.z1]);

export const shanghai: Theme = {
  // A dim moon and a blue light from the sky: the stone banks are pale and would else look as by day from above.
  mood: [0x1a2040, 0x8494d8, 0.7, 0x343458],
  skylight: 0x6a74b0,
  shells: [{
    area: PEARL,
    rises: true, // the slab ends at the lower sphere
    parts: (fine) => placed(tower(fine), (PEARL[0] + PEARL[1] + 1) / 2, G, (PEARL[2] + PEARL[3] + 1) / 2),
  }],
  toppled: [
    { area: FALLEN[0][0], kind: FALLEN[0][2], core: SHADE, parts: sphere },
    { area: FALLEN[1][0], kind: FALLEN[1][2], core: RING, parts: shafts },
  ],
  lowLight: 1.9,
  weather: 'clear',
  sky: 'haze',
  landmarks: [{ ...TWIST, top: G + 46 }, { ...OPENER, top: G + 38 }],
  look: {
    lights: [0xffd27a, 0xff6a8a, 0x6ad8ff, 0xfff2cc],
    walls: { [Block.Concrete]: [0xc8b898, 0xbcae94, 0xd0c4a8] },
    roofs: [0x8a5a48, 0x9a6a50, 0x6c6460], plain: true,
    // The old cars: what of metal is low on this map.
    low: { [Block.Metal]: { body: 0x2f3a44, band: 0x9ab8c8, top: [0x2f3a44, 0x262e36] } },
  },
  land(x, z, d, edge, noise) {
    if (d < 1) return edge;
    if (z >= RIVER.z0 && z < RIVER.z1) return { kind: Block.Water, h: G - 1 };
    if (z >= WATERFRONT[2] && z < WATERFRONT[3]) return { kind: Block.Stone, h: G };
    return streets(x, z, d, edge, noise);
  },
  dress(kit) {
    twist(kit);
    opener(kit);
    skyline(kit, -30, -40, 14, 9, 12, 26, TOWERS, 160);
    if (kit.fine) skyline(kit, -26, -58, 14, 9, 16, 32, TOWERS, 161);
    townhouses(kit, 6, 12, [0, 1, 1], { free: north });
    townhouses(kit, 2, 3, [1], { walls: [0xc8b898, 0xa86a50, 0xb8b0a0], free: south });
    ringRoad(kit, { free: clearOf(WATERFRONT) });
    lamps(kit);
    boats(kit);
  },
};
