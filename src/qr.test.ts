import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { makeMatrix, qrSvg, QUIET } from './qr';

/** Rasterize a matrix (with quiet zone) and read it back, as a scanner would. */
function scan(text: string): string | null {
  const m = makeMatrix(text);
  const scale = 4;
  const side = (m.size + QUIET * 2) * scale;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const r = Math.floor(y / scale) - QUIET;
      const c = Math.floor(x / scale) - QUIET;
      if (r >= 0 && c >= 0 && r < m.size && c < m.size && m.isDark(r, c)) data.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
    }
  }
  return jsQR(data, side, side)?.data ?? null;
}

describe('pass QR codes', () => {
  it('encodes a 22-digit pass number as the smallest code, like the original pass', () => {
    const m = makeMatrix('1234567890123456789012');
    expect(m.version).toBe(1);
    expect(m.size).toBe(21);
  });

  it('reads back exactly', () => {
    for (const text of ['1234567890123456789012', '0000000000000000000001', 'AB-123/xyz']) expect(scan(text)).toBe(text);
  });

  it('draws black on white with a quiet zone', () => {
    const svg = qrSvg('1234567890123456789012');
    expect(svg).toContain(`viewBox="0 0 ${21 + QUIET * 2} ${21 + QUIET * 2}"`);
    expect(svg).toContain('fill="#fff"');
    expect(svg).toMatch(/<path fill="#000" d="M\d/);
  });
});
