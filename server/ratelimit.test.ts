import { describe, expect, it } from 'vitest';
import { clientAddress, rateLimiter } from './ratelimit.ts';

describe('rateLimiter', () => {
  it('allows the limit in each window and says how long to wait past it', () => {
    const limiter = rateLimiter(3, 60_000);
    expect([limiter.hit('a', 1000), limiter.hit('a', 2000), limiter.hit('a', 3000)]).toEqual([0, 0, 0]);
    expect(limiter.hit('a', 4000)).toBe(57);
    expect(limiter.hit('a', 60_500)).toBe(1);
    expect(limiter.hit('a', 60_999)).toBe(1);
    expect(limiter.hit('a', 61_000)).toBe(0);
  });

  it('counts each key separately', () => {
    const limiter = rateLimiter(1, 60_000);
    expect(limiter.hit('a', 0)).toBe(0);
    expect(limiter.hit('b', 0)).toBe(0);
    expect(limiter.hit('a', 1)).toBeGreaterThan(0);
  });

  it('forgets keys whose window is over', () => {
    const limiter = rateLimiter(5, 60_000);
    for (let i = 0; i < 100; i++) limiter.hit(`key ${i}`, i);
    expect(limiter.size).toBe(100);
    limiter.hit('later', 60_050);
    expect(limiter.size).toBe(50);
    limiter.hit('later', 120_050);
    expect(limiter.size).toBe(1);
  });

  it('never tracks more keys than its maximum', () => {
    const limiter = rateLimiter(1, 60_000, 10);
    for (let i = 0; i < 1000; i++) limiter.hit(`key ${i}`, 1);
    expect(limiter.size).toBe(10);
    // The newest keys are the ones kept.
    expect(limiter.hit('key 999', 2)).toBeGreaterThan(0);
  });
});

describe('clientAddress', () => {
  const socket = '10.0.0.7';

  it('is the socket address unless a proxy is trusted', () => {
    const headers = { 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9' };
    expect(clientAddress(headers, socket, false)).toBe(socket);
    expect(clientAddress({}, socket, true)).toBe(socket);
    expect(clientAddress({}, undefined, true)).toBe('unknown');
  });

  it('prefers X-Real-IP', () => {
    expect(clientAddress({ 'x-real-ip': ' 203.0.113.9 ', 'x-forwarded-for': '198.51.100.1' }, socket, true)).toBe('203.0.113.9');
    expect(clientAddress({ 'x-real-ip': '2001:db8::1' }, socket, true)).toBe('2001:db8::1');
  });

  it('otherwise takes the right-most X-Forwarded-For entry, which the client cannot forge', () => {
    expect(clientAddress({ 'x-forwarded-for': '1.2.3.4, 198.51.100.1 ,203.0.113.9' }, socket, true)).toBe('203.0.113.9');
    expect(clientAddress({ 'x-forwarded-for': '203.0.113.9' }, socket, true)).toBe('203.0.113.9');
  });

  it('ignores header values that are not addresses', () => {
    expect(clientAddress({ 'x-real-ip': 'unknown', 'x-forwarded-for': '203.0.113.9' }, socket, true)).toBe('203.0.113.9');
    expect(clientAddress({ 'x-real-ip': 'x'.repeat(5000), 'x-forwarded-for': '1.2.3.4, nonsense' }, socket, true)).toBe(socket);
  });
});
