// The see-through cut of the barrel camera leaves the column that a 1910 shell lies on, as it does the ground under a vehicle.
import { afterEach, expect, it, vi } from 'vitest';
import { MAP_W, type ProjectileState } from '../src/contract';
import { createRenderer } from '../src/render';
import { TerrainView } from '../src/render/terrain';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';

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
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(['high', 'low'])('a column in the way is not cut while a 1910 shell lies on it (%s)', (quality) => {
  vi.stubGlobal('location', { search: `?q=${quality}` });
  const drawn = vi.spyOn(TerrainView.prototype, 'clearView');
  const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  const { state } = createMatch(
    { playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'bomb1910', seed: 3, map: 'battlefield' }, mulberry32(3),
  );
  // A column a few blocks ahead of the gun, on the line of sight.
  const { x, z } = state.player;
  const [cx, cz] = [Math.floor(x) + 6, Math.floor(z)];
  state.terrain.height[cz * MAP_W + cx] = 8;
  renderer.setView('barrel');
  renderer.loadMatch(state);
  const cut = () => {
    renderer.frame(state, 1 / 60);
    return (drawn.mock.contexts.at(-1) as TerrainView).isCut(cx + 0.5, cz + 0.5);
  };
  expect(cut()).toBe(true);

  const bomb: ProjectileState = {
    id: 1, owner: 'player', shell: 'bomb1910', pos: { x: cx + 0.8, y: 8, z: cz + 0.5 }, vel: { x: 0, y: 0, z: 0 },
    proc: false, fuse: 2, rolling: true, fragment: false,
  };
  state.projectiles = [bomb];
  expect(cut()).toBe(false);

  // Flying over it, the shell stands on nothing.
  state.projectiles = [{ ...bomb, pos: { ...bomb.pos, y: 12 }, rolling: false }];
  expect(cut()).toBe(true);
  state.projectiles = [bomb];
  expect(cut()).toBe(false);
  state.projectiles = [];
  expect(cut()).toBe(true);
  renderer.dispose();
});
