// The functions whose last digit JavaScript leaves to the engine. Two phones with different browsers
// would drift apart by it, so a match between two humans uses versions made of + - * / and sqrt only,
// which every engine rounds alike. Everything else keeps the engine's own.

let exact = false;

/** Runs `work` with the versions that give the same digits on every device. */
export function exactly<T>(work: () => T): T {
  const before = exact;
  exact = true;
  try {
    return work();
  } finally {
    exact = before;
  }
}

export const sin = (x: number): number => (exact ? exactSin(x) : Math.sin(x));
export const cos = (x: number): number => (exact ? exactCos(x) : Math.cos(x));
export const atan = (x: number): number => (exact ? exactAtan(x) : Math.atan(x));
export const atan2 = (y: number, x: number): number => (exact ? exactAtan2(y, x) : Math.atan2(y, x));

export function hypot(x: number, y: number, z?: number): number {
  if (exact) return Math.sqrt(x * x + y * y + (z === undefined ? 0 : z * z));
  return z === undefined ? Math.hypot(x, y) : Math.hypot(x, y, z);
}

/** `n` is a whole number from 0. */
export function power(base: number, n: number): number {
  if (!exact) return base ** n;
  let result = 1;
  for (let i = 0; i < n; i++) result *= base;
  return result;
}

// The polynomials of fdlibm, whose notice is:
//   Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
//   Developed at SunSoft, a Sun Microsystems, Inc. business.
//   Permission to use, copy, modify, and distribute this software is freely granted, provided that this notice is preserved.
const HALF_PI_HIGH = 1.57079632673412561417;
const HALF_PI_LOW = 6.07710050650619224932e-11;
const SIN = [
  -1.66666666666666324348e-1, 8.33333333332248946124e-3, -1.98412698298579493134e-4,
  2.75573137070700676789e-6, -2.50507602534068634195e-8, 1.58969099521155010221e-10,
];
const COS = [
  4.16666666666666019037e-2, -1.38888888888741095749e-3, 2.48015872894767294178e-5,
  -2.75573143513906633035e-7, 2.0875723212981748279e-9, -1.13596475577881948265e-11,
];
const ATAN = [
  3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1, -1.1111110405462355788e-1,
  9.09088713343650656196e-2, -7.69187620504482999495e-2, 6.66107313738753120669e-2, -5.83357013379057348645e-2,
  4.97687799461593236017e-2, -3.6531572744216915527e-2, 1.62858201153657823623e-2,
];

function polynomial(coefficients: readonly number[], x: number): number {
  let sum = 0;
  for (let i = coefficients.length - 1; i >= 0; i--) sum = sum * x + coefficients[i];
  return sum;
}

/** Sine of `x` plus `quarters` quarter turns. */
function wave(x: number, quarters: number): number {
  const k = Math.floor(x / (Math.PI / 2) + 0.5);
  const r = x - k * HALF_PI_HIGH - k * HALF_PI_LOW;
  const z = r * r;
  const quadrant = (((k + quarters) % 4) + 4) % 4;
  const value = quadrant % 2 === 0
    ? r + r * z * polynomial(SIN, z)
    : 1 - (z / 2 - z * z * polynomial(COS, z));
  return quadrant < 2 ? value : -value;
}

const exactSin = (x: number): number => wave(x, 0);
const exactCos = (x: number): number => wave(x, 1);

function exactAtan(x: number): number {
  const a = Math.abs(x);
  // Brought near 0 by the angle whose tangent is 0, 1/2, 1 or without end.
  let base = 0;
  let r = a;
  if (a > 2.4375) [base, r] = [Math.PI / 2, -1 / a];
  else if (a > 0.6875) [base, r] = [Math.PI / 4, (a - 1) / (a + 1)];
  else if (a > 0.4375) [base, r] = [4.63647609000806093515e-1, (2 * a - 1) / (2 + a)];
  const z = r * r;
  const value = base + (r - r * z * polynomial(ATAN, z));
  return x < 0 ? -value : value;
}

function exactAtan2(y: number, x: number): number {
  if (x > 0) return exactAtan(y / x);
  if (x < 0) return exactAtan(y / x) + (y >= 0 ? Math.PI : -Math.PI);
  return y > 0 ? Math.PI / 2 : y < 0 ? -Math.PI / 2 : 0;
}
