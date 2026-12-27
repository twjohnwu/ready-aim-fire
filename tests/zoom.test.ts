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

  it('lets one finger scroll the innermost list, if there is more of it than fits', () => {
    const list = (more: boolean) => ({ scrollHeight: more ? 900 : 200, clientHeight: 200 });
    /** A finger in the text beside the QR code, inside a screen that does not scroll itself. */
    const over = (column: object | null) => {
      const target = Object.assign(new EventTarget(), {
        closest: (selector: string) => (column && selector.includes('.raf-pair-side') ? column : list(false)),
      });
      const event = Object.assign(new Event('touchmove', { cancelable: true }), { touches: [{}] });
      Object.defineProperty(event, 'target', { value: target });
      const doc = { addEventListener: (type: string, run: (e: Event) => void) => void (type === 'touchmove' && run(event)) };
      lockZoom(doc as unknown as EventTarget);
      return event.defaultPrevented;
    };
    expect(over(list(true))).toBe(false);
    expect(over(list(false))).toBe(true);
    expect(over(null)).toBe(true);
  });

  it.each(['.raf-result-list', '.raf-pair-side', '.raf-picker-panel', '.raf-settings-groups', '.raf-levels-body'])(
    'lets one finger scroll %s inside a screen that does not scroll itself',
    (name) => {
      const target = Object.assign(new EventTarget(), {
        closest: (selector: string) =>
          selector.split(', ').includes(name) ? { scrollHeight: 900, clientHeight: 200 } : { scrollHeight: 200, clientHeight: 200 },
      });
      const event = Object.assign(new Event('touchmove', { cancelable: true }), { touches: [{}] });
      Object.defineProperty(event, 'target', { value: target });
      const doc = { addEventListener: (type: string, run: (e: Event) => void) => void (type === 'touchmove' && run(event)) };
      lockZoom(doc as unknown as EventTarget);
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it('leaves taps, clicks and plain scrolling alone', () => {
    for (const type of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'click']) {
      expect(blocked(type), type).toBe(false);
    }
    expect(blocked('wheel', { ctrlKey: false })).toBe(false);
  });
});
