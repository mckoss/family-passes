// Reads an Apple Wallet pass file (.pkpass), the download behind an "Add to Apple Wallet" button.
// The file is a zip archive whose pass.json states the code's content and the pass's labelled
// fields outright, so nothing has to be recognized from a picture.
//
// The file's signature is not checked: the app only copies what the file says into the add form,
// where the rider reviews it, exactly as with a number typed by hand.

import { dateIn, EXPIRES_LABEL, kindIn, orderIn, ridesIn, type ParsedPass } from './parsepass';
import { isIsoDate } from './passes';
import { listZip, looksLikeZip, readZipEntry, ZipError } from './zip';

export class PkpassError extends Error {}

/** Passes are a few hundred kilobytes, nearly all of it images. */
export const MAX_PKPASS_BYTES = 10 * 1024 * 1024;
const MAX_PASS_JSON_BYTES = 1024 * 1024;

export interface PkpassResult {
  /** The content of the pass's code, or null when the file has none. */
  number: string | null;
  /** Whether that code is a QR code, which is what this app draws. */
  qr: boolean;
  parsed: ParsedPass;
}

/** Whether a chosen file is a wallet pass, by its name, its type or how its bytes start. */
export function isPkpass(file: { name?: string; type?: string }, head: Uint8Array): boolean {
  return /\.pkpass$/i.test(file.name ?? '') || file.type === 'application/vnd.apple.pkpass' || looksLikeZip(head);
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

interface Field {
  label: string;
  value: string;
}

const STYLES = ['generic', 'storeCard', 'eventTicket', 'coupon', 'boardingPass'];
const GROUPS = ['primaryFields', 'headerFields', 'secondaryFields', 'auxiliaryFields', 'backFields'];

/** The pass's labelled fields, the most prominent first. */
function fieldsOf(pass: Json): { primary: Field[]; all: Field[] } {
  const primary: Field[] = [];
  const all: Field[] = [];
  for (const style of STYLES) {
    const body = pass[style];
    if (!isObject(body)) continue;
    for (const group of GROUPS) {
      const list = body[group];
      if (!Array.isArray(list)) continue;
      for (const f of list) {
        if (!isObject(f)) continue;
        const field = { label: text(f.label), value: text(f.value) };
        if (!field.value) continue;
        all.push(field);
        if (group === 'primaryFields') primary.push(field);
      }
    }
  }
  return { primary, all };
}

/** The pass details stated by a pass.json document. */
export function parsePassJson(pass: unknown): PkpassResult {
  if (!isObject(pass)) throw new PkpassError('That file isn’t an Apple Wallet pass.');

  // `barcodes` lists the same content in several symbologies, best first; `barcode` is the older
  // single form. A QR code is preferred because that is what this app shows.
  const codes = [...(Array.isArray(pass.barcodes) ? pass.barcodes : []), pass.barcode]
    .filter(isObject)
    .filter((b) => text(b.message));
  const code = codes.find((b) => b.format === 'PKBarcodeFormatQR') ?? codes[0];

  const { primary, all } = fieldsOf(pass);
  const parsed: ParsedPass = {};

  const name = primary[0]?.value || text(pass.description) || text(pass.logoText) || text(pass.organizationName);
  if (name) parsed.name = name.replace(/\s+/g, ' ').slice(0, 60);

  const described = [primary[0]?.value, text(pass.description)].filter(Boolean).join('\n');
  const total = ridesIn(described);
  if (total) parsed.total = total;
  const kind = kindIn(primary[0]?.value ?? '') ?? kindIn(text(pass.description));
  if (kind) parsed.kind = kind;

  // The pass-wide date is exact when present; otherwise the date is a field the issuer labelled.
  const stated = text(pass.expirationDate).slice(0, 10);
  if (isIsoDate(stated)) {
    parsed.expires = stated;
  } else {
    const field = all.find((f) => EXPIRES_LABEL.test(f.label));
    const day = field && (isIsoDate(field.value.slice(0, 10)) ? field.value.slice(0, 10) : dateIn(field.value));
    if (day) parsed.expires = day;
  }

  const order = all.find((f) => /order/i.test(f.label))?.value ?? orderIn(all.map((f) => f.value).join('\n'));
  if (order) parsed.order = order.slice(0, 40);

  return { number: code ? text(code.message) : null, qr: code?.format === 'PKBarcodeFormatQR', parsed };
}

/** Open a .pkpass file's bytes and read the pass inside. */
export async function readPkpass(bytes: Uint8Array): Promise<PkpassResult> {
  if (bytes.length > MAX_PKPASS_BYTES) throw new PkpassError('That file is too large to be a wallet pass.');
  let json: Uint8Array;
  try {
    const entry = listZip(bytes).find((e) => e.name === 'pass.json');
    if (!entry) throw new PkpassError('That file isn’t an Apple Wallet pass.');
    json = await readZipEntry(bytes, entry, MAX_PASS_JSON_BYTES);
  } catch (err) {
    if (err instanceof ZipError) throw new PkpassError('That file isn’t an Apple Wallet pass.');
    throw err;
  }
  let pass: unknown;
  try {
    // TextDecoder drops a leading byte-order mark, which JSON.parse would reject.
    pass = JSON.parse(new TextDecoder().decode(json));
  } catch {
    throw new PkpassError('That Apple Wallet pass couldn’t be read.');
  }
  return parsePassJson(pass);
}
