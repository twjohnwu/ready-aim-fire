import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Block, type MapId, MAP_D, MAP_W } from '../src/contract';
import { BoxTerrain } from '../src/render/boxes';
import { Buildings } from '../src/render/buildings';
import { Covers } from '../src/render/cover';
import { Lights, MAX_BULBS } from '../src/render/lights';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { skyOf, THEMES } from '../src/render/themes';
import { type Weather, WeatherView } from '../src/render/weather';
import { CHRISTMAS_TREE } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import {
  COMPUTER_SPAWN_X, digCrater, generateMap, type GeneratedMap, MAP_IDS, PLAYER_SPAWN_X, roadOpen, SPAWN_Z, startsConnected,
} from '../src/sim/terrain';

const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);
const QUALITIES: Quality[] = ['high', 'low'];
/** Maps whose ground plan was changed for the season or the traffic. */
const CHANGED: MapId[] = ['highway', 'tokyo', 'paris', 'downtown'];
/** Before the traffic no car stood on the highway; of the containers among its cover there were 7 at most. */
const CONTAINERS_BEFORE = 7;

const TREES: Partial<Record<MapId, number>> = { tokyo: 8, downtown: 0 };

/** Christmas trees of a map, by cell. */
const decorated = ({ terrain }: GeneratedMap) => (
  [...terrain.height.keys()].filter((i) => terrain.kind[i] === Block.Leaf && terrain.height[i] === CHRISTMAS_TREE)
);

/** The cars, vans and trucks of the highway: what can collapse and is no cover object. */
function traffic({ buildings, cover }: GeneratedMap): number[][] {
  const covered = new Set(cover.flatMap((c) => c.cells));
  return buildings.map((b) => b.cells).filter(([cell]) => !covered.has(cell));
}

describe('weather of the maps', () => {
  it('is rain in London, snow in Tokyo, a clear night in Paris and a clear afternoon downtown', () => {
    expect(THEMES.london.weather).toBe('rain');
    expect(THEMES.tokyo.weather).toBe('snow');
    for (const map of ['london', 'tokyo'] as const) expect(skyOf(THEMES[map]), map).toBe('overcast');
    for (const map of ['paris', 'downtown'] as const) expect(THEMES[map].weather, map).toBe('clear');
  });

  it('lies on the ground where it falls', () => {
    const lying = Object.fromEntries(MAP_IDS.flatMap((map) => {
      const how = THEMES[map].look?.weathering;
      return how ? [[map, how]] : [];
    }));
    expect(lying).toEqual({ london: 'wet', tokyo: 'snow', hongkong: 'wet' });
  });

  it.each(['rain', 'snow'] as Weather[])('%s goes on for the whole match, with fewer particles on low quality', (weather) => {
    const counts = QUALITIES.map((quality) => {
      const view = new WeatherView(new Res(), quality);
      view.set(weather);
      for (const time of [0, 60, 3600]) {
        view.update(new THREE.PerspectiveCamera(), time);
        expect(view.mesh.count).toBeGreaterThan(0);
      }
      return view.mesh.count;
    });
    expect(counts[1]).toBeLessThanOrEqual(counts[0] / 2);
  });
});

describe('changed maps', () => {
  it.each(CHANGED)('%s: two runs with one seed are the same world', (map) => {
    for (const seed of SEEDS) expect(generateMap(map, mulberry32(seed))).toEqual(generateMap(map, mulberry32(seed)));
  });

  it.each(Object.entries(TREES) as [MapId, number][])('%s: has %i Christmas trees, clear of the starts', (map, count) => {
    for (const seed of SEEDS) {
      const trees = decorated(generateMap(map, mulberry32(seed)));
      expect(trees.length, `seed ${seed}`).toBe(count);
      for (const i of trees) {
        const [x, z] = [(i % MAP_W) + 0.5, Math.floor(i / MAP_W) + 0.5];
        for (const sx of [PLAYER_SPAWN_X, COMPUTER_SPAWN_X]) expect(Math.hypot(x - sx, z - SPAWN_Z)).toBeGreaterThan(6);
      }
    }
  });
});

