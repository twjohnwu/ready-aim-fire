// Faults of the picture that a look pass found: the sandstorm from high above, the Pearl Tower standing and fallen, a stack that has lost a point,
// a helicopter in the air and its wreck, and the hydrants and their jets.
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type SimEvent } from '../src/contract';
import { BargesView, stackModel } from '../src/render/barges';
import { HelicopterView, SHADOW_ASIDE } from '../src/render/helicopters';
import { hydrantModel, HydrantView, RISE_SECONDS } from '../src/render/hydrants';
import { bounds } from '../src/render/kit/model';
import { Overhead } from '../src/render/overhead';
import { Res } from '../src/render/res';
import { StormView } from '../src/render/sandstorm';
import { Sky } from '../src/render/sky';
import { shanghai } from '../src/render/themes/shanghai';
import { ToppledView } from '../src/render/toppled';
import { createDuel } from '../src/sim';
import { visitAt } from '../src/sim/bargeplan';
import { FALLEN } from '../src/sim/maps/shanghai';
import { HOVER, wreckCells } from '../src/sim/helicopters';
import { OPEN_GROUND } from '../src/sim/terrain';

const match = (map: 'dubai' | 'shanghai' | 'airport' | 'downtown') => createDuel({
  seed: 1, map, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' },
});

const isShown = (node: THREE.Object3D): boolean => node.visible && (node.parent === null || isShown(node.parent));

/** The top of what is drawn at a place, -Infinity where nothing is. */
function drawnTop(root: THREE.Object3D, x: number, z: number): number {
  root.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 100, z), new THREE.Vector3(0, -1, 0));
  return ray.intersectObject(root, true).find(({ object }) => isShown(object))?.point.y ?? -Infinity;
}

/** Places all over a cell, none on its edge. */
const across = (cell: number) => [0.07, 0.31, 0.53, 0.77, 0.93].flatMap((dx) => [0.07, 0.31, 0.53, 0.77, 0.93].map((dz) => [(cell % MAP_W) + dx, Math.floor(cell / MAP_W) + dz] as const));

describe('the sandstorm from high above', () => {
  function storm(still = false, quality: 'high' | 'low' = 'high') {
    const { state } = match('dubai');
    state.storm = { begins: 1, hidden: false };
    const res = new Res();
    const view = new StormView(res, { sky: new Sky(res), fog: new THREE.Fog(0), sun: new THREE.DirectionalLight() }, quality, () => still);
    view.load(state, 0x9a6a80, 1.5, 'haze');
    const mesh = view.mesh as THREE.InstancedMesh;
    const veil = mesh.getObjectByName('veil') as THREE.Mesh;
    const places = () => {
      const m = new THREE.Matrix4();
      return Array.from({ length: mesh.count }, (_, i) => (mesh.getMatrixAt(i, m), new THREE.Vector3().setFromMatrixPosition(m)));
    };
    const top = new THREE.OrthographicCamera();
    return { state, view, mesh, veil, places, top };
  }

  it('has its sand all over the field and not along one line across it', () => {
    const { state, view, places, top } = storm();
    for (const time of [0, 3.7]) {
      view.update(state, 0.1, top, time);
      const taken = new Set(places().map(({ x, z }) => `${Math.floor((x * 8) / MAP_W)},${Math.floor((z * 5) / MAP_D)}`));
      expect(taken.size).toBeGreaterThan(34); // of 40
    }
  });

  it('lays a veil over the field and draws streaks, in the top view only, and fewer of them in low quality', () => {
    const { state, view, mesh, veil, top } = storm();
    view.update(state, 0.1, top, 1);
    expect([veil.visible, (veil.material as THREE.MeshBasicMaterial).opacity > 0.1, (veil.material as THREE.MeshBasicMaterial).opacity < 0.35]).toEqual([true, true, true]);
    const size = new THREE.Vector3();
    const m = new THREE.Matrix4();
    mesh.getMatrixAt(0, m);
    m.decompose(new THREE.Vector3(), new THREE.Quaternion(), size);
    expect(size.x).toBeGreaterThan(2);
    view.update(state, 0.1, new THREE.PerspectiveCamera(), 1);
    expect(veil.visible).toBe(false);
    const low = storm(false, 'low');
    low.view.update(low.state, 0.1, low.top, 1);
    expect(low.mesh.count).toBeLessThan(mesh.count);
  });

  it('hangs still where motion is to be reduced', () => {
    const { state, view, places, top } = storm(true);
    view.update(state, 0.1, top, 1);
    const before = places();
    view.update(state, 0.1, top, 5);
    expect(places()).toEqual(before);
  });
});

