// Generates public/favicon.svg, the landing page's copy of it (landing/img/logo.svg) and the PNG app
// icons. Requires Playwright (Chromium) to rasterize.
// Usage: npm run icons
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// CommonJS require so a globally installed Playwright is found too.
const { chromium } = createRequire(import.meta.url)('playwright');

const GREEN = '#00694e';
const AMBER = '#ffbf3f';
const CORAL = '#ff8566';
const SKY = '#8fd3ff';

const n = (v) => +v.toFixed(2);

// A ticket: a rounded rectangle with a half-circle notch in the middle of each short side.
function ticket(x, y, w, h, r, notch) {
  const x1 = x + w;
  const y1 = y + h;
  const cy = y + h / 2;
  return (
    `M${n(x + r)} ${n(y)}H${n(x1 - r)}A${r} ${r} 0 0 1 ${n(x1)} ${n(y + r)}V${n(cy - notch)}` +
    `A${notch} ${notch} 0 0 0 ${n(x1)} ${n(cy + notch)}V${n(y1 - r)}A${r} ${r} 0 0 1 ${n(x1 - r)} ${n(y1)}` +
    `H${n(x + r)}A${r} ${r} 0 0 1 ${n(x)} ${n(y1 - r)}V${n(cy + notch)}` +
    `A${notch} ${notch} 0 0 0 ${n(x)} ${n(cy - notch)}V${n(y + r)}A${r} ${r} 0 0 1 ${n(x + r)} ${n(y)}Z`
  );
}

// A head and neck in profile, facing right, drawn in a box 25 wide and 34 tall: the back of the
// head on the left, then forehead, nose, lips and chin down the right side.
const PROFILE =
  'M5.5 34V24.5C1.5 21.5 0 17 0 12.5C0 5 5.5 0 12.5 0C18.5 0 22 3.6 22 8.6' +
  'C22 9.6 21.8 10.4 22 11.2L24.8 15.6C25.1 16.2 24.8 16.7 24.2 16.8L22.6 17.1' +
  'L23 19C23.1 19.5 22.9 19.9 22.4 20.1L22.7 21.5C23 24 21.5 25.3 19.3 25.2L16.2 25V34Z';

// One person: the profile scaled by `k` with its top-left corner at (x, y).
function head(x, y, k, fill) {
  return `<path transform="translate(${n(x)} ${n(y)}) scale(${n(k)})" d="${PROFILE}" fill="${fill}" stroke="${GREEN}" stroke-width="${n(1.9 / k)}" stroke-linejoin="round"/>`;
}

// A family, in profile, standing behind the pass they share: three heads in three colors, each
// one further back smaller, with its face showing past the one in front. `maskable` shrinks the
// art into the central 80% circle that every launcher mask keeps.
function svg({ rounded, maskable = false }) {
  const art =
    head(36, 11.6, 0.74, SKY) +
    head(23.5, 8, 0.86, CORAL) +
    head(9.5, 4.5, 1, AMBER) +
    '\n' +
    // No outline on the pass: the necks run straight down behind it.
    `<path d="${ticket(7, 35, 50, 20, 4.5, 3.6)}" fill="#fff"/>` +
    // On the pass: a code block and two lines.
    `<path d="M14 39.5h11v11h-11zM16.7 42.2v5.6h5.6v-5.6zM18.2 43.7h2.6v2.6h-2.6z" fill="${GREEN}" fill-rule="evenodd"/>` +
    `<path d="M31 42.1h17.5M31 47.8h10.5" stroke="${GREEN}" stroke-width="3" stroke-linecap="round" opacity=".5"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<rect width="64" height="64" ${rounded ? 'rx="14"' : ''} fill="${GREEN}"/>
${maskable ? `<g transform="translate(32 32) scale(.8) translate(-32 -32)">${art}</g>` : art}
</svg>
`;
}

writeFileSync('public/favicon.svg', svg({ rounded: true }));
// The landing page shows the same logo; it is built separately and cannot reach public/.
writeFileSync('landing/img/logo.svg', svg({ rounded: true }));

const targets = [
  ['public/icons/pwa-192.png', 192, { rounded: true }],
  ['public/icons/pwa-512.png', 512, { rounded: true }],
  ['public/icons/maskable-512.png', 512, { rounded: false, maskable: true }],
  ['public/icons/apple-touch-icon.png', 180, { rounded: false }],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, size, opts] of targets) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">` +
      svg(opts).replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `) +
      `</body></html>`,
  );
  await page.screenshot({ path: file, omitBackground: true });
  console.log('wrote', file);
}
await browser.close();
