import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const track = { stop: vi.fn(), addEventListener: () => {} };
const settle = () => new Promise((done) => setTimeout(done, 20));

beforeEach(() => {
  vi.resetModules();
  track.stop.mockClear();
  const video = () => Object.assign(new EventTarget(), { play: async () => {}, readyState: 4 });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, createElement: video }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
});
afterEach(() => {
  vi.doUnmock('../src/ui/decoder');
  vi.doUnmock('barcode-detector/ponyfill');
  vi.unstubAllGlobals();
});

describe('the QR reader', () => {
  it('that cannot be loaded ends the scan, and says that a reload may help', async () => {
    vi.doMock('../src/ui/decoder', () => {
      throw new Error('the file is gone');
    });
    const { preload, startScanner } = await import('../src/ui/scanner');
    await expect(preload()).resolves.toBeUndefined();
    const onEnd = vi.fn();
    startScanner({ onText: () => {}, onEnd });
    await settle();
    expect(onEnd).toHaveBeenCalledExactlyOnceWith('camera', true);
    expect(track.stop).toHaveBeenCalled();
  });

  it('does not ask for a reload when it is the camera that fails', async () => {
    vi.doMock('../src/ui/decoder', () => ({ createDecoder: async () => ({ detect: async () => [] }) }));
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => Promise.reject(new Error('refused')) } });
    const { startScanner } = await import('../src/ui/scanner');
    const onEnd = vi.fn();
    startScanner({ onText: () => {}, onEnd });
    await settle();
    expect(onEnd).toHaveBeenCalledExactlyOnceWith('camera', false);
  });

  it('is loaded ahead by preload(), and the scan then uses the same module', async () => {
    const prepared: { locateFile: unknown }[] = [];
    vi.doMock('barcode-detector/ponyfill', () => ({
      prepareZXingModule: async (options: { overrides: { locateFile: unknown } }) => void prepared.push(options.overrides),
      purgeZXingModule: () => {},
      BarcodeDetector: class {
        detect = async () => [{ rawValue: 'code' }];
      },
    }));
    const { preload, startScanner } = await import('../src/ui/scanner');
    await preload();
    expect(prepared).toHaveLength(1);
    const onText = vi.fn();
    const scanner = startScanner({ onText, onEnd: () => {} });
    await settle();
    scanner.stop();
    expect(onText).toHaveBeenCalledWith('code');
    expect(prepared).toHaveLength(2);
    expect(prepared[1].locateFile).toBe(prepared[0].locateFile); // or the library fetches the file again
  });
});
