// Which part of a picture to keep. The part is given in fractions of the picture's width and
// height, so it means the same whatever size the picture is drawn at. Pure functions, so they can
// be tested without a page; the screen that uses them is cropui.ts.

export interface Crop {
  /** The left and top edges, from 0 to 1. */
  x: number;
  y: number;
  /** The width and height, as fractions of the picture's. */
  w: number;
  h: number;
}

/** The whole picture. */
export const WHOLE: Crop = { x: 0, y: 0, w: 1, h: 1 };

/** The smallest part that can be kept, as a fraction of each side. */
export const MIN_CROP = 0.05;

/** A corner of the part: north or south, then west or east. */
export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export const CORNERS: Corner[] = ['nw', 'ne', 'sw', 'se'];

const clamp = (n: number, low: number, high: number): number => Math.min(Math.max(n, low), high);

/** True when nothing would be cut away. */
export function isWhole(c: Crop): boolean {
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.001;
  return near(c.x, 0) && near(c.y, 0) && near(c.w, 1) && near(c.h, 1);
}

/** Where a corner of the part is. */
export function cornerPoint(c: Crop, corner: Corner): { x: number; y: number } {
  return { x: corner[1] === 'w' ? c.x : c.x + c.w, y: corner[0] === 'n' ? c.y : c.y + c.h };
}

/** The part, moved as it is by this much. It stops at the picture's edges. */
export function moveCrop(c: Crop, dx: number, dy: number): Crop {
  return { ...c, x: clamp(c.x + dx, 0, 1 - c.w), y: clamp(c.y + dy, 0, 1 - c.h) };
}

/**
 * The part with one corner taken to a point, and the opposite corner left where it is. The corner
 * stops at the picture's edges, and before the part gets smaller than `MIN_CROP`.
 */
export function dragCorner(c: Crop, corner: Corner, x: number, y: number): Crop {
  let left = c.x;
  let right = c.x + c.w;
  let top = c.y;
  let bottom = c.y + c.h;
  if (corner[1] === 'w') left = clamp(x, 0, right - MIN_CROP);
  else right = clamp(x, left + MIN_CROP, 1);
  if (corner[0] === 'n') top = clamp(y, 0, bottom - MIN_CROP);
  else bottom = clamp(y, top + MIN_CROP, 1);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** The corner nearest a point. `aspect` is the picture's width over its height, so that near means near on screen. */
export function nearestCorner(c: Crop, x: number, y: number, aspect = 1): Corner {
  let best: Corner = 'nw';
  let least = Infinity;
  for (const corner of CORNERS) {
    const p = cornerPoint(c, corner);
    const d = Math.hypot((p.x - x) * aspect, p.y - y);
    if (d < least) {
      least = d;
      best = corner;
    }
  }
  return best;
}

/** The part in whole pixels of a picture this size: never empty, never past its edges. */
export function cropPixels(c: Crop, width: number, height: number): { sx: number; sy: number; sw: number; sh: number } {
  const sx = clamp(Math.round(c.x * width), 0, Math.max(0, width - 1));
  const sy = clamp(Math.round(c.y * height), 0, Math.max(0, height - 1));
  const sw = clamp(Math.round(c.w * width), 1, Math.max(1, width - sx));
  const sh = clamp(Math.round(c.h * height), 1, Math.max(1, height - sy));
  return { sx, sy, sw, sh };
}
