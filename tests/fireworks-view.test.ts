// What a player sees, hears and reads of the fireworks of Paris.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, SimEvent } from '../src/contract';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, type Lang, t, TABLES } from '../src/i18n';
import { createRenderer } from '../src/render';
import { Hazards } from '../src/render/hazards';
import { SkyShow } from '../src/render/kit/sky';
import { MapEvents } from '../src/render/mapevents';
import { MapScene, type MapStage } from '../src/render/mapscene';
import { Res } from '../src/render/res';
import { createDuel } from '../src/sim';
import { changed } from './helpers';
import { cellOf } from './range';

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

const LANGS = Object.keys(TABLES) as Lang[];
const CELLS = [cellOf(10, 20), cellOf(40, 12), cellOf(50, 28)];
const landed: SimEvent = { type: 'salvoLanded', barrage: 'fireworks', cells: CELLS, fires: true };
const stateWith = (hidden: boolean, fires = true): MatchState => {
  const { state } = createDuel({ seed: 1, map: 'paris', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
  state.salvos = [{ barrage: 'fireworks', cells: CELLS, lands: 5, hidden, ...(fires && { fires: true as const }) }];
  return state;
};
const fx = { haze() {}, glow: { sprite() {} } } as unknown as ConstructorParameters<typeof MapScene>[1];

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => {
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

describe('the marks of the fireworks', () => {
  const shown = (view: MapEvents) => view.root.children.filter((o) => o.name === 'fireworkMark' && o.visible);

  it('are gold ones on their cells, and none of the red rings of a blast', () => {
    const view = new MapEvents(new Res());
    view.load(stateWith(false));
    view.animate(1);
    expect(shown(view).map(({ position: { x, z } }) => [x, z])).toEqual([[10.5, 20.5], [40.5, 12.5], [50.5, 28.5]]);
    const rings = new Hazards(new Res(), fx, 'low');
    rings.load(stateWith(false), []);
    expect((rings as unknown as { marked: number[] }).marked).toEqual([]);
    rings.sync(stateWith(false, false));
    expect((rings as unknown as { marked: number[] }).marked).toEqual(CELLS);
  });

  it('are gone once they have come down, and are none for hidden ones or for shells', () => {
    const view = new MapEvents(new Res());
    view.load(stateWith(false));
    view.landed();
    expect(shown(view)).toEqual([]);
    for (const state of [stateWith(true), stateWith(false, false)]) {
      view.load(state);
      expect(shown(view)).toEqual([]);
    }
  });
});

describe('a gold mark on ground that is dug away', () => {
  it('goes down with it', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const loads = vi.spyOn(MapEvents.prototype, 'load');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    const state = stateWith(false);
    renderer.loadMatch(state);
    renderer.frame(state, 1 / 60);
    const mark = (loads.mock.contexts[0] as MapEvents).root.children[0];
    const cell = CELLS[0];
    const { height, crater } = state.terrain;
    expect(mark.position.y).toBeCloseTo(height[cell] + 0.12, 6); // on open ground
    height[cell] -= 2;
    crater[cell] = 1;
    renderer.handle([changed(state.terrain, [cell])], state);
    renderer.frame(state, 1 / 60);
    expect([mark.visible, mark.position.y]).toEqual([true, expect.closeTo(height[cell] + 0.12, 6)]);
    renderer.dispose();
    loads.mockRestore();
  });
});

describe('the rockets', () => {
  /** The largest number of pieces in the air at once, and how near the bursts come to the cells. */
  function show(map: 'paris' | 'taipei' | 'tokyo',cells: number[]) {
    const sky = new SkyShow(new Res(), 'low');
    sky.load(map);
    sky.launch(cells);
    const mesh = sky.root.children.find((o) => o.name === 'fireworks' || o.name === 'rockets') as THREE.InstancedMesh | undefined;
    const m = new THREE.Matrix4();
    const at = new THREE.Vector3();
    let near = Infinity;
    let seen = false;
    for (let i = 0; i < 300 && mesh; i++) {
      sky.update(1 / 60);
      seen ||= mesh.visible;
      if (!mesh.visible) break;
      for (let k = 0; k < mesh.count; k++) {
        mesh.getMatrixAt(k, m);
        if (m.elements[0] > 0) near = Math.min(near, at.setFromMatrixPosition(m).distanceTo(new THREE.Vector3(40.5, 8, 12.5)));
      }
    }
    return { seen, near, over: !mesh?.visible };
  }

  it('go up over Paris and burst over the cells, then all is dark again; no other map has them', () => {
    const paris = show('paris', CELLS);
    expect([paris.seen, paris.near < 1.5, paris.over]).toEqual([true, true, true]);
    expect(show('taipei', CELLS).seen).toBe(false); // those are the winner's
    expect(show('tokyo', CELLS).seen).toBe(false);
  });

  it('are not sent up for the winner in Paris', () => {
    const sky = new SkyShow(new Res(), 'low');
    sky.load('paris');
    sky.celebrate();
    sky.update(0.1);
    expect(sky.root.children.every((o) => !o.visible)).toBe(true);
  });
});

describe('the scene of their landing', () => {
  it('has its own stage and drops no shells, and the rest waits until they are down', () => {
    const scene = new MapScene(new Res(), fx);
    const [stages, cues]: [MapStage[], string[]] = [[], []];
    scene.onBegin = (stage) => void stages.push(stage);
    scene.onCue = (cue) => void cues.push(cue);
    expect(scene.begin([landed, { type: 'groundLit', cells: CELLS } as unknown as SimEvent], stateWith(false), [])).toEqual(['landed', 'landed']);
    let most = 0;
    for (let i = 0; i < 120; i++) {
      scene.update(1 / 60);
      most = Math.max(most, scene.shells.count);
    }
    expect([stages, cues, most, scene.playing]).toEqual([['fireworks'], ['landed'], 0, false]);
  });
});

describe('what is said of them', () => {
  it.each(LANGS)('is a notice with the turns left, and a line in the guide, in %s', (lang) => {
    setLang(lang);
    const said: string[] = [];
    const { announce } = createAnnouncer((text) => said.push(text));
    announce([{ type: 'salvoAnnounced', barrage: 'fireworks', cells: CELLS, turns: 2, fires: true }]);
    announce([{ type: 'salvoAnnounced', barrage: 'guns', cells: CELLS, turns: 2 }]);
    expect(said).toEqual([t('toast.fireworksAnnounced', { turns: 2 })]);
    for (const text of [said[0], t('guide.case.salvo.fireworks', { turns: 2, burns: 2 })]) expect(text).not.toMatch(/\{\w+\}|guide\.|toast\./);
  });
});
