import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type MapId, type ProjectileState, type ShellId, type Sim, type SimEvent } from '../src/contract';
import { createRenderer, type SceneRenderer } from '../src/render';
import { offMap, outBy, seenPreview } from '../src/render/beyond';
import { BoxTerrain } from '../src/render/boxes';
import { CameraRig } from '../src/render/camera';
import { Effects } from '../src/render/effects';
import { CLEAR } from '../src/render/outskirts';
import { Projectiles } from '../src/render/projectiles';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { Surround } from '../src/render/surround';
import { THEMES } from '../src/render/themes';
import type { Landmark } from '../src/render/themes/parts';
import { ToppledView } from '../src/render/toppled';
import { VoxelTerrain } from '../src/render/voxels';
import { VEHICLES } from '../src/sim/data';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { AVENUE, CROSS_STREETS, TOWER_HIGH } from '../src/sim/maps/downtown';
import { createSim, resumeSim } from '../src/sim';
import { createMatch } from '../src/sim/match';
import { isFuseLit } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, MAP_IDS } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { IDLE } from './helpers';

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
const MAX_TRIANGLES: Record<Quality, number> = { high: 60000, low: 15000 };
const MAX_DRAWS = 12;
/** The most that the terrain of the first maps, City and River, took before they were removed: the measure for all others. */
const FIRST_MAPS: Record<Quality, { terrain: number; draws: number }> = {
  high: { terrain: 102924, draws: 10 }, low: { terrain: 49116, draws: 5 },
};
const VOXEL = 0.25;
const SEEDS = [1, 7, 42];

function surroundings(map: MapId, quality: Quality, seed = 7) {
  const res = new Res();
  const world = generateMap(map, mulberry32(seed));
  const surround = new Surround(res, quality);
  surround.load(map, world.terrain);
  surround.group.updateMatrixWorld(true);
  return { res, world, surround };
}

const meshes = (surround: Surround) => surround.group.children as THREE.Mesh[];
const triangles = (surround: Surround) => meshes(surround).reduce((n, m) => n + m.geometry.index!.count / 3, 0);
const bytes = (surround: Surround) => meshes(surround).map((m) => (
  ['position', 'aColor', 'aFace'].map((name) => [...(m.geometry.getAttribute(name) as THREE.BufferAttribute).array].join()).join('|')
));

