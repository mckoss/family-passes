// Keys and encryption for family sync, as laid out in docs/family-protocol.md. The family key never
// leaves the phones: the server is given only the channel ID derived from it, and events encrypted
// with the content key derived from it.

import { concat, fromBase64Url, fromUtf8, randomBytes, toBase64Url, toHex, utf8, type Bytes } from './codec';

const CHANNEL_INFO = 'family-passes/v1/channel';
const CONTENT_INFO = 'family-passes/v1/content';
/** First byte of every encrypted event. */
const EVENT_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** First byte of every encrypted photo. */
const BLOB_VERSION = 1;

/** Thrown for a malformed family key, and for an event that can't be decrypted or read. */
export class CryptoError extends Error {}

/** What a phone works with once it has the family key. */
export interface FamilyKeys {
  /** Names the family to the server. */
  channel: string;
  /** Encrypts and decrypts events and photos. Can't be read back out of the browser's key store. */
  key: CryptoKey;
}

/** A new family key: 32 random bytes as base64url (43 characters). */
export function newFamilyKey(): string {
  return toBase64Url(randomBytes(32));
}

/** A new invite or recovery code: 16 random bytes as base64url (22 characters). */
export function newCode(): string {
  return toBase64Url(randomBytes(16));
}

/** A new event ID, which lets the server recognize a retried upload. */
export function newEventId(): string {
  return toBase64Url(randomBytes(16));
}

/** A new photo ID, which is also what the server files the encrypted photo under. */
export function newPhotoId(): string {
  return toBase64Url(randomBytes(16));
}

/** The channel ID and content key for a family key. Throws CryptoError if the key is malformed. */
export async function deriveKeys(familyKey: string): Promise<FamilyKeys> {
  let raw: Bytes;
  try {
    raw = fromBase64Url(familyKey);
  } catch {
    throw new CryptoError('Malformed family key');
  }
  if (raw.length !== 32) throw new CryptoError('Malformed family key');
  const hkdf = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(info) });
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const channel = toHex(new Uint8Array(await crypto.subtle.deriveBits(hkdf(CHANNEL_INFO), base, 128)));
  const key = await crypto.subtle.deriveKey(hkdf(CONTENT_INFO), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { channel, key };
}

/** Lowercase hex SHA-256 of the text's UTF-8 bytes: how the server is told about a code. */
export async function sha256Hex(text: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text))));
}

// The channel ID is bound into each event, so an event copied into another family's channel fails
// to decrypt there even if the two were ever to share a key.
const gcm = (keys: FamilyKeys, iv: Bytes) => ({ name: 'AES-GCM', iv, additionalData: utf8(keys.channel) });

/** Encrypt one op as an event's `data`. */
export async function encryptOp(keys: FamilyKeys, op: unknown): Promise<string> {
  const iv = randomBytes(IV_BYTES);
  const sealed = await crypto.subtle.encrypt(gcm(keys, iv), keys.key, utf8(JSON.stringify(op)));
  return toBase64Url(concat(Uint8Array.of(EVENT_VERSION), iv, new Uint8Array(sealed)));
}

/**
 * Decrypt an event's `data` to the JSON value inside. Throws CryptoError if it is damaged, of
 * another version, tampered with, or was encrypted for another family. The value is not validated.
 */
export async function decryptOp(keys: FamilyKeys, data: string): Promise<unknown> {
  try {
    const bytes = fromBase64Url(data);
    if (bytes.length < 1 + IV_BYTES + TAG_BYTES || bytes[0] !== EVENT_VERSION) throw new CryptoError('Not a version 1 event');
    const iv = bytes.slice(1, 1 + IV_BYTES);
    const plain = await crypto.subtle.decrypt(gcm(keys, iv), keys.key, bytes.slice(1 + IV_BYTES));
    return JSON.parse(fromUtf8(new Uint8Array(plain)));
  } catch (err) {
    throw err instanceof CryptoError ? err : new CryptoError('Unreadable event');
  }
}

// A photo is bound to its family and to its own ID, so the server can't hand out one photo in
// place of another without the phone noticing.
const blobGcm = (keys: FamilyKeys, id: string, iv: Bytes) => ({ name: 'AES-GCM', iv, additionalData: utf8(`${keys.channel}/${id}`) });

/** Encrypt a photo's bytes for the server, which files them under `id`. */
export async function encryptBlob(keys: FamilyKeys, id: string, bytes: Uint8Array): Promise<Bytes> {
  const iv = randomBytes(IV_BYTES);
  const sealed = await crypto.subtle.encrypt(blobGcm(keys, id, iv), keys.key, new Uint8Array(bytes));
  return concat(Uint8Array.of(BLOB_VERSION), iv, new Uint8Array(sealed));
}

/**
 * Decrypt what the server holds under `id`. Throws CryptoError if it is damaged, of another
 * version, tampered with, another photo's, or was encrypted for another family.
 */
export async function decryptBlob(keys: FamilyKeys, id: string, sealed: Uint8Array): Promise<Bytes> {
  try {
    if (sealed.length < 1 + IV_BYTES + TAG_BYTES || sealed[0] !== BLOB_VERSION) throw new CryptoError('Not a version 1 photo');
    const iv = new Uint8Array(sealed.slice(1, 1 + IV_BYTES));
    return new Uint8Array(await crypto.subtle.decrypt(blobGcm(keys, id, iv), keys.key, new Uint8Array(sealed.slice(1 + IV_BYTES))));
  } catch (err) {
    throw err instanceof CryptoError ? err : new CryptoError('Unreadable photo');
  }
}
