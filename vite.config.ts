import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// The site has two parts: a landing page at / (vite.landing.config.ts) and this app at /app/.
// `npm run build` puts the landing page in dist/ and the app in dist/app/, and the server serves dist/.
const base = process.env.BASE_PATH || '/app/';
const outRoot = process.env.OUT_DIR || 'dist';

// Single source of truth for the app version (semver): package.json.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * The OCR engine (tesseract.js) loads its worker, WebAssembly core and language data by URL at run
 * time, so they are served as static files from /ocr/ instead of being bundled. They are copied from
 * node_modules rather than committed (about 15 MB; a device downloads roughly 7 MB of it, once).
 */
function ocrAssets(): Plugin {
  const files = [
    'tesseract.js/dist/worker.min.js',
    'tesseract.js-core/tesseract-core-lstm.wasm.js',
    'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
    'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
    '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
  ];
  return {
    name: 'ocr-assets',
    buildStart() {
      const out = fileURLToPath(new URL('./public/ocr/', import.meta.url));
      mkdirSync(out, { recursive: true });
      for (const f of files) {
        const src = fileURLToPath(new URL(`./node_modules/${f}`, import.meta.url));
        const dest = out + f.slice(f.lastIndexOf('/') + 1);
        if (!existsSync(dest) || statSync(dest).size !== statSync(src).size) copyFileSync(src, dest);
      }
    },
  };
}

export default defineConfig({
  base,
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  build: {
    target: 'es2022',
    outDir: `${outRoot}/app`,
    emptyOutDir: true,
  },
  server: {
    // In development the API is the real server, run beside vite with `npm start`.
    proxy: { '/api': 'http://localhost:8080' },
  },
  plugins: [
    ocrAssets(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeManifestIcons: false, // already matched by globPatterns
      manifest: {
        name: 'Family Passes',
        short_name: 'Family Passes',
        description:
          'Keep the family’s ferry passes on everyone’s phone: show the code at the kiosk and count the rides left, together. Works offline; what is shared online is encrypted on your phones.',
        theme_color: '#00694e',
        background_color: '#f4f6f5',
        display: 'standalone',
        orientation: 'portrait',
        categories: ['travel', 'utilities'],
        icons: [
          { src: 'icons/pwa-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        // The OCR engine is only needed to read a pass from an image. It is cached the first time
        // it is used instead of being downloaded by everyone up front.
        globIgnores: ['ocr/**'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.includes('/ocr/'),
            handler: 'CacheFirst',
            options: { cacheName: 'ocr-engine', expiration: { maxEntries: 8 } },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
});