describe('the Pearl Tower', () => {
  it('has lit edges and bands that no light of the map darkens, which fade with the rest', () => {
    const { state } = match('shanghai');
    const view = new Overhead(new Res(), true);
    view.load(state);
    const lit = view.root.getObjectByName('lit') as THREE.Mesh;
    expect(lit.material).toBeInstanceOf(THREE.MeshBasicMaterial);
    view.update([{ x: 25, y: OPEN_GROUND, z: 9 }], null, { x: 0, y: 0, z: 0 }, 1);
    expect((lit.material as THREE.MeshBasicMaterial).opacity).toBeLessThan(1);
    expect(shanghai.lowLight).toBeGreaterThan(1);
  });

  const cellsOf = ([x0, x1, z0, z1]: readonly number[]) => {
    const cells: number[] = [];
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) cells.push(z * MAP_W + x);
    return cells;
  };

  it('lies as a sphere and shafts in the cells and up to the heights of the rules, on flat rubble, and goes as the columns do', () => {
    const { state } = match('shanghai');
    const view = new ToppledView(new Res(), true);
    expect(view.load(state, state.terrain)).toEqual(state.terrain);
    expect(view.root.children).toEqual([]);
    const cells = FALLEN.flatMap(([area]) => cellsOf(area));
    const heights = FALLEN.flatMap(([area, height]) => cellsOf(area).map(() => OPEN_GROUND + height));
    const kinds = FALLEN.flatMap(([area, , kind]) => cellsOf(area).map(() => kind));
    const fall: SimEvent = { type: 'terrainChanged', cells, height: heights, kind: kinds, crater: cells.map(() => 0) };
    const seen = view.seen(fall);
    expect((seen as typeof fall).height).toEqual(cells.map(() => OPEN_GROUND));
    const box = () => {
      view.root.updateMatrixWorld(true);
      return new THREE.Box3().setFromObject(view.root);
    };
    const { min, max } = box();
    expect([min.x, max.x, min.y, max.y, min.z, max.z]).toEqual([FALLEN[0][0][0], FALLEN[1][0][1] + 1, OPEN_GROUND, OPEN_GROUND + 4, FALLEN[0][0][2], FALLEN[0][0][3] + 1]);
    // Not one box: several heights, and both a sphere and shafts.
    const mesh = view.root.children[0].children[0] as THREE.Mesh;
    const ys = mesh.geometry.getAttribute('position');
    expect(new Set(Array.from({ length: ys.count }, (_, i) => ys.getY(i))).size).toBeGreaterThan(5);
    view.seen({ ...fall, height: cells.map(() => OPEN_GROUND + 1) });
    expect(box().max.y).toBeCloseTo(OPEN_GROUND + 1);
    view.seen({ ...fall, height: cells.map(() => OPEN_GROUND - 1) });
    expect(view.root.children).toEqual([]);
  });

  /** The columns of the fallen tower as the rules may have them: `of` gives each cell its height over open ground and its block. */
  function lying(of: (cell: number, high: number, kind: Block) => readonly [high: number, kind: Block]) {
    return FALLEN.flatMap(([area, high, kind]) => cellsOf(area).map((cell) => {
      const [up, block] = of(cell, high, kind);
      return { cell, high: OPEN_GROUND + up, kind: block };
    }));
  }
  const fallOf = (columns: ReturnType<typeof lying>) => ({
    type: 'terrainChanged' as const, cells: columns.map(({ cell }) => cell), height: columns.map(({ high }) => high),
    kind: columns.map(({ kind }) => kind), crater: columns.map(() => 0),
  });

  it('covers every cell as high as the column of the rules, and no empty one', () => {
    for (const fine of [true, false]) {
      const view = new ToppledView(new Res(), fine);
      const { state } = match('shanghai');
      view.load(state, state.terrain);
      // As it falls, then bitten lower by different amounts, down to nothing.
      for (const bite of [0, 1, 2, 4]) {
        const columns = lying((cell, high, kind) => [Math.max(0, high - (bite === 4 ? 4 : (cell % (bite + 1)))), kind]);
        view.seen(fallOf(columns));
        for (const { cell, high } of columns) {
          const at = `cell ${cell % MAP_W},${Math.floor(cell / MAP_W)} bite ${bite} fine ${fine}`;
          if (high > OPEN_GROUND) expect(drawnTop(view.root, (cell % MAP_W) + 0.5 + 0.01, Math.floor(cell / MAP_W) + 0.5 + 0.01), at).toBeGreaterThan(high - 0.07);
          for (const [x, z] of across(cell)) expect(drawnTop(view.root, x, z), at).toBeLessThan(high > OPEN_GROUND ? high + 0.001 : -1e9);
        }
      }
    }
  });

  it('leaves the rubble of a destroyed piece to the terrain, also when the match is taken over', () => {
    const { state } = match('shanghai');
    // The sphere is rubble, one and two blocks high; the shafts stand.
    const columns = lying((cell, high, kind) => (kind === Block.Brick ? [1 + (cell % 2), Block.Rubble] : [high, kind]));
    const gone = columns.filter(({ kind }) => kind === Block.Rubble);
    expect([gone.length, columns.length - gone.length]).toEqual([8, 8]);
    const check = (view: ToppledView, height: ArrayLike<number>, kind: ArrayLike<number>) => {
      for (const { cell, high } of gone) {
        expect([height[cell], kind[cell]], `cell ${cell}`).toEqual([high, Block.Rubble]);
        for (const [x, z] of across(cell)) expect(drawnTop(view.root, x, z), `cell ${cell}`).toBe(-Infinity);
      }
    };
    const view = new ToppledView(new Res(), true);
    view.load(state, state.terrain);
    view.seen(fallOf(lying((_, high, kind) => [high, kind])));
    const fall = fallOf(columns);
    const seen = view.seen(fall) as typeof fall;
    const [height, kind]: number[][] = [[], []];
    seen.cells.forEach((cell, i) => ([height[cell], kind[cell]] = [seen.height[i], seen.kind[i]]));
    check(view, height, kind);
    const again = new ToppledView(new Res(), true);
    const terrain = { ...state.terrain, height: state.terrain.height.slice(), kind: state.terrain.kind.slice() };
    for (const one of columns) [terrain.height[one.cell], terrain.kind[one.cell]] = [one.high, one.kind];
    const loaded = again.load(state, terrain);
    check(again, loaded.height, loaded.kind);
  });

  it('has no two faces of its roof in one another', () => {
    const [sphere] = shanghai.toppled!;
    for (const fine of [true, false]) {
      const roof = sphere.parts(fine).filter(({ y1 }) => y1 === FALLEN[0][1]);
      expect(roof.some(({ tag }) => tag === 'lit')).toBe(true);
      for (const [i, a] of roof.entries()) for (const b of roof.slice(i + 1)) {
        expect(Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0 && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > 0, `${JSON.stringify(a)} ${JSON.stringify(b)}`).toBe(false);
      }
    }
  });
});

