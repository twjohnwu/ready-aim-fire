// Keeps the screen on while a game needs it: a phone that locks itself drops the link between two
// players, and a turn-based match is often watched without a touch.

export interface Awake {
  /** The screen should stay on from now on. */
  hold(): void;
  /** It may turn off again. */
  release(): void;
}

/** Does nothing where the browser has no Screen Wake Lock, or when it refuses. */
export function createAwake(): Awake {
  let wanted = false;
  let lock: WakeLockSentinel | null = null;
  /** A request is under way; there is never a second one beside it. */
  let asking = false;
  /** The page came back during that request, which may have been made while it was hidden. */
  let again = false;

  function drop(held: WakeLockSentinel): void {
    void held.release().catch(() => {});
  }

  async function request(): Promise<void> {
    if (!wanted || asking || document.hidden || (lock && !lock.released)) return;
    asking = true;
    again = false;
    try {
      const got = await navigator.wakeLock?.request('screen');
      if (got && !wanted) drop(got);
      else lock = got ?? null;
    } catch {
      // Refused, for instance to save the battery: the screen turns off as it would have.
    }
    asking = false;
    if (again) void request();
  }

  // The browser takes the lock away whenever the page is hidden.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    again = asking;
    void request();
  });

  return {
    hold() {
      wanted = true;
      void request();
    },
    release() {
      wanted = false;
      if (lock) drop(lock);
      lock = null;
    },
  };
}
