import QRCode from 'qrcode';

export type EcLevel = 'L' | 'M' | 'Q' | 'H';

export interface Matrix {
  /** Modules per side (excluding quiet zone). */
  size: number;
  version: number;
  isDark(row: number, col: number): boolean;
}

/** Encode text (numeric/alphanumeric/byte segments chosen automatically). */
export function makeMatrix(text: string, ec: EcLevel = 'M'): Matrix {
  const qr = QRCode.create(text, { errorCorrectionLevel: ec });
  const m = qr.modules;
  return { size: m.size, version: qr.version, isDark: (r, c) => !!m.get(r, c) };
}

/** Horizontal runs of dark modules: [row, startCol, endColExclusive]. Merging runs avoids hairline seams. */
export function darkRuns(m: Matrix): [number, number, number][] {
  const runs: [number, number, number][] = [];
  for (let r = 0; r < m.size; r++) {
    let c = 0;
    while (c < m.size) {
      if (!m.isDark(r, c)) {
        c++;
        continue;
      }
      const start = c;
      while (c < m.size && m.isDark(r, c)) c++;
      runs.push([r, start, c]);
    }
  }
  return runs;
}

/** Quiet zone in modules. Scanners expect 4. */
export const QUIET = 4;

/**
 * A black-on-white SVG of the code, quiet zone included. It scales to any size without blurring,
 * which matters when a kiosk reads it off a phone screen.
 */
export function qrSvg(text: string, ec: EcLevel = 'M'): string {
  const m = makeMatrix(text, ec);
  const side = m.size + QUIET * 2;
  const d = darkRuns(m)
    .map(([r, c0, c1]) => `M${c0 + QUIET} ${r + QUIET}h${c1 - c0}v1h-${c1 - c0}z`)
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges">` +
    `<rect width="${side}" height="${side}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`
  );
}
