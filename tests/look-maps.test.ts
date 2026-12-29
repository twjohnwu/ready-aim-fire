// The picture of the rebuilt maps: the kit's models on their cover and slabs, the cables of the cranes, and the night.
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type MapId, type MatchState, type Slab } from '../src/contract';
import { Dressing } from '../src/render/dressing';
import type { Kit } from '../src/render/outskirts';
import { Overhead } from '../src/render/overhead';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import type { Skin } from '../src/render/skins';
import { THEMES } from '../src/render/themes';
import { bounds, KIT } from '../src/render/kit';
import { SceneryView } from '../src/render/scenery';
import { JIB as CITY_JIB } from '../src/render/themes/newyork';
import { JIB as PORT_JIB } from '../src/render/themes/warehouse';
import { WarView } from '../src/render/war';
import { CART_SPOTS } from '../src/sim/maps/downtown';
import { STALLS as HK_STALLS } from '../src/sim/maps/hongkong';
import { ARC } from '../src/sim/maps/paris';
import { TUNNEL } from '../src/sim/maps/warehouse';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { OPEN_GROUND } from '../src/sim/terrain';

const QUALITIES: Quality[] = ['high', 'low'];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const match = (map: MapId, seed: number) => (
  createMatch({ playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', seed, map }, mulberry32(seed)).state
);
const boxOf = (object: THREE.Object3D) => (object.updateMatrixWorld(true), new THREE.Box3().setFromObject(object));

/** The models of a match by their names, with how many there are of each. */
function stood(state: MatchState, quality: Quality = 'high') {
  const dressing = new Dressing(new Res(), quality);
  const bare = dressing.load(state, undefined);
  const count: Record<string, number> = {};
  for (const { name } of dressing.root.children) count[name] = (count[name] ?? 0) + 1;
  return { dressing, bare, count };
}

describe('the small things that are driven through', () => {
  /** How many of each model are drawn. */
  const drawn = (map: MapId, seed: number, quality: Quality) => {
    const state = match(map, seed);
    const view = new SceneryView(new Res(), { spray: () => {} }, quality);
    view.load(state);
    const meshes = view.root.children as THREE.InstancedMesh[];
    return { state, count: Object.fromEntries(meshes.filter((mesh) => mesh.count > 0).map(({ name, count }) => [name, count])) };
  };

  it('are the camels of Dubai, on the field', () => {
    for (const seed of SEEDS) for (const quality of QUALITIES) {
      const { state, count } = drawn('dubai', seed, quality);
      expect(state.scenery.length, `${seed}`).toBeGreaterThanOrEqual(6);
      expect(count, `${seed}`).toEqual({ camel: state.scenery.length });
    }
  });

  it('are the parasols of the cafés of Paris, not the beach umbrellas, and their tables with chairs', () => {
    for (const seed of SEEDS) for (const quality of QUALITIES) {
      expect(drawn('paris', seed, quality).count, `${seed}`).toEqual({ parasol: 16, cafeTable: 16 });
    }
    // The table has no parasol of its own, which would hide it beside the others.
    expect(bounds(KIT.cafeTable.build()).max.y).toBeLessThanOrEqual(1);
  });
});

describe('the cover that is drawn with models of the kit', () => {
  it.each([
    ['downtown', { cab: 5, bus: 1 }],
    ['dubai', { supercar: 4 }],
  ] as const)('%s has them in place of its blocks', (map, expected) => {
    for (const seed of SEEDS) for (const quality of QUALITIES) expect(stood(match(map, seed), quality).count, `${seed}`).toEqual(expected);
  });

  it('are the stalls, the three parked cars and the garbage truck in Taipei', () => {
    for (const seed of SEEDS) {
      const state = match('taipei', seed);
      const { count, bare } = stood(state);
      expect([count.garbage, count.cab]).toEqual([1, 3]);
      expect(count.stall * 2).toBe(state.terrain.kind.filter((kind, i) => kind === Block.Sand && state.terrain.height[i] > OPEN_GROUND).length);
      expect(bare).toHaveLength(count.stall * 2 + 3 * 6 + 10);
    }
  });

  it('are the parked jets and helicopters of the airport, and its wrecks burnt black', () => {
    // 2 jets in each of 4 hangars, and on each of 2 lots 3 jets and 3 helicopters; on the runway 2 wrecks of each.
    for (const seed of SEEDS) {
      for (const quality of QUALITIES) {
        const { count } = stood(match('airport', seed), quality);
        expect(count, `${seed}`).toEqual({ fighterJet: 14, helicopter: 6, fighterJetWreck: 2, helicopterWreck: 2 });
      }
    }
  });

  it('keep within their columns where they are wrecks, so without masts and the missing wing', () => {
    const state = match('airport', 1);
    const { dressing } = stood(state);
    for (const model of dressing.root.children.filter(({ name }) => name.endsWith('Wreck'))) {
      const { min, max } = boxOf(model);
      expect(max.y).toBeLessThanOrEqual(OPEN_GROUND + 2 + 1e-6);
      expect([max.x - min.x <= 5, max.z - min.z <= 6]).toEqual([true, true]);
    }
  });

  it.each([['downtown', 'cab'], ['dubai', 'supercar'], ['taipei', 'stall'], ['taipei', 'cab'], ['airport', 'fighterJet']] as const)(
    '%s: a %s goes by the state of its cells: cracked, then gone', (map, name) => {
      const state = match(map, 2);
      const { dressing } = stood(state);
      const model = () => dressing.root.children.filter((one) => one.name === name);
      const first = model()[0];
      const at = first.position;
      const cells = [...state.terrain.height.keys()].filter((i) => (
        state.terrain.height[i] > OPEN_GROUND && Math.abs((i % MAP_W) + 0.5 - at.x) < 0.6 && Math.abs(Math.floor(i / MAP_W) + 0.5 - at.z) < 0.6
      ));
      expect(cells.length).toBeGreaterThan(0);
      const count = model().length;
      dressing.update(state.terrain, { isCut: () => false, isCracked: (cell) => cells.includes(cell) }, 0);
      expect(model().filter((one) => one.userData.stage !== 'whole')).toHaveLength(1);
      const terrain = { ...state.terrain, kind: state.terrain.kind.slice(), height: state.terrain.height.slice() };
      terrain.kind.fill(Block.Rubble);
      terrain.height.fill(OPEN_GROUND);
      dressing.update(terrain, { isCut: () => false, isCracked: () => false }, 0);
      expect(model()).toHaveLength(0);
      expect(count).toBeGreaterThan(0);
    },
  );
});

/** The picture of the slabs of a match. */
function hung(map: MapId, seed = 1) {
  const state = match(map, seed);
  const view = new Overhead(new Res());
  view.load(state);
  const shells = () => view.root.getObjectsByProperty('name', 'shell');
  return { state, view, shells, slabs: state.terrain.roof!.slabs };
}
const fell = ({ cells, bottom, top, kind }: Slab) => ({ type: 'slabFell' as const, cells: [...cells], bottom, top, kind });
const colorOf = (model: THREE.Object3D) => ((model.children[0] as THREE.Mesh).material as THREE.MeshLambertMaterial).color.getHex();
const sizeOf = (models: THREE.Object3D[]) => models.reduce((box, one) => box.union(boxOf(one)), new THREE.Box3());

describe('the slabs that have a shell', () => {
  it('are the arch of Paris, from the floor of its piers to its top, whole at the start', () => {
    for (const seed of SEEDS) {
      const { shells, slabs, view } = hung('paris', seed);
      expect(shells()).toHaveLength(slabs.length);
      const { min, max } = sizeOf(shells());
      expect([min.x, min.y, min.z]).toEqual([ARC[0], OPEN_GROUND - 1, ARC[2]].map((v) => expect.closeTo(v, 4)));
      expect([max.x, max.y, max.z]).toEqual([ARC[1] + 1, OPEN_GROUND + 9, ARC[3] + 1].map((v) => expect.closeTo(v, 4)));
      expect(shells().map(colorOf)).toEqual(slabs.map(() => 0xffffff));
      expect(view.root.getObjectsByProperty('name', 'slab')).toEqual([]);
    }
  });

  it('show the arch cracked, then without its corner, and gone once it has fallen', () => {
    const { view, shells, slabs } = hung('paris');
    for (const { cells } of slabs) view.handle({ type: 'slabHit', cells: [...cells], left: 2 });
    expect(shells().map(colorOf)).toEqual(slabs.map(() => 0xa8a8a8));
    const corner = slabs.reduce((a, b) => (b.left < a.left ? b : a));
    expect(view.handle(fell(corner))).toBe(true); // it goes in pieces, as plates do
    expect(shells()).toHaveLength(slabs.length - 1);
    for (const slab of slabs) if (slab !== corner) view.handle(fell(slab));
    expect(shells()).toEqual([]);
  });

  it('are the pearl tower of Shanghai, whole to the tip of its mast far over its slab, and gone with that', () => {
    const { shells, view, slabs } = hung('shanghai');
    expect(shells()).toHaveLength(1);
    const height = () => (({ min, max }) => [min.y, max.y])(sizeOf(shells()));
    expect(slabs[0].top).toBeLessThan(OPEN_GROUND + 16);
    expect(height()).toEqual([OPEN_GROUND, OPEN_GROUND + 16]);
    view.handle({ type: 'slabHit', cells: [...slabs[0].cells], left: 1 });
    expect(height()).toEqual([OPEN_GROUND, OPEN_GROUND + 16]);
    view.handle(fell(slabs[0]));
    expect(shells()).toEqual([]);
  });

  it.each(['paris', 'downtown', 'hongkong', 'warehouse'] as const)('%s: end at the top of their slab, however tall the model is', (map) => {
    const spies = THEMES[map].shells!.map((shell) => {
      const { parts, area: [x0, x1, z0, z1] } = shell;
      return vi.spyOn(shell, 'parts').mockImplementation((fine) => {
        const all = parts(fine);
        return [...all, { ...all[0], x0, x1: x1 + 1, y0: OPEN_GROUND, y1: OPEN_GROUND + 30, z0, z1: z1 + 1 }];
      });
    });
    const { shells, slabs } = hung(map);
    spies.forEach((spy) => spy.mockRestore());
    expect(shells().length).toBeGreaterThan(0);
    const tops = slabs.map(({ top }) => top + 0.0625);
    for (const one of shells()) expect(tops).toContain(boxOf(one).max.y);
  });

  it('are the hot dog carts of New York, on wheels that are gone with them', () => {
    for (const seed of SEEDS) {
      const { shells, view, slabs } = hung('downtown', seed);
      const carts = slabs.filter(({ model }) => !model);
      expect([shells().length, carts.length]).toEqual([4, 4]);
      for (const one of shells()) expect(boxOf(one).min.y).toBe(OPEN_GROUND);
      // Nothing of the street's own picture stands where a cart can.
      const spots: number[] = [];
      THEMES.downtown.dress({
        fine: true, seed: 1, snow: false, chance: () => 0.5, ground: () => OPEN_GROUND, flat() {}, stops() {},
        box: (x0: number, x1: number, y0: number, _y1: number, z0: number, z1: number) => {
          if (y0 === OPEN_GROUND && CART_SPOTS.some(([x, z]) => x0 >= x && x1 <= x + 1 && z0 >= z && z1 <= z + 1)) spots.push(x0);
        },
      } as unknown as Kit);
      expect(spots).toEqual([]);
      for (const cart of carts) view.handle(fell(cart));
      expect(shells()).toEqual([]);
    }
  });

  it('are the food stalls of Hong Kong, on legs from the ground', () => {
    const { shells } = hung('hongkong');
    expect(shells()).toHaveLength(HK_STALLS.length);
    for (const one of shells()) {
      const { min, max } = boxOf(one);
      expect([min.y, max.x - min.x]).toEqual([OPEN_GROUND, 2]);
    }
  });

  it('are containers over the cargo tunnel of the port, and no grey plate', () => {
    const { shells, view } = hung('warehouse');
    expect(shells()).toHaveLength(1);
    expect(view.root.getObjectsByProperty('name', 'slab')).toEqual([]);
    const { min, max } = boxOf(shells()[0]);
    expect([min.x, max.x, min.y]).toEqual([TUNNEL[0], TUNNEL[1] + 1, OPEN_GROUND + 4]);
    const colors = THEMES.warehouse.shells![0].parts(true).filter((p) => p.tag === 'container').map((p) => p.side.rgba);
    expect(new Set(colors).size).toBe(4);
  });
});

/** The boxes that a theme puts over the field, high up. */
function aloft(map: MapId, above: number) {
  const found: { wide: number; side: Skin }[] = [];
  THEMES[map].dress({
    fine: true, seed: 1, snow: false, chance: () => 0.5, ground: () => OPEN_GROUND, flat() {}, stops() {},
    box: (x0: number, x1: number, y0: number, _y1: number, z0: number, z1: number, side: Skin) => {
      if (x0 >= 0 && x1 <= MAP_W && z0 >= 0 && z1 <= MAP_D && y0 >= above) found.push({ wide: Math.min(x1 - x0, z1 - z0), side });
    },
  } as unknown as Kit);
  return found;
}

describe('the crane cables over the field', () => {
  it.each([['downtown', CITY_JIB], ['warehouse', PORT_JIB]] as const)('%s: are thin and dark', (map, jib) => {
    const boxes = aloft(map, jib - 2);
    expect(boxes.length).toBeGreaterThan(3);
    for (const { wide, side } of boxes) {
      expect(wide).toBeLessThanOrEqual(0.25);
      const { rgba } = side;
      expect(Math.max(rgba & 255, (rgba >> 8) & 255, (rgba >> 16) & 255)).toBeLessThan(0x60);
    }
  });
});

describe('the fires of the airport', () => {
  it.each(QUALITIES)('burn on all four wrecks (%s quality)', (quality) => {
    for (const seed of SEEDS) {
      const state = match('airport', seed);
      const war = new WarView(new Res(), quality);
      war.load(state, THEMES.airport.war);
      war.update(state.terrain, { isCut: () => false, isCracked: () => false }, 0);
      const flames = war.root.getObjectByName('objectFlames') as THREE.InstancedMesh;
      const { wrecked } = { wrecked: stood(state).dressing.root.children.filter(({ name }) => name.endsWith('Wreck')) };
      const m = new THREE.Matrix4();
      const burning = wrecked.filter((wreck) => {
        const box = boxOf(wreck).expandByScalar(1);
        return Array.from({ length: flames.count }, (_, i) => (flames.getMatrixAt(i, m), new THREE.Vector3().setFromMatrixPosition(m)))
          .some((at) => at.x > box.min.x && at.x < box.max.x && at.z > box.min.z && at.z < box.max.z);
      });
      expect(burning, `${seed}`).toHaveLength(4);
    }
  });
});

describe('Shanghai by night', () => {
  it('has a dim moon and a blue light from the sky', () => {
    const { mood, skylight } = THEMES.shanghai;
    expect(mood[2]).toBeLessThan(THEMES.paris.mood[2]);
    expect(skylight! & 0xff).toBeGreaterThan(skylight! >> 16);
  });
});
