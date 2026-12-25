/** Returns a number in [0, 1). */
export type Rng = () => number;

/** A generator whose place in its sequence, `state`, can be read and set. */
export interface SeededRng extends Rng { state?: number }

export function mulberry32(seed: number): SeededRng {
  const next = (() => {
    next.state = (next.state + 0x6d2b79f5) >>> 0;
    let t = next.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as Rng & { state: number };
  next.state = seed >>> 0;
  return next;
}

/** Whole number from min to max, both included. */
export function randInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}
