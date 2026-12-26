// Registers the service worker and reports when a new one is being installed, is installed and has taken over.
import { registerSW } from 'virtual:pwa-register';
import { checkForUpdates, watchInstalls } from './update';

/** Does nothing under `vite dev`: the plugin's module is empty there. */
export function registerUpdates(updates: { found(): void; installed(): void; failed(): void; ready(): void }): void {
  const { ready } = updates;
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
      if (!registration) return;
      watchInstalls(registration, () => navigator.serviceWorker.controller !== null, updates);
      checkForUpdates(registration, document, window);
    },
  });
}
