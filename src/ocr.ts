// Text recognition for pass images (tesseract.js). Everything here is loaded on demand: the
// library itself, and the worker, WebAssembly core and English data it fetches from /ocr/.
// Recognition runs on the device; the image is never uploaded.

/** Read the text in an image. Rejects if the engine can't be loaded (for example offline, first use). */
export async function readText(image: Blob): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const dir = new URL(`${import.meta.env.BASE_URL}ocr`, location.href).href;
  const worker = await createWorker('eng', 1, {
    workerPath: `${dir}/worker.min.js`,
    corePath: dir,
    langPath: dir,
    gzip: true,
    // A blob worker would need importScripts() of a cross-scheme URL; a plain same-origin worker
    // also goes through the service worker cache, so it works offline after the first use.
    workerBlobURL: false,
  });
  try {
    const { data } = await worker.recognize(image);
    return data.text;
  } finally {
    await worker.terminate();
  }
}
