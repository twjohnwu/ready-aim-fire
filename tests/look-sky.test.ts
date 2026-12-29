// What moves in the sky around a map, in the picture only: Taipei's Ferris wheel and the winner's fireworks, and the
// airliner over Hong Kong.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_D, MAP_W, type MapId, type MatchState, type SimEvent } from '../src/contract';
import { JET_SECONDS } from '../src/game/sound';
import { createRenderer, type SceneRenderer } from '../src/render';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { FLIGHT } from '../src/render/themes/hongkong';
import { FIREWORKS } from '../src/render/themes/taipei';
import { createDuel } from '../src/sim';
import { STREET } from '../src/sim/maps/hongkong';
import { MAP_IDS } from '../src/sim/terrain';
import { throwOnto } from './helpers';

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

const FRAME = 1 / 60;
const QUALITIES: Quality[] = ['high', 'low'];
const OTHERS = MAP_IDS.filter((map) => map !== 'taipei' && map !== 'hongkong');

const duelOn = (map: MapId) => createDuel({
  seed: 1, map, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' },
});
const won: SimEvent[] = [{ type: 'over', winner: 'player' } as SimEvent];

let renderer: SceneRenderer;
let state: MatchState;

function setUp(quality: Quality): void {
  vi.stubGlobal('location', { search: `?q=${quality}` });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
}
function load(map: MapId): void {
  state = duelOn(map).state;
  renderer.loadMatch(state);
}
function run(seconds: number): void {
  for (let i = Math.round(seconds / FRAME); i > 0; i--) renderer.frame(state, FRAME);
}
const find = (name: string) => (seen.scene as THREE.Scene).getObjectByName(name);
const all = (name: string) => (seen.scene as THREE.Scene).getObjectsByProperty('name', name);

/** Where the sparks and rockets are that can be seen. */
function alight(): THREE.Vector3[] {
  const mesh = find('fireworks') as THREE.InstancedMesh | undefined;
  if (!mesh?.visible) return [];
  const m = new THREE.Matrix4();
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, m);
    if (m.getMaxScaleOnAxis() > 0) out.push(new THREE.Vector3().setFromMatrixPosition(m));
  }
  return out;
}

/** The meshes that are seen and have a triangle in this box, but for the airliner itself. */
function standingIn(box: THREE.Box3): string[] {
  const scene = seen.scene as THREE.Scene;
  scene.updateMatrixWorld(true);
  const out: string[] = [];
  const triangle = new THREE.Triangle();
  const instance = new THREE.Matrix4();
  const world = new THREE.Matrix4();
  scene.traverseVisible((o) => {
    if (!(o instanceof THREE.Mesh) || o.name === 'airliner' || o.parent?.name === 'airliner') return;
    if ((o.material as THREE.Material).type === 'ShaderMaterial') return; // the sky's dome
    const at = o.geometry.getAttribute('position');
    const index = o.geometry.index;
    const count = o instanceof THREE.InstancedMesh ? o.count : 1;
    for (let n = 0; n < count; n++) {
      world.copy(o.matrixWorld);
      if (o instanceof THREE.InstancedMesh) {
        o.getMatrixAt(n, instance);
        if (instance.getMaxScaleOnAxis() === 0) continue;
        world.multiply(instance);
      }
      for (let i = 0; i < (index?.count ?? at.count); i += 3) {
        [triangle.a, triangle.b, triangle.c].forEach((v, k) => (
          v.fromBufferAttribute(at, index ? index.getX(i + k) : i + k).applyMatrix4(world)
        ));
        if (box.intersectsTriangle(triangle)) return void out.push(`${o.name || o.parent?.name} at ${triangle.a.toArray()}`);
      }
    }
  });
  return out;
}

