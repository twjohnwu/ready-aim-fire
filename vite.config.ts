import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';
import { buildVersion } from './scripts/build-version.mjs';
import { licenceFiles } from './scripts/notices.mjs';
import { projectRulesKey } from './scripts/rules-key.mjs';

// Version shown on the title screen: the one in package.json with the short hash of the build,
// plus the time it was built. Outside a git checkout it is the version alone.
function git(args: string): string {
  try {
    return execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const hash = git('rev-parse --short HEAD');
const dirty = git('status --porcelain') !== '';

// Where the source of this very build is, for the link on the title screen.
const { GITHUB_SERVER_URL, GITHUB_REPOSITORY } = process.env;
const repository = GITHUB_SERVER_URL && GITHUB_REPOSITORY
  ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}`
  : 'https://github.com/twjohnwu/ready-aim-fire';

export default defineConfig({
  define: {
    __BUILD_VERSION__: JSON.stringify(buildVersion(version, hash, dirty)),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __BUILD_COMMIT__: JSON.stringify(git('rev-parse HEAD')),
    __REPOSITORY_URL__: JSON.stringify(repository),
    __RULES_KEY__: JSON.stringify(projectRulesKey()),
  },
  // Relative base: the game must work under any URL path.
  base: './',
  // Extra host names the preview server accepts, comma-separated, from the environment.
  preview: { allowedHosts: (process.env.RAF_ALLOWED_HOSTS ?? '').split(',').filter(Boolean) },
  plugins: [
    licenceFiles(),
    {
      // version.json: the published version, for the badge in the README.
      name: 'raf-version-file',
      apply: 'build',
      generateBundle() {
        const source = JSON.stringify({ version: buildVersion(version) });
        this.emitFile({ type: 'asset', fileName: 'version.json', source });
      },
    },
    VitePWA({
      // src/pwa registers the worker, so the plugin injects no script of its own. Leave
      // injectRegister unset: `false` would also drop skipWaiting and clientsClaim.
      registerType: 'autoUpdate',
      manifest: {
        name: 'Ready, Aim, Fire',
        short_name: 'RAF',
        display: 'fullscreen',
        orientation: 'any',
        background_color: '#1b1f2a',
        theme_color: '#1b1f2a',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // wasm: the QR reader of src/ui/decoder.ts, so that scanning works offline too.
        // The licence files by name: the worker answers any page it does not hold with the game.
        globPatterns: ['**/*.{js,css,html,png,svg,woff2,wasm}', 'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt'],
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: process.env.CI ? 120_000 : 30_000, // a CI runner has two slow cores
  },
});
