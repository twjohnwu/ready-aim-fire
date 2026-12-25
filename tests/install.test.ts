import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInstaller, installMode, isIOS, isIOSSafari } from '../src/ui/install';

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const SAFARI = `${IOS} Version/18.0 Mobile/15E148 Safari/604.1`;
const CHROME_IOS = `${IOS} CriOS/130.0 Mobile/15E148 Safari/604.1`;
const LINE_IOS = `${IOS} Mobile/15E148 Safari Line/14.0.0`;

describe('install button', () => {
  it('is chosen by the stored prompt, iOS and standalone', () => {
    const mode = (hasPrompt: boolean, iOS: boolean, standalone: boolean) =>
      installMode({ hasPrompt, iOS, standalone });
    expect(mode(true, false, false)).toBe('prompt');
    expect(mode(false, true, false)).toBe('hint');
    expect(mode(false, false, false)).toBe('none');
    expect(mode(true, false, true)).toBe('none');
    expect(mode(false, true, true)).toBe('none');
  });

  it('knows iOS, and Safari from the other iOS browsers', () => {
    expect(isIOS(SAFARI, 5)).toBe(true);
    expect(isIOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isIOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false);
    expect(isIOSSafari(SAFARI)).toBe(true);
    expect(isIOSSafari(CHROME_IOS)).toBe(false);
    expect(isIOSSafari(LINE_IOS)).toBe(false);
  });
});

describe('installer', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(iOS = false) {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const hint = vi.fn();
    const changed = vi.fn();
    const installer = createInstaller({ iOS, standalone: false }, hint, changed);
    const offer = () => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: vi.fn(() => Promise.resolve()),
        userChoice: Promise.resolve({ outcome: 'dismissed' }),
      });
      window.dispatchEvent(event);
      return event;
    };
    return { window, installer, hint, changed, offer };
  }

  it('keeps the browser prompt, uses it once, then takes the button away', async () => {
    const { installer, changed, offer } = setup();
    expect(installer.mode()).toBe('none');
    const event = offer();
    expect(event.defaultPrevented).toBe(true);
    expect(installer.mode()).toBe('prompt');
    installer.install();
    installer.install();
    expect(event.prompt).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(installer.mode()).toBe('none');
  });

  it('drops the button once the app is installed', () => {
    const { window, installer, offer } = setup();
    offer();
    window.dispatchEvent(new Event('appinstalled'));
    expect(installer.mode()).toBe('none');
  });

  it('shows the steps on iOS', () => {
    const { installer, hint } = setup(true);
    installer.install();
    expect(hint).toHaveBeenCalledTimes(1);
  });
});
