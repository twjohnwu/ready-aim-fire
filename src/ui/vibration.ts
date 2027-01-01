// The phone's vibration as something goes off: the player's choice, kept in local storage, and how long for each blow.
import type { Blow } from '../render/effects';

export type Vibration = 'on' | 'off';

const KEY = 'raf-vibration';

export const VIBRATIONS: readonly Vibration[] = ['on', 'off'];

/** ms; none for a small blow. */
const LENGTHS: Record<Blow, number> = { small: 0, shell: 60, heavy: 120, huge: 200 };
/** ms from the start of one to that of the next, at least. */
const APART = 150;

let current: Vibration | null = null;
let last = -Infinity;
/** When the pulse that may still run is over; -Infinity as none is left to cut off. */
let until = -Infinity;

function stored(): Vibration {
  try {
    const value = localStorage.getItem(KEY);
    return VIBRATIONS.find((id) => id === value) ?? 'on';
  } catch {
    return 'on'; // storage blocked
  }
}

export function getVibration(): Vibration {
  return (current ??= stored());
}

export function setVibration(id: Vibration): void {
  current = id;
  if (id === 'off') stopVibration();
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Storage full or blocked: the choice lasts for this visit only.
  }
}

/** Whether this browser has it at all; iPhones do not. */
export const canVibrate = (): boolean => typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

/** Does nothing where the browser has none, or when it refuses. */
export function vibrate(blow: Blow): void {
  const length = LENGTHS[blow];
  if (length === 0 || !canVibrate() || getVibration() === 'off') return;
  const now = performance.now();
  if (now - last < APART) return;
  last = now;
  until = now + length;
  try {
    navigator.vibrate(length);
  } catch {
    // Refused: the blow is still seen and heard.
  }
}

/** Cuts off a pulse that still runs, as none is to be felt any more. Safe with every frame: once at most for each pulse. */
export function stopVibration(): void {
  if (until === -Infinity) return;
  const isRunning = performance.now() < until;
  until = -Infinity;
  if (!isRunning || !canVibrate()) return;
  try {
    navigator.vibrate(0);
  } catch {
    // Refused: it ends by itself.
  }
}
