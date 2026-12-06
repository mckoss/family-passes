// The crop screen: a picture with a frame over the part to keep. The frame's corners are dragged,
// or moved with the arrow keys; the frame itself is dragged to move it; a tap on the picture
// brings the nearest corner there. The arithmetic is in crop.ts.

import { cornerPoint, dragCorner, isWhole, moveCrop, nearestCorner, WHOLE, type Corner, type Crop } from './crop';
import { $, openModal } from './dom';

export interface CropUi {
  /** Ask which part of a picture to keep, starting from `start`. Null when the person backs out. */
  choose(picture: Blob, start?: Crop): Promise<Crop | null>;
}

/** Room kept around the picture, so that a corner at its very edge can still be taken hold of. */
const MARGIN = 24;
/** How far an arrow key moves a corner, as a fraction of the picture's side: plain, and with Shift. */
const STEP = 0.02;
const BIG_STEP = 0.1;
/** A press that moves less than this many pixels is a tap, not a drag. */
const TAP_SLOP = 4;

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export function initCropUi(): CropUi {
  const dialog = $<HTMLDialogElement>('crop-dialog');
  const area = $('crop-area');
  const stage = $('crop-stage');
  const img = $<HTMLImageElement>('crop-img');
  const frame = $('crop-frame');
  const hole = $('crop-hole');
  const live = $('crop-live');
  const reset = $<HTMLButtonElement>('crop-reset');

  let crop: Crop = WHOLE;
  let url: string | null = null;
  let chosen: Crop | null = null;
  let settle: ((crop: Crop | null) => void) | null = null;
  let quiet: number | undefined;

  function draw(): void {
    for (const el of [frame, hole]) {
      el.style.left = `${crop.x * 100}%`;
      el.style.top = `${crop.y * 100}%`;
      el.style.width = `${crop.w * 100}%`;
      el.style.height = `${crop.h * 100}%`;
    }
    reset.disabled = isWhole(crop);
  }

  function set(next: Crop): void {
    crop = next;
    draw();
  }

  /** Say what is kept now, for someone who can't see the frame. */
  function announce(): void {
    const percent = (n: number): string => `${Math.round(n * 100)}%`;
    live.textContent = isWhole(crop) ? 'Keeping the whole photo.' : `Keeping ${percent(crop.w)} of the width and ${percent(crop.h)} of the height.`;
    window.clearTimeout(quiet);
    quiet = window.setTimeout(() => (live.textContent = ''), 2000);
  }

  /** Make the picture as large as fits, at its own shape. */
  function fit(): void {
    const { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h) return;
    const box = area.getBoundingClientRect();
    const scale = Math.min((box.width - 2 * MARGIN) / w, (box.height - 2 * MARGIN) / h);
    if (!(scale > 0)) return;
    stage.style.width = `${w * scale}px`;
    stage.style.height = `${h * scale}px`;
    stage.style.visibility = 'visible';
  }

  /** Where a pointer is, in fractions of the picture. */
  function point(e: MouseEvent): { x: number; y: number } {
    const r = stage.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  }

  img.addEventListener('load', fit);
  img.addEventListener('error', () => dialog.close()); // not a picture after all
  new ResizeObserver(fit).observe(area);

  // ----- the corners -----
  for (const handle of frame.querySelectorAll<HTMLButtonElement>('.crop-handle')) {
    const corner = handle.dataset.corner as Corner;
    // Where in the handle it was taken hold of, so the corner doesn't jump to the finger.
    let offset = { x: 0, y: 0 };
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const p = point(e);
      const c = cornerPoint(crop, corner);
      offset = { x: p.x - c.x, y: p.y - c.y };
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove', (e) => {
      if (!handle.hasPointerCapture(e.pointerId)) return;
      handle.classList.add('dragging');
      const p = point(e);
      set(dragCorner(crop, corner, p.x - offset.x, p.y - offset.y));
    });
    handle.addEventListener('lostpointercapture', () => {
      if (handle.classList.contains('dragging')) announce();
      handle.classList.remove('dragging');
    });
    handle.addEventListener('keydown', (e) => {
      const arrow = ARROWS[e.key];
      if (!arrow) return;
      e.preventDefault();
      const step = e.shiftKey ? BIG_STEP : STEP;
      const c = cornerPoint(crop, corner);
      set(dragCorner(crop, corner, c.x + arrow[0] * step, c.y + arrow[1] * step));
      announce();
    });
  }

  // ----- the frame: dragged to move it -----
  let from: { x: number; y: number; px: number; py: number; crop: Crop } | null = null;
  /** True when the press that just ended was a drag, so the click that follows it isn't a tap. */
  let dragged = false;
  frame.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target !== frame) return;
    dragged = false;
    from = { ...point(e), px: e.clientX, py: e.clientY, crop };
    frame.setPointerCapture(e.pointerId);
  });
  frame.addEventListener('pointermove', (e) => {
    if (!from || !frame.hasPointerCapture(e.pointerId)) return;
    if (!dragged && Math.hypot(e.clientX - from.px, e.clientY - from.py) < TAP_SLOP) return;
    dragged = true;
    frame.classList.add('dragging');
    const p = point(e);
    set(moveCrop(from.crop, p.x - from.x, p.y - from.y));
  });
  frame.addEventListener('lostpointercapture', () => {
    from = null;
    if (dragged) announce();
    frame.classList.remove('dragging');
  });

  // ----- a tap on the picture: the nearest corner goes there. This is the way to choose a part
  // without dragging. -----
  stage.addEventListener('click', (e) => {
    if ((e.target as Element).closest('.crop-handle')) return; // a corner pressed with the keyboard
    if (dragged) {
      dragged = false;
      return;
    }
    const p = point(e);
    const corner = nearestCorner(crop, p.x, p.y, img.naturalWidth / img.naturalHeight || 1);
    set(dragCorner(crop, corner, p.x, p.y));
    announce();
  });

  reset.addEventListener('click', () => {
    set(WHOLE);
    announce();
  });
  $('crop-cancel').addEventListener('click', () => dialog.close());
  $('crop-apply').addEventListener('click', () => {
    chosen = crop;
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (url) URL.revokeObjectURL(url);
    url = null;
    img.removeAttribute('src');
    live.textContent = '';
    settle?.(chosen);
    settle = null;
  });

  return {
    choose(picture, start = WHOLE) {
      settle?.(null); // asked again while still open: the first asking is over
      return new Promise((resolve) => {
        settle = resolve;
        chosen = null;
        stage.style.visibility = 'hidden'; // until the picture is in and its size is known
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(picture);
        img.src = url;
        set(start);
        if (!dialog.open) openModal(dialog);
      });
    },
  };
}
