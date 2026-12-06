import { describe, expect, it } from 'vitest';
import { cornerPoint, cropPixels, dragCorner, isWhole, MIN_CROP, moveCrop, nearestCorner, WHOLE, type Crop } from './crop';

const part: Crop = { x: 0.2, y: 0.1, w: 0.5, h: 0.6 };
const close = (a: Crop, b: Crop): void => {
  for (const k of ['x', 'y', 'w', 'h'] as const) expect(a[k]).toBeCloseTo(b[k], 9);
};

describe('isWhole', () => {
  it('is true for the whole picture, give or take a rounding', () => {
    expect(isWhole(WHOLE)).toBe(true);
    expect(isWhole({ x: 0.0004, y: 0, w: 0.9996, h: 1 })).toBe(true);
  });
  it('is false once anything is cut away', () => {
    expect(isWhole({ x: 0, y: 0, w: 1, h: 0.9 })).toBe(false);
    expect(isWhole(part)).toBe(false);
  });
});

describe('cornerPoint', () => {
  it('names the four corners', () => {
    expect(cornerPoint(part, 'nw')).toEqual({ x: 0.2, y: 0.1 });
    expect(cornerPoint(part, 'se')).toEqual({ x: 0.7, y: 0.7 });
    expect(cornerPoint(part, 'ne')).toEqual({ x: 0.7, y: 0.1 });
    expect(cornerPoint(part, 'sw')).toEqual({ x: 0.2, y: 0.7 });
  });
});

describe('moveCrop', () => {
  it('moves the part and keeps its size', () => {
    close(moveCrop(part, 0.1, 0.2), { x: 0.3, y: 0.3, w: 0.5, h: 0.6 });
  });
  it('stops at the edges of the picture', () => {
    close(moveCrop(part, 5, 5), { x: 0.5, y: 0.4, w: 0.5, h: 0.6 });
    close(moveCrop(part, -5, -5), { x: 0, y: 0, w: 0.5, h: 0.6 });
  });
  it('cannot move the whole picture', () => {
    close(moveCrop(WHOLE, 0.3, -0.3), WHOLE);
  });
});

describe('dragCorner', () => {
  it('takes a corner to a point and leaves the opposite corner where it is', () => {
    close(dragCorner(part, 'nw', 0.3, 0.2), { x: 0.3, y: 0.2, w: 0.4, h: 0.5 });
    close(dragCorner(part, 'se', 0.9, 0.5), { x: 0.2, y: 0.1, w: 0.7, h: 0.4 });
    close(dragCorner(part, 'ne', 0.6, 0), { x: 0.2, y: 0, w: 0.4, h: 0.7 });
    close(dragCorner(part, 'sw', 0, 1), { x: 0, y: 0.1, w: 0.7, h: 0.9 });
  });
  it('stops at the edges of the picture', () => {
    close(dragCorner(part, 'nw', -3, -3), { x: 0, y: 0, w: 0.7, h: 0.7 });
    close(dragCorner(part, 'se', 3, 3), { x: 0.2, y: 0.1, w: 0.8, h: 0.9 });
  });
  it('stops before the part gets too small, and never turns it inside out', () => {
    close(dragCorner(part, 'nw', 0.99, 0.99), { x: 0.7 - MIN_CROP, y: 0.7 - MIN_CROP, w: MIN_CROP, h: MIN_CROP });
    close(dragCorner(part, 'se', 0, 0), { x: 0.2, y: 0.1, w: MIN_CROP, h: MIN_CROP });
  });
});

describe('nearestCorner', () => {
  it('finds the corner a point is closest to', () => {
    expect(nearestCorner(part, 0, 0)).toBe('nw');
    expect(nearestCorner(part, 1, 1)).toBe('se');
    expect(nearestCorner(part, 0.9, 0.05)).toBe('ne');
    expect(nearestCorner(part, 0.25, 0.65)).toBe('sw');
  });
  it('measures on the screen, not in fractions, for a picture that is not square', () => {
    // In a picture four times as wide as it is tall, this point is a long way from the left
    // corners though the fractions say otherwise.
    const wide: Crop = { x: 0, y: 0, w: 1, h: 1 };
    expect(nearestCorner(wide, 0.45, 0.9, 1)).toBe('sw');
    expect(nearestCorner(wide, 0.55, 0.1, 4)).toBe('ne');
    expect(nearestCorner(wide, 0.45, 0.6, 4)).toBe('sw');
  });
});

describe('cropPixels', () => {
  it('turns fractions into whole pixels', () => {
    expect(cropPixels(part, 1000, 500)).toEqual({ sx: 200, sy: 50, sw: 500, sh: 300 });
    expect(cropPixels(WHOLE, 640, 480)).toEqual({ sx: 0, sy: 0, sw: 640, sh: 480 });
  });
  it('never gives an empty part, or one past the edge', () => {
    expect(cropPixels({ x: 0.99, y: 0.99, w: 0.05, h: 0.05 }, 10, 10)).toEqual({ sx: 9, sy: 9, sw: 1, sh: 1 });
    expect(cropPixels({ x: 0.5, y: 0.5, w: 0.001, h: 0.001 }, 100, 100)).toEqual({ sx: 50, sy: 50, sw: 1, sh: 1 });
    expect(cropPixels(WHOLE, 1, 1)).toEqual({ sx: 0, sy: 0, sw: 1, sh: 1 });
  });
});
