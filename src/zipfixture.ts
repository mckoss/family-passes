// Test helper: builds a zip archive in memory, so tests can make wallet pass files. Not used by
// the app.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data.slice()]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface ZipOptions {
  /** Compress entries (as real pass files do) or store them as they are. */
  deflate?: boolean;
  /** Set the "encrypted" flag on every entry. */
  encrypted?: boolean;
}

/** A zip archive holding the given files. */
export async function makeZip(files: Record<string, string | Uint8Array>, opts: ZipOptions = {}): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  const flags = opts.encrypted ? 1 : 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === 'string' ? enc.encode(content) : content;
    const data = opts.deflate === false ? raw : await deflate(raw);
    const method = opts.deflate === false ? 0 : 8;
    const nameBytes = enc.encode(name);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc32(raw), true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc32(raw), true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    parts.push(local, data);
    directory.push(central);
    offset += local.length + data.length;
  }
  const dirSize = directory.reduce((n, d) => n + d.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, directory.length, true);
  ev.setUint16(10, directory.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);

  const all = [...parts, ...directory, end];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A pass.json shaped like the one WSF issues, with made-up values. */
export function wsfPassJson(o: { number: string; title: string; expires: string; order?: string }): string {
  const barcode = { format: 'PKBarcodeFormatQR', message: o.number, messageEncoding: 'UTF-8' };
  return JSON.stringify({
    passTypeIdentifier: 'pass.example.ticketing',
    formatVersion: 1,
    serialNumber: `TESTPLU.${o.number}`,
    description: 'Test pass',
    organizationName: 'Washington State Ferries',
    logoText: 'Washington State Ferries',
    generic: {
      primaryFields: [{ key: 'primary', label: 'Description', value: o.title }],
      secondaryFields: [{ key: 'secondary', label: 'PLU', value: 'TESTPLU' }],
      auxiliaryFields: [
        { key: 'auxiliary1', label: 'Expiration Date', value: o.expires },
        { key: 'auxiliary2', label: 'Order Number', value: o.order ?? '20261023-12345678' },
      ],
      backFields: [],
    },
    barcode,
    barcodes: [
      { ...barcode, altText: o.number },
      { ...barcode, format: 'PKBarcodeFormatPDF417', altText: o.number },
    ],
  });
}
