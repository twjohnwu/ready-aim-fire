// What the scenery builds where the field goes on past its edges, or stands on it as a picture only, lies where the rules have it.
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W, type MapId } from '../src/contract';
import { BoxTerrain } from '../src/render/boxes';
import { CameraRig } from '../src/render/camera';
import { bounds } from '../src/render/kit/model';
import { type Kit, type Land, RAILING } from '../src/render/outskirts';
import { Res } from '../src/render/res';
import { type Skin, skin } from '../src/render/skins';
import { THEMES } from '../src/render/themes';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { BRIDGES, DECK_TOP, HILL_ROWS } from '../src/sim/maps/highway';
import { QUAY, SCAFFOLD_BOTTOM, SCAFFOLDS, STALL_TOP, STALLS } from '../src/sim/maps/hongkong';
import { DECK, ROADWAY, SPANS } from '../src/sim/maps/london';
import { PROMENADES, RIVER } from '../src/sim/maps/shanghai';
import { MAIN_ROAD, SIDE_ROAD, STALL, STALL_COLUMNS, STALL_ROWS } from '../src/sim/maps/taipei';
import { CONTAINER, TUNNEL, TUNNEL_BOTTOM } from '../src/sim/maps/warehouse';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';
import { rig } from './helpers';

const G = OPEN_GROUND;
const CELLS = [...Array(MAP_D).keys()];
const NOISE: Land = { fine: true, seed: 0, snow: false, chance: () => 0.5 };

interface Box { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number; side: Skin }
interface Stop { x0: number; x1: number; z0: number; z1: number; top: number; kind: Block }

/** All that the theme of a map lays around and on the field, on level ground. */
function dressed(map: MapId): { boxes: Box[]; stops: Stop[] } {
  const boxes: Box[] = [];
  const stops: Stop[] = [];
  const kit: Kit = {
    ...NOISE,
    ground: () => G,
    box: (x0, x1, y0, y1, z0, z1, side) => void boxes.push({ x0, x1, y0, y1, z0, z1, side }),
    flat: () => {},
    stops: (x0, x1, z0, z1, top, kind) => void stops.push({ x0, x1, z0, z1, top, kind }),
  };
  THEMES[map].dress(kit);
  return { boxes, stops };
}

/** The ground of a theme, `d` blocks past the border. */
const land = (map: MapId, x: number, z: number, d: number) => THEMES[map].land(x, z, d, { kind: Block.Grass, h: G }, NOISE);
const middle = ({ x0, x1, z0, z1 }: Box) => [(x0 + x1) / 2, (z0 + z1) / 2];
const sorted = <T>(list: T[]) => list.map((item) => JSON.stringify(item)).sort();
const isThin = ({ x0, x1, z0, z1 }: Box, wide = 0.125) => x1 - x0 === wide && z1 - z0 === wide;

describe('London', () => {
  it('stands the piers under the spans of the bridge, across the whole deck', () => {
    const columns = [SPANS[0][1], SPANS[1][1], SPANS[2][0], SPANS[3][0]];
    const shafts = dressed('london').boxes.filter((b) => b.side === skin(0x8f897c, 2) && b.z1 - b.z0 > 5);
    expect(sorted(shafts.map((b) => [(b.x0 + b.x1) / 2, b.y0, b.y1, b.z0, b.z1])))
      .toEqual(sorted(columns.map((column) => [column + 0.5, G - 2, G - 0.25, DECK[0] - 1, DECK[1] + 2])));
  });

  it('runs the road of the bridge on into both banks', () => {
    for (const x of [-1, MAP_W + 1]) {
      const road = CELLS.filter((z) => land('london', x, z + 0.5, 1.5).kind === Block.Road);
      expect(road).toEqual(CELLS.filter((z) => z >= ROADWAY[0] && z <= ROADWAY[1]));
      expect(land('london', x, ROADWAY[0] + 0.5, 1.5).h).toBe(G);
    }
  });
});

describe('Shanghai', () => {
  const wide = PROMENADES[0][1] + 1 - PROMENADES[0][0];

  it('has the river on the rows of the field, with a promenade along each bank', () => {
    const of = (kind: Block) => CELLS.filter((z) => land('shanghai', -30, z + 0.5, 30).kind === kind);
    const isRiver = (z: number) => z >= RIVER[0] && z <= RIVER[1];
    expect(of(Block.Water)).toEqual(CELLS.filter(isRiver));
    expect(of(Block.Stone)).toEqual(CELLS.filter((z) => !isRiver(z) && z >= RIVER[0] - wide && z <= RIVER[1] + wide));
  });

  it('stands the lamps on the banks and moors the barges along them', () => {
    const { boxes } = dressed('shanghai');
    const poles = boxes.filter((b) => b.side === skin(0x2a2c30, 1) && b.y0 === G && b.y1 === G + 2);
    expect(new Set(poles.map((b) => middle(b)[1]))).toEqual(new Set([RIVER[0] - 1, RIVER[1] + 2]));
    const hulls = boxes.filter((b) => b.side === skin(0x5a4038, 1));
    expect(new Set(hulls.map((b) => middle(b)[1]))).toEqual(new Set([RIVER[0] + 1.5, RIVER[1] - 0.5]));
  });
});

