// Generates public/favicon.svg and the PNG app icons. Requires Playwright (Chromium) to rasterize.
// Usage: npm run icons
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// CommonJS require so a globally installed Playwright is found too.
const { chromium } = createRequire(import.meta.url)('playwright');

const GREEN = '#00694e';
// A small QR-like pattern on a 15×15 grid: three finder patterns and some data modules.
const finders = [
  [0, 0],
  [8, 0],
  [0, 8],
];
const data = [
  [8, 8], [10, 8], [13, 8], [11, 9], [14, 9], [9, 10], [12, 10], [14, 10],
  [8, 11], [10, 11], [11, 12], [13, 12], [8, 13], [12, 13], [14, 13], [9, 14], [10, 14], [13, 14],
];

// A pass (white card with a code) riding on two waves.
function svg({ rounded }) {
  const f = finders
    .map(([x, y]) => `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`)
    .join('');
  const d = data.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join('');
  const wave = (y) => `M10 ${y}q5.5 -5 11 0t11 0t11 0t11 0`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<rect width="64" height="64" ${rounded ? 'rx="14"' : ''} fill="${GREEN}"/>
<rect x="17" y="9" width="30" height="30" rx="4" fill="#fff"/>
<g transform="translate(20 12) scale(1.6)" fill="${GREEN}" fill-rule="evenodd" shape-rendering="crispEdges"><path d="${f}"/><path d="${d}"/></g>
<g fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"><path d="${wave(47)}"/><path d="${wave(54.5)}" opacity=".6"/></g>
</svg>
`;
}

writeFileSync('public/favicon.svg', svg({ rounded: true }));

const targets = [
  ['public/icons/pwa-192.png', 192, true],
  ['public/icons/pwa-512.png', 512, true],
  ['public/icons/maskable-512.png', 512, false],
  ['public/icons/apple-touch-icon.png', 180, false],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, size, rounded] of targets) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">` +
      svg({ rounded }).replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `) +
      `</body></html>`,
  );
  await page.screenshot({ path: file, omitBackground: true });
  console.log('wrote', file);
}
await browser.close();
