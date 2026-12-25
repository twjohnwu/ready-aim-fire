// Installing the game as an app: Chromium's own prompt, or on iOS the written steps.
import { button, el, tap, translated } from './dom';

/** prompt: the browser's install dialog. hint: written steps. none: no button. */
export type InstallMode = 'prompt' | 'hint' | 'none';

export function installMode(state: {
  hasPrompt: boolean;
  iOS: boolean;
  standalone: boolean;
}): InstallMode {
  if (state.standalone) return 'none';
  if (state.hasPrompt) return 'prompt';
  return state.iOS ? 'hint' : 'none';
}

export function isIOS(userAgent: string, touchPoints: number): boolean {
  // iPadOS, and iPhones asking for the desktop site, call themselves Macintosh.
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
}

/** Safari itself: other iOS browsers and in-app browsers may lack "Add to Home Screen". */
export function isIOSSafari(userAgent: string): boolean {
  return (
    /Version\/[\d.]+.*Safari\//.test(userAgent) &&
    !/Line\/|FBAN|FBAV|Instagram|MicroMessenger|GSA\//.test(userAgent)
  );
}

// Chromium only, so TypeScript's DOM types lack it.
type InstallPrompt = Event & { prompt(): Promise<unknown>; userChoice: Promise<unknown> };

export interface Installer {
  mode(): InstallMode;
  /** Call from a user gesture. */
  install(): void;
}

export function createInstaller(
  device: { iOS: boolean; standalone: boolean },
  showHint: () => void,
  onChange: () => void,
): Installer {
  let deferred: InstallPrompt | null = null;
  const mode = () => installMode({ hasPrompt: deferred !== null, ...device });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // our button asks instead of the browser's banner
    deferred = e as InstallPrompt;
    onChange();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    onChange();
  });

  return {
    mode,
    install() {
      const event = deferred;
      if (!event) {
        if (mode() === 'hint') showHint();
        return;
      }
      deferred = null; // an event can prompt only once
      // A refused prompt just takes the button away until the browser offers again.
      void event.prompt().then(() => event.userChoice).catch(() => {}).then(onChange);
    },
  };
}

/** The dialog with the Add to Home Screen steps, for both the install and full screen buttons. */
export function createHomeHint(
  parent: HTMLElement,
  safari: boolean,
  onToggle: (open: boolean) => void,
) {
  const root = el('div', 'raf-confirm', '', parent);
  root.hidden = true;
  const panel = el('div', 'raf-confirm-panel raf-hint', '', root);
  panel.setAttribute('role', 'dialog');
  if (!safari) translated(el('p', '', '', panel), 'hint.openInSafari');
  translated(el('p', '', '', panel), 'hint.addToHome');
  const close = translated(
    button('', '', el('div', 'raf-confirm-row', '', panel)),
    'hint.close',
  );

  function set(open: boolean): void {
    if (root.hidden !== open) return;
    root.hidden = !open;
    release();
    onToggle(open);
  }

  const release = tap(close, () => set(false));
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') set(false);
  });

  return { open: () => set(true) };
}
