import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import { createRenderer } from '../src/render';
import { BoxTerrain } from '../src/render/boxes';
import { Res } from '../src/render/res';
import { TerrainView } from '../src/render/terrain';
import { VoxelTerrain } from '../src/render/voxels';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(): void {}
  },
}));

beforeEach(() => void vi.stubGlobal('window', new EventTarget()));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['high', 'low'])('cracks, %s quality', (quality) => {
  beforeEach(() => void vi.stubGlobal('location', { search: `?q=${quality}` }));

  const { terrain, buildings } = generateMap('downtown', mulberry32(2));
  const { cells } = buildings.reduce((a, b) => (b.cells.length > a.cells.length ? b : a));
  const make = (): TerrainView => (quality === 'high' ? new VoxelTerrain(new Res()) : new BoxTerrain(new Res()));
  const settle = (view: TerrainView, t = terrain) => { for (let i = 0; i < 60; i++) view.animate(t, 0.5); };

  /** All that is drawn, as numbers; crowns lean with the time, so only what stands still. */
  function drawn(view: TerrainView): number[] {
    let hash = 0;
    let shown = 0;
    const add = (values: ArrayLike<number>, n: number) => {
      for (let i = 0; i < n; i++) hash = (Math.imul(hash, 31) + Math.round(values[i] * 1000)) | 0;
    };
    view.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) {
        shown += o.count;
        if (o.instanceColor) add(o.instanceColor.array, o.count * 3);
      } else if (o instanceof THREE.Mesh && o.geometry.getAttribute('aColor')) {
        const n = o.geometry.drawRange.count / 6;
        shown += n;
        add(o.geometry.getAttribute('position').array, n * 16);
        add(o.geometry.getAttribute('aColor').array, n * 16);
      }
    });
    return [shown, hash];
  }
  function view(cracked: readonly number[] = []): TerrainView {
    const made = make();
    made.load(terrain, undefined, cracked);
    settle(made);
    return made;
  }

  it('are drawn when a building is hit, the same as in a match loaded with them', () => {
    const hit = view();
    const whole = drawn(hit);
    hit.crack(terrain, cells);
    settle(hit);
    expect(drawn(hit)).not.toEqual(whole);
    expect(drawn(hit)).toEqual(drawn(view(cells)));
    hit.load(terrain); // a new match has none
    settle(hit);
    expect(drawn(hit)).toEqual(whole);
  });

  it('cost nothing from frame to frame', () => {
    const hit = view(cells);
    const work = vi.spyOn(hit as unknown as { redraw(): void }, 'redraw');
    const before = drawn(hit);
    settle(hit);
    expect(work).not.toHaveBeenCalled();
    expect(drawn(hit)).toEqual(before);
  });

  it('are gone with the building', () => {
    const rubble = { height: terrain.height.slice(), kind: terrain.kind.slice(), crater: terrain.crater.slice() };
    for (const c of cells) {
      rubble.height[c] = 3;
      rubble.kind[c] = Block.Rubble;
    }
    const [had, never] = [view(cells), view()];
    for (const v of [had, never]) {
      v.update(rubble, cells);
      settle(v, rubble);
    }
    expect(drawn(had)).toEqual(drawn(never));
  });

  it('follow the event and the state of the match', () => {
    const crack = vi.spyOn(TerrainView.prototype, 'crack');
    const load = vi.spyOn(TerrainView.prototype, 'load');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    const { state } = createMatch(
      { playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', seed: 2, map: 'downtown' }, mulberry32(2),
    );
    renderer.loadMatch(state);
    expect(load.mock.lastCall![2]).toEqual([]);
    const hit = [20 * MAP_W + 30, 20 * MAP_W + 31];
    renderer.handle([{ type: 'buildingHit', cells: hit }], state);
    expect(crack.mock.calls.map(([, told]) => told)).toEqual([hit]);
    for (let i = 0; i < 5; i++) renderer.frame(state, 1 / 60);
    expect(crack).toHaveBeenCalledTimes(1);
    renderer.handle([{ type: 'buildingBitten', cells: hit.slice(1), left: hit.slice(0, 1) }], state);
    expect(crack.mock.lastCall![1]).toEqual(hit.slice(0, 1));
    state.cracked = hit;
    renderer.loadMatch(state);
    expect(load.mock.lastCall![2]).toEqual(hit);
    renderer.dispose();
  });
});