describe.each(QUALITIES)('surroundings on %s quality', (quality) => {
  it.each(MAP_IDS)('%s: stay within the limits and go when the match changes', (map) => {
    for (const seed of SEEDS) {
      const { surround, res } = surroundings(map, quality, seed);
      expect(triangles(surround)).toBeGreaterThan(0);
      expect(triangles(surround)).toBeLessThanOrEqual(MAX_TRIANGLES[quality]);
      expect(meshes(surround).length).toBeLessThanOrEqual(MAX_DRAWS);

      const old = meshes(surround).slice();
      let freed = 0;
      for (const m of old) m.geometry.addEventListener('dispose', () => void freed++);
      surround.load('forest', generateMap('forest', mulberry32(seed)).terrain);
      expect(freed).toBe(old.length);
      expect(meshes(surround).some((m) => old.includes(m))).toBe(false);
      const last = meshes(surround).slice();
      for (const m of last) m.geometry.addEventListener('dispose', () => void freed++);
      res.dispose();
      expect(freed).toBe(old.length + last.length);
    }
  });

  it.each(MAP_IDS)('%s: the apron meets the edge of the map', (map) => {
    const { surround, world } = surroundings(map, quality);
    const near = (x: number, z: number, cell: number) => {
      // Where a building stands on the border, the ground under it.
      expect(Math.abs(surround.top(x, z) - world.ground[cell]), `${x}, ${z}`).toBeLessThanOrEqual(VOXEL);
    };
    for (let x = VOXEL / 2; x < MAP_W; x += VOXEL) {
      near(x, -VOXEL / 2, Math.floor(x));
      near(x, MAP_D + VOXEL / 2, (MAP_D - 1) * MAP_W + Math.floor(x));
    }
    for (let z = VOXEL / 2; z < MAP_D; z += VOXEL) {
      near(-VOXEL / 2, z, Math.floor(z) * MAP_W);
      near(MAP_W + VOXEL / 2, z, Math.floor(z) * MAP_W + MAP_W - 1);
    }
  });

  it.each(MAP_IDS)('%s: what is drawn stands as high as the shots are told', (map) => {
    const { surround } = surroundings(map, quality);
    const ray = new THREE.Raycaster();
    const down = new THREE.Vector3(0, -1, 0);
    let points = 0;
    let same = 0;
    for (let n = 0; n < 200; n++) {
      const a = n * 2.4;
      const x = MAP_W / 2 + Math.cos(a) * (34 + n * 0.5) + 0.013;
      const z = MAP_D / 2 + Math.sin(a) * (23 + n * 0.5) + 0.017;
      if (!offMap(x, z)) continue;
      ray.set(new THREE.Vector3(x, 60, z), down);
      const [hit] = ray.intersectObjects(meshes(surround));
      points++;
      if (Math.abs(hit.point.y - surround.top(x, z)) <= VOXEL) same++;
    }
    // Shots ignore shrubs and poles, and take a stepped crown or roof for a block.
    expect(points).toBeGreaterThan(100);
    expect(same / points).toBeGreaterThan(0.75);
  });

  it.each(MAP_IDS)('%s: nothing tall stands where the camera behind a gun can be', (map) => {
    const { surround, world } = surroundings(map, quality);
    /** Ground of the map's edge next to a point, a slope's included. */
    const edge = (x: number, z: number) => (
      world.ground[Math.max(0, Math.min(MAP_D - 1, Math.floor(z))) * MAP_W + Math.max(0, Math.min(MAP_W - 1, Math.floor(x)))]
    );
    for (let z = -CLEAR + 0.5; z < MAP_D + CLEAR; z++) {
      for (let x = -CLEAR + 0.5; x < MAP_W + CLEAR; x++) {
        if (offMap(x, z)) expect(surround.top(x, z), `${x}, ${z}`).toBeLessThanOrEqual(Math.max(6, edge(x, z) + 1));
      }
    }
  });

  it.each(MAP_IDS)('%s: no empty space below the horizon from the aim camera', (map) => {
    const { surround, res } = surroundings(map, quality);
    const sim = createMatch({ playerVehicle: 'tiger2', computerVehicle: 'abrams', playerShell: 'shell', seed: 7, map }, mulberry32(7));
    const { state } = sim;
    const { terrain, player } = state;
    surround.load(map, terrain);
    surround.group.updateMatrixWorld(true);
    const view = new BoxTerrain(res);
    view.load(terrain);
    const rig = new CameraRig(view, surround);
    rig.mode = 'barrel';
    const ray = new THREE.Raycaster();
    const { radius } = VEHICLES[player.id];
    let left = 0;
    // New York has towers on most of the edge: there the ends of the streets are looked from as well.
    const streets = map !== 'downtown' ? [] : [
      ...CROSS_STREETS.flatMap(([x0, x1]) => [[(x0 + x1 + 1) / 2, radius], [(x0 + x1 + 1) / 2, MAP_D - radius]]),
      [radius, AVENUE[0] + radius], [MAP_W - radius, AVENUE[0] + radius], [radius, AVENUE[1] + 1 - radius], [MAP_W - radius, AVENUE[1] + 1 - radius],
    ];
    for (const [x, z] of [
      [radius, radius], [MAP_W - radius, radius], [radius, MAP_D - radius], [MAP_W - radius, MAP_D - radius], [MAP_W / 2, MAP_D / 2],
      [MAP_W / 2, radius], [MAP_W / 2, MAP_D - radius], [radius, MAP_D / 2], [MAP_W - radius, MAP_D / 2], ...streets,
    ]) {
      for (let turn = 0; turn < 8; turn++) {
        player.x = x;
        player.z = z;
        player.yaw = (turn * Math.PI) / 4;
        refreshVehicle(player, terrain);
        // No vehicle gets up onto a tower of New York, whose camera would look over the fog.
        if (map === 'downtown' && player.y >= OPEN_GROUND + TOWER_HIGH[0]) continue;
        rig.reset();
        const camera = rig.update(state, 1, 0) as THREE.PerspectiveCamera;
        for (const pitch of [-2, -12, -35]) {
          const p = THREE.MathUtils.degToRad(pitch);
          const dir = new THREE.Vector3(Math.sin(player.yaw) * Math.cos(p), Math.sin(p), Math.cos(player.yaw) * Math.cos(p));
          if (strikesMap(camera.position, dir, terrain.height)) continue;
          left++;
          ray.set(camera.position, dir);
          ray.far = camera.far;
          const hits = ray.intersectObjects(meshes(surround));
          expect(hits.length, `from ${x}, ${z}, turn ${turn}, pitch ${pitch}`).toBeGreaterThan(0);
        }
      }
    }
    expect(left).toBeGreaterThan(40);
  });

  it('have a landmark on every map', () => {
    expect(MAP_IDS.filter((map) => !THEMES[map].landmarks)).toEqual([]);
  });

  it.each(MAP_IDS.filter((map) => THEMES[map].landmarks))('%s: the landmarks show in the aim camera', (map) => {
    const { surround, res } = surroundings(map, quality);
    const { state } = createMatch({ playerVehicle: 'tiger2', computerVehicle: 'abrams', playerShell: 'shell', seed: 7, map }, mulberry32(7));
    const { terrain, player } = state;
    surround.load(map, terrain);
    surround.group.updateMatrixWorld(true);
    const view = new BoxTerrain(res);
    view.load(terrain);
    const rig = new CameraRig(view, surround);
    rig.mode = 'barrel';
    rig.resize(2);
    const { radius } = VEHICLES[player.id];
    const ray = new THREE.Raycaster();
    const [eye, look] = [new THREE.Vector3(), new THREE.Vector3()];
    let blocked = 0;
    const landmarks = THEMES[map].landmarks!;
    for (const { x, z, top } of landmarks) {
      expect(outBy(x, z)).toBeGreaterThan(CLEAR);
      let highest = 0;
      for (let a = -6; a <= 6; a += 0.5) for (let b = -6; b <= 6; b += 0.5) highest = Math.max(highest, surround.top(x + a, z + b));
      // Thin tips take no shots, so the listed top may stand out above.
      expect(highest, `${x}, ${z}: drawn as high as listed`).toBeLessThanOrEqual(top);
      expect(highest, `${x}, ${z}: drawn as high as listed`).toBeGreaterThan(top * 0.7);
    }
    /** How many of eight directions from a place show the point at this share of a landmark's height. */
    const seen = (px: number, pz: number, { x, z, top }: Landmark, share: number, past: boolean) => {
      const point = new THREE.Vector3(x, 3 + (top - 3) * share, z);
      let n = 0;
      for (let turn = 0; turn < 8; turn++) {
        player.x = px;
        player.z = pz;
        player.yaw = (turn * Math.PI) / 4;
        refreshVehicle(player, terrain);
        rig.reset();
        const camera = rig.update(state, 1, 0) as THREE.PerspectiveCamera;
        camera.updateMatrixWorld(true);
        const at = point.clone().project(camera);
        if (Math.abs(at.x) > 0.95 || Math.abs(at.y) > 0.95 || at.z > 1) continue;
        const depth = -point.clone().applyMatrix4(camera.matrixWorldInverse).z;
        if (depth < 0 || depth > 28 + 82 * 0.7) continue; // the fog has left something of it
        const dir = point.clone().sub(camera.position);
        const far = dir.length();
        dir.normalize();
        ray.set(camera.position, dir);
        ray.far = far - 9;
        if (ray.intersectObjects(meshes(surround)).length > 0) continue;
        // What stands between the camera and just past the own vehicle is cleared away.
        rig.sight(state, eye, look);
        if (past && hidden(camera.position, dir, terrain.height, Math.hypot(look.x - eye.x, look.z - eye.z))) {
          blocked++;
          continue;
        }
        n++;
      }
      return n;
    };
    for (const mark of landmarks) {
      expect(seen(MAP_W / 2, MAP_D / 2, mark, 0.45, false), `${mark.x}, ${mark.z} from the middle`).toBeGreaterThan(0);
    }
    // From most of the map one of them shows over the buildings of the map as well.
    let places = 0;
    let good = 0;
    for (let z = 2; z < MAP_D - 1; z += 4) {
      for (let x = 2; x < MAP_W - 1; x += 4) {
        const cell = z * MAP_W + x;
        if (terrain.height[cell] > 3 + (map === 'hongkong' ? 5 : 2) || terrain.kind[cell] === Block.Water) continue;
        places++;
        if (landmarks.some((mark) => [0.45, 0.7].some((share) => seen(Math.max(radius, x + 0.5), z + 0.5, mark, share, true) > 0))) good++;
      }
    }
    console.log(`${map}, ${quality}: a landmark in view from ${Math.round((good / places) * 100)}% of ${places} places, ${blocked} views blocked`);
    expect(good / places).toBeGreaterThan(0.6);
  });

  it('cost of every map: triangles and draw calls', () => {
    const rows = MAP_IDS.map((map) => {
      const { surround, world, res } = surroundings(map, quality);
      const view = quality === 'high' ? new VoxelTerrain(res) : new BoxTerrain(res);
      view.load(world.terrain, THEMES[map].look);
      let count = 0;
      let draws = 0;
      view.group.traverse((o) => {
        const mesh = o as THREE.InstancedMesh;
        if (!mesh.isMesh || !mesh.visible || (mesh.isInstancedMesh && mesh.count === 0)) return;
        const { index, drawRange } = mesh.geometry;
        count += (Math.min(index!.count, drawRange.count) / 3) * (mesh.isInstancedMesh ? mesh.count : 1);
        draws++;
      });
      return { map, terrain: count, draws, around: triangles(surround), aroundDraws: meshes(surround).length };
    });
    console.log([`${quality}: map, terrain triangles / draw calls, surroundings triangles / draw calls`,
      ...rows.map((r) => `${r.map}: ${r.terrain} / ${r.draws}, ${r.around} / ${r.aroundDraws}`)].join('\n'));
    const most = FIRST_MAPS[quality];
    for (const r of rows) {
      expect(r.terrain, r.map).toBeLessThanOrEqual(most.terrain * 1.1);
      expect(r.draws, r.map).toBeLessThanOrEqual(most.draws + 1);
    }
  });

  it('are the same for the same map and differ between seeds', () => {
    const of = (seed: number) => bytes(surroundings('forest', quality, seed).surround);
    expect(of(5)).toEqual(of(5));
    expect(of(5)).not.toEqual(of(6));
  });
});

