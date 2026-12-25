// How well the computer plays: the player's choice, kept in local storage.
import type { Difficulty } from '../contract';

const KEY = 'raf-difficulty';

/** Every mode, weakest first. */
export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'hard', 'hell'];

let current: Difficulty | null = null;

export function asDifficulty(value: string | null): Difficulty | undefined {
  return DIFFICULTIES.find((id) => id === value);
}

function stored(): Difficulty {
  try {
    return asDifficulty(localStorage.getItem(KEY)) ?? 'easy';
  } catch {
    return 'easy'; // storage blocked
  }
}

export function getDifficulty(): Difficulty {
  return (current ??= stored());
}

/** For this visit only: the stored choice stays as it is. */
export function forceDifficulty(id: Difficulty): void {
  current = id;
}

export function setDifficulty(id: Difficulty): void {
  current = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Storage full or blocked: the choice lasts for this visit only.
  }
}
