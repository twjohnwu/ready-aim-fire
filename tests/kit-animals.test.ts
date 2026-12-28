// Budgets are in boxes, each at most 12 triangles (10 in the scenery, which has no undersides on the ground).
// For scale: car() and tree() of outskirts.ts are 3 and 4 boxes, buildRooster() is 9.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ANIMALS, animal } from '../src/render/kit';
import { bounds, type KitName, KIT, object, stamp } from '../src/render/kit';
import { allParts } from '../src/render/kit/model';
import type { Kit } from '../src/render/outskirts';
import { Res } from '../src/render/res';
import { clashes } from './clashes';

/** Most boxes a preset may have, in high and in low quality. */
const BUDGETS = {
  sheep: [22, 8],
  merino: [26, 10],
  cow: [24, 8],
  deer: [26, 12],
  rabbit: [14, 8],
  camel: [22, 10],
} satisfies Partial<Record<KitName, [number, number]>>;

const EPS = 1e-6;

describe('animals of the kit', () => {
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

describe('a merino beside a sheep', () => {
  it.each([true, false])('differs by nothing but horns, none larger than a quarter block (fine: %s)', (fine) => {
    const sheep = animal(ANIMALS.sheep, fine).parts;
    const merino = animal(ANIMALS.merino, fine).parts;
    const horns = merino.filter((p) => p.tag === 'horn');
    expect(horns.length).toBeGreaterThan(0);
    expect(merino.filter((p) => p.tag !== 'horn')).toEqual(sheep);
    // Each side's pieces together, not only each piece.
    for (const side of [1, -1]) {
      const { min, max } = bounds({ parts: horns.filter((p) => Math.sign(p.z0 + p.z1) === side) });
      for (const k of ['x', 'y', 'z'] as const) expect(max[k] - min[k]).toBeLessThanOrEqual(0.25);
    }
  });
});

describe('stamp and object', () => {
  it.each([0, 1, 2, 3])('turn a model the same way, %i quarter turns', (turns) => {
    const model = animal(ANIMALS.camel);
    const yaw = (turns * Math.PI) / 2;
    const res = new Res();
    const group = object(res, model);
    group.rotation.y = yaw;
    group.position.set(5.5, 3, 7.5);
    const drawn = new THREE.Box3().setFromObject(group);
    const laid = new THREE.Box3();
    stamp({
      ground: () => 3,
      stops: () => {},
      box: (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
        laid.expandByPoint(new THREE.Vector3(x0, y0, z0)).expandByPoint(new THREE.Vector3(x1, y1, z1));
      },
    } as unknown as Kit, model, 5.5, 7.5, yaw);
    for (const k of ['x', 'y', 'z'] as const) {
      expect(laid.min[k]).toBeCloseTo(drawn.min[k]);
      expect(laid.max[k]).toBeCloseTo(drawn.max[k]);
    }
    res.dispose();
  });
});
