import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// The landing page at / (the app itself is built by vite.config.ts into /app/).
// Plain HTML and CSS in landing/; %APP_VERSION% in the HTML becomes the version from package.json.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
const outRoot = process.env.OUT_DIR || 'dist';

export default defineConfig({
  root: 'landing',
  base: '/',
  build: {
    target: 'es2022',
    outDir: `../${outRoot}`,
    // Runs before the app build, which then adds app/ inside this directory.
    emptyOutDir: true,
  },
  plugins: [
    {
      name: 'app-version',
      transformIndexHtml: (html) => html.replaceAll('%APP_VERSION%', version),
    },
  ],
});
