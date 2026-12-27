// A copy of a match may only have a building bitten as one explosion can do it.
import { describe, expect, it } from 'vitest';
import { MAP_W } from '../src/contract';
import { placeOfBite } from '../src/sim/bite';
import { mulberry32 } from '../src/sim/rng';

const at = (x: number, z: number) => z * MAP_W + x;
const box = (x0: number, z0: number, w: number, d: number) => (
  Array.from({ length: w * d }, (_, i) => at(x0 + (i % w), z0 + Math.floor(i / w))).sort((a, b) => a - b)
);
const away = (cell: number, x: number, z: number) => Math.hypot((cell % MAP_W) + 0.5 - x, Math.floor(cell / MAP_W) + 0.5 - z);

/** The cells that an explosion takes, by the words of the rule. */
function bitten(cells: number[], x: number, z: number, radius: number): number[] {
  return cells.filter((c) => away(c, x, z) <= radius)
    .sort((a, b) => away(a, x, z) - away(b, x, z) || a - b).slice(0, Math.floor(cells.length / 2));
}
const allowed = (cells: number[], gone: number[], radii = [2, 3]) => (
  placeOfBite(gone, cells.filter((c) => !gone.includes(c)), radii) !== null
);

/** Buildings of all sizes, whole boxes and such with corners missing. */
function building(dice: () => number): number[] {
  const [w, d] = [1 + Math.floor(dice() * 9), 1 + Math.floor(dice() * 9)];
  const cut = dice() < 0.5 ? 0 : dice() * 6;
  const cells = box(20, 10, w, d).filter((c) => (c % MAP_W) - 20 + Math.floor(c / MAP_W) - 10 >= cut);
  return cells.length > 0 ? cells : [at(20, 10)];
}

