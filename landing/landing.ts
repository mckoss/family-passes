// An invitation, recovery or sync link opened without "app/" belongs to the app: pass it on.
if (/^#(join|recover|sync)=/.test(location.hash)) {
  location.replace('/app/' + location.hash);
} else {
  // Show the install steps for the visitor's own kind of phone first, and fold the other set away.
  // Both sets stay on the page; without this script both are simply open.
  const ua = navigator.userAgent;
  const mine = /Android/.test(ua)
    ? 'android'
    : /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
      ? 'ios'
      : '';
  const first = mine && document.getElementById(mine);
  if (first instanceof HTMLDetailsElement) {
    for (const other of document.querySelectorAll<HTMLDetailsElement>('#platforms > details')) {
      if (other !== first) other.open = false;
    }
    first.parentElement?.prepend(first);
  }
}
