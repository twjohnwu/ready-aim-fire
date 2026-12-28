import { describe, expect, it } from 'vitest';
import { bounds, KIT, type KitName } from '../src/render/kit';
import { allParts } from '../src/render/kit/model';
import { clashes } from './clashes';

/** Most boxes a preset may have, in high and in low quality, as in kit-navy.test.ts. */
const BUDGETS = { forklift: [20, 12], bollard: [4, 3] } satisfies Partial<Record<KitName, [number, number]>>;
const EPS = 1e-6;

describe.each(Object.keys(BUDGETS) as (keyof typeof BUDGETS)[])('the %s of the kit', (name) => {
  const { build, size: [w, h, d] } = KIT[name];

  it.each([true, false])('stays in its room, within one cell, and has no flickering faces (fine: %s)', (fine) => {
    const model = build(fine);
    const { min, max } = bounds(model);
    expect(Math.max(w, d)).toBeLessThanOrEqual(1);
    expect(min.y).toBe(0);
    expect(max.y).toBeLessThanOrEqual(h + EPS);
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
