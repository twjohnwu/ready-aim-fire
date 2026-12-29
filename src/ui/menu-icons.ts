// The trophy and the book: on their buttons of the title, and on those that close the screen that each opens. What state
// each is in is a class of the picture, which css/art.css goes by.
import { medalWaits } from '../awards/store';
import { draw } from './art';
import { motionReduced, onMotionChange } from './motion';

/** How long the cover of the book swings, and how long the light takes across the cup. */
export const OPEN_MS = 300;
export const SWEEP_MS = 500;

interface Icon<S> {
  /** Draws the picture in `node`; it has the class from now on, and no longer the one drawn before. */
  show(node: HTMLElement): void;
  set(state: S): void;
}

/** `passing`: the states that give way to another after `ms`; without motion at once. */
function createIcon<S extends string>(
  art: 'book' | 'trophy', property: string, ms: number, first: S, passing: Partial<Record<S, S>>, classOf: (state: S) => string,
): Icon<S> {
  let state = first;
  let picture: HTMLElement | null = null;
  let timer: number | null = null;
  function apply(): void {
    if (picture) picture.className = `raf-art raf-art-${art} ${classOf(state)}`;
  }
  function set(next: S): void {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    const after = passing[next];
    state = after && motionReduced() ? after : next;
    if (after && state === next) timer = window.setTimeout(() => set(after), ms);
    apply();
  }
  onMotionChange(apply);
  return {
    show(node) {
      picture = draw(art, node);
      picture.setAttribute('style', `${property}: ${ms}ms`); // for the animations in css/art.css
      apply();
    },
    set,
  };
}

export type BookState = 'closed' | 'opening' | 'open' | 'closing';

export const createBookIcon = () => createIcon<BookState>(
  'book', '--open', OPEN_MS, 'closed', { opening: 'open', closing: 'closed' },
  (state) => {
    // A closed book looks the same with and without motion.
    if (state === 'closed' || !motionReduced()) return `raf-book-${state}`;
    return `raf-book-${state === 'closing' ? 'closed' : 'open'}`;
  },
);

/** rest: on the title, where a new medal may wait. */
export type CupState = 'rest' | 'sweep' | 'glint';

export const createCupIcon = () => createIcon<CupState>('trophy', '--sweep', SWEEP_MS, 'rest', { sweep: 'glint' }, (state) => {
  if (state !== 'rest') return motionReduced() ? 'raf-cup-still' : `raf-cup-${state}`;
  // Motion is asked about only for a medal that waits: without one the trophy just stands.
  if (!medalWaits()) return 'raf-cup-still';
  return motionReduced() ? 'raf-cup-noted' : 'raf-cup-waiting';
});
