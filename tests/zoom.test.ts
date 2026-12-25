import { describe, expect, it } from 'vitest';
import { lockZoom } from '../src/ui/zoom';

const page = new EventTarget();
lockZoom(page);

/** Whether the page stops the browser's own action for this event. */
function blocked(type: string, fields: object = {}): boolean {
  const event = Object.assign(new Event(type, { cancelable: true }), fields);
  page.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('zoom lock', () => {
  it('blocks pinch, double tap, long press and ctrl+wheel', () => {
    for (const type of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick', 'contextmenu']) {
      expect(blocked(type), type).toBe(true);
    }
    expect(blocked('wheel', { ctrlKey: true })).toBe(true);
    expect(blocked('touchmove', { touches: [{}, {}] })).toBe(true);
    expect(blocked('touchmove', { touches: [{}] })).toBe(true);
  });

  it('leaves taps, clicks and plain scrolling alone', () => {
    for (const type of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'click']) {
      expect(blocked(type), type).toBe(false);
    }
    expect(blocked('wheel', { ctrlKey: false })).toBe(false);
  });
});
