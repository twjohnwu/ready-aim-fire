// Which of the open pages keeps matches: one at a time, for as long as it is shown.

const LOCK = 'raf-match';
/** ms until a page asks again whose request the browser has cut off. */
const AGAIN_AFTER = 1000;

/** The browser or the page itself has ended a request for a lock: that is neither a grant nor a refusal. */
const isAbort = (error: unknown): boolean => Object(error).name === 'AbortError';

/**
 * Asks to be the one, and waits for as long as another page is: also the one before a reload can take a moment to go. The function returned
 * says whether this page is by now, and `onHeld` is called each time that it becomes so. A page that is left gives the lock back, as the browser
 * may keep it to go back to while another one goes on, and asks anew when it is shown again. Without the API every page is the one: only one that
 * is served without https has none, or a very old browser.
 */
export function claimMatches(onHeld: () => void): () => boolean {
  const locks = navigator.locks as LockManager | undefined;
  if (!locks) return () => true;
  let isHeld = false;
  /** Ends the request that counts, and what it was granted; null while there is none. */
  let asked: AbortController | null = null;

  function ask(): void {
    if (asked) return;
    const mine = asked = new AbortController();
    const hold = () => {
      isHeld = true;
      void Promise.resolve().then(() => { // outside of the lock, which would end with a throw
        if (asked === mine) onHeld();
      });
    };
    locks!.request(LOCK, { signal: mine.signal }, () => {
      if (asked !== mine) return undefined; // the page was left as it came
      hold();
      return new Promise<void>((letGo) => mine.signal.addEventListener('abort', () => letGo()));
    }).catch((error: unknown) => {
      if (asked !== mine) return;
      if (!isAbort(error)) {
        if (!isHeld) hold(); // the browser refuses: as without the API
        return;
      }
      leave();
      setTimeout(() => {
        if (!isAway) ask();
      }, AGAIN_AFTER);
    });
  }

  function leave(): void {
    const left = asked;
    asked = null;
    isHeld = false;
    left?.abort();
  }

  let isAway = false;
  window.addEventListener('pagehide', () => {
    isAway = true;
    leave();
  });
  window.addEventListener('pageshow', () => { // also of a page that is new, which has asked already
    isAway = false;
    ask();
  });
  ask();
  return () => isHeld;
}
