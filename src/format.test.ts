import { describe, expect, it } from 'vitest';
import { formatDate, formatDay, megabytes, relativeTime, timeLeft } from './format';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 4, 20, 0, 0);

describe('relativeTime', () => {
  it('says “just now” within the minute, and when the other clock is ahead', () => {
    expect(relativeTime(NOW, NOW)).toBe('just now');
    expect(relativeTime(NOW - 59_000, NOW)).toBe('just now');
    expect(relativeTime(NOW + 5 * MINUTE, NOW)).toBe('just now');
  });

  it('counts minutes, hours and days, rounding down', () => {
    expect(relativeTime(NOW - MINUTE, NOW)).toBe('1 minute ago');
    expect(relativeTime(NOW - 2.9 * MINUTE, NOW)).toBe('2 minutes ago');
    expect(relativeTime(NOW - HOUR, NOW)).toBe('1 hour ago');
    expect(relativeTime(NOW - 23.5 * HOUR, NOW)).toBe('23 hours ago');
    expect(relativeTime(NOW - DAY, NOW)).toBe('yesterday');
    expect(relativeTime(NOW - 3 * DAY, NOW)).toBe('3 days ago');
    expect(relativeTime(NOW - 29 * DAY, NOW)).toBe('29 days ago');
  });

  it('gives the date from a month on', () => {
    expect(relativeTime(NOW - 30 * DAY, NOW)).toBe(`on ${formatDay(NOW - 30 * DAY)}`);
  });
});

describe('timeLeft', () => {
  it('counts a started hour or minute as a whole one', () => {
    expect(timeLeft(DAY)).toBe('About 24 hours');
    expect(timeLeft(DAY - 1_000)).toBe('About 24 hours');
    expect(timeLeft(HOUR + 1)).toBe('About 2 hours');
    expect(timeLeft(HOUR)).toBe('60 minutes');
    expect(timeLeft(14 * MINUTE + 4_001)).toBe('15 minutes');
    expect(timeLeft(MINUTE + 1)).toBe('2 minutes');
  });

  it('stops counting in the last minute, and never goes below it', () => {
    expect(timeLeft(MINUTE)).toBe('Less than a minute');
    expect(timeLeft(0)).toBe('Less than a minute');
    expect(timeLeft(-5_000)).toBe('Less than a minute');
  });
});

describe('dates', () => {
  it('names a calendar day without shifting it by the time zone', () => {
    expect(formatDate('2026-12-04')).toBe(new Date(2026, 11, 4).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }));
    expect(formatDate('2026-12-04')).toContain('2026');
  });

  it('names the day of a moment', () => {
    expect(formatDay(NOW)).toContain('2026');
    expect(formatDay(NOW)).toBe(formatDate('2026-12-04')); // the tests run in UTC
  });
});

describe('megabytes', () => {
  it('keeps one decimal place for small amounts', () => {
    expect(megabytes(0)).toBe('0 MB');
    expect(megabytes(300_000)).toBe('0.3 MB');
    expect(megabytes(9.94 * 1024 * 1024)).toBe('9.9 MB');
    expect(megabytes(25 * 1024 * 1024)).toBe('25 MB');
    expect(megabytes(12.6 * 1024 * 1024)).toBe('13 MB');
  });
});
