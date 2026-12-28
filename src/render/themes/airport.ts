// The airport on a clear day: the runway goes on past both ends, with the tower, the radar, sheds, aircraft that wait
// outside of the fence and helicopters that hover far off. All of this is picture only.
import { Block, MAP_D, MAP_W } from '../../contract';
import { HELICOPTER, HELICOPTER_WRECK, JET, JET_WRECK, RUNWAY } from '../../sim/maps/airport';
import { KIT } from '../kit';
import { allParts, type Model } from '../kit/model';
import { stamp } from '../kit/place';
import { CLEAR, G, type Kit, shed, STEEL, trees } from '../outskirts';
import { skin } from '../skins';
import { slab, solid, steps, type Theme } from './parts';

const TOWER = { x: 24, z: MAP_D + 22 };
const RADAR = { x: 47, z: -21 };
const WHITE = skin(0xe6e8e6, 1);
const PANE = skin(0x2f5568, 0);
const RED = skin(0xc8452e, 0);
const SHEET = skin(0x9fb0c0, 1);
const LINE = skin(0xe8e8e2, 0);
/** The runway, from its first edge to its last. */
const [NEAR, FAR_SIDE] = [RUNWAY[0], RUNWAY[1] + 1];
/** Where the helicopters hover, well away from the field, and how high. */
const HOVERING = [{ x: 8, z: -24, up: 9 }, { x: 34, z: -30, up: 12 }, { x: MAP_W + 26, z: 6, up: 10 }] as const;

function tower({ x, z }: { x: number; z: number }, kit: Kit): void {
  const y = kit.ground(x, z);
  steps(kit, x, z, y, [[4, 3.5], [19, 1.5], [20.5, 2.5]], WHITE);
  solid(kit, x, z, y + 20.5, y + 23, 3.25, 3.25, PANE, WHITE);
  solid(kit, x, z, y + 23, y + 23.75, 3.625, 3.625, WHITE, WHITE, true);
  slab(kit, x, z, y + 23.75, y + 28, 0.125, 0.125, RED);
}

/** A dish on a red and white frame, turned towards the runway. */
function radar(kit: Kit): void {
  const { x, z } = RADAR;
  const y = kit.ground(x, z);
  for (let n = 0; n < 6; n++) solid(kit, x, z, y + n * 2, y + n * 2 + 2, 1.5 - n * 0.125, 1.5 - n * 0.125, n % 2 ? WHITE : RED);
  slab(kit, x, z, y + 12, y + 13, 0.375, 0.375, STEEL);
  for (const [half, out] of [[4, 0], [4.5, 0.5], [4.75, 1]]) {
    slab(kit, x, z + out, y + 13.5 + out, y + 16.5 - out, half, 0.25, WHITE, WHITE, true);
  }
}

/** A model of the kit in the air. */
function hover(kit: Kit, model: Model, x: number, z: number, up: number): void {
  const y = kit.ground(x, z) + up;
  for (const p of allParts(model)) kit.box(x + p.x0, x + p.x1, y + p.y0, y + p.y1, z + p.z0, z + p.z1, p.side, p.roof, true);
}

function aircraft(kit: Kit): void {
  const jet = KIT.fighterJet.build(kit.fine);
  const helicopter = KIT.helicopter.build(kit.fine);
  // In line, their noses towards the runway.
  for (const x of [-6, 2, 10]) stamp(kit, jet, x, -22, -Math.PI / 2);
  for (const x of [38, 45]) stamp(kit, jet, x, MAP_D + 18, Math.PI / 2);
  for (const z of [30, 37]) stamp(kit, helicopter, -22, z);
  for (const { x, z, up } of HOVERING) hover(kit, helicopter, x, z, up);
}

export const airport: Theme = {
  mood: [0xa9cdec, 0xfff4e0, 2.1, 0x6c6e70],
  weather: 'clear',
  landmarks: [{ ...TOWER, top: G + 28 }, { ...RADAR, top: G + 16.5 }],
  // No tracers: this is for the flames and smoke on wrecks of brick, which follow what is left of them (war.ts).
  war: { tracers: [], alight: 4 },
  // Jets first: see dressing.ts.
  craft: [
    { model: 'fighterJet', kind: Block.Metal, shape: JET },
    { model: 'helicopter', kind: Block.Metal, shape: HELICOPTER },
    { model: 'fighterJet', kind: Block.Brick, shape: JET_WRECK, wreck: true },
    { model: 'helicopter', kind: Block.Brick, shape: HELICOPTER_WRECK, wreck: true },
  ],
  look: {
    walls: { [Block.Concrete]: [0xdfe4e6], [Block.Metal]: [0x9fb0c0, 0xb8c2c8, 0x8ea2b4] },
    roofs: [0xc4c8cc, 0xaab0b6], plain: true, sheds: true,
    low: {
      [Block.Metal]: { body: 0x8a929a, band: 0x4a525a, top: [0x9aa2aa, 0x848c94] }, // parked aircraft
      [Block.Brick]: { body: 0x35302c, band: 0x1e1b19, top: [0x4a423c, 0x2a2623] }, // the wrecks
    },
  },
  land(x, z, d, edge) {
    if (d < 1) return edge;
    // The runway goes on past both ends.
    if (edge.kind === Block.Road && (x < 0 || x >= MAP_W) && d < 200) return edge;
    if (d < CLEAR - 2) return edge;
    return { kind: Block.Grass, h: G };
  },
  dress(kit) {
    tower(TOWER, kit);
    radar(kit);
    aircraft(kit);
    // Fence around the field, open where the runway crosses it.
    const at = CLEAR - 2;
    for (let a = -at; a < MAP_W + at; a += 4) {
      for (const z of [-at, MAP_D + at]) {
        kit.box(a, a + 0.125, G, G + 2, z, z + 0.125, STEEL);
        for (const up of [0.875, 1.875]) kit.box(a, a + 4, G + up, G + up + 0.0625, z, z + 0.0625, STEEL, STEEL, true);
      }
    }
    for (let a = -at; a < MAP_D + at; a += 4) {
      if (a + 4 > NEAR && a < FAR_SIDE) continue;
      for (const x of [-at, MAP_W + at]) {
        kit.box(x, x + 0.125, G, G + 2, a, a + 0.125, STEEL);
        for (const up of [0.875, 1.875]) kit.box(x, x + 0.0625, G + up, G + up + 0.0625, a, a + 4, STEEL, STEEL, true);
      }
    }
    // The bars at the ends of the runway, and lights along it.
    for (const side of [-1, 1]) {
      const x = side < 0 ? -26 : MAP_W + 20;
      for (let n = 0; n < 5; n++) kit.flat(x, x + 6, G + 0.0625, NEAR + 1 + n * 1.75, NEAR + 2 + n * 1.75, LINE);
      for (let n = 0; kit.fine && n < 14; n++) {
        const lx = side < 0 ? -4 - n * 5 : MAP_W + 4 + n * 5;
        for (const z of [NEAR - 0.5, FAR_SIDE + 0.25]) kit.box(lx, lx + 0.25, G, G + 0.375, z, z + 0.25, RED);
      }
    }
    for (const [x, z] of [[-42, 34], [MAP_W + 24, 30], [52, MAP_D + 22]]) shed(kit, x, x + 16, z, z + 11, 7, SHEET, WHITE);
    trees(kit, 11, 0.35, 111, (x, z) => (
      (z < -34 || z > MAP_D + 38) && Math.abs(x - TOWER.x) > 8 && Math.abs(x - RADAR.x) > 8
    ));
  },
};
