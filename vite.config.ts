import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base: the game must work under any URL path.
  base: './',
  // Extra host names the preview server accepts, comma-separated, from the environment.
  preview: { allowedHosts: (process.env.RAF_ALLOWED_HOSTS ?? '').split(',').filter(Boolean) },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Ready, Aim, Fire',
        short_name: 'RAF',
        display: 'fullscreen',
        orientation: 'landscape',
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
        globPatterns: ['**/*.{js,css,html,png,svg,woff2}'],
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
