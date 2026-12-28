// The picture of the war-torn field: its wrecks, the fires on them and on the ruins, and the tracers far off.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type MatchState, type Terrain } from '../src/contract';
import { createRenderer } from '../src/render';
import { BoxTerrain } from '../src/render/boxes';
import { footOf } from '../src/render/foot';
import { Hazards } from '../src/render/hazards';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { THEMES } from '../src/render/themes';
import { Tracers } from '../src/render/tracers';
import { VoxelTerrain } from '../src/render/voxels';
import { WarView } from '../src/render/war';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, MAP_IDS } from '../src/sim/terrain';

const seen = vi.hoisted(() => ({ scene: null as unknown }));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: unknown): void {
      seen.scene = scene;
    }
  },
}));
afterEach(() => vi.unstubAllGlobals());

const QUALITIES: Quality[] = ['high', 'low'];
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const FRAME = 1 / 60;
const { war } = THEMES.battlefield;

const match = (seed: number, map: MatchState['map'] = 'battlefield') => (
  createMatch({ playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', seed, map }, mulberry32(seed)).state
);

/** The wrecks and the ruins as the map generated them, told from the cover scattered over the field. */
function laid(seed: number) {
  const { buildings, cover, terrain, landmarks } = generateMap('battlefield', mulberry32(seed));
  const own = buildings.slice(0, buildings.length - cover.length).map((b) => b.cells)
    .filter((cells) => !Object.values(landmarks!).some((of) => of[0] === cells[0]));
  return {
    wrecks: own.filter(([cell]) => terrain.kind[cell] === Block.Metal),
    ruins: own.filter(([cell]) => terrain.kind[cell] !== Block.Metal),
  };
}

const sorted = (cells: Iterable<number>) => [...cells].sort((a, b) => a - b);
const open = { isCut: () => false, isCracked: () => false };

function view(seed: number, quality: Quality = 'high', state = match(seed)) {
  const drawn = new WarView(new Res(), quality);
  const bare = drawn.load(state, war);
  drawn.update(state.terrain, open, FRAME);
  return { drawn, bare, state };
}

const named = (root: THREE.Object3D, name: string) => root.children.filter((o) => o.name === name);

function instances(root: THREE.Object3D, name: string): THREE.Vector3[] {
  const mesh = root.getObjectByName(name) as THREE.InstancedMesh | undefined;
  if (!mesh) return [];
  const m = new THREE.Matrix4();
  return Array.from({ length: mesh.count }, (_, i) => {
    mesh.getMatrixAt(i, m);
    return new THREE.Vector3().setFromMatrixPosition(m);
  });
}

const cellOf = ({ x, z }: THREE.Vector3) => Math.floor(z) * MAP_W + Math.floor(x);
/** The wrecks and the ruins that have flames on them. */
function alight(root: THREE.Object3D, seed: number) {
  const on = new Set(instances(root, 'objectFlames').map(cellOf));
  const of = (all: number[][]) => all.flatMap((cells, i) => (cells.some((c) => on.has(c)) ? [i] : []));
  const { wrecks, ruins } = laid(seed);
  return { wrecks: of(wrecks), ruins: of(ruins), cells: sorted(on) };
}

/** What the rules leave of a structure that has come down, or of the part that a bite took. */
function flatten(t: Terrain, cells: readonly number[]): void {
  for (const i of cells) {
    t.height[i] = 3;
    t.kind[i] = Block.Rubble;
  }
}

/** The highest top of any column or box drawn within this cell. */
function drawnTop(root: THREE.Object3D, cell: number): number {
  let top = 0;
  const m = new THREE.Matrix4();
  const at = new THREE.Vector3();
  const size = new THREE.Vector3();
  root.traverse((o) => {
    const mesh = o as THREE.InstancedMesh;
    for (let i = 0; mesh.isInstancedMesh && i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      m.decompose(at, new THREE.Quaternion(), size);
      if (size.y > 0 && cellOf(at) === cell) top = Math.max(top, at.y + size.y / 2);
    }
  });
  return top;
}

describe('the wrecks', () => {
  it('are on this map only', () => {
    expect(MAP_IDS.filter((map) => THEMES[map].war)).toEqual(['battlefield', 'airport']);
  });

  it.each(QUALITIES)('have a model each, and no block is drawn for them (%s)', (quality) => {
    for (const seed of SEEDS) {
      const { drawn, bare, state } = view(seed, quality);
      const { wrecks } = laid(seed);
      const models = named(drawn.root, 'wreck');
      expect(sorted(bare), `seed ${seed}`).toEqual(sorted(wrecks.flat()));
      expect(models.length).toBe(wrecks.length);
      drawn.root.updateMatrixWorld(true);
      for (const cells of wrecks) {
        const model = models.find((m) => m.userData.cells.includes(cells[0]))!;
        const box = new THREE.Box3().setFromObject(model);
        const xs = cells.map((c) => c % MAP_W);
        const zs = cells.map((c) => Math.floor(c / MAP_W));
        expect([box.min.x, box.max.x, box.min.z, box.max.z]).toEqual([
          expect.closeTo(Math.min(...xs), 0), expect.closeTo(Math.max(...xs) + 1, 0),
          expect.closeTo(Math.min(...zs), 0), expect.closeTo(Math.max(...zs) + 1, 0),
        ]);
        expect(box.min.y).toBeCloseTo(3);
        expect(Math.abs(box.max.y - state.terrain.height[cells[0]])).toBeLessThanOrEqual(0.25);
      }
      const res = new Res();
      const boxes = new BoxTerrain(res);
      boxes.load(state.terrain, THEMES.battlefield.look, [], bare);
      const voxels = new VoxelTerrain(res);
      voxels.load(state.terrain, THEMES.battlefield.look, [], bare);
      for (const cell of bare) {
        expect(drawnTop(boxes.group, cell)).toBeLessThanOrEqual(3.01);
        expect(voxels.surface(state.terrain, (cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5)).toBe(-1);
      }
    }
  });

  it('break as their points go, and leave nothing when they are gone', () => {
    const { drawn, state } = view(1);
    const [cells] = laid(1).wrecks;
    const model = () => named(drawn.root, 'wreck').find((m) => m.userData.cells.includes(cells[0]));
    const color = () => ((model()!.children[0] as THREE.Mesh).material as THREE.MeshLambertMaterial).color.getHex();
    expect(model()!.userData.stage).toBe('whole');
    const whole = color();
    drawn.update(state.terrain, { ...open, isCracked: (i: number) => cells.includes(i) }, FRAME);
    expect(model()!.userData.stage).toBe('cracked');
    expect(color()).not.toBe(whole);
    flatten(state.terrain, cells.slice(0, 2));
    drawn.update(state.terrain, open, FRAME);
    expect(model()!.userData.stage).toBe('bitten');
    flatten(state.terrain, cells);
    drawn.update(state.terrain, open, FRAME);
    expect(model()).toBeUndefined();
  });
});

describe('the fires on wrecks and ruins', () => {
  it('are on about a third of the wrecks and on one or two ruins, by the seed', () => {
    const counts = new Set<number>();
    const sets = new Set<string>();
    for (const seed of SEEDS) {
      const { wrecks, ruins, cells } = alight(view(seed).drawn.root, seed);
      expect(wrecks.length, `seed ${seed}`).toBeGreaterThanOrEqual(2);
      expect(wrecks.length, `seed ${seed}`).toBeLessThanOrEqual(3);
      expect([1, 2], `seed ${seed}`).toContain(ruins.length);
      counts.add(ruins.length);
      sets.add(wrecks.join());
      expect(alight(view(seed).drawn.root, seed).cells, 'the same again').toEqual(cells);
    }
    expect(counts.size).toBe(2);
    expect(sets.size).toBeGreaterThan(5);
  });

  it('are the same after a repair, and go out where the object is destroyed', () => {
    for (const seed of SEEDS.slice(0, 6)) {
      const { drawn, state } = view(seed);
      const before = alight(drawn.root, seed);
      const { wrecks, ruins } = laid(seed);
      drawn.load(structuredClone(state), war); // a repair that changes nothing
      drawn.update(state.terrain, open, FRAME);
      expect(alight(drawn.root, seed)).toEqual(before);

      const repaired = structuredClone(state);
      const [gone, ...left] = before.wrecks;
      flatten(repaired.terrain, wrecks[gone]);
      flatten(repaired.terrain, ruins[before.ruins[0]]);
      drawn.load(repaired, war);
      drawn.update(repaired.terrain, open, FRAME);
      const after = alight(drawn.root, seed);
      expect(after.wrecks, `seed ${seed}`).toEqual(left);
      expect(after.ruins).toEqual(before.ruins.slice(1));
    }
  });

  it('go out in play as well', () => {
    const { drawn, state } = view(3);
    const { wrecks, ruins } = laid(3);
    flatten(state.terrain, [...wrecks.flat(), ...ruins.flat()]);
    drawn.update(state.terrain, open, FRAME);
    expect([instances(drawn.root, 'objectFlames'), instances(drawn.root, 'objectSmoke')]).toEqual([[], []]);
  });

  it('are hidden where the column is cut down for the camera', () => {
    const { drawn, state } = view(3);
    drawn.update(state.terrain, { ...open, isCut: () => true }, FRAME);
    expect(instances(drawn.root, 'objectFlames')).toEqual([]);
    expect(named(drawn.root, 'wreck').some((m) => m.visible)).toBe(false);
  });

  it('are told from burning ground by their height: they sit on the object, and the rules know nothing of them', () => {
    for (const seed of SEEDS.slice(0, 6)) {
      const { drawn, state } = view(seed);
      for (const at of instances(drawn.root, 'objectFlames')) {
        expect(at.y - footOf(state.terrain, cellOf(at))).toBeGreaterThanOrEqual(1.5);
      }
      expect(state.burning).toEqual([]);
    }
    const { state } = view(1);
    const hazards = new Hazards(new Res(), { haze: () => {}, glow: { sprite: () => {} } }, 'high');
    hazards.load({ ...state, burning: [{ cell: 0, until: 9 }] }, []);
    hazards.animate(0, FRAME);
    let onGround = 0;
    const m = new THREE.Matrix4();
    for (const mesh of hazards.root.children as THREE.InstancedMesh[]) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m);
        const at = new THREE.Vector3().setFromMatrixPosition(m);
        if (cellOf(at) !== 0) continue;
        expect(at.y).toBe(state.terrain.height[0]);
        onGround++;
      }
    }
    expect(onGround).toBeGreaterThan(0);
  });

  it('have smoke on high quality only, and fewer flames and plainer wrecks on low', () => {
    const [high, low] = QUALITIES.map((quality) => view(1, quality).drawn.root);
    expect(instances(high, 'objectSmoke').length).toBeGreaterThan(0);
    expect(instances(low, 'objectSmoke')).toEqual([]);
    expect(instances(low, 'objectFlames').length).toBeGreaterThan(0);
    expect(instances(low, 'objectFlames').length).toBeLessThan(instances(high, 'objectFlames').length);
    const triangles = (root: THREE.Object3D) => named(root, 'wreck')
      .reduce((n, m) => n + (m.children[0] as THREE.Mesh).geometry.index!.count / 3, 0);
    expect(triangles(low)).toBeLessThan(triangles(high));
    expect(triangles(high)).toBeLessThan(15000);
  });

  it('the smoke rises', () => {
    const { drawn, state } = view(1);
    const [before] = instances(drawn.root, 'objectSmoke');
    drawn.update(state.terrain, open, 0.1);
    expect(instances(drawn.root, 'objectSmoke')[0].y).toBeGreaterThan(before.y);
  });
});

