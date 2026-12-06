// The passes' photos on this phone. A pass names its photo by ID; the picture is kept here, in
// IndexedDB, because the storage the passes live in is far too small for pictures. A photo is
// always a JPEG that this app made itself (see `shrinkPhoto`), so nothing here handles other types.

import { cropPixels, WHOLE, type Crop } from './crop';
import type { Pass } from './passes';

const DB_NAME = 'family-passes';
const STORE = 'photos';

/** The largest photo kept, in bytes. A family may store 25 MB in all, so this leaves room for many. */
export const MAX_PHOTO_BYTES = 300_000;

/**
 * How long a photo that no pass uses is kept before it is thrown away. A photo is stored a moment
 * before its pass is saved, and one that just arrived from the family may be for a pass that is
 * about to: neither should be mistaken for a leftover.
 */
const KEEP_UNUSED_MS = 5 * 60_000;

interface Row {
  id: string;
  /** When it was stored on this phone. */
  at: number;
  bytes: ArrayBuffer;
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB is not available'));
    request.onblocked = () => reject(new Error('IndexedDB is blocked'));
  }).catch((err: unknown) => {
    opening = null; // so that a later try can work, once storage is allowed again
    throw err;
  });
  return opening;
}

/** One request against the photo store, as a promise of its result. */
async function run<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = request(tx.objectStore(STORE));
    // A write counts once the transaction is through, not when the request is.
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? req.error ?? new Error('The photo couldn’t be stored'));
  });
}

export const photoStore = {
  /** The photos on this phone, and when each was stored. */
  async all(): Promise<{ id: string; at: number }[]> {
    const rows = (await run('readonly', (s) => s.getAll())) as Row[];
    return rows.map(({ id, at }) => ({ id, at }));
  },
  async list(): Promise<string[]> {
    return ((await run('readonly', (s) => s.getAllKeys())) as IDBValidKey[]).map(String);
  },
  async get(id: string): Promise<Uint8Array | null> {
    const row = (await run('readonly', (s) => s.get(id))) as Row | undefined;
    return row ? new Uint8Array(row.bytes) : null;
  },
  async put(id: string, bytes: Uint8Array): Promise<void> {
    const row: Row = { id, at: Date.now(), bytes: new Uint8Array(bytes).buffer };
    await run('readwrite', (s) => s.put(row));
  },
  async delete(id: string): Promise<void> {
    await run('readwrite', (s) => s.delete(id));
  },
  async clear(): Promise<void> {
    await run('readwrite', (s) => s.clear());
  },
};

// ---------- showing a photo ----------

const urls = new Map<string, string>();

/** An address an <img> can show the photo from, or null if this phone doesn't have the photo. */
export async function photoUrl(id: string): Promise<string | null> {
  const known = urls.get(id);
  if (known) return known;
  let bytes: Uint8Array | null;
  try {
    bytes = await photoStore.get(id);
  } catch {
    return null; // storage is blocked: the same as not having it
  }
  if (!bytes) return null;
  // Asked for twice at once: both get the same address.
  const again = urls.get(id);
  if (again) return again;
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
  urls.set(id, url);
  return url;
}

/** Throw away the photos no pass uses any more. Never throws: a photo left behind costs only space. */
export async function prunePhotos(passes: Pass[], now = Date.now()): Promise<void> {
  try {
    const used = new Set(passes.map((p) => p.photo));
    for (const { id, at } of await photoStore.all()) {
      if (used.has(id) || now - at < KEEP_UNUSED_MS) continue;
      await photoStore.delete(id);
      const url = urls.get(id);
      if (url) URL.revokeObjectURL(url);
      urls.delete(id);
    }
  } catch {
    /* tried again the next time the passes change */
  }
}

/** Delete every photo on this phone. */
export async function erasePhotos(): Promise<void> {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  await photoStore.clear();
}

// ---------- making a photo small enough ----------

/** Thrown when a chosen file can't be turned into a photo. `message` is written for the person. */
export class PhotoError extends Error {}

/** Longest side in pixels and JPEG quality, tried in turn until the result is small enough. */
const STEPS: [number, number][] = [
  [1600, 0.8],
  [1600, 0.65],
  [1280, 0.7],
  [1024, 0.65],
  [800, 0.6],
  [640, 0.5],
];

async function decode(file: Blob): Promise<ImageBitmap> {
  try {
    // Turned the way the camera held it, where the browser can do that for us.
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    try {
      return await createImageBitmap(file);
    } catch {
      throw new PhotoError('That file isn’t a picture this phone can read.');
    }
  }
}

/**
 * Turn a chosen picture, or the part of it in `crop`, into the JPEG that is kept: scaled down and
 * compressed until it is at most `MAX_PHOTO_BYTES`. Drawing it afresh also leaves out whatever the
 * camera wrote into the file, such as where the picture was taken.
 */
export async function shrinkPhoto(file: Blob, crop: Crop = WHOLE): Promise<Uint8Array> {
  const bitmap = await decode(file);
  const canvas = document.createElement('canvas');
  try {
    const { sx, sy, sw, sh } = cropPixels(crop, bitmap.width, bitmap.height);
    for (const [side, quality] of STEPS) {
      const scale = Math.min(1, side / Math.max(sw, sh));
      canvas.width = Math.max(1, Math.round(sw * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      const ctx = canvas.getContext('2d')!;
      // A JPEG has no transparency: see-through parts of a screenshot become white, not black.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= MAX_PHOTO_BYTES) return new Uint8Array(await blob.arrayBuffer());
    }
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0; // gives the memory back sooner on phones
  }
  throw new PhotoError('That picture couldn’t be made small enough to keep.');
}

// ---------- backup files ----------

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Read base64. Null for text that isn't. */
export function fromBase64(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The photos of these passes that this phone has, by ID, as base64: what a backup file carries. */
export async function photosForBackup(passes: Pass[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const p of passes) {
    if (!p.photo || out[p.photo]) continue;
    const bytes = await photoStore.get(p.photo).catch(() => null);
    if (bytes) out[p.photo] = toBase64(bytes);
  }
  return out;
}

/** Keep the photos from a backup file that this phone doesn't have yet. Returns how many couldn't be kept. */
export async function restorePhotos(photos: Record<string, string>): Promise<number> {
  let failed = 0;
  let have: Set<string>;
  try {
    have = new Set(await photoStore.list());
  } catch {
    return Object.keys(photos).length;
  }
  for (const [id, base64] of Object.entries(photos)) {
    if (have.has(id)) continue;
    const bytes = fromBase64(base64);
    // Only as large as this app would have made it: a backup file is not a way round the limit.
    if (!bytes || bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES * 2) {
      failed++;
      continue;
    }
    try {
      await photoStore.put(id, bytes);
    } catch {
      failed++;
    }
  }
  return failed;
}
