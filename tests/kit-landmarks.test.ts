// Budgets are in boxes, as in kit-aircraft.test.ts.
import { describe, expect, it } from 'vitest';
import { bounds, KIT, type KitName } from '../src/render/kit';
import { allParts } from '../src/render/kit/model';
import { clashes } from './clashes';

/** Most boxes a preset may have, in high and in low quality. */
const BUDGETS = { arcDeTriomphe: [38, 16], pearlTower: [40, 22] } satisfies Partial<Record<KitName, [number, number]>>;
const EPS = 1e-6;

describe.each(Object.keys(BUDGETS) as (keyof typeof BUDGETS)[])('the %s of the kit', (name) => {
  const { build, size: [w, h, d] } = KIT[name];

  it.each([true, false])('fills its room and has no flickering faces (fine: %s)', (fine) => {
    const model = build(fine);
    const { min, max } = bounds(model);
    expect([min.y, max.y]).toEqual([0, h]);
    expect(Math.max(-min.x, max.x)).toBeLessThanOrEqual(w / 2 + EPS);
    expect(Math.max(-min.z, max.z)).toBeLessThanOrEqual(d / 2 + EPS);
    for (const p of allParts(model)) expect(p.x1 > p.x0 && p.y1 > p.y0 && p.z1 > p.z0, JSON.stringify(p)).toBe(true);
    expect(clashes(model)).toEqual([]);
  });

  it('keeps to its budget, and is cheaper in low quality', () => {
    const [high, plain] = [build(true).parts.length, build(false).parts.length];
    expect(high).toBeLessThanOrEqual(BUDGETS[name][0]);
    expect(plain).toBeLessThanOrEqual(BUDGETS[name][1]);
    expect(plain).toBeLessThan(high);
  });
});

describe('the arch', () => {
  it('is open between its piers, from the lawn a block over its foot', () => {
    for (const fine of [true, false]) {
      const inWay = KIT.arcDeTriomphe.build(fine).parts.filter((p) => p.z0 < 2 && p.z1 > -2 && p.y0 < 6);
      expect(inWay).toEqual([]);
    }
  });
});