describe('the tracers, the same on either quality', () => {
  it('rise in bursts of 4 to 7, every 4 to 10 seconds, from fixed places outside the field', () => {
    const tracers = new Tracers(new Res());
    tracers.load(war!.tracers, 7);
    const starts: number[] = [];
    const places = new Set<string>();
    let most = 0;
    let quiet = true;
    for (let frame = 0; frame < 300 / FRAME; frame++) {
      tracers.update(FRAME);
      const dashes = instances(tracers.mesh, 'tracers');
      most = Math.max(most, dashes.length);
      for (const { x, z } of dashes) expect(Math.max(-x, x - MAP_W, -z, z - MAP_D)).toBeGreaterThan(20);
      if (dashes.length > 0 && quiet) {
        starts.push(frame * FRAME);
        places.add(String(tracers.from));
      }
      quiet = dashes.length === 0;
    }
    expect(most).toBeGreaterThanOrEqual(4);
    expect(most).toBeLessThanOrEqual(7); // so never two bursts at once
    expect(starts.length).toBeGreaterThanOrEqual(29);
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i] - starts[i - 1]).toBeGreaterThan(3.9);
      expect(starts[i] - starts[i - 1]).toBeLessThan(10.1);
    }
    expect(places.size).toBeGreaterThanOrEqual(2);
    expect(places.size).toBeLessThanOrEqual(3);
    tracers.load([], 7);
    tracers.update(20);
    expect(tracers.mesh.count).toBe(0);
  });
});

