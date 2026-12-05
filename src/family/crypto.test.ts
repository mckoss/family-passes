import { createHash, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CodecError, concat, fromBase64Url, fromUtf8, randomBytes, toBase64Url, toHex, utf8 } from './codec';
import {
  CryptoError,
  decryptBlob,
  decryptOp,
  deriveKeys,
  encryptBlob,
  encryptOp,
  newCode,
  newEventId,
  newFamilyKey,
  newPhotoId,
  sha256Hex,
} from './crypto';

describe('codec', () => {
  it('round-trips bytes of every length through base64url', () => {
    for (let n = 0; n <= 40; n++) {
      const bytes = randomBytes(n);
      const text = toBase64Url(bytes);
      expect(text).toBe(Buffer.from(bytes).toString('base64url'));
      expect(fromBase64Url(text)).toEqual(bytes);
    }
  });

  it('uses the URL-safe alphabet, without padding', () => {
    expect(toBase64Url(Uint8Array.of(0xfb, 0xff, 0xfe))).toBe('-__-');
    expect(toBase64Url(Uint8Array.of(0xff))).toBe('_w');
    expect(fromBase64Url('')).toEqual(new Uint8Array(0));
  });

  it('rejects text that isn’t exactly base64url', () => {
    for (const bad of ['_w==', '+/+/', 'ab cd', 'a', 'abcde', '_x', 'AAB', 'é']) {
      expect(() => fromBase64Url(bad), bad).toThrow(CodecError);
    }
  });

  it('writes hex, and reads only valid UTF-8', () => {
    expect(toHex(Uint8Array.of(0, 9, 0xab, 0xff))).toBe('0009abff');
    expect(fromUtf8(utf8('Mom’s car'))).toBe('Mom’s car');
    expect(() => fromUtf8(Uint8Array.of(0xc3, 0x28))).toThrow(CodecError);
    expect(concat(Uint8Array.of(1), new Uint8Array(0), Uint8Array.of(2, 3))).toEqual(Uint8Array.of(1, 2, 3));
  });
});

