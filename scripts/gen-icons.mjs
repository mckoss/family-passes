// Generates public/favicon.svg, the landing page's copy of it (landing/img/logo.svg) and the PNG app
// icons. Requires Playwright (Chromium) to rasterize.
// Usage: npm run icons
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// CommonJS require so a globally installed Playwright is found too.
const { chromium } = createRequire(import.meta.url)('playwright');

const GREEN = '#00694e';
const INK = '#0b3b2e'; // eyes and smiles
const AMBER = '#ffbf3f';
const CORAL = '#ff8566';
const CREAM = '#ffe6c2';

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

// A round face: two eyes and a smile. `dx` nudges the features sideways; `ring` outlines the head.
function face(cx, cy, r, fill, { dx = 0, ring = false } = {}) {
  const fx = cx + dx;
  const ex = r * 0.36;
  const ey = cy - r * 0.08;
  const er = Math.max(r * 0.12, 0.9);
  const sx = r * 0.4;
  const sy = cy + r * 0.3;
  const outline = ring ? ` stroke="${GREEN}" stroke-width="2.2"` : '';
  return (
    `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}" fill="${fill}"${outline}/>` +
    `<circle cx="${n(fx - ex)}" cy="${n(ey)}" r="${n(er)}" fill="${INK}"/>` +
    `<circle cx="${n(fx + ex)}" cy="${n(ey)}" r="${n(er)}" fill="${INK}"/>` +
    `<path d="M${n(fx - sx)} ${n(sy)}Q${n(fx)} ${n(sy + r * 0.42)} ${n(fx + sx)} ${n(sy)}" fill="none" stroke="${INK}" stroke-width="${n(Math.max(r * 0.15, 1.1))}" stroke-linecap="round"/>`
  );
}

// A family (two adults and a child) peeking over the pass they share.
// `maskable` shrinks the art into the central 80% circle that every launcher mask keeps.
function svg({ rounded, maskable = false }) {
  const art =
    face(18.5, 22, 11.5, AMBER, { dx: -0.8 }) +
    face(46.5, 21.5, 11, CORAL, { dx: 0.8 }) +
    face(32.5, 27.6, 8.8, CREAM, { ring: true }) +
    '\n' +
    `<path d="${ticket(7, 34, 50, 20.5, 4.5, 3.6)}" fill="#fff" stroke="${GREEN}" stroke-width="2.2"/>` +
    // On the pass: a code block and two lines.
    `<path d="M14 38.75h11v11h-11zM16.7 41.45v5.6h5.6v-5.6zM18.2 42.95h2.6v2.6h-2.6z" fill="${GREEN}" fill-rule="evenodd"/>` +
    `<path d="M31 41.4h17.5M31 47.1h10.5" stroke="${GREEN}" stroke-width="3" stroke-linecap="round" opacity=".5"/>`;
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
