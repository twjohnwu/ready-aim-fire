// Whether the menus hold still: the player's choice, kept in local storage, or else the phone's setting. This is
// the only place that asks the phone: scripts ask motionReduced(), the stylesheet goes by data-motion on <html>.

/** follow: as the phone is set. on: they move all the same. off: they do not. */
export type Motion = 'follow' | 'on' | 'off';

const KEY = 'raf-motion';

export const MOTIONS: readonly Motion[] = ['follow', 'on', 'off'];

let current: Motion | null = null;
const listeners = new Set<() => void>();

function stored(): Motion {
  try {
    const value = localStorage.getItem(KEY);
    return MOTIONS.find((id) => id === value) ?? 'follow';
  } catch {
    return 'follow'; // storage blocked
  }
}

export function getMotion(): Motion {
  return (current ??= stored());
}

const phone = (): MediaQueryList | undefined => window.matchMedia?.('(prefers-reduced-motion: reduce)');

export function motionReduced(): boolean {
  const choice = getMotion();
  return choice === 'off' || (choice === 'follow' && !!phone()?.matches);
}

function apply(): void {
  document.documentElement.setAttribute('data-motion', motionReduced() ? 'reduced' : 'full');
  for (const listener of listeners) listener();
}

export function setMotion(id: Motion): void {
  current = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Storage full or blocked: the choice lasts for this visit only.
  }
  apply();
}

/** Marks the root element, now and whenever the phone's setting changes. Once, as the overlay is built. */
export function followMotion(): void {
  apply();
  phone()?.addEventListener?.('change', apply);
}

/** Told when the answer may have changed. Returns a function that removes the listener. */
export function onMotionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
