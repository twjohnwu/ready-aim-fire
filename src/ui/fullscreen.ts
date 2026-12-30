// Full screen: what the button can do on this device, and doing it.
import { getDirection } from './direction';

/** toggle: Fullscreen API. hint: only "Add to Home Screen" works. none: no button. */
export type FullscreenMode = 'toggle' | 'hint' | 'none';

export interface Device {
  /** Already opened as an app, without browser bars. */
  standalone: boolean;
  /** The browser can put a page in full screen. */
  api: boolean;
  userAgent: string;
  touchPoints: number;
}

export function fullscreenMode(device: Device): FullscreenMode {
  if (device.standalone) return 'none';
  if (device.api) return 'toggle';
  // A touch "Macintosh" without the API is an iPhone asking for the desktop site.
  const iPhone =
    /iPhone|iPod/.test(device.userAgent) ||
    (/Macintosh/.test(device.userAgent) && device.touchPoints > 1);
  return iPhone ? 'hint' : 'none';
}

// Safari before 16.4 (iPad) only has the prefixed names.
type FsDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => void };

export function readDevice(): Device {
  const doc = document as FsDocument;
  return {
    standalone:
      (navigator as Navigator & { standalone?: boolean }).standalone === true ||
      !!window.matchMedia?.('(display-mode: standalone), (display-mode: fullscreen)')?.matches,
    api: !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled),
    userAgent: navigator.userAgent,
    touchPoints: navigator.maxTouchPoints,
  };
}

const fullElement = (doc: FsDocument) => doc.fullscreenElement ?? doc.webkitFullscreenElement;

/** Enters full screen, turned to landscape unless the screen follows the phone, or leaves. Call from a user gesture. */
export async function toggleFullscreen(): Promise<void> {
  const doc = document as FsDocument;
  if (fullElement(doc)) {
    await (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc);
    return;
  }
  const root = doc.documentElement as FsElement;
  await (root.requestFullscreen ?? root.webkitRequestFullscreen)?.call(root);
  await turnScreen();
}

/**
 * Holds the screen sideways, or lets it turn with the phone: whichever is chosen. Browsers allow it in an
 * installed app and in full screen; elsewhere, and on every iPhone, nothing happens.
 */
export async function turnScreen(): Promise<void> {
  try {
    // TypeScript's DOM types no longer list lock().
    const orientation = screen.orientation as
      | (ScreenOrientation & { lock?: (to: string) => Promise<void> })
      | undefined;
    // Not unlock(): that goes back to the manifest, which said landscape when older installs were made.
    await orientation?.lock?.(getDirection() === 'follow' ? 'any' : 'landscape');
  } catch {
    // Refused: the screen turns as the system has it.
  }
}

/** Does so now and whenever the page comes back, as the system may have dropped it meanwhile. */
export function keepScreenTurned(): void {
  void turnScreen();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void turnScreen();
  });
}
