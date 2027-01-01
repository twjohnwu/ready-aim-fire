// Who hears a key: the layer on top alone, and each press once. A key that is held down answers and closes nothing.

/**
 * What can cover a screen, from the top down, as it is painted: in the order of the --z- layers of css/base.css, which
 * tests/keys.test.ts holds it to; within one, what is made later is on top.
 */
export const LAYERS = ['.raf-error', '.raf-rotate', '.raf-over-settings', '.raf-settings-dialog', '.raf-confirm', '.raf-picker'] as const;

/** What is open and on top: a dialog, the shell picker, the prompt to turn the phone or an error; null while there is none. */
export function topLayer(parent: Element): HTMLElement | null {
  for (const layer of LAYERS) {
    const open = [...parent.querySelectorAll<HTMLElement>(layer)].filter((node) => !node.hidden);
    if (open.length > 0) return open[open.length - 1];
  }
  return null;
}

/** Presses that something has acted on. */
const taken = new WeakSet<Event>();
/** Whether this is a new press that nothing has acted on yet; from now on something has. What it closes may uncover what listens next. */
export function take(e: KeyboardEvent): boolean {
  if (e.repeat || taken.has(e)) return false;
  taken.add(e);
  return true;
}

/** Where Tab goes from `at` so that it stays in the dialog; null where the browser itself takes it to the next control there. */
function roundFrom(at: HTMLElement, dialog: HTMLElement, isBack: boolean): HTMLElement | null {
  const controls = [...dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')].filter((node) => !node.disabled && !node.hidden);
  if (isBack) controls.reverse();
  const index = controls.findIndex((node) => node === at);
  return index < 0 || index === controls.length - 1 ? controls[0] : null;
}

/**
 * The keys of a dialog, which it hears only while it is on top. `stops`: what Tab goes round between, first the one that it
 * comes to from elsewhere; left out, those are all its controls. `isDeaf`: while true it hears nothing all the same. `page`:
 * what all the layers are in.
 */
export function dialogKeys(
  dialog: HTMLElement, onEscape: () => void, stops?: HTMLElement[], isDeaf = () => false, page: Element = dialog.parentElement!,
): void {
  window.addEventListener('keydown', (e) => {
    if (dialog.hidden || isDeaf() || topLayer(page) !== dialog) return;
    if (e.code === 'Escape') {
      if (take(e)) onEscape();
    } else if (e.code === 'Tab') {
      const at = e.target as HTMLElement;
      const next = stops ? stops[(stops.indexOf(at) + 1) % stops.length] : roundFrom(at, dialog, e.shiftKey);
      if (!next) return;
      e.preventDefault();
      next.focus();
    }
  });
}

/**
 * Enter and Space press no button or link in `parent` that is under a layer, Enter held down presses none at all, and a
 * press has to begin on what it presses: Space presses as it is let go, on what has the focus by then.
 */
export function guardPresses(parent: HTMLElement): void {
  /** Where each of them last went down afresh. */
  const began = new Map<string, EventTarget | null>();
  for (const type of ['keydown', 'keyup'] as const) {
    // Before anything can stop it on its way: a hint stops the keys that are its own.
    window.addEventListener(type, (e) => {
      const isEnter = ['Enter', 'NumpadEnter'].includes(e.code);
      if (!isEnter && e.code !== 'Space') return;
      const target = e.target as HTMLElement;
      if (type === 'keydown' && !e.repeat) began.set(e.code, target);
      if (!parent.contains(target) || !target.matches('button, a')) return;
      const top = topLayer(parent);
      if ((isEnter && e.repeat) || began.get(e.code) !== target || (top && !top.contains(target))) e.preventDefault();
    }, true);
  }
}
