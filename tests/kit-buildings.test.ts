// Budgets are in boxes, each at most 12 triangles (10 in the scenery, which has no undersides on the ground).
// For scale: car() and tree() of outskirts.ts are 3 and 4 boxes, buildRooster() is 9.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bounds, type KitName, KIT, object, stamp } from '../src/render/kit';
import { allParts } from '../src/render/kit/model';
import type { Kit } from '../src/render/outskirts';
import { Res } from '../src/render/res';
import { clashes } from './clashes';

/** Most boxes a preset may have, in high and in low quality. */
const BUDGETS = {
  bellTower: [28, 14],
  windmill: [48, 18],
  barn: [28, 10],
} satisfies Partial<Record<KitName, [number, number]>>;

const EPS = 1e-6;

describe('buildings of the kit', () => {
  describe.each(Object.keys(BUDGETS) as (keyof typeof BUDGETS)[])('%s', (name) => {
    const { build, size: [w, h, d] } = KIT[name];
    const [fine, low] = BUDGETS[name];

    it.each([true, false])('builds, stays in its room and has no flickering faces (fine: %s)', (quality) => {
      const model = build(quality);
      const { min, max } = bounds(model);
      expect(min.y).toBeGreaterThanOrEqual(0);
      expect(max.y).toBeLessThanOrEqual(h + EPS);
      expect(Math.max(-min.x, max.x)).toBeLessThanOrEqual(w / 2 + EPS);
      expect(Math.max(-min.z, max.z)).toBeLessThanOrEqual(d / 2 + EPS);
      for (const p of allParts(model)) expect(p.x1 > p.x0 && p.y1 > p.y0 && p.z1 > p.z0, JSON.stringify(p)).toBe(true);
      expect(clashes(model)).toEqual([]);

      const res = new Res();
      const drawn = new THREE.Box3().setFromObject(object(res, model));
      expect(drawn.max.x).toBeCloseTo(max.x);
      expect(drawn.max.y).toBeCloseTo(max.y);
      expect(drawn.min.z).toBeCloseTo(min.z);
      res.dispose();

      let boxes = 0;
      stamp({ ground: () => 3, box: () => void boxes++, stops: () => {} } as unknown as Kit, model, 0.5, 0.5);
      expect(boxes).toBe(allParts(model).length);
    });

    it('keeps to its budget, and is cheaper in low quality', () => {
      const [high, plain] = [allParts(build(true)).length, allParts(build(false)).length];
      expect(high).toBeLessThanOrEqual(fine);
      expect(plain).toBeLessThanOrEqual(low);
      expect(plain).toBeLessThan(high);
    });
  });
});

describe('the windmill', () => {
  it.each([true, false])('gives its sails as a group of their own, at the hub (fine: %s)', (fine) => {
    const model = KIT.windmill.build(fine);
    const { hub, parts } = model.sails!;
    expect(parts.length).toBeGreaterThan(0);
    expect(model.parts.some((p) => p.tag === 'sail')).toBe(false);
    const res = new Res();
    const sails = object(res, model).getObjectByName('sails')!;
    expect(sails.position.toArray()).toEqual([hub.x, hub.y, hub.z]);
    // Turned a quarter about its axle it covers the same: four arms alike.
    const before = new THREE.Box3().setFromObject(sails);
    sails.rotation.x = Math.PI / 2;
    const after = new THREE.Box3().setFromObject(sails);
    for (const k of ['y', 'z'] as const) expect(after.max[k] - after.min[k]).toBeCloseTo(before.max[k] - before.min[k]);
    res.dispose();
  });
});

describe('the bell tower', () => {
  it('shows a bell in an open belfry, in both qualities', () => {
    for (const fine of [true, false]) {
      const { parts } = KIT.bellTower.build(fine);
      const bell = parts.find((p) => p.tag === 'bell')!;
      // Nothing stands between the bell and the eye that looks along x at its height.
      const inWay = parts.filter((p) => p !== bell && p.tag !== 'bell' && p.y0 < bell.y1 && p.y1 > bell.y0 && p.z0 < bell.z1 && p.z1 > bell.z0);
      expect(inWay.filter((p) => p.x1 - p.x0 > 1)).toEqual([]);
    }
  });
});
