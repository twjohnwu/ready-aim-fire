// The renderer reads the match and never writes into it: two phones run the same rules, and a cell that one of them had
// changed by drawing it would end their match in a mismatch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, type MapId, type MatchState, type Terrain } from '../src/contract';
import { createRenderer, type SceneRenderer } from '../src/render';
import type { Quality } from '../src/render/quality';
import { TerrainView } from '../src/render/terrain';
import { createDuel } from '../src/sim';
import { MAP_IDS } from '../src/sim/terrain';
import { throwOnto } from './helpers';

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

const FRAME = 1 / 60;
const QUALITIES: Quality[] = ['high', 'low'];

interface View {
  bare: Uint8Array;
  asGround: (t: Terrain, i: number, draw: () => void) => void;
}
const view = TerrainView.prototype as unknown as View;

const duelOn = (map: MapId) => createDuel({
  seed: 1, map, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' },
});

/** All of the match that is cells: what the terrain renderer is given, and more. */
const cellsOf = ({ terrain: { height, kind, crater, roof }, cracked, deep }: MatchState) => JSON.stringify(
  [[...height], [...kind], [...crater], roof ?? null, cracked, deep ?? null],
);

/** Calls `during` while the terrain of a bare cell is the ground under its column. */
function whileBare(during: (cell: number) => void): void {
  const { asGround } = view;
  vi.spyOn(view, 'asGround').mockImplementation(function (this: View, t, i, draw) {
    asGround.call(this, t, i, () => {
      if (this.bare[i] === 1) during(i);
      draw();
    });
  });
}

describe.each(QUALITIES)('the renderer and the cells of the match, %s quality', (quality) => {
  let renderer: SceneRenderer;
  beforeEach(() => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  });
  afterEach(() => {
    renderer.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const show = (state: MatchState, frames = 5) => {
    for (let i = 0; i < frames; i++) renderer.frame(state, FRAME);
  };

  it.each(MAP_IDS)('%s: loading, drawing and a shot leave them as the rules alone have them', (map) => {
    const [duel, alone] = [duelOn(map), duelOn(map)];
    const bare: number[] = [];
    let compared = cellsOf(duel.state);
    let written = 0;
    whileBare((cell) => {
      bare.push(cell);
      if (cellsOf(duel.state) !== compared) written++;
    });
    renderer.loadMatch(duel.state);
    show(duel.state);
    expect(cellsOf(duel.state)).toBe(cellsOf(alone.state));

    // Onto a model where the map has one, else into dry ground at the middle of the map.
    const { kind } = duel.state.terrain;
    const cell = bare[0] ?? kind.findIndex((k, i) => i >= 24 * MAP_W + 32 && k !== Block.Water);
    const spot = { x: (cell % MAP_W) + 0.5, y: duel.state.terrain.height[cell] + 0.6, z: Math.floor(cell / MAP_W) + 0.5 };
    const events = throwOnto(duel, 'player', [spot]);
    throwOnto(alone, 'player', [spot]);
    compared = cellsOf(duel.state);
    renderer.handle(events, duel.state);
    show(duel.state, 90);
    expect(events.map(({ type }) => type).some((type) => ['terrainChanged', 'buildingHit', 'slabHit', 'spanHit'].includes(type))).toBe(true);
    expect(cellsOf(duel.state)).toBe(cellsOf(alone.state));
    expect(written).toBe(0);
  });

  it('keeps them as they were when the drawing of a bare cell throws', () => {
    const { state } = duelOn('taipei');
    const before = cellsOf(state);
    let during = '';
    whileBare(() => {
      during = cellsOf(state);
      throw new Error('no drawing');
    });
    expect(() => renderer.loadMatch(state)).toThrow('no drawing');
    expect(during).toBe(before);
    expect(cellsOf(state)).toBe(before);
  });
});
