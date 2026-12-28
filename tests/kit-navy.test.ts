// Budgets are in boxes, each at most 12 triangles (10 in the scenery, which has no undersides on the ground).
// For scale: car() and tree() of outskirts.ts are 3 and 4 boxes, buildRooster() is 9.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bounds, KIT, type KitName, NAVY, object, stamp } from '../src/render/kit';
import { allParts } from '../src/render/kit/model';
import type { Kit } from '../src/render/outskirts';
import { Res } from '../src/render/res';
import { clashes } from './clashes';

/** Most boxes a preset may have, in high and in low quality. */
const BUDGETS = {
  battleship: [40, 14],
  coastalGun: [14, 8],
  riverBoat: [22, 7],
  hangingShip: [42, 18],
} satisfies Partial<Record<KitName, [number, number]>>;

const EPS = 1e-6;

describe('the ship and the gun of the kit', () => {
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

describe('the battleship', () => {
  it.each([true, false])('is sixteen blocks long, with a turret forward and one aft (fine: %s)', (fine) => {
    const model = KIT.battleship.build(fine);
    const { min, max } = bounds(model);
    expect(max.x - min.x).toBe(16);
    const turrets = model.parts.filter((p) => p.tag === 'turret');
    expect(turrets.some((p) => p.x0 > 0)).toBe(true);
    expect(turrets.some((p) => p.x1 < 0)).toBe(true);
    const guns = bounds({ parts: model.parts.filter((p) => p.tag === 'barrel') });
    expect(guns.min.x).toBeLessThan(-3);
    expect(guns.max.x).toBeGreaterThan(3);
  });
});

describe('the ship in the slings', () => {
  it.each([true, false])('has two hangers that go up out of it, one forward and one aft, and cargo on its deck, all apart from the hull (fine: %s)', (fine) => {
    const { parts } = KIT.hangingShip.build(fine);
    const of = (tag?: string) => bounds({ parts: parts.filter((p) => p.tag === tag) });
    expect([of('hanger aft').max.x < 0, of('hanger fore').min.x > 0, of('hanger aft').max.y, of('hanger fore').max.y]).toEqual([true, true, 10, 10]);
    const hull = of();
    expect([hull.min, hull.max]).toEqual([{ x: -NAVY.hangingShip.length / 2, y: 0, z: fine ? -2.5625 : -2.5 }, { x: 7, y: 4, z: fine ? 2.5625 : 2.5 }]);
    const cargo = of('cargo');
    expect([cargo.min.y, cargo.max.y <= 4, cargo.min.x > hull.min.x, cargo.max.x < hull.max.x]).toEqual([3.25, true, true, true]);
  });
});