describe('a stack that has lost a point', () => {
  it('shows a broken container more for each, as high as before', () => {
    const broken = (lost: number) => stackModel(4, 2, 5, 0, lost).parts.filter(({ tag }) => tag === 'ember').length;
    expect(broken(0)).toBe(0);
    expect(broken(1)).toBeGreaterThan(0);
    expect(broken(2)).toBe(2 * broken(1));
    const whole = bounds(stackModel(4, 2, 5, 0)).max.y;
    expect(bounds(stackModel(4, 2, 5, 0, 2)).max.y).toBeGreaterThan(whole - 0.25);
  });

  /** A match taken over while the barges lie there. */
  function visited(stacks: (i: number) => number) {
    const { state } = match('shanghai');
    let turn = 0;
    while (visitAt(state.barges!, turn) === null) turn++;
    state.turnNumber = turn;
    state.stacks = state.barges!.stacks.map((_, i) => stacks(i));
    const view = new BargesView(new Res());
    view.load(state, state.terrain);
    return { view, barges: state.barges! };
  }

  it('covers every cell of a stack as high as the rules have it, for each number of points, and none of one that is gone', () => {
    const { points } = visited(() => 0).barges;
    for (let lost = 0; lost <= points; lost++) {
      const { view, barges } = visited(() => lost);
      for (const cell of barges.stacks.flat()) {
        const top = drawnTop(view.root, (cell % MAP_W) + 0.51, Math.floor(cell / MAP_W) + 0.51);
        const at = `cell ${cell % MAP_W},${Math.floor(cell / MAP_W)} lost ${lost}`;
        // It leans a little, so its roof is not level.
        if (lost < points) expect([top > barges.top - 0.15, top < barges.top + 0.1], `${at}: ${top}`).toEqual([true, true]);
        else expect(top, at).toBeLessThan(barges.deck + 0.01);
      }
    }
  });

  it('is seen as the state and the events have it', () => {
    const { view, barges } = visited((i) => (i === 2 ? 1 : 0));
    const stacks = view.root.children.flatMap(({ children }) => children).filter(({ children }) => children.length === barges.points);
    expect(stacks.length).toBe(barges.stacks.length);
    const shown = () => stacks.map((stack) => (isShown(stack) ? stack.children.findIndex(isShown) : -1));
    const others = stacks.map(() => 0);
    expect(shown()).toEqual(others.map((_, i) => (i === 2 ? 1 : 0)));
    view.handle({ type: 'stackHit', stack: 2, left: barges.points - 2 });
    expect(shown()).toEqual(others.map((_, i) => (i === 2 ? 2 : 0)));
    view.handle({ type: 'stackGone', stack: 2, cells: [...barges.stacks[2]] });
    expect(shown()).toEqual(others.map((_, i) => (i === 2 ? -1 : 0)));
  });
});

