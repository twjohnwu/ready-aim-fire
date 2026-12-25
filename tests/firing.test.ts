import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VehicleId } from '../src/contract';
import { Firing, type FireFx, settleOf, windUpOf } from '../src/render/firing';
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

  it('winds up for 1.4 s at most', () => {
    for (const id of IDS) expect(windUpOf(id)).toBeLessThanOrEqual(1.4);
  });

  it.each([-0.26, 0.6, 1.39])('swings the trebuchet clear of the ground at pitch %s', (pitch) => {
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