describe('what one explosion takes of a building', () => {
  it('is accepted, from any place and with either radius', () => {
    let [full, parts] = [0, 0];
    for (let n = 0; n < 6000; n++) {
      const dice = mulberry32(n);
      const cells = building(dice);
      const radius = dice() < 0.5 ? 2 : 3;
      // Every third from a corner or the middle of a cell or of its side, where several are equally far.
      const spot = () => (n % 3 ? dice() * 15 : Math.floor(dice() * 30) / 2);
      const [x, z] = [17 + spot(), 7 + spot()];
      if (!cells.some((c) => away(c, x, z) <= radius)) continue;
      const gone = bitten(cells, x, z, radius);
      expect(allowed(cells, gone), `${n}`).toBe(true);
      expect(allowed(cells, gone, [radius]), `${n}`).toBe(true);
      if (gone.length === Math.floor(cells.length / 2)) full++;
      else parts++;
    }
    expect([full > 200, parts > 200], `${full} ${parts}`).toEqual([true, true]);
  });

  it('is told from what none takes, as a look from everywhere tells it', () => {
    const NEAR = 0.05; // blocks between the places looked from, so a set this close to a possible one may be either
    let [refused, accepted] = [0, 0];
    for (let n = 0; n < 500; n++) {
      const dice = mulberry32(n + 7000);
      const cells = building(dice);
      const radius = dice() < 0.5 ? 2 : 3;
      const gone = new Set(bitten(cells, 18 + dice() * 10, 8 + dice() * 10, radius));
      // One cell more, one less, or both.
      const swap = (from: number[]) => from[Math.floor(dice() * from.length)];
      if (gone.size > 1 && dice() < 0.6) gone.delete(swap([...gone]));
      if (dice() < 0.6) gone.add(swap(cells));
      const most = Math.floor(cells.length / 2);
      if (gone.size === 0 || gone.size > most) continue;
      const left = cells.filter((c) => !gone.has(c));
      let possible = false;
      for (let x = 17; x < 32 && !possible; x += NEAR) {
        for (let z = 7; z < 22 && !possible; z += NEAR) {
          const far = Math.max(...[...gone].map((c) => away(c, x, z)));
          if (far > radius + NEAR) continue;
          const edge = gone.size === most ? far : radius;
          possible = left.every((c) => away(c, x, z) >= edge - 2 * NEAR);
        }
      }
      const verdict = allowed(cells, [...gone], [radius]);
      if (verdict) expect(possible, `${n}`).toBe(true);
      if (!possible) refused++;
      if (verdict) accepted++;
    }
    expect([refused > 100, accepted > 50], `${refused} ${accepted}`).toEqual([true, true]);
  }, 60_000);

  it('is refused with one cell put in place of another, unless there is a place that takes just these', () => {
    const same = (a: number[], b: number[]) => a.length === b.length && a.every((c) => b.includes(c));
    let [refused, accepted, ties] = [0, 0, 0];
    for (let n = 0; n < 2500; n++) {
      const dice = mulberry32(n + 20_000);
      const cells = building(dice);
      const radius = dice() < 0.5 ? 2 : 3;
      const spot = () => (n % 3 ? dice() * 11 : Math.floor(dice() * 22) / 2);
      const live = bitten(cells, 19 + spot(), 9 + spot(), radius);
      if (live.length === 0) continue;
      expect(allowed(cells, live, [radius]), `${n}`).toBe(true);
      const standing = cells.filter((c) => !live.includes(c));
      const any = (of: number[]) => of[Math.floor(dice() * of.length)];
      const [back, instead] = [any(live), any(standing)];
      const gone = [...live.filter((c) => c !== back), instead].sort((a, b) => a - b);
      const place = placeOfBite(gone, cells.filter((c) => !gone.includes(c)), [radius]);
      if (place) {
        accepted++;
        expect(same(bitten(cells, ...place, radius), gone), `${n}`).toBe(true);
        continue;
      }
      refused++;
      // No place that is as far from all of them does it, no corner or middle of a cell nearby, and none at random.
      const around = Array.from({ length: 300 }, (): [number, number] => [18 + dice() * 13, 8 + dice() * 13]);
      const [x, z] = [gone.reduce((sum, c) => sum + (c % MAP_W), 0) / gone.length, gone.reduce((sum, c) => sum + Math.floor(c / MAP_W), 0) / gone.length];
      for (let i = -6; i <= 6; i++) for (let k = -6; k <= 6; k++) around.push([Math.round(x) + i / 2, Math.round(z) + k / 2]);
      around.push([x + 0.5, z + 0.5]);
      for (const [px, pz] of around) {
        if (same(bitten(cells, px, pz, radius), gone)) throw new Error(`${n}: ${gone} from ${px} ${pz}, radius ${radius}`);
      }
      if (new Set(gone.map((c) => away(c, x + 0.5, z + 0.5).toFixed(6))).size === 1) ties++;
    }
    expect([refused > 1000, accepted > 100, ties > 20], `${refused} ${accepted} ${ties}`).toEqual([true, true, true]);
  }, 60_000);

  it('is never two cells exactly 6 apart and one that is not between them', () => {
    const tower = box(28, 1, 8, 10);
    expect(allowed(tower, [at(28, 1), at(31, 2), at(28, 7)])).toBe(false);
    expect(allowed(tower, [at(28, 1), at(28, 7)])).toBe(false); // without what lies between
    expect(allowed(tower, bitten(tower, 28.5, 4.5, 3))).toBe(true);
    expect(allowed(tower, bitten(tower, 28.5, 4.5, 3), [2])).toBe(false); // no throw of the match is that wide
  });

  it('is of four cells that are equally far the two that the rules take, never two across', () => {
    const cells = [1934, 1935, 1998, 1999]; // two by two: city, seed 1
    expect(allowed(cells, [1935, 1998])).toBe(false);
    expect(allowed(cells, [1934, 1999])).toBe(false);
    expect(bitten(cells, 15, 31, 2)).toEqual([1934, 1935]);
    for (const pair of [[1934, 1935], [1934, 1998], [1935, 1999], [1998, 1999]]) expect(allowed(cells, pair), `${pair}`).toBe(true);
  });

  it('is nothing of a single cell, and something of any other', () => {
    expect([allowed([at(5, 5)], []), allowed([at(5, 5)], [at(5, 5)])]).toEqual([true, false]);
    expect([allowed(box(5, 5, 2, 1), []), allowed(box(5, 5, 2, 1), [at(6, 5)])]).toEqual([false, true]);
  });
});
