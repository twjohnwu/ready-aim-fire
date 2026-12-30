// Which of the open pages keeps matches: one at a time, for as long as it is open.

const LOCK = 'raf-match';

/**
 * Asks once to be the one, and waits for as long as another page is: also the one before a reload can take a moment to go. The function returned
 * says whether this page is by now, and `onHeld` is called when it becomes so later. Without the API every page is: only one that is served
 * without https has none, or a very old browser.
 */
export function claimMatches(onHeld: () => void): () => boolean {
  let isHeld = false;
  const locks = navigator.locks as LockManager | undefined;
  if (!locks) return () => true;
  const hold = () => {
    isHeld = true;
    void Promise.resolve().then(onHeld); // outside of the lock, which would end with a throw
  };
  locks.request(LOCK, () => {
    hold();
    return new Promise<void>(() => {}); // until the page is gone
  }).catch(() => {
    if (!isHeld) hold(); // the browser refuses: as without the API
  });
  return () => isHeld;
}