describe('a helicopter in the air and its wreck', () => {
  const fx = { explode: vi.fn(), haze: vi.fn(), jolt: vi.fn() };

  it('has a turning disc and a shadow on the ground, which neither the parked ones nor a wreck have', () => {
    const { state } = match('airport');
    state.helicopters = { up: [{ cell: 20 * MAP_W + 14, bomb: null }], wrecks: [], next: null };
    const view = new HelicopterView(new Res(), fx);
    view.load(state, state.terrain);
    const [model] = view.root.children;
    expect(view.root.getObjectByName('disc')).toBeDefined();
    const [shadow] = view.shadows.children;
    expect([shadow.position.x, shadow.position.z]).toEqual([model.position.x + SHADOW_ASIDE, model.position.z + SHADOW_ASIDE]);
    expect(shadow.position.y).toBeLessThan(OPEN_GROUND + 0.1);
    expect(model.position.y).toBeGreaterThan(HOVER - 0.5);
    view.handle({ type: 'helicopterDown', from: 20 * MAP_W + 14, at: 20 * MAP_W + 14, cells: wreckCells(20 * MAP_W + 14) }, state);
    view.update(5);
    expect([view.shadows.children, view.root.getObjectByName('disc')]).toEqual([[], undefined]);
  });

  it('casts its shadow on the ground as the picture has it there, also down in a crater, in the air and falling', () => {
    const { state } = match('airport');
    state.helicopters = { up: [{ cell: 20 * MAP_W + 14, bomb: null }], wrecks: [], next: null };
    const height: number[] = [];
    const view = new HelicopterView(new Res(), fx, () => false, (cell) => height[cell]);
    view.load(state, state.terrain);
    const [shadow] = view.shadows.children;
    const under = () => Math.floor(shadow.position.z) * MAP_W + Math.floor(shadow.position.x);
    height[under()] = OPEN_GROUND - 3;
    view.update(0.01);
    expect(shadow.position.y).toBeCloseTo(OPEN_GROUND - 3 + 0.03);
    view.handle({ type: 'helicopterDown', from: 20 * MAP_W + 14, at: 20 * MAP_W + 14, cells: wreckCells(20 * MAP_W + 14) }, state);
    height[under()] = OPEN_GROUND - 2;
    view.update(0.01);
    expect(shadow.position.y).toBeCloseTo(OPEN_GROUND - 2 + 0.03);
  });

  it('leaves a wreck with broken blades over it, in a colour that is not the black of the burnt planes', () => {
    const { state } = match('airport');
    state.helicopters = { up: [], wrecks: [{ at: 20 * MAP_W + 14, lost: 0 }] as never, next: null };
    const view = new HelicopterView(new Res(), fx);
    view.load(state, state.terrain);
    const [body, blades] = view.root.children[0].children;
    expect(blades).toBeDefined();
    const box = new THREE.Box3().setFromObject(blades);
    expect(Math.max(box.max.x - box.min.x, box.max.z - box.min.z)).toBeGreaterThan(3.5);
    const colors = (body.children[0] as THREE.Mesh).geometry.getAttribute('color');
    const reddest = Math.max(...Array.from({ length: colors.count }, (_, i) => colors.getX(i) - colors.getZ(i)));
    expect(reddest).toBeGreaterThan(0.4);
  });
});

