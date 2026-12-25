/// <reference types="vite-plugin-pwa/vanillajs" />

/** Set by vite.config.ts at build time. */
declare const __BUILD_VERSION__: string;
declare const __BUILD_TIME__: string;
/** The full commit id; empty outside a git checkout. */
declare const __BUILD_COMMIT__: string;
declare const __REPOSITORY_URL__: string;
/** Eight hex characters of a digest of the rules and the net code; two-player mode needs it alike. */
declare const __RULES_KEY__: string;
