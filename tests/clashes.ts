// Finds what cannot be judged from the numbers alone but can without looking: two faces of different
// colours in one plane, which would flicker against each other.
import { allParts, type Model, type Part } from '../src/render/kit/model';

const AXES = ['x', 'y', 'z'] as const;

/** Pairs of parts with such faces. The undersides on the ground are never seen. */
export function clashes(model: Model): [Part, Part, string][] {
  const found: [Part, Part, string][] = [];
  const list = allParts(model);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const [a, b] = [list[i], list[j]];
      for (const axis of AXES) {
        const others = AXES.filter((o) => o !== axis);
        if (!others.every((o) => Math.min(a[`${o}1`], b[`${o}1`]) > Math.max(a[`${o}0`], b[`${o}0`]))) continue;
        for (const end of ['0', '1'] as const) {
          const at = a[`${axis}${end}`];
          if (at !== b[`${axis}${end}`] || (axis === 'y' && end === '0' && at === 0)) continue;
          const look = (p: Part) => (axis === 'y' && end === '1' ? p.roof : p.side);
          // Not seen if a third part lies against the place where both are.
          const out = end === '1' ? (p: Part) => p[`${axis}0`] <= at && p[`${axis}1`] > at
            : (p: Part) => p[`${axis}0`] < at && p[`${axis}1`] >= at;
          const hidden = list.some((c) => c !== a && c !== b && out(c) && others.every((o) => (
            c[`${o}0`] <= Math.max(a[`${o}0`], b[`${o}0`]) && c[`${o}1`] >= Math.min(a[`${o}1`], b[`${o}1`])
          )));
          if (!hidden && look(a) !== look(b)) found.push([a, b, `${end === '1' ? '+' : '-'}${axis} at ${at}`]);
        }
      }
    }
  }
  return found;
}
