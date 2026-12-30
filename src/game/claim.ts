// Which of the open pages keeps matches: one at a time, for as long as it is open.

const LOCK = 'raf-match';

/**
 * Asks once whether this page is the one. The function returned says so. `onHeld` is called when the answer comes later and is yes. Without the
 * API every page is: only one that is served without https has none, or a very old browser.
 */
export function claimMatches(onHeld: () => void): () => boolean {
  let isHeld = false;
  let isAnswered = false;
  const locks = navigator.locks as LockManager | undefined;
  if (!locks) return () => true;
  const hold = () => {
    isHeld = isAnswered = true;
    void Promise.resolve().then(onHeld); // outside of the lock, which would end with a throw
  };
  locks.request(LOCK, { ifAvailable: true }, (lock) => {
    isAnswered = true;
    if (!lock) return undefined;
    hold();
    return new Promise<void>(() => {}); // until the page is gone
  }).catch(() => {
    if (!isAnswered) hold(); // the browser refuses to answer at all: as without the API
  });
  return () => isHeld;
}
