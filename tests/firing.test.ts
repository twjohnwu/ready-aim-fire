import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_W, type VehicleId } from '../src/contract';
import { BoxTerrain } from '../src/render/boxes';
import { CameraRig } from '../src/render/camera';
import { Firing, type FireFx, RELEASE_BEAT, settleOf, windUpOf } from '../src/render/firing';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { VehicleView } from '../src/render/vehicle';
import { VEHICLES } from '../src/sim/data';
import { rig } from './helpers';

const FRAME = 1 / 60;
const IDS = Object.keys(VEHICLES) as VehicleId[];
const CREW: Partial<Record<VehicleId, number>> = { ballista: 2, mangonel: 2, trebuchet: 2, howitzer: 2, mortar: 1 };

describe.each(['high', 'low'] as Quality[])('Firing, %s quality', (quality) => {
  beforeEach(() => void vi.stubGlobal('location', { search: `?q=${quality}` }));
  afterEach(() => void vi.unstubAllGlobals());

  function stage(id: VehicleId, pitch = 0.6) {
    const res = new Res();
    const fx = { haze: vi.fn(), jolt: vi.fn(), glow: { bloom: vi.fn(), ember: vi.fn() } };
    const { player } = rig('ballista', 'abrams').sim.state;
    const v = { ...player, id, pitch, yaw: 0.4 };
    const view = new VehicleView(res, 'player', new THREE.BufferGeometry());
    view.build(id);
    view.update(v, FRAME, 0);
    const firing = new Firing(res, fx as unknown as FireFx, quality);
    const cue = vi.fn();
    firing.onCue = cue;
    return { fx, v, view, firing, cue, fire: () => firing.start(v, view, () => v.y) };
  }

  /** Local transform and visibility of everything in the model. */
  function pose(view: VehicleView): number[][] {
    const list: number[][] = [];
    view.root.traverse((o) => {
      if (o.matrixAutoUpdate) o.updateMatrix();
      list.push([...o.matrix.elements, Number(o.visible)]);
    });
    return list;
  }
  const apart = (a: number[][], b: number[][]) => (
    Math.max(...a.map((m, i) => Math.max(...m.map((x, j) => Math.abs(x - b[i][j])))))
  );

  describe.each(IDS)('%s', (id) => {
    it('winds up, lets go once, moves its parts and is back at rest', () => {
      const { fx, view, firing, cue, fire } = stage(id);
      const rest = pose(view);
      const windUp = windUpOf(id);
      fire();
      expect(firing.windingUp).toBe(windUp > 0);
      let t = 0;
      let moved = 0;
      let last = rest;
      while (t < windUp + settleOf(id) + 2 * FRAME) {
        firing.update(FRAME);
        t += FRAME;
        const now = pose(view);
        expect(now.flat().every(Number.isFinite)).toBe(true);
        moved = Math.max(moved, apart(now, rest));
        if (t < windUp - FRAME) expect([firing.windingUp, cue.mock.calls.length]).toEqual([true, 0]);
        // Nothing jumps when the sequence is over and the model is put back.
        if (t > windUp + settleOf(id) - 0.02) expect(apart(now, last)).toBeLessThan(0.05);
        last = now;
      }
      expect(cue.mock.calls).toEqual(windUp > 0 ? [['released']] : []);
      expect(moved).toBeGreaterThan(0.05);
      expect(apart(pose(view), rest)).toBeLessThan(1e-3);
      expect([firing.root.children.length, firing.windingUp]).toEqual([0, false]);
      const throws = ['ballista', 'mangonel', 'trebuchet'].includes(id);
      expect(fx.glow.bloom).toHaveBeenCalledTimes(throws ? 0 : 1);
    });

    it('is at rest at once when it is cancelled at any moment', () => {
      const { view, firing, cue, fire } = stage(id);
      const rest = pose(view);
      for (let at = 0.05; at < windUpOf(id) + settleOf(id); at += 0.15) {
        cue.mockClear();
        fire();
        firing.update(at);
        firing.cancel();
        expect(apart(pose(view), rest)).toBeLessThan(1e-3);
        expect([firing.root.children.length, firing.windingUp]).toEqual([0, false]);
        firing.update(5);
        expect(cue).toHaveBeenCalledTimes(at >= windUpOf(id) && windUpOf(id) > 0 ? 1 : 0);
      }
    });

    it('has its crew beside it, on their feet and outside its hull', () => {
      const { v, firing, fire } = stage(id);
      fire();
      const people = firing.root.children.filter((o) => o.children.length === 2 && o.children[0] instanceof THREE.Mesh
        && (o.children[0] as THREE.Mesh).geometry.getAttribute('color'));
      expect(people.length).toBe(quality === 'high' ? CREW[id] ?? 0 : Math.min(1, CREW[id] ?? 0));
      for (const { position: p } of people) {
        expect(p.y).toBe(v.y);
        const d = Math.hypot(p.x - v.x, p.z - v.z);
        expect(d).toBeGreaterThan(VEHICLES[id].radius + 0.2);
        expect(d).toBeLessThan(VEHICLES[id].radius + 1.5);
      }
    });
  });

  describe.each(IDS.filter((id) => windUpOf(id) > 0))('the camera on the %s', (id) => {
    /** Tall ground 3 cells and more from the machine, on the sides given (1 is towards +x of a yaw of 0). */
    function film(walls: number[], pitch: number, aspect = 2) {
      const { state } = rig(id, 'abrams').sim;
      const { player: v, terrain } = state;
      Object.assign(v, { x: 30, z: 20, yaw: 0, heading: 0, pitch });
      for (let i = 0; i < terrain.height.length; i++) {
        const dx = (i % MAP_W) + 0.5 - v.x;
        if (walls.includes(Math.sign(dx)) && Math.abs(dx) > 3 && Math.abs(dx) < 6) terrain.height[i] = 9;
      }
      const res = new Res();
      const ground = new BoxTerrain(res);
      ground.load(terrain);
      const camera = new CameraRig(ground);
      camera.resize(aspect);
      camera.mode = 'barrel';
      const { view, firing } = stage(id);
      view.update(v, FRAME, 0);
      firing.start(v, view, (x, z) => ground.shownTop(terrain, x, z));
      camera.stageGun(firing.shot!, state);
      return { state, v, view, firing, camera };
    }
    const spot = new THREE.Vector3();
    /** The corners of a mesh's own box, in the world. */
    function corners(mesh: THREE.Mesh): THREE.Vector3[] {
      mesh.updateWorldMatrix(true, false);
      mesh.geometry.computeBoundingBox();
      const { min, max } = mesh.geometry.boundingBox!;
      return [0, 1, 2, 3, 4, 5, 6, 7].map((n) => new THREE.Vector3(
        n & 1 ? max.x : min.x, n & 2 ? max.y : min.y, n & 4 ? max.z : min.z,
      ).applyMatrix4(mesh.matrixWorld));
    }
    const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));

    it.each([
      ['on flat ground', []], ['with a wall on one side', [-1]], ['with a wall on the other side', [1]],
      ['between two walls', [-1, 1]],
    ] as [string, number[]][])('has all of it in the picture %s', (_, walls) => {
      for (const pitch of [-0.26, 0.6, 1.39, Math.PI / 2]) {
        for (const aspect of [4 / 3, 2.1]) {
          const { state, v, view, firing, camera } = film(walls, pitch, aspect);
          for (let t = 0; t < windUpOf(id) + RELEASE_BEAT - FRAME; t += FRAME) {
            firing.update(FRAME);
            const eye = camera.update(state, FRAME, 0) as THREE.PerspectiveCamera;
            expect(eye.isPerspectiveCamera).toBe(true);
            eye.updateMatrixWorld();
            const points = [spot.set(v.x, v.y + 0.7, v.z).clone()];
            const parts = ['turret', 'barrel'].map((name) => view.piece(name)!);
            for (const root of [firing.root, ...parts]) {
              root.traverse((o) => {
                const mesh = o as THREE.Mesh;
                if (mesh.isMesh && shown(mesh) && mesh.geometry.getAttribute('position').count > 0) points.push(...corners(mesh));
              });
            }
            expect(points.length).toBeGreaterThan(30);
            for (const p of points) {
              p.project(eye);
              expect(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z))).toBeLessThan(1);
            }
          }
          // Beside the machine and on the open side, or else looking down over the wall.
          const eye = camera.update(state, FRAME, 0).position;
          const side = Math.sign(eye.x - v.x);
          expect(Math.abs(eye.x - v.x)).toBeGreaterThan(Math.abs(eye.z - v.z));
          if (walls.length === 1) expect(side).toBe(-walls[0]);
          if (walls.length === 2) expect(eye.y).toBeGreaterThan(film([], pitch).camera.update(state, FRAME, 0).position.y + 1);
        }
      }
    });
  });

  it('winds up for 1.4 s at most', () => {
    for (const id of IDS) expect(windUpOf(id)).toBeLessThanOrEqual(1.4);
  });

  it.each([-0.26, 0.6, 1.39, Math.PI / 2])('swings the trebuchet clear of the ground at pitch %s', (pitch) => {
    const { v, view, firing, fire } = stage('trebuchet', pitch);
    const tip = new THREE.Vector3();
    fire();
    for (let t = 0; t < 2.8; t += FRAME) {
      firing.update(FRAME);
      expect(view.spot('barrel', [0, 2.8, 2.9], tip).y - v.y).toBeGreaterThan(0.25);
      // The counterweight stays off the sled as well.
      expect(view.spot('weight', [0, 2.1, -1.3], tip).y - v.y).toBeGreaterThan(0.6);
    }
  });
});

it('draws the ballista\'s string from the tips of its bow to one point', () => {
  vi.stubGlobal('location', { search: '?q=high' });
  const view = new VehicleView(new Res(), 'player', new THREE.BufferGeometry());
  view.build('ballista');
  const { player } = rig('ballista', 'abrams').sim.state;
  view.update(player, FRAME, 0);
  const fx = { haze: vi.fn(), jolt: vi.fn(), glow: { bloom: vi.fn(), ember: vi.fn() } };
  const firing = new Firing(new Res(), fx as unknown as FireFx, 'high');
  firing.start(player, view, () => 3);
  const [a, b] = [new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < 145; i++) {
    firing.update(FRAME);
    for (const [side, name] of [[-1, 'Right'], [1, 'Left']] as const) {
      view.spot(`string${name}`, [side * 1.45, 1.72, 1.15], a);
      view.spot(`bow${name}`, [side * 1.45, 1.72, 1.15], b);
      expect(a.distanceTo(b)).toBeLessThan(1e-6);
    }
    view.spot('stringLeft', [0, 1.78, -0.45], a);
    view.spot('stringRight', [0, 1.78, -0.45], b);
    expect(a.distanceTo(b)).toBeLessThan(1e-6);
  }
  vi.unstubAllGlobals();
});
