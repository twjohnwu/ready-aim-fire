// The camera, looking for a QR code. It runs only from start to stop.
import { el } from './dom';

export interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}

export interface ScannerHooks {
  /** Something was read, perhaps the same as before. The scanner goes on until it is stopped. */
  onText(text: string): void;
  /**
   * hidden: the page went away, and the camera with it. camera: refused, missing or lost. The scanner has stopped.
   * reload: with 'camera', the QR reader could not be loaded; only loading the page again may bring it back.
   */
  onEnd(why: 'hidden' | 'camera', reload?: boolean): void;
}

export interface Scanner {
  /** Puts the picture there; also after its place was drawn anew, which halts it. */
  show(parent: Element): void;
  /** Turns the camera off. */
  stop(): void;
}

const SCAN_EVERY = 150; // ms between two looks

/** Chromium has a reader of its own, which TypeScript's DOM types lack. */
type NativeDetector = { new (options: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> };

async function createDetector(): Promise<Detector> {
  const Native = (globalThis as { BarcodeDetector?: NativeDetector }).BarcodeDetector;
  try {
    if (Native && (await Native.getSupportedFormats()).includes('qr_code')) return new Native({ formats: ['qr_code'] });
  } catch {
    // present but not working: use ours
  }
  return (await import('./decoder')).createDecoder();
}

/**
 * Loads the QR reader ahead of the first scan: a new version of the game takes the files of this one away.
 * Never fails; startScanner() tries again and tells.
 */
export async function preload(): Promise<void> {
  await createDetector().catch(() => {});
}

/** Asks for the camera, so call it from a tap. */
export function startScanner(hooks: ScannerHooks): Scanner {
  const view = el('video', 'raf-camera');
  // Without these iPhones open the video in their own full-screen player.
  view.muted = view.autoplay = view.playsInline = true;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let noReader = false;

  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', look);
    turnOff();
  }

  /** Autoplay does it in most cases; a refusal leaves the picture still, and says so by itself. */
  function play(): void {
    void view.play().catch(() => {});
  }

  function turnOff(): void {
    for (const track of stream?.getTracks() ?? []) track.stop();
    view.srcObject = null;
  }

  function end(why: 'hidden' | 'camera'): void {
    if (stopped) return;
    stop();
    hooks.onEnd(why, why === 'camera' && noReader);
  }

  function look(): void {
    if (document.hidden) end('hidden');
  }

  async function run(): Promise<void> {
    const loading = createDetector();
    loading.catch(() => (noReader = true)); // told below, unless the camera fails first
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
    if (stopped) return turnOff(); // the answer came after the player had left
    for (const track of stream.getTracks()) track.addEventListener('ended', () => end('camera'));
    view.srcObject = stream;
    play();
    const detector = await loading;
    const scan = async () => {
      // A picture that cannot be read is not the last one.
      const found = view.readyState < 2 ? [] : await detector.detect(view).catch(() => []);
      if (stopped) return;
      timer = setTimeout(scan, SCAN_EVERY);
      if (found.length > 0) hooks.onText(found[0].rawValue);
    };
    if (!stopped) await scan();
  }

  document.addEventListener('visibilitychange', look);
  run().catch(() => end('camera'));
  return {
    show(parent) {
      parent.appendChild(view);
      if (stream) play();
    },
    stop,
  };
}
