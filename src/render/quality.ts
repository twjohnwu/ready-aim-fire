// How finely the terrain is drawn: high is quarter-block voxels, low is one box per cell.
export type Quality = 'high' | 'low';

/** Devices with this many cores or fewer get the low setting. */
const FEW_CORES = 2;

/** `?q=low` and `?q=high` decide; without them only very weak devices get low
 * (some phone browsers under-report their cores, so the bar is set low). */
export function pickQuality(): Quality {
  const asked = new URLSearchParams(globalThis.location?.search ?? '').get('q');
  if (asked === 'low' || asked === 'high') return asked;
  return globalThis.navigator?.hardwareConcurrency <= FEW_CORES ? 'low' : 'high';
}
