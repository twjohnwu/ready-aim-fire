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

/**
 * Press-and-release on a HUD button. Browsers send `click` for the first finger only,
 * so this uses pointer events: the button works while another finger holds the stick.
 * The first finger owns the press; the returned function drops it without acting.
 * The click that follows a release which acted reaches nothing.
 */
export function tap(node: HTMLButtonElement, action: () => void): () => void {
  let pressed: number | null = null;
  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pressed !== null) return;
    pressed = e.pointerId;
    node.setPointerCapture(e.pointerId);
  });
  node.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pressed) return;
    pressed = null;
    const r = node.getBoundingClientRect();
    const inside =
      e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside || node.disabled) return;
    eatNextClick();
    action();
  });
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    node.addEventListener(type, (e) => {
      if (e.pointerId === pressed) pressed = null;
    });
  }
  // detail 0 means the click came from the keyboard, not from a pointer.
  node.addEventListener('click', (e) => {
    if (e.detail === 0) action();
  });
  return () => (pressed = null);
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
