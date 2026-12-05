import { describe, expect, it } from 'vitest';
import { countdown, formatDate, formatDay, relativeTime } from './format';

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

describe('countdown', () => {
  it('shows minutes and seconds, rounding a started second up', () => {
    expect(countdown(15 * MINUTE)).toBe('15:00');
    expect(countdown(14 * MINUTE + 4_001)).toBe('14:05');
    expect(countdown(999)).toBe('0:01');
  });

  it('never goes below zero', () => {
    expect(countdown(0)).toBe('0:00');
    expect(countdown(-5_000)).toBe('0:00');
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
