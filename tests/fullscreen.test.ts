import { describe, expect, it, vi } from 'vitest';
import { createUi } from '../src/ui';
import { fullscreenMode, readDevice, type Device } from '../src/ui/fullscreen';
import { install } from './fakedom';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36';

const device = (part: Partial<Device>): Device => ({
  standalone: false, api: false, userAgent: ANDROID, touchPoints: 5, ...part,
});

describe('full screen button', () => {
  it('toggles where the browser has the API', () => {
    expect(fullscreenMode(device({ api: true }))).toBe('toggle');
    expect(fullscreenMode(device({ api: true, userAgent: MAC }))).toBe('toggle');
  });

  it('shows the Add to Home Screen hint on an iPhone', () => {
    expect(fullscreenMode(device({ userAgent: IPHONE }))).toBe('hint');
    expect(fullscreenMode(device({ userAgent: MAC }))).toBe('hint'); // desktop site
  });

  it('is absent when already an app, or when nothing would help', () => {
    expect(fullscreenMode(device({ standalone: true, userAgent: IPHONE }))).toBe('none');
    expect(fullscreenMode(device({ standalone: true, api: true }))).toBe('none');
    expect(fullscreenMode(device({ userAgent: MAC, touchPoints: 0 }))).toBe('none');
  });
});

describe('a browser without matchMedia', () => {
  it('reads the device and builds the overlay', () => {
    const page = install();
    delete (page.window as Record<string, unknown>).matchMedia;
    const nothing = vi.fn();
    const on = () => true;
    const volume = () => 100;
    const audio = { sound: { volume, setVolume: nothing, sample: nothing }, music: { on, setOn: nothing, volume, setVolume: nothing } };
    const handlers = new Proxy({ audio, pairing: undefined, picture: undefined } as object, {
      get: (own, name) => (name in own ? (own as Record<string | symbol, unknown>)[name] : nothing),
    });
    try {
      expect(readDevice().standalone).toBe(false);
      expect(() => createUi(page.root as unknown as HTMLElement, handlers as Parameters<typeof createUi>[1])).not.toThrow();
    } finally {
      page.reset();
      vi.unstubAllGlobals();
    }
  });
});
