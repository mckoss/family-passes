// Request counting per client address, and working out what that address is behind a proxy.

import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';

export interface RateLimiter {
  /** Counts one request from `key`. Returns 0 if it is within the limit, else the seconds to wait. */
  hit(key: string, now: number): number;
  /** Keys being tracked. */
  readonly size: number;
}

/**
 * Allows `limit` requests per key in each window of `windowMs`, counted from the key's first
 * request. Memory stays bounded: finished windows are dropped once per window, and past `maxKeys`
 * the oldest key is forgotten (which can only let a request through, never block one).
 */
export function rateLimiter(limit: number, windowMs: number, maxKeys = 20_000): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  let swept = 0;
  return {
    hit(key, now) {
      if (now - swept >= windowMs) {
        swept = now;
        for (const [k, w] of windows) if (now - w.start >= windowMs) windows.delete(k);
      }
      let w = windows.get(key);
      if (!w || now - w.start >= windowMs) {
        if (!w && windows.size >= maxKeys) windows.delete(windows.keys().next().value!);
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      w.count++;
      return w.count > limit ? Math.max(1, Math.ceil((w.start + windowMs - now) / 1000)) : 0;
    },
    get size() {
      return windows.size;
    },
  };
}

const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? '';

/**
 * The address to count a request against. Behind a trusted proxy that is what the proxy reports:
 * `X-Real-IP`, else the right-most entry of `X-Forwarded-For` (the one the proxy itself added;
 * entries to its left come from the client and can be made up). Otherwise the socket's address.
 */
export function clientAddress(headers: IncomingHttpHeaders, socketAddress: string | undefined, trustProxy: boolean): string {
  if (trustProxy) {
    const real = first(headers['x-real-ip']).trim();
    if (isIP(real)) return real;
    const forwarded = first(headers['x-forwarded-for']).split(',').pop()!.trim();
    if (isIP(forwarded)) return forwarded;
  }
  return socketAddress ?? 'unknown';
}