describe('traffic on the highway', () => {
  it('is more than twice what stood there before, most of it on the road, with larger vehicles', () => {
    let larger = 0;
    for (const seed of SEEDS) {
      const world = generateMap('highway', mulberry32(seed));
      const all = traffic(world).filter((cells) => cells.length > 0); // the decks have no columns
      const onRoad = all.filter(([cell]) => world.terrain.kind[cell] === Block.Metal && world.ground[cell] === 3);
      expect(all.length, `seed ${seed}`).toBeGreaterThanOrEqual(10);
      expect(onRoad.length, `seed ${seed}`).toBeGreaterThanOrEqual(6);
      const containers = world.cover.filter((c) => c.shape === 'container').length;
      expect(all.length + containers).toBeGreaterThan(CONTAINERS_BEFORE);
      larger += all.filter((cells) => cells.length > 6).length;
    }
    expect(larger / SEEDS.length).toBeGreaterThan(2);
  });

  it('leaves the starts free, and a way between them under the bridges once it is shot away', () => {
    for (const seed of SEEDS) {
      const world = generateMap('highway', mulberry32(seed));
      for (const cell of traffic(world).flat()) {
        const [x, z] = [(cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5];
        for (const start of [world.starts!.first, world.starts!.second]) expect(Math.hypot(x - start.x, z - start.z)).toBeGreaterThan(8);
        expect(world.terrain.height[cell] - world.ground[cell]).toBeGreaterThanOrEqual(2);
      }
      expect(startsConnected(world), `seed ${seed}`).toBe(false);
      for (const cell of traffic(world).flat()) world.terrain.height[cell] = world.ground[cell];
      expect(startsConnected(world), `seed ${seed}`).toBe(true);
    }
  });

  it('roadOpen() notices a road that is blocked', () => {
    const world = generateMap('highway', mulberry32(1));
    for (let z = 15; z <= 24; z++) world.terrain.height[z * MAP_W + 24] = 9;
    expect(roadOpen(world)).toBe(false);
  });

  it('can be blown up like any building', () => {
    const world = generateMap('highway', mulberry32(1));
    const [car] = traffic(world);
    digCrater(world, (car[0] % MAP_W) + 0.5, Math.floor(car[0] / MAP_W) + 0.5, true);
    expect(world.terrain.height[car[0]]).toBeLessThan(world.ground[car[0]]);
  });

  it('is drawn as vehicles in several colours', () => {
    const colors = new Set<number>();
    for (const seed of SEEDS.slice(0, 5)) {
      const world = generateMap('highway', mulberry32(seed));
      const covers = new Covers();
      covers.load(world.terrain, THEMES.highway.look?.traffic);
      const drawn = [...world.terrain.kind.keys()].filter((i) => covers.paint(world.terrain, i) !== null);
      expect(drawn).toEqual(traffic(world).flat().sort((a, b) => a - b));
      for (const i of drawn) colors.add(covers.paint(world.terrain, i)!.body);
    }
    expect(colors.size).toBeGreaterThanOrEqual(6);
  });

  it('is looked for on no other map', () => {
    expect(MAP_IDS.filter((map) => THEMES[map].look?.traffic)).toEqual(['highway']);
  });
});

describe.each(QUALITIES)('strings of lights on %s quality', (quality) => {
  function hang(map: MapId, seed: number) {
    const world = generateMap(map, mulberry32(seed));
    const res = new Res();
    const view = new BoxTerrain(res);
    view.load(world.terrain, THEMES[map].look);
    const lights = new Lights(res, quality);
    lights.load(world.terrain, view, THEMES[map].look?.lights);
    return { world, view, lights };
  }

  it('hang in Tokyo, Paris, Shanghai and on the city map, within the budget, and nowhere else', () => {
    for (const map of MAP_IDS) {
      const lit = ['tokyo', 'paris', 'city', 'shanghai'].includes(map);
      for (const seed of [1, 7, 42]) {
        const { lights, world } = hang(map, seed);
        expect(lights.live, map).toBeLessThanOrEqual(MAX_BULBS[quality]);
        // Paris has houses in its corners only.
        if (lit) expect(lights.live, `${map} ${seed}`).toBeGreaterThan(MAX_BULBS[quality] / (map === 'paris' ? 4 : 3));
        else expect(lights.live, map).toBe(0);
        expect(world, 'the rules know nothing of them').toEqual(generateMap(map, mulberry32(seed)));
      }
    }
  });

  it('go with the walls they hang on, and twinkle', () => {
    const { lights, world, view } = hang('tokyo', 1);
    lights.update(world.terrain, view, 0);
    const [mesh] = lights.root.children as THREE.InstancedMesh[];
    const before = (mesh.material as THREE.MeshBasicMaterial).color.getHex();
    const all = lights.live;
    lights.update(world.terrain, view, 0.6);
    expect((mesh.material as THREE.MeshBasicMaterial).color.getHex()).not.toBe(before);
    expect(lights.live).toBe(all);
    const buildings = new Buildings();
    buildings.load(world.terrain, THEMES.tokyo.look);
    for (let i = 0; i < MAP_W * MAP_D; i++) if (buildings.style[i]) world.terrain.height[i] = 3;
    lights.update(world.terrain, view, 1);
    expect(lights.live).toBe(0);
  });
});
