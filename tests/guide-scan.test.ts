// The guidebook or the rotate prompt over a pairing screen that is scanning: the camera rests until neither is there.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang, t } from '../src/i18n';
import { createUi, type OverlayHandlers } from '../src/ui';
import { OFFER_LIFE, type CreatePairing, type Pairing } from '../src/ui/pairing';
import type { ScannerHooks } from '../src/ui/scanner';
import { install } from './fakedom';
import { FakeNet } from './fakertc';

/** The scanners that were started; `on` until stopped. */
const scans = vi.hoisted(() => [] as { on: boolean; hooks: ScannerHooks }[]);
vi.mock('../src/ui/scanner', () => ({
  preload: async () => {},
  holdCamera: async () => () => {},
  startScanner: (hooks: ScannerHooks) => {
    const scan = { on: true, hooks };
    scans.push(scan);
    return {
      show: (parent: Element) => void parent.appendChild(document.createElement('video')),
      stop: () => void (scan.on = false),
    };
  },
}));
const made = vi.hoisted(() => [] as { pairing: Pairing; stopped: number }[]);
vi.mock('../src/ui/pairing', async (original) => {
  const real = await original<typeof import('../src/ui/pairing')>();
  return {
    ...real,
    createPairing: (...args: Parameters<CreatePairing>) => {
      const pairing = real.createPairing(...args);
      const entry = { pairing, stopped: 0 };
      made.push(entry);
      const stop = pairing.stop;
      pairing.stop = () => {
        entry.stopped++;
        stop();
      };
      return pairing;
    },
  };
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  scans.length = made.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

async function setup(role: 'host' | 'guest') {
  const phone = Object.assign(new EventTarget(), { matches: false }); // the media query of an upright phone
  const page = install({
    matchMedia: (query) => (query.includes('orientation') ? phone : {
      matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {},
    }),
  });
  /** Turns the phone upright, which brings the rotate prompt, or sideways again. */
  const turn = (to: 'upright' | 'sideways') => {
    phone.matches = to === 'upright';
    phone.dispatchEvent(new Event('change'));
  };
  setLang('en-US');
  Object.assign(page.window.location as object, { href: 'https://game.example/' });
  vi.stubGlobal('RTCPeerConnection', new FakeNet().Peer);
  const ui = createUi(page.root as unknown as HTMLElement, {
    onStart: vi.fn(), onRestart: vi.fn(), onResultMenu: vi.fn(), onQuit: vi.fn(), onMute: vi.fn(),
    pairing: { onPairing: vi.fn(), onLink: vi.fn() },
    audio: {
      sound: { volume: () => 50, setVolume: () => {}, sample: () => {} },
      music: { on: () => true, setOn: () => {}, volume: () => 50, setVolume: () => {} },
    },
  } as unknown as OverlayHandlers);
  ui.showPairing(role);
  await pass(20);
  const one = (name: string) => page.root.all(name)[0];
  const press = (name: string) => void page.click(one(name));
  const screen = () => one('raf-screen');
  const openGuide = () => {
    press('raf-settings');
    press('raf-settings-guide');
  };
  const back = () => void page.click(screen().all('raf-open')[0]);
  const running = () => scans.filter((scan) => scan.on).length;
  const videos = () => screen().all().filter((node) => node.tag === 'video').length;
  const prompt = () => !one('raf-rotate').hidden;
  return { ui, press, screen, openGuide, back, running, videos, turn, prompt };
}

describe('the guidebook over a scan', () => {
  it.each(['guest', 'host'] as const)(
    'turns the camera of the %s off, and on again when it is closed', async (role) => {
      const { press, screen, openGuide, back, running, videos } = await setup(role);
      press('raf-scan');
      expect([running(), videos()]).toEqual([1, 1]);
      const timers = vi.getTimerCount();
      openGuide();
      expect(screen().classes()).toContain('raf-guide');
      expect(running()).toBe(0);
      await pass(1000);
      back();
      expect(screen().classes()).toContain('raf-pairing');
      expect([running(), videos(), scans.length]).toEqual([1, 1, 2]);
      expect([made.length, made[0].stopped, vi.getTimerCount()]).toEqual([1, 0, timers]);
    },
  );

  it('leaves the text beside the code where it was scrolled to', async () => {
    const { screen, openGuide, back } = await setup('host');
    const side = () => screen().all('raf-pair-side')[0];
    const before = side();
    before.scrollTop = 50;
    openGuide();
    back();
    expect(side()).not.toBe(before);
    expect(side().scrollTop).toBe(50);
  });

  it('leaves a camera off that was not scanning', async () => {
    const { openGuide, back, running } = await setup('guest');
    openGuide();
    back();
    expect([running(), scans.length]).toEqual([0, 0]);
  });

  it('keeps the time of the invitation running, and scans no more once it is over', async () => {
    const { press, screen, openGuide, back, running } = await setup('host');
    press('raf-scan');
    openGuide();
    await pass(OFFER_LIFE * 60_000);
    expect(screen().classes()).toContain('raf-guide');
    back();
    expect([running(), scans.length]).toEqual([0, 1]);
    expect(screen().textContent).toContain(t('pair.fail.stale'));
  });

  it('turns nothing on once the pairing screen is left from under it', async () => {
    const { press, ui, openGuide, running } = await setup('guest');
    press('raf-scan');
    openGuide();
    ui.showTitle();
    expect([running(), scans.length, made[0].stopped]).toEqual([0, 1, 1]);
  });
});

describe('the rotate prompt over a scan', () => {
  it.each(['guest', 'host'] as const)('turns the camera of the %s off, and on again when it goes', async (role) => {
    const { press, screen, running, videos, turn, prompt } = await setup(role);
    press('raf-scan');
    const timers = vi.getTimerCount();
    turn('upright');
    expect(prompt()).toBe(true);
    expect(running()).toBe(0);
    await pass(1000);
    turn('sideways');
    expect(screen().classes()).toContain('raf-pairing');
    expect([running(), videos(), scans.length]).toEqual([1, 1, 2]);
    expect([made.length, made[0].stopped, vi.getTimerCount()]).toEqual([1, 0, timers]);
  });

  it('scans once however often the phone is turned', async () => {
    const { press, running, videos, turn } = await setup('guest');
    press('raf-scan');
    for (let i = 0; i < 3; i++) {
      turn('upright');
      turn('upright'); // the same answer again
      expect(running()).toBe(0);
      turn('sideways');
      turn('sideways');
      expect([running(), videos()]).toEqual([1, 1]);
    }
    expect([scans.length, made.length, made[0].stopped]).toEqual([4, 1, 0]);
  });

  type Step = 'guide' | 'back' | 'upright' | 'sideways';
  it.each<Step[]>([
    ['guide', 'upright', 'back', 'sideways'],
    ['guide', 'upright', 'sideways', 'back'],
    ['upright', 'guide', 'back', 'sideways'],
    ['upright', 'guide', 'sideways', 'back'],
  ])('with the guidebook scans only when neither covers it: %s, %s, %s, %s', async (...steps) => {
    const { press, openGuide, back, running, videos, turn } = await setup('host');
    press('raf-scan');
    const timers = vi.getTimerCount();
    let guide = false;
    let turned = false;
    for (const step of steps) {
      if (step === 'guide') openGuide();
      else if (step === 'back') back();
      else turn(step);
      guide = step === 'guide' || (step !== 'back' && guide);
      turned = step === 'upright' || (step !== 'sideways' && turned);
      expect([step, running()]).toEqual([step, guide || turned ? 0 : 1]);
    }
    expect([videos(), scans.length]).toEqual([1, 2]);
    expect([made.length, made[0].stopped, vi.getTimerCount()]).toEqual([1, 0, timers]);
  });

  it('does nothing to a pairing screen that is not scanning', async () => {
    const { screen, running, turn } = await setup('guest');
    const shown = screen().all();
    turn('upright');
    turn('sideways');
    expect([running(), scans.length, made[0].stopped]).toEqual([0, 0, 0]);
    expect(screen().all()).toEqual(shown); // not even drawn again
  });

  it('keeps a scan that is asked for under it waiting', async () => {
    const { press, running, videos, turn } = await setup('guest');
    turn('upright');
    press('raf-scan'); // a keyboard can: the prompt only lies on top
    expect([running(), scans.length]).toEqual([0, 0]);
    turn('sideways');
    expect([running(), videos()]).toEqual([1, 1]);
  });

  it('holds for a pairing screen that opens under it', async () => {
    const { press, ui, running, turn } = await setup('guest');
    turn('upright');
    ui.showPairing('guest');
    press('raf-scan');
    expect([running(), made.length]).toEqual([0, 2]);
    turn('sideways');
    expect(running()).toBe(1);
  });

  it('scans no more once the invitation is over', async () => {
    const { press, screen, running, turn } = await setup('host');
    press('raf-scan');
    turn('upright');
    await pass(OFFER_LIFE * 60_000);
    turn('sideways');
    expect([running(), scans.length]).toEqual([0, 1]);
    expect(screen().textContent).toContain(t('pair.fail.stale'));
  });

  it('turns nothing on once the pairing screen is left from under it', async () => {
    const { press, ui, running, turn } = await setup('guest');
    press('raf-scan');
    turn('upright');
    ui.showTitle();
    turn('sideways');
    expect([running(), scans.length, made[0].stopped]).toEqual([0, 1, 1]);
  });
});