/** Whether something on the playable area stands in the way of a ray, from `start` on. */
function hidden(from: THREE.Vector3, dir: THREE.Vector3, height: Uint8Array, start: number): boolean {
  for (let s = start; s < 120; s += 0.25) {
    const [x, y, z] = [from.x + dir.x * s, from.y + dir.y * s, from.z + dir.z * s];
    if (!offMap(x, z) && y < height[Math.floor(z) * MAP_W + Math.floor(x)]) return true;
  }
  return false;
}

/** Whether a ray ends on the playable area. */
function strikesMap(from: THREE.Vector3, dir: THREE.Vector3, height: Uint8Array): boolean {
  for (let s = 0; s < 120; s += 0.1) {
    const [x, y, z] = [from.x + dir.x * s, from.y + dir.y * s, from.z + dir.z * s];
    if (!offMap(x, z) && y <= height[Math.floor(z) * MAP_W + Math.floor(x)] + VOXEL) return true;
  }
  return false;
}

/** A match in which the player stands at the west edge, or that far from it, and fires, by default outwards. */
function edgeShot(map: MapId, shell: ShellId, yaw = -Math.PI / 2, pitch = 0.6, x = 4): { sim: Sim; fired: SimEvent[] } {
  const rng = mulberry32(3);
  const sim = createMatch({ playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: shell, seed: 3, map }, rng);
  const { player, terrain } = sim.state;
  player.x = x;
  refreshVehicle(player, terrain);
  sim.endMove();
  sim.setAim(yaw, pitch);
  sim.fire();
  return { sim, fired: sim.step(0, IDLE) };
}

