import { describe, expect, it } from 'vitest';
import { fullscreenMode, type Device } from '../src/ui/fullscreen';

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
