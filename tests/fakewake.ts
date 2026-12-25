// A stand-in for navigator.wakeLock that remembers every lock it gave out.

export interface FakeLock {
  released: boolean;
  release(): Promise<void>;
}

export function fakeWakeLock() {
  const locks: FakeLock[] = [];
  const held = () => locks.filter((lock) => !lock.released).length;
  let most = 0;
  return {
    locks,
    held,
    /** The most locks there ever were at one time. */
    most: () => most,
    /** What the browser does when the page is hidden. */
    lose(): void {
      for (const lock of locks) lock.released = true;
    },
    api: {
      async request(type: string): Promise<FakeLock> {
        if (type !== 'screen') throw new TypeError(type);
        const lock: FakeLock = { released: false, release: async () => void (lock.released = true) };
        locks.push(lock);
        most = Math.max(most, held());
        return lock;
      },
    },
  };
}
