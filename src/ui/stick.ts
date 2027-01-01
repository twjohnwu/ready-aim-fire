// Virtual stick at the bottom left. Follows one pointer, identified by pointerId.
import { el, restingBounds } from './dom';

const DEAD_ZONE = 0.12;
const KNOB_TRAVEL = 44; // px from the centre at full tilt

export interface Stick {
  node: HTMLElement;
  /** Screen space: x right, y up, length <= 1. */
  value(): { x: number; y: number };
  release(): void;
}

export function createStick(parent: HTMLElement): Stick {
  const node = el('div', 'raf-stick', '', parent);
  const knob = el('div', 'raf-knob', '', node);
  let pointer: number | null = null;
  let x = 0;
  let y = 0;

  function place(dx: number, dy: number): void {
    knob.style.transform = `translate(${dx * KNOB_TRAVEL}px, ${dy * KNOB_TRAVEL}px)`;
  }

  function move(e: PointerEvent): void {
    const r = restingBounds(node);
    let dx = (e.clientX - r.left - r.width / 2) / KNOB_TRAVEL;
    let dy = (e.clientY - r.top - r.height / 2) / KNOB_TRAVEL;
    const length = Math.hypot(dx, dy);
    if (length > 1) {
      dx /= length;
      dy /= length;
    }
    place(dx, dy);
    const dead = length < DEAD_ZONE;
    x = dead ? 0 : dx;
    y = dead ? 0 : -dy;
  }

  function release(): void {
    pointer = null;
    x = 0;
    y = 0;
    place(0, 0);
  }

  node.addEventListener('pointerdown', (e) => {
    if (pointer !== null) return;
    pointer = e.pointerId;
    node.setPointerCapture(e.pointerId);
    move(e);
  });
  node.addEventListener('pointermove', (e) => {
    if (e.pointerId === pointer) move(e);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    node.addEventListener(type, (e) => {
      if (e.pointerId === pointer) release();
    });
  }

  return { node, value: () => ({ x, y }), release };
}
