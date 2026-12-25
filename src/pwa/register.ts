// Registers the service worker and reports when a new one has taken over.
import { registerSW } from 'virtual:pwa-register';
import { checkForUpdates } from './update';

/** Does nothing under `vite dev`: the plugin's module is empty there. */
export function registerUpdates(ready: () => void): void {
  if ('serviceWorker' in navigator) {
    // Also catches an update already installing at registration, which the plugin misses.
    // The first worker to take over a page is the first visit, not an update.
    let controlled = navigator.serviceWorker.controller !== null;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (controlled) ready();
      controlled = true;
    });
  }
  registerSW({
    immediate: true,
    onNeedReload: ready, // without this the plugin reloads at once, even mid-match
    onRegisteredSW: (_url, registration) => {
      if (registration) checkForUpdates(registration, document, window);
    },
  });
}
