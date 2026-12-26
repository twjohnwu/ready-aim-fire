// Which way the screen may be held: the player's choice, kept in local storage.

/** landscape: sideways only, with a prompt to turn the phone. follow: also upright, in a layout of its own. */
export type Direction = 'landscape' | 'follow';

const KEY = 'raf-direction';

export const DIRECTIONS: readonly Direction[] = ['landscape', 'follow'];

let current: Direction | null = null;

function stored(): Direction {
  try {
    const value = localStorage.getItem(KEY);
    return DIRECTIONS.find((id) => id === value) ?? 'landscape';
  } catch {
    return 'landscape'; // storage blocked
  }
}

export function getDirection(): Direction {
  return (current ??= stored());
}

export function setDirection(id: Direction): void {
  current = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Storage full or blocked: the choice lasts for this visit only.
  }
}