describe('Taipei', () => {
  const wire = skin(0x2b2b2e, 0);

  it('has the lantern posts one cell beyond the stalls at each end, in both markets', () => {
    const posts = dressed('taipei').boxes.filter((b) => b.side === wire && isThin(b) && b.y0 === G && b.y1 === G + 3.5);
    const ends = [STALL_COLUMNS[0] - 1, STALL_COLUMNS[3] + STALL.long + 1];
    const expected = STALL_ROWS.flatMap((row) => ends.flatMap((x) => [[x, row + 3.5], [MAP_W - x, MAP_D - row - 3.5]]));
    expect(sorted(posts.map(middle))).toEqual(sorted(expected));
  });

  it('has the traffic lights at the corners of the crossing of its two roads', () => {
    const lamps = dressed('taipei').boxes.filter((b) => b.side === wire && isThin(b, 0.375) && b.y0 === G + 3);
    expect(sorted(lamps.map(middle))).toEqual(sorted([
      [SIDE_ROAD[0] - 0.5, MAIN_ROAD[0] - 0.5], [SIDE_ROAD[1] + 1.5, MAIN_ROAD[1] + 1.5],
    ]));
  });
});

describe('the highway', () => {
  it('runs both carriageways on at the height and the rows of the bridges', () => {
    for (const x of [-30, MAP_W + 30]) {
      // In the middle of each row, which is where it is drawn by, and just inside of both its edges.
      for (const at of [0.01, 0.5, 0.99]) {
        const road = CELLS.filter((z) => {
          const spot = land('highway', x, z + at, 30);
          return spot.kind === Block.Road && spot.h === DECK_TOP;
        });
        expect(road, `${at} into the row`).toEqual(CELLS.filter((z) => BRIDGES.some(([first, last]) => z >= first && z <= last)));
      }
    }
    const rails = dressed('highway').boxes.filter((b) => b.side === RAILING && b.x1 - b.x0 > 100);
    const expected = BRIDGES.flatMap(([first, last]) => [first, last + 0.875]).flatMap((z) => [[z, DECK_TOP + 0.375], [z, DECK_TOP + 0.375]]);
    expect(sorted(rails.map((b) => [b.z0, b.y0]))).toEqual(sorted(expected));
  });

  it('goes on past both ends with the hills and ramps of the field', () => {
    const { terrain } = generateMap('highway', mulberry32(7));
    for (const [x, column] of [[-1, 0], [MAP_W + 1, MAP_W - 1]]) {
      // The south half is the north one turned about.
      const field = CELLS.map((z) => terrain.height[z * MAP_W + column]);
      expect(CELLS.map((z) => land('highway', x, z + 0.5, 1).h)).toEqual(field);
    }
    for (const column of [0, MAP_W - 1]) {
      expect(CELLS.filter((z) => terrain.height[z * MAP_W + column] === DECK_TOP)).toEqual(CELLS.filter((z) => z >= HILL_ROWS[0] && z <= HILL_ROWS[1]));
    }
    for (const z of [HILL_ROWS[0] + 0.5, HILL_ROWS[1] + 0.5]) expect(land('highway', -1, z, 1).h).toBe(DECK_TOP);
    for (const z of [HILL_ROWS[0] - 0.5, HILL_ROWS[1] + 1.5]) expect(land('highway', -1, z, 1).h).toBe(DECK_TOP - 1);
  });
});

describe('the port', () => {
  it('stacks containers inland of the size of those on the field', () => {
    const { boxes, stops } = dressed('warehouse');
    const stacks = stops.filter((s) => s.kind === Block.Metal && s.x1 - s.x0 === CONTAINER.long && s.z1 - s.z0 === CONTAINER.wide);
    expect(stacks.length).toBeGreaterThan(20);
    for (const { x0, x1, z0, z1, top } of stacks) {
      const layers = (top - G) / CONTAINER.high;
      expect(Number.isInteger(layers) && layers > 0).toBe(true);
      const built = boxes.filter((b) => b.x0 === x0 && b.x1 === x1 && b.z0 === z0 && b.z1 === z1);
      expect(built.map((b) => [b.y0, b.y1])).toEqual(
        [...Array(layers).keys()].map((n) => [G + n * CONTAINER.high, G + (n + 1) * CONTAINER.high - 0.0625]),
      );
    }
  });

  it.each([true, false])('roofs the cargo tunnel where the rules have its slab (fine: %s)', (fine) => {
    const { terrain } = generateMap('warehouse', mulberry32(7));
    const slab = terrain.roof!.slabs.find(({ cells }) => cells.includes(TUNNEL[2] * MAP_W + TUNNEL[0]))!;
    expect([slab.bottom, slab.top]).toEqual([TUNNEL_BOTTOM, TUNNEL_BOTTOM + CONTAINER.high]);
    const { min, max } = bounds({ parts: THEMES.warehouse.shells![0].parts(fine) });
    // The rails between the containers stand a little over them.
    expect([min.x, max.x, min.y, max.y, min.z, max.z])
      .toEqual([TUNNEL[0], TUNNEL[1] + 1, slab.bottom, slab.top + 0.0625, TUNNEL[2], TUNNEL[3] + 1]);
  });
});

