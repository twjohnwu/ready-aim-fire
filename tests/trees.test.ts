import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Block, MAP_D, MAP_W, MUZZLE_SPEED, type ShellId, type Sim, type SimEvent, type UiHandlers } from '../src/contract';
import { startGame } from '../src/game/game';
import { createRenderer, type SceneRenderer } from '../src/render';
import { BoxTerrain } from '../src/render/boxes';
import { type FallFx, Falling } from '../src/render/collapse';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { THEMES } from '../src/render/themes';
import { Timber, type TimberFx } from '../src/render/timber';
import { VoxelTerrain } from '../src/render/voxels';
import { direction, launchPoint, scale, traceShot } from '../src/sim/ballistics';
import { CHRISTMAS_TREE } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { cellAt, fellTrees, generateMap, isTree } from '../src/sim/terrain';
import { drive } from '../src/sim/vehicle';
import { changed, IDLE, ofType, rig, runUntil, shoot } from './helpers';
import { oldForest } from './oldfield';
import { playScript } from './script';

const seen = vi.hoisted(() => ({ handlers: null as unknown, scene: null as unknown }));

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
vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {} }),
}));
vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, handlers: unknown) => {
    seen.handlers = handlers;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, updateHud: nothing, toast: nothing, hitBanner: nothing, showResult: nothing,
      showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing, stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

const FRAME = 1 / 60;
const QUALITIES: Quality[] = ['high', 'low'];

function plant(sim: Sim, x: number, z: number, top: number): number {
  const cell = cellAt(x, z);
  sim.state.terrain.height[cell] = top;
  sim.state.terrain.kind[cell] = Block.Leaf;
  return cell;
}

describe('trees in the rules', () => {
  it.each(['shell', 'boulder', 'lance', 'rooster'] as ShellId[])('a %s that lands beside trees fells those in its blast radius only', (shell) => {
    const fire = (sim: Sim) => {
      const { computer } = sim.state;
      return shoot(sim, { ...computer, x: computer.x - 6, y: computer.y - 0.95 });
    };
    const [{ pos, radius }] = ofType(fire(rig('abrams', 'tiger2', shell).sim), 'impact');
    const { sim } = rig('abrams', 'tiger2', shell);
    // Low ones on both sides of the line of flight.
    const cells = [-4, -3, -2, -1, 1, 2, 3, 4].map((dz) => plant(sim, pos.x, pos.z + dz, 4));
    const events = fire(sim);
    expect(ofType(events, 'impact')[0].pos).toEqual(pos);
    const near = cells.filter((c) => Math.hypot((c % MAP_W) + 0.5 - pos.x, Math.floor(c / MAP_W) + 0.5 - pos.z) <= radius);
    expect(near.length > 0).toBe(radius > 0);
    expect(near.length).toBeLessThan(cells.length);
    const { height, kind } = sim.state.terrain;
    expect(cells.filter((c) => kind[c] !== Block.Leaf)).toEqual(near);
    expect(cells.filter((c) => height[c] <= 3)).toEqual(near);
    const told = ofType(events, 'terrainChanged').flatMap((e) => e.cells);
    for (const c of near) expect(told).toContain(c);
  });

  it('a hit on a vehicle fells the trees around it', () => {
    const { sim } = rig('abrams', 'tiger2');
    const { computer, terrain } = sim.state;
    const cells = [-4, -2, 2, 4].flatMap((dz) => [-3, -2, -1, 0].map((dx) => plant(sim, computer.x + dx, computer.z + dz, 4)));
    const [{ on, pos }] = ofType(shoot(sim), 'impact');
    expect(on).toBe('vehicle');
    const near = cells.filter((c) => {
      const vertical = Math.max(0, pos.y - 4);
      return Math.hypot((c % MAP_W) + 0.5 - pos.x, Math.floor(c / MAP_W) + 0.5 - pos.z, vertical) <= 2;
    });
    expect(near.length).toBeGreaterThan(0);
    expect(near.length).toBeLessThan(cells.length);
    expect(cells.filter((c) => terrain.kind[c] !== Block.Leaf)).toEqual(near);
  });

  it.each(['lance', 'boulder', 'rooster', 'shell', 'beam', 'molotov'] as ShellId[])(
    'a tree struck by a %s falls, and its cell stops neither shots nor vehicles', (shell) => {
      const { sim } = rig('abrams', 'tiger2', shell);
      const { player, computer, terrain } = sim.state;
      const cell = plant(sim, player.x + 6, player.z, 9);
      const through = () => {
        const { pos } = traceShot(launchPoint(player, computer, terrain), scale(direction(Math.PI / 2, 0), MUZZLE_SPEED), terrain, computer);
        return pos.x > player.x + 8;
      };
      sim.endMove();
      sim.setAim(Math.PI / 2, 0);
      expect(through()).toBe(false);
      sim.fire();
      const events = [...sim.step(0, IDLE), ...runUntil(sim, () => sim.state.projectiles.length === 0)];
      expect([terrain.height[cell], terrain.kind[cell]]).toEqual([3, Block.Grass]);
      expect(ofType(events, 'terrainChanged')[0].cells).toEqual([cell]);
      expect(ofType(events, 'collapse')).toEqual([]);
      expect(through()).toBe(true);
      const from = player.x;
      for (let i = 0; i < 600 && player.x < from + 8; i++) drive(player, computer, terrain, 1, 0, FRAME);
      expect(player.x).toBeGreaterThanOrEqual(from + 8);
    },
  );

  it('the large crater still leaves scorched earth where a tree stood', () => {
    const { sim } = rig('abrams', 'tiger2', 'bomb1910');
    const first = shoot(rig('abrams', 'tiger2', 'bomb1910').sim);
    const { pos } = ofType(first, 'impact')[0];
    const cell = plant(sim, pos.x, pos.z + 4, 9);
    shoot(sim);
    const { height, kind, crater } = sim.state.terrain;
    expect([kind[cell], crater[cell]]).toEqual([Block.Scorched, 1]);
    expect(height[cell]).toBeLessThan(3);
  });

  it('leaves the ground around it behind: no grass on a pavement, bare earth amid a crater', () => {
    const world = generateMap('tokyo', mulberry32(3));
    const { terrain, ground } = world;
    const paved = [...terrain.kind.keys()].filter((c) => terrain.height[c] === CHRISTMAS_TREE && isTree(world, c) && c % MAP_W > 17 && c % MAP_W < 47);
    expect(paved.length).toBeGreaterThan(0);
    for (const c of paved) {
      expect(fellTrees(world, { x: 0, y: 3, z: 0 }, 0, c)).toEqual([c]);
      expect([Block.Concrete, Block.Road, Block.Stone]).toContain(terrain.kind[c]);
      expect(terrain.height[c]).toBe(ground[c]);
      expect(isTree(world, c)).toBe(false);
    }
    const flat = generateMap('forest', mulberry32(3));
    const cell = [...flat.terrain.kind.keys()].find((c) => isTree(flat, c))!;
    for (const dz of [-1, 0, 1]) for (const dx of [-1, 0, 1]) flat.terrain.crater[cell + dz * MAP_W + dx] = 1;
    fellTrees(flat, { x: 0, y: 3, z: 0 }, 0, cell);
    expect(flat.terrain.kind[cell]).toBe(Block.Dirt);
  });

  it('a blast high above a tree leaves it', () => {
    const world = generateMap('forest', mulberry32(3));
    const cell = [...world.terrain.kind.keys()].find((c) => isTree(world, c))!;
    const over = (lift: number) => ({ x: (cell % MAP_W) + 0.5, y: world.terrain.height[cell] + lift, z: Math.floor(cell / MAP_W) + 0.5 });
    expect(fellTrees(world, over(2.1), 2, null)).toEqual([]);
    expect(fellTrees(world, over(1.9), 2, null)).toEqual([cell]);
  });

  it('the same seed and shots fell the same trees', () => {
    onTestFinished(oldForest()); // its script was aimed among these trees
    const play = () => playScript({ playerVehicle: 'howitzer', map: 'forest', seed: 11 }).sim.state.terrain;
    const terrain = play();
    expect(play()).toEqual(terrain);
    const trees = [...generateMap('forest', mulberry32(11)).terrain.kind.keys()].filter((c) => terrain.kind[c] === Block.Leaf);
    expect(trees.length).toBeLessThan(40);
  });
});

describe.each(QUALITIES)('falling trees, %s quality', (quality) => {
  /** Trees around a blast at (30, 20) on a map in its own look, all felled at once. */
  function stage(map: 'forest' | 'tokyo' | 'dubai' = 'forest', trees: [number, number, number][] = [[33, 20, 9], [30, 24, 8], [27, 20, 5]]) {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    const size = MAP_W * MAP_D;
    const terrain = { height: new Uint8Array(size).fill(3), kind: new Uint8Array(size).fill(Block.Grass), crater: new Uint8Array(size) };
    const cells = trees.map(([x, z]) => z * MAP_W + x);
    cells.forEach((c, i) => {
      terrain.height[c] = trees[i][2];
      terrain.kind[c] = Block.Leaf;
    });
    const res = new Res();
    const view = quality === 'high' ? new VoxelTerrain(res) : new BoxTerrain(res);
    const fx = { haze: vi.fn(), spray: vi.fn() };
    const timber = new Timber(fx as unknown as TimberFx, view, res.box, quality);
    const { look } = THEMES[map];
    view.load(terrain, look);
    timber.load(terrain, look);
    const fell = (course: { x: number; z: number } | null = null) => {
      for (const c of cells) {
        terrain.height[c] = 3;
        terrain.kind[c] = Block.Grass;
      }
      view.update(terrain, cells);
      timber.felled(changed(terrain, cells), { x: 30.5, y: 3, z: 20.5 }, () => course);
    };
    return { terrain, cells, timber, fx, fell, res };
  }
  afterEach(() => void vi.unstubAllGlobals());

  const top = (o: THREE.Object3D) => new THREE.Vector3(0, 1, 0).applyQuaternion(o.quaternion);

  it('tip away from the blast, faster and faster, one after another, lie, and are gone', () => {
    const { timber, fell, fx } = stage();
    fell();
    expect(timber.live).toBe(3);
    const models = [...timber.root.children];
    for (const m of models) expect(top(m).y).toBeCloseTo(1);
    const tilt: number[][] = models.map(() => []);
    let seconds = 0;
    const down: number[] = [];
    while (timber.live > 0 && seconds < 8) {
      timber.update(FRAME);
      seconds += FRAME;
      models.forEach((m, i) => {
        tilt[i].push(top(m).angleTo(new THREE.Vector3(0, 1, 0)));
        if (down[i] === undefined && tilt[i].at(-1)! > 0.9) down[i] = seconds;
        // Away from (30.5, 20.5), on the side it stands.
        if (tilt[i].at(-1)! > 0.2) {
          expect(top(m).x * (m.position.x - 30.5) + top(m).z * (m.position.z - 20.5)).toBeGreaterThan(0);
        }
      });
    }
    expect(new Set(down.map((s) => s.toFixed(2))).size).toBe(3);
    const half = Math.floor(0.3 / FRAME);
    expect(tilt[0][half * 2]).toBeGreaterThan(2 * tilt[0][half]);
    expect(seconds).toBeGreaterThan(quality === 'high' ? 3 : 1.5);
    expect(seconds).toBeLessThan(quality === 'high' ? 5 : 3);
    expect([timber.live, timber.root.children.length]).toEqual([0, 0]);
    expect(fx.haze.mock.calls.length > 0).toBe(quality === 'high');
    expect(fx.spray).toHaveBeenCalledTimes(quality === 'high' ? 3 : 0);
  });

  it('a tree that was struck itself falls the way of the shot', () => {
    const { timber, fell } = stage();
    fell({ x: 0, z: -3 });
    for (let i = 0; i < 80; i++) timber.update(FRAME);
    for (const m of timber.root.children) expect(top(m).z).toBeLessThan(-0.5);
  });

  it('leans on a wall in its way', () => {
    const angle = (wall: boolean) => {
      const { timber, fell, terrain } = stage('forest', [[33, 20, 9]]);
      if (wall) for (let z = 18; z < 23; z++) terrain.height[z * MAP_W + 36] = 9;
      timber.load(terrain);
      terrain.kind[20 * MAP_W + 33] = Block.Leaf;
      fell();
      for (let i = 0; i < 100; i++) timber.update(FRAME);
      return top(timber.root.children[0]).y;
    };
    expect(angle(true)).toBeGreaterThan(angle(false) + 0.3);
  });

  it('a Christmas tree falls with its ornaments and star', () => {
    const parts = (height: number) => {
      const { timber, fell } = stage('tokyo', [[33, 20, height]]);
      fell();
      const box = new THREE.Box3().setFromObject(timber.root);
      let faces = 0;
      timber.root.traverse((o) => { if (o instanceof THREE.Mesh) faces += o.geometry.index!.count; });
      return { top: box.max.y, foot: box.min.y, faces };
    };
    const plain = parts(CHRISTMAS_TREE - 1);
    const decorated = parts(CHRISTMAS_TREE);
    expect(plain.top).toBeLessThanOrEqual(CHRISTMAS_TREE - 1 + 0.01);
    expect(decorated.top).toBeGreaterThan(CHRISTMAS_TREE + 0.3); // the star
    expect(decorated.foot).toBeCloseTo(3);
    expect(decorated.faces).toBeGreaterThan(plain.faces);
  });

  it('every tree has a model, also a palm, a hedge and one at the edge of the map', () => {
    const { timber, fell } = stage('dubai', [[33, 20, 8], [16, 20, 4], [0, 0, 6], [MAP_W - 1, MAP_D - 1, 5]]);
    fell();
    expect(timber.live).toBe(4);
    for (const m of timber.root.children) {
      const box = new THREE.Box3().setFromObject(m);
      expect(box.min.y).toBeCloseTo(3);
      expect(box.max.y).toBeGreaterThan(3.7);
      expect(box.containsPoint(new THREE.Vector3(m.position.x, 3.5, m.position.z))).toBe(true);
    }
  });

  it('frees its models at the end, on cancel and for a new match', () => {
    for (const stop of ['end', 'cancel', 'load'] as const) {
      const { timber, fell, terrain, res } = stage();
      fell();
      let freed = 0;
      let own = 0;
      timber.root.traverse((o) => {
        if (!(o instanceof THREE.Mesh) || o.geometry === res.box) return;
        own++;
        o.geometry.addEventListener('dispose', () => freed++);
      });
      expect(own).toBe(quality === 'high' ? 3 : 0);
      timber.update(0.5);
      if (stop === 'end') for (let i = 0; i < 400; i++) timber.update(FRAME);
      else if (stop === 'cancel') timber.cancel();
      else timber.load(terrain);
      expect([timber.live, timber.root.children.length, freed]).toEqual([0, 0, own]);
    }
  });

  it('do not also crumble like a building', () => {
    const { terrain, cells } = stage();
    const falling = new Falling(new Res(), { haze: vi.fn(), jolt: vi.fn() } as unknown as FallFx, quality);
    falling.load(terrain);
    for (const c of cells) {
      terrain.height[c] = 1;
      terrain.kind[c] = Block.Scorched;
      terrain.crater[c] = 1;
    }
    falling.dug(terrain, cells);
    falling.update(FRAME);
    expect([falling.live, falling.collapsing]).toEqual([0, false]);
  });
});

const standing = () => (seen.scene as THREE.Scene).getObjectByName('timber')!.children.length;

describe.each(QUALITIES)('the picture of a felled tree, %s quality', (quality) => {
  let nextFrame: (time: number) => void;
  let now: number;
  const frames = (n: number) => { for (let i = 0; i < n; i++) nextFrame((now += 1000 / 60)); };

  beforeEach(() => {
    now = 0;
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
    vi.stubGlobal('location', { search: `?q=${quality}` });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A real shot in the game at a tree of the forest, up to the frame in which it begins to fall. */
  function strikeTree() {
    const page = Object.assign(new EventTarget(), {
      location: { search: `?vehicle=howitzer&enemy=tiger2&shell=shell&map=forest&seed=5&q=${quality}` },
    });
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', page.location);
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
    const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
    const { player, computer, terrain } = sim.state;
    frames(5);
    sim.endMove();
    const yaw = Array.from({ length: 180 }, (_, i) => (i * Math.PI) / 90).find((angle) => {
      const from = launchPoint({ ...player, yaw: angle, pitch: 0.1 }, computer, terrain);
      const { hit, pos } = traceShot(from, scale(direction(angle, 0.1), MUZZLE_SPEED), terrain, computer);
      return hit === 'terrain' && terrain.kind[cellAt(pos.x, pos.z)] === Block.Leaf;
    });
    expect(yaw).toBeDefined();
    sim.setAim(yaw!, 0.1);
    sim.fire();
    for (let i = 0; i < 900 && standing() === 0; i++) frames(1);
    expect(standing()).toBeGreaterThan(0);
    return { sim, renderer, yaw: yaw!, handlers: seen.handlers as UiHandlers };
  }

  it('falls the way of the shot while the rules go on, and nothing is left after it', () => {
    const { sim, renderer, yaw } = strikeTree();
    const [tree] = (seen.scene as THREE.Scene).getObjectByName('timber')!.children;
    const step = vi.spyOn(sim, 'step');
    let n = 0;
    // Until the computer fires: loading its gun is a wait of its own.
    while (standing() > 0 && !(sim.state.turn === 'computer' && sim.state.phase === 'flight')) {
      expect([renderer.inScene(), renderer.collapsing(), renderer.windingUp()]).toEqual([false, false, false]);
      frames(1);
      n++;
    }
    expect(n / 60).toBeGreaterThan(quality === 'high' ? 2 : 1.4);
    expect(step.mock.calls.length).toBeGreaterThanOrEqual(n - 1);
    const top = new THREE.Vector3(0, 1, 0).applyQuaternion(tree.quaternion).setY(0).normalize();
    expect(top.x * Math.sin(yaw) + top.z * Math.cos(yaw)).toBeGreaterThan(0.99);
    for (let i = 0; i < 1200 && standing() > 0; i++) frames(1);
    expect(standing()).toBe(0);
  });

  it('stands until a beam that is still being loaded has left', () => {
    const { sim } = rig('ballista', 'tiger2', 'beam');
    const cell = plant(sim, sim.state.player.x + 6, sim.state.player.z, 9);
    const drawn = vi.spyOn((quality === 'high' ? VoxelTerrain : BoxTerrain).prototype, 'animate');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(sim.state);
    renderer.frame(sim.state, FRAME);
    sim.endMove();
    sim.setAim(Math.PI / 2, 0);
    sim.fire();
    const events = sim.step(0, IDLE);
    const shot = events.findIndex((e) => e.type === 'fired');
    renderer.handle(events.slice(0, shot + 1), sim.state);
    expect(renderer.windingUp()).toBe(true);
    renderer.frame(sim.state, FRAME);
    expect(sim.state.terrain.kind[cell]).toBe(Block.Grass);
    expect(drawn.mock.lastCall![0].kind[cell]).toBe(Block.Leaf);
    renderer.handle(events.slice(shot + 1), sim.state);
    renderer.frame(sim.state, FRAME);
    expect(drawn.mock.lastCall![0].kind[cell]).toBe(Block.Grass);
    expect(standing()).toBe(1);
  });

  it('is taken away on the way back to the title and for a new match', () => {
    for (const leave of ['quit', 'new'] as const) {
      const { handlers } = strikeTree();
      frames(10);
      const timber = (seen.scene as THREE.Scene).getObjectByName('timber')!;
      expect(timber.children.length).toBeGreaterThan(0);
      if (leave === 'quit') handlers.onQuit();
      else handlers.onStart('howitzer', 'shell');
      expect(timber.children).toHaveLength(0);
      frames(2);
      expect(timber.children).toHaveLength(0);
    }
  });

  it('falls beside a slow-motion scene, which plays to its end; endScene() clears both', () => {
    for (const cut of [false, true]) {
      const { sim } = rig('abrams', 'ballista', 'beam');
      const cell = plant(sim, 30, 5, 9);
      const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
      renderer.loadMatch(sim.state);
      renderer.frame(sim.state, FRAME);
      sim.endMove();
      const { player, computer } = sim.state;
      sim.setAim(Math.atan2(computer.x - player.x, computer.z - player.z), 0);
      sim.fire();
      const events: SimEvent[] = sim.step(FRAME, IDLE);
      expect(ofType(events, 'beam')[0].result).toBe('reflected');
      renderer.handle(events, sim.state);
      for (let i = 0; i < 300 && renderer.windingUp(); i++) renderer.frame(sim.state, FRAME);
      renderer.handle(events.slice(events.findIndex((e) => e.type === 'beam')), sim.state);
      expect(renderer.inScene()).toBe(true);
      sim.state.terrain.height[cell] = 3;
      sim.state.terrain.kind[cell] = Block.Grass;
      renderer.handle([changed(sim.state.terrain, [cell])], sim.state);
      renderer.frame(sim.state, FRAME);
      expect(standing()).toBe(1);
      if (cut) {
        renderer.endScene();
        expect([standing(), renderer.inScene()]).toEqual([0, false]);
        continue;
      }
      let n = 0;
      while (renderer.inScene() && n < 400) {
        renderer.frame(sim.state, FRAME);
        n++;
      }
      expect(n).toBeGreaterThan(30);
      expect(n).toBeLessThan(300);
      for (let i = 0; i < 400; i++) renderer.frame(sim.state, FRAME);
      expect(standing()).toBe(0);
    }
  });
});
