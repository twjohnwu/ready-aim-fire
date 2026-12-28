// Budgets are in boxes, each at most 12 triangles (10 in the scenery, which has no undersides on the ground).
// For scale: car() and tree() of outskirts.ts are 3 and 4 boxes, buildRooster() is 9.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLASS } from '../src/render/outskirts';
import { bounds, type KitName, KIT, object, stamp } from '../src/render/kit';
import { allParts } from '../src/render/kit/model';
import type { Kit } from '../src/render/outskirts';
import { Res } from '../src/render/res';
import { clashes } from './clashes';

/** Most boxes a preset may have, in high and in low quality. */
const BUDGETS = {
  cab: [16, 8],
  supercar: [18, 8],
  bus: [32, 8],
  truck: [24, 8],
  garbageTruck: [22, 10],
  wreck: [20, 14],
} satisfies Partial<Record<KitName, [number, number]>>;

const EPS = 1e-6;

describe('road vehicles of the kit', () => {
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

describe('a wreck', () => {
  it.each([true, false])('has no glass and lists to one side, where a cab has glass (fine: %s)', (fine) => {
    const wreck = KIT.wreck.build(fine).parts;
    expect(wreck.some((p) => p.side === GLASS || p.tag === 'glass')).toBe(false);
    expect(KIT.cab.build(fine).parts.some((p) => p.side === GLASS)).toBe(true);
    const top = (side: number) => Math.max(...wreck.filter((p) => Math.sign(p.z0 + p.z1) === side).map((p) => p.y1));
    expect(top(1)).toBeGreaterThan(top(-1));
  });
});
