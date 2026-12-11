import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const BASE = '/billetera-virtual/';

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'";

// Solo en build: el dev server inyecta scripts/estilos inline (HMR, React Refresh).
function cspPlugin(): Plugin {
  return {
    name: 'inject-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`;
        const headOpen = /<head(\s[^>]*)?>/i;
        if (!headOpen.test(html)) {
          throw new Error('inject-csp: no se encontro <head> en index.html');
        }
        return html.replace(headOpen, (m) => `${m}\n    ${meta}`);
      },
    },
  };
}

export default defineConfig({
  base: BASE,
  build: {
    assetsInlineLimit: 0,
    rolldownOptions: {
      // R2b: test-prf.html es la prueba de Face ID, una página aparte que no toca la bóveda
      // (docs/PLAN-R2.md). Se borra con R2d o cuando se descarte.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        'test-prf': fileURLToPath(new URL('./test-prf.html', import.meta.url)),
      },
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      strategies: 'generateSW',
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,webmanifest,woff2}'],
        cleanupOutdatedCaches: true,
        navigateFallback: 'index.html',
      },
      devOptions: { enabled: false },
      manifest: {
        name: 'Billetera',
        short_name: 'Billetera',
        lang: 'es-AR',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#140f2d',
        theme_color: '#1b2956',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
    cspPlugin(),
  ],
});