describe('Hong Kong', () => {
  const { terrain } = generateMap('hongkong', mulberry32(7));
  /** The slab of the field that hangs over just these cells. */
  const slabOver = ([x0, x1, z0, z1]: readonly [number, number, number, number]) => {
    const cells = CELLS.filter((z) => z >= z0 && z <= z1).flatMap((z) => [...Array(x1 - x0 + 1).keys()].map((i) => z * MAP_W + x0 + i));
    return terrain.roof!.slabs.find((slab) => `${[...slab.cells].sort((a, b) => a - b)}` === `${cells}`)!;
  };

  it('has the harbour from the quay on, and the stone edge of it before that', () => {
    for (const x of [-30, MAP_W + 30]) {
      expect(CELLS.filter((z) => land('hongkong', x, z + 0.5, 30).kind === Block.Water)).toEqual(CELLS.filter((z) => z >= QUAY));
      expect(land('hongkong', x, QUAY - 0.5, 30)).toEqual({ kind: Block.Stone, h: G });
    }
    for (let x = 0; x < MAP_W; x++) {
      expect(CELLS.filter((z) => terrain.kind[z * MAP_W + x] === Block.Water), `column ${x}`).toEqual(CELLS.filter((z) => z >= QUAY));
    }
  });

  it.each([true, false])('builds each food stall as high as its slab (fine: %s)', (fine) => {
    const stalls = THEMES.hongkong.shells!;
    expect(stalls.map(({ area }) => area)).toEqual(STALLS);
    for (const { area, parts } of stalls) {
      const { min, max } = bounds({ parts: parts(fine) });
      expect([min.y, max.y], `${area}`).toEqual([G, STALL_TOP]);
      expect(slabOver(area).top, `${area}`).toBe(STALL_TOP);
    }
  });

  it('puts four legs under each scaffold, from the ground to its underside', () => {
    const legs = dressed('hongkong').boxes.filter((b) => b.side === skin(0xb89a52, 2));
    const expected = SCAFFOLDS.flatMap(([x0, x1, z0, z1]) => (
      [x0 + 0.125, x1 + 0.875].flatMap((x) => [z0 + 0.125, z1 + 0.875].map((z) => [x, z, G, SCAFFOLD_BOTTOM]))
    ));
    expect(sorted(legs.map((b) => [...middle(b), b.y0, b.y1]))).toEqual(sorted(expected));
    expect(SCAFFOLDS.map((area) => slabOver(area).bottom)).toEqual(SCAFFOLDS.map(() => SCAFFOLD_BOTTOM));
  });
});

describe('the ground level', () => {
  it('is what the camera leaves the top view from', () => {
    const { state } = rig('abrams', 'abrams').sim;
    const ground = new BoxTerrain(new Res());
    ground.load(state.terrain);
    const camera = new CameraRig(ground);
    const { top } = camera.update(state, 0, 0) as THREE.OrthographicCamera;
    camera.mode = 'barrel';
    // Hardly on its way down yet, the eye is still where the top view sees the field from.
    const eye = camera.update(state, 1e-9, 0).position.y;
    expect(eye - top / Math.tan(THREE.MathUtils.degToRad(10))).toBeCloseTo(G, 6);
  });

  it('is how high the ground under a tree is drawn in low quality', () => {
    const { terrain } = generateMap('warehouse', mulberry32(7));
    const [x, z] = [20, 30];
    const cell = z * MAP_W + x;
    terrain.kind[cell] = Block.Leaf;
    terrain.height[cell] = G + 6;
    const view = new BoxTerrain(new Res());
    view.load(terrain);
    const heights: number[] = [];
    const matrix = new THREE.Matrix4();
    const [at, size] = [new THREE.Vector3(), new THREE.Vector3()];
    for (const mesh of view.group.getObjectsByProperty('isInstancedMesh', true) as THREE.InstancedMesh[]) {
      for (let k = 0; k < mesh.count; k++) {
        mesh.getMatrixAt(k, matrix);
        matrix.decompose(at, new THREE.Quaternion(), size);
        // The box that stands on the bottom of the cell.
        if (at.x === x + 0.5 && at.z === z + 0.5 && size.x === 1 && Math.abs(at.y - size.y / 2) < 1e-6) heights.push(size.y);
      }
    }
    expect(heights).toEqual([G]);
  });
});
