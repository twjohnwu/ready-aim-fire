// No zoom, page scroll or long-press menu over the game. iOS Safari ignores user-scalable=no,
// and a player who has zoomed in cannot zoom out again, because the game takes every touch.

/** The overlay's lists, which one finger may still scroll. */
const SCROLLERS = '.raf-result-list, .raf-pair-side, .raf-screen, .raf-picker-panel, .raf-hint, .raf-settings-groups, .raf-levels-body';

function canScroll(target: EventTarget | null): boolean {
  const list = (target as Partial<Element> | null)?.closest?.(SCROLLERS);
  return !!list && list.scrollHeight > list.clientHeight;
}

export function lockZoom(doc: EventTarget): void {
  const block = (e: Event) => e.preventDefault();
  const active = { passive: false };
  // gesture*: pinch on iOS Safari. dblclick and contextmenu: double tap and long press.
  for (const type of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick', 'contextmenu']) {
    doc.addEventListener(type, block, active);
  }
  // Two fingers pinch; one finger outside a list only rubber-bands the page. Taps still click.
  doc.addEventListener(
    'touchmove',
    (e) => {
      if ((e as TouchEvent).touches.length > 1 || !canScroll(e.target)) e.preventDefault();
    },
    active,
  );
  // ctrl+wheel: page zoom on desktop, and trackpad pinch.
  doc.addEventListener(
    'wheel',
    (e) => {
      if ((e as WheelEvent).ctrlKey) e.preventDefault();
    },
    active,
  );
}
