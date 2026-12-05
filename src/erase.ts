// Starting again: remove everything the app keeps on this phone. Used when the PIN is forgotten
// (lockui.ts), which is the only way past the lock without it.

import { erasePhotos } from './photos';

/**
 * Erase this phone's copy of everything: the passes and their history, the settings, the family
 * membership and the PIN lock, all of which live in localStorage, and the passes' photos, which
 * live in IndexedDB. The caller restarts the app afterwards. Whatever the family has is not
 * touched: this only forgets, it sends nothing. (The caller must also make sure nothing saves or
 * sends after this: an empty list of passes reaching the family would delete the family's passes.)
 *
 * Anything else the app comes to store on the phone must be deleted here too, and waited for,
 * before this resolves.
 */
export async function eraseLocalData(storage: Storage = localStorage, photos: () => Promise<void> = erasePhotos): Promise<void> {
  // The photos first, while the passes that name them are still there. A browser that won't let
  // the photos be deleted is usually one that wouldn't let them be kept either, so that doesn't
  // stand in the way of the rest: a photo left behind belongs to no pass, and is thrown away the
  // next time the app starts (see prunePhotos).
  await photos().catch(() => undefined);

  // Everything at once rather than key by key, so a key added later can't be forgotten here.
  storage.clear();
}
