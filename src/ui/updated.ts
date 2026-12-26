// Carries across the reload for a new version that it was one, so that the title can say so once.
const KEY = 'raf-updated';

export function markUpdated(): void {
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // Storage full or blocked: the update goes unmentioned.
  }
}

/** Whether this page was loaded for a new version; true only once. */
export function takeUpdated(): boolean {
  try {
    const marked = sessionStorage.getItem(KEY) !== null;
    sessionStorage.removeItem(KEY);
    return marked;
  } catch {
    return false; // storage blocked
  }
}