describe('hydrants and jets', () => {
  it('draws no more drops a jet in low quality than 8, some of them thrown out at its top', () => {
    const duel = match('downtown');
    const view = new HydrantView(new Res(), { haze: vi.fn(), spray: vi.fn() }, 'low');
    view.load(duel.state);
    const [cell] = duel.state.hydrants!.whole;
    view.handle({ type: 'hydrantBurst', cell, until: 9 }, duel.state.terrain);
    const jet = view.root.children.find((node) => node.name === 'jet' && node.visible)!;
    const drops = jet.children[2] as THREE.InstancedMesh;
    expect(drops.count).toBeLessThanOrEqual(8);
    const m = new THREE.Matrix4();
    let wide = 0;
    for (let time = 0; time < 1; time += 0.05) {
      view.update(duel.state.terrain, 0.05, time);
      for (let i = 0; i < drops.count; i += 3) {
        drops.getMatrixAt(i, m);
        if (m.elements[13] > 1) wide = Math.max(wide, Math.hypot(m.elements[12], m.elements[14]));
      }
    }
    expect(wide).toBeGreaterThan(0.33);
  });

  it('are large in their cell, and a jet has a moving heart and a spray thrown out at its top', () => {
    const { min, max } = bounds(hydrantModel(true));
    expect([max.y >= 0.875, max.x - min.x >= 0.75, max.x - min.x < 1, max.y < 1]).toEqual([true, true, true, true]);
    const duel = match('downtown');
    const view = new HydrantView(new Res(), { haze: vi.fn(), spray: vi.fn() }, 'high');
    view.load(duel.state);
    const [cell] = duel.state.hydrants!.whole;
    view.handle({ type: 'hydrantBurst', cell, until: 9 }, duel.state.terrain);
    view.update(duel.state.terrain, RISE_SECONDS, 0);
    const jet = view.root.children.find((node) => node.name === 'jet' && node.visible)!;
    const [, core, drops] = jet.children as [THREE.Mesh, THREE.Mesh, THREE.InstancedMesh];
    expect(core.scale.x).toBeGreaterThan(0.5);
    const before = core.scale.x;
    view.update(duel.state.terrain, 0.1, 0.1);
    expect(core.scale.x).not.toBe(before);
    const m = new THREE.Matrix4();
    let wide = 0;
    for (let time = 0; time < 1; time += 0.05) {
      view.update(duel.state.terrain, 0.05, time);
      for (let i = 0; i < drops.count; i += 3) {
        drops.getMatrixAt(i, m);
        if (m.elements[13] > 1) wide = Math.max(wide, Math.hypot(m.elements[12], m.elements[14]));
      }
    }
    expect(wide).toBeGreaterThan(0.33);
  });
});
