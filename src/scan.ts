// QR reading from an image or the camera. Uses the native BarcodeDetector when it supports QR codes, otherwise
// jsQR (lazy-loaded, cached for offline use by the service worker).
// Adapted from mckoss/qrcode-builder (src/scan.ts), with a simpler camera scanner (no zoom).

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

// ---------- camera ----------

export function cameraErrorMessage(err: unknown): string {
  switch ((err as DOMException)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was blocked. Allow it in your browser’s site settings, or use a link instead.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera found. Ask for the passes as a link instead.';
    case 'NotReadableError':
      return 'The camera is busy in another app. Close it and try again.';
    default:
      return 'Couldn’t start the camera. Ask for the passes as a link instead.';
  }
}

/**
 * Reads QR codes from the camera until stopped, reporting each code it sees. The same code is
 * reported again only after something else (or nothing) has been in view, so holding the phone
 * still doesn't repeat it.
 */
export class CameraScanner {
  private stream: MediaStream | null = null;
  private timer = 0;
  private running = false;
  private last: string | null = null;
  private misses = 0;
  private readonly canvas = document.createElement('canvas');

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly onCode: (text: string) => void,
  ) {}

  async start(): Promise<void> {
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    this.stream = stream;
    this.running = true;
    this.video.srcObject = stream;
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    await this.video.play().catch(() => {});
    const decode = await getDecoder();
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
    const tick = async () => {
      if (!this.running) return;
      const v = this.video;
      if (v.videoWidth && v.readyState >= 2) {
        // The centered square of the frame, which is what the viewfinder shows.
        const size = Math.min(v.videoWidth, v.videoHeight);
        const out = Math.min(size, 1200);
        this.canvas.width = this.canvas.height = out;
        ctx.drawImage(v, (v.videoWidth - size) / 2, (v.videoHeight - size) / 2, size, size, 0, 0, out, out);
        let text: string | null = null;
        try {
          text = await decode(this.canvas);
        } catch {
          /* transient decode failure: keep scanning */
        }
        if (!this.running) return;
        if (!text) {
          if (++this.misses >= 4) this.last = null;
        } else {
          this.misses = 0;
          if (text !== this.last) {
            this.last = text;
            this.onCode(text);
          }
        }
      }
      if (this.running) this.timer = window.setTimeout(tick, 140);
    };
    void tick();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.last = null;
    this.misses = 0;
  }
}