describe.each(QUALITIES)('shots past the border on %s quality', (quality) => {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.3, 3000);

  function drawing(sim: Sim) {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    const res = new Res();
    const surround = new Surround(res, quality);
    surround.load(sim.state.map, sim.state.terrain);
    const view = new BoxTerrain(res);
    view.load(sim.state.terrain);
    const fx = { land: vi.fn(), trail: vi.fn(), feather: vi.fn(), haze: vi.fn(), glow: { sprite: vi.fn(), ember: vi.fn() } };
    const shots = new Projectiles(res, fx as unknown as Effects, surround);
    const draw = (dt: number) => shots.update(sim.state.projectiles, sim.state.terrain, view, dt, 0, 1, camera, 400);
    return { surround, fx, shots, draw };
  }
  afterEach(() => vi.unstubAllGlobals());

  const SHELLS: ShellId[] = ['shell', 'boulder', 'lance', 'rooster', 'molotov', 'bomb1910'];
  it.each(MAP_IDS.flatMap((map, i) => [[map, SHELLS[i % 5]], [map, 'bomb1910']] as [MapId, ShellId][]))(
    '%s, %s: seen until it reaches the ground outside, where it lands once', (map, shell) => {
      const { sim } = edgeShot(map, shell);
      const { surround, fx, shots, draw } = drawing(sim);
      const [p] = sim.state.projectiles;
      let landedIn = -1;
      let ended: ProjectileState['pos'] | null = null;
      for (let i = 0; i < 1200 && (sim.state.projectiles.length > 0 || i === 0); i++) {
        draw(FRAME);
        if (landedIn < 0 && fx.land.mock.calls.length > 0) landedIn = i;
        const at = shots.shown(p);
        if (offMap(at.x, at.z)) expect(at.y).toBeGreaterThanOrEqual(Math.min(surround.top(at.x, at.z), 3) - 2.3);
        for (const e of sim.step(FRAME, IDLE)) if (e.type === 'impact') ended = shots.shownAt(e.pos);
      }
      draw(FRAME);
      draw(FRAME);
      expect(fx.land).toHaveBeenCalledTimes(1);
      const [at] = fx.land.mock.calls[0];
      expect(outBy(at.x, at.z)).toBeGreaterThan(5);
      // On the ground, or against the side of something.
      expect(at.y).toBeGreaterThanOrEqual(surround.top(at.x, at.z) - 0.01);
      if (shell !== 'bomb1910') return;
      expect(landedIn).toBeGreaterThan(0);
      expect(ended).toBeNull(); // it has touched nothing on the map, and never goes off
    });

  it('the fuse of a 1910 shell sparks from its first touch on, not in the flight before it', () => {
    const { sim } = edgeShot('farm', 'bomb1910',Math.PI / 2, 0.2);
    const { shots, draw } = drawing(sim);
    const [p] = sim.state.projectiles;
    const { live, frames } = shots as unknown as { live: Map<number, { spark?: THREE.Object3D; body?: THREE.Mesh }>; frames: Map<string, THREE.BufferGeometry[]> };
    const count = { dark: 0, lit: 0 };
    while (sim.state.projectiles.length > 0) {
      draw(FRAME);
      const isLit = isFuseLit(p);
      const { spark, body } = live.get(p.id)!;
      expect(body ? frames.get('bomb1910')!.indexOf(body.geometry) : spark!.visible).toBe(body ? (isLit ? 0 : 2) : isLit);
      count[isLit ? 'lit' : 'dark']++;
      sim.step(FRAME, IDLE);
    }
    expect([count.dark > 10, count.lit > 100]).toEqual([true, true]);
  });

  it('a shot that comes down on the map has no such landing', () => {
    const { sim } = edgeShot('farm', 'shell',Math.PI / 2, 0.2);
    const { fx, draw } = drawing(sim);
    const events: SimEvent[] = [];
    while (sim.state.projectiles.length > 0) {
      draw(FRAME);
      events.push(...sim.step(FRAME, IDLE));
    }
    draw(FRAME);
    expect(events.some((e) => e.type === 'impact')).toBe(true);
    expect(fx.land).not.toHaveBeenCalled();
  });

  it('a slow picture does not lose the landing', () => {
    const { sim } = edgeShot('forest', 'shell');
    const { fx, draw } = drawing(sim);
    while (sim.state.projectiles.length > 0) {
      draw(0.5);
      sim.step(0.5, IDLE);
    }
    draw(0.5);
    expect(fx.land).toHaveBeenCalledTimes(1);
  });

  it('the end of the match does not take a shot out of the air outside', () => {
    const { sim } = edgeShot('forest', 'shell');
    const { fx, shots, draw } = drawing(sim);
    while (!offMap(sim.state.projectiles[0].pos.x, 20)) sim.step(FRAME, IDLE);
    draw(FRAME);
    sim.state.projectiles.length = 0;
    shots.over = true;
    for (let i = 0; i < 600; i++) draw(FRAME);
    expect(fx.land).toHaveBeenCalledTimes(1);
  });

  it('a bomb that rolls over the border rolls on at the height of the ground', () => {
    const { sim } = edgeShot('forest', 'bomb1910', -Math.PI / 2, -0.2, 11);
    const { surround, fx, shots, draw } = drawing(sim);
    const [p] = sim.state.projectiles;
    let outside = 0;
    while (sim.state.projectiles.length > 0) {
      draw(FRAME);
      const at = shots.shown(p);
      if (p.rolling && offMap(at.x, at.z)) {
        outside++;
        const above = at.y - surround.top(at.x, at.z);
        expect(above).toBeGreaterThan(-1e-5);
        expect(above).toBeLessThan(0.06); // it takes a moment to come down from a low thing that it has rolled over
      }
      sim.step(FRAME, IDLE);
    }
    expect(outside).toBeGreaterThan(10);
    expect(fx.land).toHaveBeenCalledTimes(1);
  });

  it('the aim line ends where the shot will be seen to land', () => {
    const { surround } = surroundings('farm', quality);
    const points = [0, 1, 2, 3, 4].map((n) => ({ x: -n * 2, y: 4 - n * 1.1, z: 20 }));
    const seen = seenPreview(surround, { points, landing: points[4] });
    expect(seen.landing).toEqual(seen.points[seen.points.length - 1]);
    expect(Math.abs(seen.landing!.y - surround.top(seen.landing!.x, 20))).toBeLessThanOrEqual(VOXEL);
    const inside = { points: points.map((q) => ({ ...q, x: q.x + 20 })), landing: null };
    expect(seenPreview(surround, inside)).toBe(inside);
  });
});

