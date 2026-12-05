// The PIN lock, before the app has loaded. index.html runs this ahead of everything else, before
// the page is first drawn: with a PIN set, <html> gets the class `locked`, and the style sheet then
// draws nothing of the app while its own script is still on the way. src/lockui.ts takes over from
// here: it shows the lock screen, or takes the class off again if the stored record is unusable.
// A plain file of its own because the server's Content-Security-Policy allows no inline script.
// The key is LOCK_STORAGE_KEY in src/lock.ts; a test checks that the two agree.
try {
  if (localStorage.getItem('family.lock.v1')) document.documentElement.classList.add('locked');
} catch {
  // Storage is blocked, so no PIN can have been stored.
}
