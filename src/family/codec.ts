// Bytes to and from text: base64url (how keys, codes and encrypted events are written), hex (how
// IDs and hashes are written) and UTF-8. Decoding is strict: text that isn't exactly what the
// encoder would have produced is rejected, never repaired.

/** Thrown when text isn't valid base64url or UTF-8. */
export class CodecError extends Error {}

/** Bytes backed by a plain ArrayBuffer, which is what the Web Crypto API takes. */
export type Bytes = Uint8Array<ArrayBuffer>;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VALUES = new Map([...ALPHABET].map((c, i) => [c, i]));

/** Base64url without padding. */
export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += ALPHABET[(acc >> bits) & 63];
    }
    acc &= (1 << bits) - 1;
  }
  return bits ? out + ALPHABET[(acc << (6 - bits)) & 63] : out;
}

/** Read base64url without padding. Throws CodecError for anything `toBase64Url` couldn't have written. */
export function fromBase64Url(text: string): Bytes {
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const c of text) {
    const v = VALUES.get(c);
    if (v === undefined) throw new CodecError('Not base64url');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = acc >> bits;
      acc &= (1 << bits) - 1;
    }
  }
  // A lone extra character can't hold a byte, and the bits left over have to be zero: otherwise two
  // different texts would stand for the same bytes.
  if (bits >= 6 || acc !== 0) throw new CodecError('Not base64url');
  return out;
}

/** Lowercase hex. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** `length` bytes from the system's secure random source. */
export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function utf8(text: string): Bytes {
  return new TextEncoder().encode(text);
}

/** Read UTF-8. Throws CodecError if the bytes aren't valid UTF-8. */
export function fromUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new CodecError('Not UTF-8');
  }
}

/** Several byte arrays, one after another. */
export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
