// QR reading from an image. Uses the native BarcodeDetector when it supports QR codes, otherwise
// jsQR (lazy-loaded, cached for offline use by the service worker).
// Adapted from mckoss/qrcode-builder (src/scan.ts), without the camera scanner.

type Decode = (canvas: HTMLCanvasElement) => Promise<string | null>;

interface DetectedCode {
  rawValue: string;
  boundingBox: DOMRectReadOnly;
}
interface NativeDetector {
  detect(source: CanvasImageSource): Promise<DetectedCode[]>;
}
interface NativeDetectorCtor {
  new (opts: { formats: string[] }): NativeDetector;
  getSupportedFormats(): Promise<string[]>;
}

/** When several codes are visible, the one nearest the center of the image is the one meant. */
export function nearestToCenter<T extends { boundingBox: { x: number; y: number; width: number; height: number } }>(
  codes: T[],
  size: { width: number; height: number },
): T {
  const dist = (b: T['boundingBox']) =>
    Math.hypot(b.x + b.width / 2 - size.width / 2, b.y + b.height / 2 - size.height / 2);
  return codes.reduce((best, c) => (dist(c.boundingBox) < dist(best.boundingBox) ? c : best));
}

async function jsqrDecoder(): Promise<Decode> {
  const { default: jsQR } = await import('jsqr');
  return async (canvas) => {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // attemptBoth also reads light-on-dark (inverted) codes.
    const r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
    return r ? r.data : null;
  };
}

let decoderPromise: Promise<Decode> | null = null;

function getDecoder(): Promise<Decode> {
  decoderPromise ??= (async () => {
    const BD = (globalThis as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
    if (BD) {
      try {
        if ((await BD.getSupportedFormats()).includes('qr_code')) {
          const native = new BD({ formats: ['qr_code'] });
          return async (canvas) => {
            const r = await native.detect(canvas);
            return r.length ? nearestToCenter(r, canvas).rawValue : null;
          };
        }
      } catch {
        /* fall through to jsQR */
      }
    }
    return jsqrDecoder();
  })();
  return decoderPromise;
}

/** Find a QR code in an image. Transparent images are tried over white and over black. */
export async function decodeImage(file: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  const decode = await getDecoder();
  const jsqr = await jsqrDecoder();
  const canvas = document.createElement('canvas');
  try {
    for (const max of [1600, 800, 2400]) {
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      for (const bg of ['#ffffff', '#000000']) {
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        let text: string | null = null;
        try {
          text = await decode(canvas);
        } catch {
          /* a native detector failure still leaves jsQR */
        }
        text ??= await jsqr(canvas);
        if (text) return text;
      }
      if (scale === 1 && max >= 1600) break;
    }
  } finally {
    bitmap.close();
  }
  return null;
}