describe('keys', () => {
  it('makes keys, codes and event IDs of the protocol’s sizes', () => {
    expect(newFamilyKey()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newCode()).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newEventId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newFamilyKey()).not.toBe(newFamilyKey());
  });

  it('derives the channel ID the protocol says, for a fixed key', async () => {
    const raw = Uint8Array.from({ length: 32 }, (_, i) => i);
    const familyKey = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
    expect(Buffer.from(raw).toString('base64url')).toBe(familyKey);
    // Worked out separately, with Node's HKDF.
    const expected = Buffer.from(hkdfSync('sha256', raw, new Uint8Array(0), 'family-passes/v1/channel', 16)).toString('hex');
    const { channel } = await deriveKeys(familyKey);
    expect(channel).toBe(expected);
    // And pinned, so a change to the derivation can't go unnoticed.
    expect(channel).toBe('7843dc20a7a5595acf568f25bcdbc6e4');
  });

  it('derives the content key the protocol says', async () => {
    const familyKey = newFamilyKey();
    const keys = await deriveKeys(familyKey);
    expect(keys.key.extractable).toBe(false);
    // The key can't be read, so check it by decrypting what it encrypted with Node's copy of it.
    const content = Buffer.from(hkdfSync('sha256', fromBase64Url(familyKey), new Uint8Array(0), 'family-passes/v1/content', 32));
    const bytes = fromBase64Url(await encryptOp(keys, { hello: 'ferry' }));
    expect(bytes[0]).toBe(1);
    const key = await crypto.subtle.importKey('raw', content, 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(1, 13), additionalData: utf8(keys.channel) }, key, bytes.slice(13));
    expect(JSON.parse(fromUtf8(new Uint8Array(plain)))).toEqual({ hello: 'ferry' });
  });

  it('rejects a malformed family key', async () => {
    for (const bad of ['', 'short', newFamilyKey() + 'A', newFamilyKey().slice(0, 42) + '*', toBase64Url(randomBytes(31))]) {
      await expect(deriveKeys(bad), bad).rejects.toThrow(CryptoError);
    }
  });

  it('hashes text to lowercase hex', async () => {
    const code = newCode();
    expect(await sha256Hex(code)).toBe(createHash('sha256').update(code, 'utf8').digest('hex'));
    expect(await sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('encrypted events', () => {
  const op = { v: 1, t: 'device', at: 1780000000000, by: 'Debbie', dev: '0123456789ab' };

  it('round-trips an op, with a fresh IV every time', async () => {
    const keys = await deriveKeys(newFamilyKey());
    const a = await encryptOp(keys, op);
    const b = await encryptOp(keys, op);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await decryptOp(keys, a)).toEqual(op);
    expect(await decryptOp(keys, b)).toEqual(op);
    // Version byte, IV, the JSON, tag.
    expect(fromBase64Url(a)).toHaveLength(1 + 12 + utf8(JSON.stringify(op)).length + 16);
  });

  it('can’t be read with another family’s key', async () => {
    const data = await encryptOp(await deriveKeys(newFamilyKey()), op);
    await expect(decryptOp(await deriveKeys(newFamilyKey()), data)).rejects.toThrow(CryptoError);
  });

  it('is bound to its channel', async () => {
    const keys = await deriveKeys(newFamilyKey());
    const data = await encryptOp(keys, op);
    await expect(decryptOp({ ...keys, channel: 'f'.repeat(32) }, data)).rejects.toThrow(CryptoError);
  });

  it('rejects anything damaged', async () => {
    const keys = await deriveKeys(newFamilyKey());
    const data = await encryptOp(keys, op);
    const bytes = fromBase64Url(data);
    const flipped = (i: number) => toBase64Url(bytes.map((b, j) => (j === i ? b ^ 1 : b)));
    const bad = [
      '', // nothing
      'not base64url!',
      data.slice(0, 20), // truncated
      data.slice(0, -4),
      flipped(0), // another version
      flipped(5), // IV
      flipped(20), // ciphertext
      flipped(bytes.length - 1), // tag
      toBase64Url(randomBytes(80)),
    ];
    for (const item of bad) await expect(decryptOp(keys, item), item).rejects.toThrow(CryptoError);
  });

  it('rejects an event that decrypts to something other than JSON', async () => {
    const keys = await deriveKeys(newFamilyKey());
    const seal = async (plain: Uint8Array<ArrayBuffer>) => {
      const iv = randomBytes(12);
      const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(keys.channel) }, keys.key, plain);
      return toBase64Url(concat(Uint8Array.of(1), iv, new Uint8Array(sealed)));
    };
    await expect(decryptOp(keys, await seal(utf8('{"v":1,')))).rejects.toThrow(CryptoError);
    await expect(decryptOp(keys, await seal(Uint8Array.of(0xff, 0xfe)))).rejects.toThrow(CryptoError);
    expect(await decryptOp(keys, await seal(utf8('[1,2]')))).toEqual([1, 2]); // JSON, though no op: readOp's business
  });
});

describe('encrypted photos', () => {
  const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
  const photo = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 256);

  it('round-trips the bytes, with a fresh IV every time', async () => {
    const keys = await deriveKeys(newFamilyKey());
    const a = await encryptBlob(keys, ID, photo);
    const b = await encryptBlob(keys, ID, photo);
    expect(a).not.toEqual(b);
    expect(a[0]).toBe(1);
    expect(a.length).toBe(photo.length + 1 + 12 + 16);
    expect(await decryptBlob(keys, ID, a)).toEqual(photo);
    expect(newPhotoId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('refuses a photo filed under another ID, from another family, damaged or of another version', async () => {
    const keys = await deriveKeys(newFamilyKey());
    const sealed = await encryptBlob(keys, ID, photo);
    await expect(decryptBlob(keys, 'BBBBBBBBBBBBBBBBBBBBBB', sealed)).rejects.toBeInstanceOf(CryptoError);
    await expect(decryptBlob(await deriveKeys(newFamilyKey()), ID, sealed)).rejects.toBeInstanceOf(CryptoError);
    const flipped = new Uint8Array(sealed);
    flipped[100] ^= 1;
    await expect(decryptBlob(keys, ID, flipped)).rejects.toBeInstanceOf(CryptoError);
    await expect(decryptBlob(keys, ID, concat(Uint8Array.of(2), sealed.slice(1)))).rejects.toBeInstanceOf(CryptoError);
    await expect(decryptBlob(keys, ID, sealed.slice(0, 20))).rejects.toBeInstanceOf(CryptoError);
  });

  it('an event can’t be read as a photo', async () => {
    const keys = await deriveKeys(newFamilyKey());
    const event = fromBase64Url(await encryptOp(keys, { v: 1 }));
    await expect(decryptBlob(keys, ID, event)).rejects.toBeInstanceOf(CryptoError);
  });
});
