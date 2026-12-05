// Dates and times as the app shows them.

const DAY_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/** A calendar day given as YYYY-MM-DD, for example "Dec 4, 2026". */
export function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, DAY_FORMAT);
}

/** The day of a moment (ms since the epoch), in the same form. */
export function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, DAY_FORMAT);
}

/** A moment with its time of day, for example "Dec 4, 4:12 PM". */
export function formatWhen(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long ago `then` was, in words that fit the end of a sentence: "just now", "2 minutes ago",
 * "yesterday", and from a month on, the date. The app's own text is English, so this is too.
 */
export function relativeTime(then: number, now: number): string {
  const ago = now - then;
  if (ago < MINUTE) return 'just now'; // also a moment "in the future", when two phones' clocks differ
  const words = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (ago < HOUR) return words.format(-Math.floor(ago / MINUTE), 'minute');
  if (ago < DAY) return words.format(-Math.floor(ago / HOUR), 'hour');
  if (ago < 30 * DAY) return words.format(-Math.floor(ago / DAY), 'day');
  return `on ${formatDay(then)}`;
}

/** Minutes and seconds left, as in "14:05". Never negative. */
export function countdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
