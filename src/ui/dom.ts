// Small DOM helpers shared by the overlay.
import { onLangChange, t, type MessageKey } from '../i18n';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
  parent?: Element,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  parent?.appendChild(node);
  return node;
}

export function button(className: string, text: string, parent: Element): HTMLButtonElement {
  const node = el('button', `raf-btn ${className}`, text, parent);
  node.type = 'button';
  return node;
}

// After a release the browser sends the click to whatever is under the pointer by then. Where the release has
// closed a dialog, that is a button or a link behind it, which nobody pressed: that one click is eaten.
function eatClick(e: MouseEvent): void {
  if (e.detail === 0) return; // from the keyboard
  e.preventDefault();
  e.stopPropagation();
  keepClicks();
}
/** No click is owed any more: it has come, or another press has begun (a second finger never gets one). */
function keepClicks(): void {
  window.removeEventListener('click', eatClick, true);
  window.removeEventListener('pointerdown', keepClicks, true);
}
function eatNextClick(): void {
  window.addEventListener('click', eatClick, true);
  window.addEventListener('pointerdown', keepClicks, true);
}

/** Releases that end no press of their button: it was dropped, or another finger's. */
const unowned = new WeakSet<Event>();
/** Whether `tap` took this release for the end of a press, or the button has no `tap`. Ask after the button itself has heard it. */
export const endsPress = (release: Event): boolean => !unowned.has(release);

/**
 * Press-and-release on a HUD button. Browsers send `click` for the first finger only,
 * so this uses pointer events: the button works while another finger holds the stick.
 * The first finger owns the press; the returned function drops it without acting.
 * The click that follows a release which acted reaches nothing. byKey: the press came from the keyboard.
 */
export function tap(node: HTMLButtonElement, action: (byKey: boolean) => void): () => void {
  let pressed: number | null = null;
  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pressed !== null) return;
    pressed = e.pointerId;
    node.setPointerCapture(e.pointerId);
  });
  node.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pressed) return void unowned.add(e);
    pressed = null;
    if (!isReleasedOn(node, e) || node.disabled) return;
    eatNextClick();
    action(false);
  });
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    node.addEventListener(type, (e) => {
      if (e.pointerId === pressed) pressed = null;
    });
  }
  // detail 0 means the click came from the keyboard, not from a pointer.
  node.addEventListener('click', (e) => {
    if (e.detail === 0) action(true);
  });
  return () => (pressed = null);
}

/**
 * During a match Enter and Space belong to the game, unless a button in `node` (or `node` itself) was reached with
 * the keyboard: then they press that button and are heard no further. One that a pointer pressed does not keep the focus.
 */
export function ownKeys(node: Element): void {
  for (const type of ['keydown', 'keyup'] as const) {
    node.addEventListener(type, (e) => {
      const { code, target } = e as KeyboardEvent;
      if (['Enter', 'NumpadEnter', 'Space'].includes(code) && (target as Element).matches(':focus-visible')) e.stopPropagation();
    });
  }
  const letGo = (e: MouseEvent) => {
    const held = document.activeElement as HTMLElement | null;
    if (e.detail > 0 && held && node.contains(held)) held.blur(); // detail 0: from the keyboard
  };
  window.addEventListener('click', letGo, true); // also hears the click that `tap` eats
  window.addEventListener('click', letGo); // after the page: a click beside Settings closes it and focuses the gear
}

/** What is drawn away from its place for a moment, with all that is in it, and by how many pixels. */
let displaced: HTMLElement | null = null;
let awayX = 0;
let awayY = 0;

/** Draws the node so many pixels from its place; 0 and 0 put it back. Of one node at a time, and only here, so that restingBounds() knows of it. */
export function displace(node: HTMLElement, x: number, y: number): void {
  if (node === displaced && x === awayX && y === awayY) return;
  displaced = node;
  awayX = x;
  awayY = y;
  node.style.transform = x === 0 && y === 0 ? 'none' : `translate(${x}px, ${y}px)`;
}

/**
 * Where the node is when nothing is displaced. Whatever makes an input of the place of a pointer on a control asks this,
 * never getBoundingClientRect() itself: what only moves the picture must not change what the player does.
 * It takes the translation of `displace()` off as it is, so nothing at or above the displaced node may be scaled or
 * rotated, or have another transform: a test of tests/shake.test.ts holds the stylesheets to that for `.raf-hud`.
 */
export function restingBounds(node: Element): Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width' | 'height'> {
  const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
  const isAway = (awayX !== 0 || awayY !== 0) && !!displaced?.contains(node);
  const [x, y] = isAway ? [awayX, awayY] : [0, 0];
  return { left: left - x, right: right - x, top: top - y, bottom: bottom - y, width, height };
}

/** Whether a release there is on the control. The one answer, for what a press does and for its click sound: the two cannot disagree. */
export function isReleasedOn(node: Element, { clientX, clientY }: Pick<MouseEvent, 'clientX' | 'clientY'>): boolean {
  const { left, right, top, bottom } = restingBounds(node);
  return clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
}

/** Runs now and again after every language change. For nodes that live as long as the page. */
export function localized(apply: () => void): void {
  apply();
  onLangChange(apply);
}

/** Keeps the node's text in the current language. */
export function translated<T extends Element>(node: T, key: MessageKey): T {
  localized(() => (node.textContent = t(key)));
  return node;
}

/** Wraps a DOM write so it only runs when the value differs from the last one. */
export function onChange<T extends string | number | boolean>(
  apply: (value: T) => void,
): (value: T) => void {
  let last: T | undefined;
  return (value) => {
    if (value === last) return;
    last = value;
    apply(value);
  };
}

export const textOf = (node: Element) => onChange<string>((v) => (node.textContent = v));
export const shownOf = (node: HTMLElement) => onChange<boolean>((v) => (node.hidden = !v));
