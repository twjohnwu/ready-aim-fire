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
      window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches,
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
  await turnFullscreen();
}

/** Holds a page in full screen sideways, or lets it turn with the phone: whichever is chosen. */
export async function turnFullscreen(): Promise<void> {
  if (!fullElement(document as FsDocument)) return;
  // TypeScript's DOM types no longer list lock().
  const orientation = screen.orientation as
    | (ScreenOrientation & { lock?: (to: string) => Promise<void> })
    | undefined;
  if (getDirection() === 'follow') orientation?.unlock?.();
  // Desktops and iPads refuse the lock; full screen still stands.
  else await orientation?.lock?.('landscape').catch(() => {});
}
