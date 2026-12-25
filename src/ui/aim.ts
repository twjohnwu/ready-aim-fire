// Aim input: drag on the play area, plus four fine-adjust buttons that repeat while held.
import { t, type MessageKey } from '../i18n';
import { button, el, localized } from './dom';

const RAD = Math.PI / 180;
const DRAG_STEP = 0.2 * RAD; // per pixel
export const FINE_STEP = 0.5 * RAD;
const REPEAT_DELAY = 300; // ms
const REPEAT_EVERY = 70; // ms

/** Takes turns as seen on screen: right > 0 turns right, up > 0 raises the barrel. */
export type Turn = (right: number, up: number) => void;

export interface AimControls {
  /** Full-screen drag surface; goes underneath the HUD. */
  surface: HTMLElement;
  pad: HTMLElement;
  release(): void;
}

export function createAimControls(parent: HTMLElement, turn: Turn): AimControls {
  const surface = el('div', 'raf-aim-surface', '', parent);
  const pad = el('div', 'raf-pad', '', parent);

  let pointer: number | null = null;
  let lastX = 0;
  let lastY = 0;
  surface.addEventListener('pointerdown', (e) => {
    if (pointer !== null) return;
    pointer = e.pointerId;
    lastX = e.clientX;
    lastY = e.clientY;
    surface.setPointerCapture(e.pointerId);
  });
  surface.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (dx || dy) turn(dx * DRAG_STEP, -dy * DRAG_STEP);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    surface.addEventListener(type, (e) => {
      if (e.pointerId === pointer) pointer = null;
    });
  }

  const stops: Array<() => void> = [];
  const fine = (className: string, glyph: string, label: MessageKey, right: number, up: number) => {
    const node = button(`raf-fine ${className}`, glyph, pad);
    localized(() => node.setAttribute('aria-label', t(label)));
    let held: number | null = null;
    let timer = 0;
    const stop = () => {
      held = null;
      window.clearTimeout(timer);
    };
    const step = () => turn(right * FINE_STEP, up * FINE_STEP);
    const repeat = (delay: number) => {
      timer = window.setTimeout(() => {
        step();
        repeat(REPEAT_EVERY);
      }, delay);
    };
    node.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || held !== null) return;
      held = e.pointerId;
      node.setPointerCapture(e.pointerId);
      step();
      repeat(REPEAT_DELAY);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      node.addEventListener(type, (e) => {
        if (e.pointerId === held) stop();
      });
    }
    node.addEventListener('click', (e) => {
      if (e.detail === 0) step();
    });
    stops.push(stop);
  };
  fine('raf-up', '▲', 'aim.up', 0, 1);
  fine('raf-left', '◀', 'aim.left', -1, 0);
  fine('raf-right', '▶', 'aim.right', 1, 0);
  fine('raf-down', '▼', 'aim.down', 0, -1);

  return {
    surface,
    pad,
    release() {
      pointer = null;
      for (const stop of stops) stop();
    },
  };
}