afterEach(() => {
  renderer.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(QUALITIES)('the sky, %s quality', (quality) => {
  beforeEach(() => setUp(quality));

  it('turns the Ferris wheel of Taipei with time, its cabins hanging', () => {
    load('taipei');
    run(1);
    const wheel = find('ferrisWheel')!;
    const first = wheel.rotation.x;
    run(5);
    expect(wheel.rotation.x).toBeGreaterThan(first + 0.3);
    expect(wheel.rotation.x).toBeLessThan(first + 1.5); // slowly
    const cabins = all('cabin');
    expect(cabins).toHaveLength(quality === 'high' ? 20 : 10);
    for (const cabin of cabins) expect(cabin.rotation.x + wheel.rotation.x).toBeCloseTo(0);
    // Around its hub and clear of the ground, out to the right of the field.
    const box = new THREE.Box3().setFromObject(wheel, true); // of its vertices, not of its turned box
    expect(box.min.x).toBeGreaterThan(MAP_W + 20);
    expect(box.min.y).toBeGreaterThan(0);
  });

  it('has a wheel on Taipei only, and an airliner on Hong Kong only', () => {
    for (const map of MAP_IDS) {
      load(map);
      run(FRAME);
      expect(all('ferrisWheel'), map).toHaveLength(map === 'taipei' ? 1 : 0);
      expect(all('airliner'), map).toHaveLength(map === 'hongkong' ? 1 : 0);
      expect(all('fireworks'), map).toHaveLength(map === 'taipei' ? 1 : 0);
    }
  });

  it('sends up fireworks over the tower as a match on Taipei ends, for a few seconds', () => {
    load('taipei');
    run(2);
    expect(alight()).toEqual([]);
    renderer.handle(won, state);
    let most = 0;
    let highest = 0;
    for (let i = 0; i < 9 * 60; i++) {
      run(FRAME);
      const now = alight();
      most = Math.max(most, now.length);
      for (const p of now) {
        highest = Math.max(highest, p.y);
        expect(Math.abs(p.x - FIREWORKS.from.x)).toBeLessThan(25);
        expect(p.z).toBeLessThan(0); // behind the field
      }
      if (i === 4 * 60) expect(now.length).toBeGreaterThan(20);
    }
    expect(highest).toBeGreaterThan(FIREWORKS.from.y + 12); // over the spire
    expect(most).toBeGreaterThan(quality === 'high' ? 150 : 28);
    expect(most).toBeLessThan(quality === 'high' ? 410 : 90);
    expect(alight()).toEqual([]);
  });

  it('sends up none on any other map', () => {
    for (const map of MAP_IDS.filter((m) => m !== 'taipei')) {
      load(map);
      renderer.handle(won, state);
      run(1);
      expect(all('fireworks'), map).toEqual([]);
    }
  });

  it('frees the fireworks and ends them as the next match is loaded', () => {
    load('taipei');
    renderer.handle(won, state);
    run(2);
    const old = find('fireworks') as THREE.InstancedMesh;
    let freed = 0;
    old.addEventListener('dispose' as never, () => freed++);
    load('taipei');
    run(2);
    expect(freed).toBe(1);
    expect(find('fireworks')).not.toBe(old);
    expect(alight()).toEqual([]);
    load('farm');
    run(FRAME);
    expect(all('fireworks')).toEqual([]);
  });

  it('has the airliner pass low over Hong Kong, hide, and come again', () => {
    load('hongkong');
    const starts: number[] = [];
    let told = 0;
    renderer.onFlyover(() => told++);
    let visible = false;
    let last = 0;
    let span: number[] = [];
    for (let i = 0; i < 200 * 60; i++) {
      run(FRAME);
      const plane = find('airliner')!;
      const { x, z } = plane.position;
      if (plane.visible && !visible) {
        starts.push(i * FRAME);
        expect(Math.abs(x - MAP_W / 2)).toBeCloseTo(MAP_W / 2 + FLIGHT.past); // off the field
        span = [x];
      } else if (plane.visible) {
        expect(Math.sign(x - last)).toBe(Math.sign(Math.cos(plane.rotation.y))); // nose first
        span.push(x);
      } else if (visible) {
        expect(Math.min(...span)).toBeLessThan(0);
        expect(Math.max(...span)).toBeGreaterThan(MAP_W); // from one side to the other
        expect(span.length * FRAME).toBeCloseTo(JET_SECONDS, 0); // as long as it is heard
      }
      if (plane.visible) expect(z).toBe(FLIGHT.z);
      visible = plane.visible;
      last = x;
    }
    expect(starts.length).toBeGreaterThanOrEqual(3);
    expect(told).toBe(starts.length);
    for (const [n, at] of starts.entries()) {
      const after = at - (starts[n - 1] ?? 0);
      expect(after).toBeGreaterThan(29.9);
      expect(after).toBeLessThan(60.1);
    }
  });

  it('keeps it just over the tallest roof and clear of the street', () => {
    load('hongkong');
    run(FRAME);
    for (let i = 0; !find('airliner')!.visible && i < 61 * 60; i++) run(FRAME);
    const box = new THREE.Box3().setFromObject(find('airliner')!, true);
    const roof = Math.max(...state.terrain.height);
    expect(box.min.y).toBeGreaterThan(roof + 1);
    expect(box.min.y).toBeLessThan(roof + 4);
    expect(box.max.z).toBeLessThan(STREET[0]); // never over the street, seen from above
    expect(box.max.z).toBeGreaterThan(5); // over the roofs of the back row
    // Nothing of the map or around it stands in its way, from one end of the pass to the other.
    const lane = new THREE.Box3(
      new THREE.Vector3(-FLIGHT.past, box.min.y, box.min.z), new THREE.Vector3(MAP_W + FLIGHT.past, box.max.y, box.max.z),
    );
    expect(standingIn(lane)).toEqual([]);
  });

  it.each(['taipei', 'hongkong'] as const)('%s: makes nothing new in 60 idle frames, nor with the show on', (map) => {
    load(map);
    run(1);
    const own = vi.spyOn(Res.prototype, 'own');
    run(1);
    expect(own).not.toHaveBeenCalled();
    if (map === 'hongkong') {
      for (let i = 0; !find('airliner')!.visible && i < 61 * 60; i++) run(FRAME); // into a pass
      expect(find('airliner')!.visible).toBe(true);
    } else renderer.handle(won, state);
    own.mockClear();
    run(1);
    expect(own).not.toHaveBeenCalled();
  });
});

/** All of the match as it can be read. */
const digest = (s: MatchState) => JSON.stringify(s, (_key, v: unknown) => (ArrayBuffer.isView(v) ? [...(v as Uint8Array)] : v));

describe.each(['taipei', 'hongkong', OTHERS[0]] as const)('the match on %s', (map) => {
  beforeEach(() => setUp('high'));

  it('is the same to its end with the renderer attached and without it', () => {
    const [duel, alone] = [duelOn(map), duelOn(map)];
    state = duel.state;
    renderer.loadMatch(state);
    run(70); // the airliner has passed
    let ended = false;
    for (let shot = 0; shot < 40 && !duel.state.winner; shot++) {
      // Each in turn, at the other.
      const turn = shot % 2 ? 'computer' : 'player';
      const { x, y, z } = duel.state[shot % 2 ? 'player' : 'computer'];
      const spot = [{ x, y: y + 0.5, z }];
      const events = throwOnto(duel, turn, spot);
      throwOnto(alone, turn, spot);
      renderer.handle(events, duel.state);
      run(2);
      ended ||= events.some((e) => e.type === 'over');
    }
    run(10);
    expect(ended).toBe(true);
    expect(digest(duel.state)).toBe(digest(alone.state));
  });
});