describe('the renderer', () => {
  it('shows all of it on the battlefield, and none of it once another match is loaded', () => {
    vi.stubGlobal('location', { search: '?q=high' });
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    const state = match(1);
    renderer.loadMatch(state);
    renderer.frame(state, FRAME);
    const scene = seen.scene as THREE.Scene;
    const root = scene.getObjectByName('war')!;
    expect(named(root, 'wreck').length).toBe(laid(1).wrecks.length);
    expect(instances(root, 'objectFlames').length).toBeGreaterThan(0);
    let dashes = 0;
    for (let i = 0; i < 720; i++) {
      renderer.frame(state, FRAME);
      dashes = Math.max(dashes, instances(root, 'tracers').length);
    }
    expect(dashes).toBeGreaterThanOrEqual(4);

    const freed = vi.fn();
    for (const m of named(root, 'wreck')) (m.children[0] as THREE.Mesh).geometry.addEventListener('dispose', freed);
    const forest = match(1, 'forest');
    renderer.loadMatch(forest);
    renderer.frame(forest, FRAME);
    expect(freed).toHaveBeenCalledTimes(laid(1).wrecks.length);
    expect(named(root, 'wreck')).toEqual([]);
    for (const name of ['objectFlames', 'objectSmoke', 'tracers']) expect(instances(root, name), name).toEqual([]);
    renderer.dispose();
  });
});
