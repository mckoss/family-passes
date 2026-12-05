// Starting again: remove everything the app keeps on this phone. Used when the PIN is forgotten
// (lockui.ts), which is the only way past the lock without it.

/**
 * Erase this phone's copy of everything: the passes and their history, the settings, the family
 * membership and the PIN lock, all of which live in localStorage. The caller restarts the app
 * afterwards. Whatever the family has is not touched: this only forgets, it sends nothing. (The
 * caller must also make sure nothing saves or sends after this: an empty list of passes reaching
 * the family would delete the family's passes.)
 *
 * HOOK: anything else the app comes to store on the phone (photos in IndexedDB or the Cache API,
 * for example) must be deleted here too, and waited for, before this resolves.
 */
export async function eraseLocalData(storage: Storage = localStorage): Promise<void> {
  // Everything in one step, never key by key. Other tabs of the app hear of `clear()` as a single
  // change and start afresh (main.ts). Were the passes removed before the family's key, a tab still
  // in the family would find its list of passes empty and tell the family to delete them all.
  // It also means a key added later can't be forgotten here.
  storage.clear();

  // HOOK (photos): delete locally stored photos here, with `await`.
}
