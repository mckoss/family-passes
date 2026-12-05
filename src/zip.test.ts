import { describe, expect, it } from 'vitest';
import { listZip, looksLikeZip, readZipEntry, ZipError } from './zip';
import { makeZip } from './zipfixture';

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const LIMIT = 1024 * 1024;

describe('zip reader', () => {
  it('lists and reads compressed entries', async () => {
    const zip = await makeZip({ 'a.txt': 'alpha', 'dir/pass.json': '{"x":1}' });
    const entries = listZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['a.txt', 'dir/pass.json']);
    expect(entries[0].method).toBe(8);
    expect(text(await readZipEntry(zip, entries[0], LIMIT))).toBe('alpha');
    expect(text(await readZipEntry(zip, entries[1], LIMIT))).toBe('{"x":1}');
  });

  it('reads entries stored without compression', async () => {
    const zip = await makeZip({ 'a.txt': 'alpha' }, { deflate: false });
    const [entry] = listZip(zip);
    expect(entry.method).toBe(0);
    expect(text(await readZipEntry(zip, entry, LIMIT))).toBe('alpha');
  });

  it('reads an archive that sits inside a larger buffer', async () => {
    const zip = await makeZip({ 'a.txt': 'alpha' });
    const padded = new Uint8Array(zip.length + 16);
    padded.set(zip, 8);
    const view = padded.subarray(8, 8 + zip.length);
    expect(text(await readZipEntry(view, listZip(view)[0], LIMIT))).toBe('alpha');
  });

  it('keeps text beyond ASCII in names and contents', async () => {
    const zip = await makeZip({ 'señal.txt': 'Mukilteo–Clinton' });
    const [entry] = listZip(zip);
    expect(entry.name).toBe('señal.txt');
    expect(text(await readZipEntry(zip, entry, LIMIT))).toBe('Mukilteo–Clinton');
  });

  it('recognizes how a zip file starts', async () => {
    expect(looksLikeZip(await makeZip({ a: 'b' }))).toBe(true);
    expect(looksLikeZip(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(looksLikeZip(new Uint8Array(2))).toBe(false);
  });

  it('refuses files that are not zip archives', () => {
    expect(() => listZip(new TextEncoder().encode('just some text, long enough to hold an end record'))).toThrow(ZipError);
    expect(() => listZip(new Uint8Array(0))).toThrow(ZipError);
  });

  it('refuses a truncated archive', async () => {
    const zip = await makeZip({ 'a.txt': 'alpha'.repeat(50) });
    expect(() => listZip(zip.subarray(0, zip.length - 30))).toThrow(ZipError);
  });

  it('refuses an entry whose data runs past the end of the file', async () => {
    const zip = await makeZip({ 'a.txt': 'alpha' }, { deflate: false });
    const [entry] = listZip(zip);
    await expect(readZipEntry(zip, { ...entry, compressedSize: zip.length }, LIMIT)).rejects.toThrow(ZipError);
  });

  it('refuses damaged compressed data', async () => {
    const zip = await makeZip({ 'a.txt': 'alpha beta gamma delta'.repeat(20) });
    const [entry] = listZip(zip);
    const broken = zip.slice();
    broken.fill(0xff, 40, 40 + entry.compressedSize - 4);
    await expect(readZipEntry(broken, entry, LIMIT)).rejects.toThrow(ZipError);
  });

  it('refuses encrypted entries', async () => {
    const zip = await makeZip({ 'a.txt': 'alpha' }, { encrypted: true });
    await expect(readZipEntry(zip, listZip(zip)[0], LIMIT)).rejects.toThrow(/Encrypted/);
  });

  it('stops an entry that claims to be small but unpacks large', async () => {
    const zip = await makeZip({ 'big.txt': 'x'.repeat(200_000) });
    const [entry] = listZip(zip);
    // Honest size, low limit.
    await expect(readZipEntry(zip, entry, 1000)).rejects.toThrow(/too large/);
    // A directory that understates the size doesn't get past the limit either.
    await expect(readZipEntry(zip, { ...entry, size: 10 }, 1000)).rejects.toThrow(/too large/);
  });
});