describe.each(QUALITIES)('the renderer with a shot past the border, %s quality', (quality) => {
  let renderer: SceneRenderer;
  beforeEach(() => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  });
  afterEach(() => {
    renderer.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(['shell', 'bomb1910', 'beam'] as ShellId[])('%s: draws it without holding up or changing the match', (shell) => {
    const land = vi.spyOn(Effects.prototype, 'land');
    const run = (seen: boolean) => {
      const { sim, fired } = edgeShot('beach', shell);
      const events = [...fired];
      if (seen) {
        renderer.loadMatch(sim.state);
        renderer.setView('barrel');
        renderer.handle(fired, sim.state);
        for (let i = 0; renderer.windingUp(); i++) {
          expect(i).toBeLessThan(600);
          renderer.frame(sim.state, FRAME);
        }
      }
      let steps = 0;
      for (; sim.state.turn === 'player'; steps++) {
        const batch = sim.step(FRAME, IDLE);
        events.push(...batch);
        if (!seen) continue;
        renderer.handle(batch, sim.state);
        renderer.frame(sim.state, FRAME);
      }
      return JSON.stringify([steps, events, sim.state.player, sim.state.computer]);
    };
    expect(run(true)).toBe(run(false));
    expect(land).toHaveBeenCalledTimes(shell === 'beam' ? 0 : 1);
  });
});

describe.each(QUALITIES)('the surroundings of one match, loaded again, %s quality', (quality) => {
  const config = { playerVehicle: 'tiger2', computerVehicle: 'abrams', playerShell: 'shell', seed: 7, map: 'downtown' } as const;
  beforeEach(() => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const startOf = ({ terrain }: Sim['state']) => ({ ...terrain, height: terrain.height.slice(), kind: terrain.kind.slice() });

  /** What a renderer has around the map once it has loaded this state of a match that began on `laid`. */
  function loaded(state: Sim['state'], laid?: Sim['state']['terrain']): string[] {
    const spy = vi.spyOn(Surround.prototype, 'load');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state, laid);
    const around = bytes(spy.mock.contexts[spy.mock.contexts.length - 1] as Surround);
    renderer.dispose();
    spy.mockRestore();
    return around;
  }

  /** A crater or a broken building on the cells of a rectangle. */
  function dig({ height, kind }: Sim['state']['terrain'], x0: number, x1: number, z0: number, z1: number): void {
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) [height[z * MAP_W + x], kind[z * MAP_W + x]] = [1, Block.Dirt];
    }
  }

  it.each([
    ['in the middle of the map', MAP_W / 2 - 2, MAP_W / 2 + 2, MAP_D / 2 - 2, MAP_D / 2 + 2],
    ['at the border', 0, 4, MAP_D / 2 - 2, MAP_D / 2 + 2],
  ])('stay as they were after damage %s', (_name, x0, x1, z0, z1) => {
    const { state } = createSim(config);
    const laid = startOf(state);
    const before = loaded(state, laid);
    dig(state.terrain, x0, x1, z0, z1);
    expect(loaded(state, laid)).toEqual(before);
  });

  it('stay as they were in a resumed saved match', () => {
    const sim = createSim(config);
    const before = loaded(sim.state, startOf(sim.state));
    const start = sim.state.terrain.height.slice();
    let from = null;
    for (let turn = 0; turn < 20 && !from; turn++) {
      if (sim.state.turn === 'player' && sim.state.phase === 'move') {
        sim.endMove();
        sim.setAim(Math.PI / 2, 0.6);
        sim.fire();
      }
      for (let i = 0; i < 3600 && sim.state.turn === 'player'; i++) sim.step(FRAME, IDLE);
      for (let i = 0; i < 3600 && sim.state.turn !== 'player'; i++) sim.step(FRAME, IDLE);
      const begun = sim.turnBegun();
      if (begun && sim.state.terrain.height.some((h, i) => h !== start[i])) from = begun;
    }
    const resumed = resumeSim(config, structuredClone({ ...from!, told: 0 }));
    expect(resumed!.state.terrain.height).not.toEqual(start);
    expect(loaded(resumed!.state, createSim(config).state.terrain)).toEqual(before);
  });

  // Water, barges, ferry and what has toppled are arranged in the picture before the surroundings go by it.
  it.each(MAP_IDS)('%s: look at the start as the state alone makes them, and stay so', (map) => {
    const { state } = createSim({ ...config, map });
    const laid = startOf(state);
    const before = loaded(state);
    expect(loaded(state, laid)).toEqual(before);
    dig(state.terrain, 0, 4, 0, MAP_D);
    dig(state.terrain, MAP_W / 2 - 4, MAP_W / 2 + 4, 0, MAP_D);
    expect(loaded(state, laid)).toEqual(before);
  });

  /** What a renderer draws on the map itself once it has loaded this state: the columns and what lies of a fallen building. */
  function onMap(state: Sim['state'], laid?: Sim['state']['terrain']): { height: number[]; kind: number[]; fallen: string[] } {
    const columns = [vi.spyOn(VoxelTerrain.prototype, 'load'), vi.spyOn(BoxTerrain.prototype, 'load')];
    const toppled = vi.spyOn(ToppledView.prototype, 'load');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state, laid);
    const [drawn] = columns.flatMap((spy) => spy.mock.calls).map(([terrain]) => terrain);
    const fallen = (toppled.mock.contexts[0] as ToppledView).root.children.flatMap((node) => node.children.length ? node.children : [node])
      .map((mesh) => (mesh as THREE.Mesh).geometry.getAttribute('position').array.join());
    const shown = { height: [...drawn.height], kind: [...drawn.kind], fallen };
    renderer.dispose();
    for (const spy of [...columns, toppled]) spy.mockRestore();
    return shown;
  }

  it('leave the map itself and its fallen building as the match is now, not as it began', () => {
    const { state } = createSim({ ...config, map: 'shanghai' });
    const laid = startOf(state);
    for (const { area: [x0, x1, z0, z1], kind } of THEMES.shanghai.toppled!) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) [state.terrain.height[z * MAP_W + x], state.terrain.kind[z * MAP_W + x]] = [OPEN_GROUND + 4, kind];
      }
    }
    dig(state.terrain, 0, 4, 0, MAP_D);
    const now = onMap(state);
    expect(now.fallen.length).toBeGreaterThan(0);
    expect(now.height).not.toEqual(onMap(createSim({ ...config, map: 'shanghai' }).state).height);
    expect(onMap(state, laid)).toEqual(now);
  });
});
