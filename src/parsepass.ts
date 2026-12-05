// Pulls pass details out of the text recognized in a picture of a pass, such as a screenshot of
// the pass in a wallet app or of the WSF ticket itself. Recognized text is noisy (icons turn into
// stray characters), so every field is optional and the form lets the rider correct the result.

import { isIsoDate, type PassKind } from './passes';

export interface ParsedPass {
  /** Product name as printed, e.g. "Mu-Cl Vehicle U22 20 Ride". */
  name?: string;
  kind?: PassKind;
  /** Rides the pass was sold with. */
  total?: number;
  /** Expiration date as YYYY-MM-DD. */
  expires?: string;
  order?: string;
  /** The long number printed under the QR code, used only when the QR code itself can't be read. */
  number?: string;
}

const DATE = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/;

function toIso(m: RegExpExecArray | RegExpMatchArray): string | undefined {
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const iso = `${year}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : undefined;
}

/** A month/day/year date in the text, as YYYY-MM-DD. */
export function dateIn(text: string): string | undefined {
  const m = DATE.exec(text);
  return (m && toIso(m)) || undefined;
}

/** The rides a product name promises, e.g. 20 for "Vehicle 20 Ride". */
export function ridesIn(text: string): number | undefined {
  const m = /\b(\d{1,3})\s*-?\s*rides?\b/i.exec(text);
  const n = m ? Number(m[1]) : 0;
  return n >= 1 && n <= 999 ? n : undefined;
}

/** Whether a product name describes a vehicle or a passenger pass. */
export function kindIn(text: string): PassKind | undefined {
  if (/\b(vehicle|veh|auto|car|motorcycle|mc)\b/i.test(text)) return 'vehicle';
  if (/\b(passenger|pass|adult|senior|youth|disab\w*|walk[- ]?on|ped\w*)\b/i.test(text)) return 'passenger';
  return undefined;
}

/** A WSF order number, e.g. 20261023-12345678. */
export function orderIn(text: string): string | undefined {
  return /\b(20\d{6}-\d{5,12})\b/.exec(text)?.[1];
}

export const EXPIRES_LABEL = /expir|valid (thru|through|until)/i;

const alnum = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').length;

export function parsePassText(text: string): ParsedPass {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const out: ParsedPass = {};

  const total = ridesIn(text);
  if (total) out.total = total;

  // Product name: the lines between the "Washington State Ferries" issuer line and the next label.
  const issuer = lines.findIndex((l) => /washington\s+state\s+ferr/i.test(l));
  if (issuer >= 0) {
    const parts: string[] = [];
    for (const l of lines.slice(issuer + 1)) {
      if (/^(description|plu|expir|order|valid)\b/i.test(l) || /\d{12,}/.test(l)) break;
      // Skip recognition noise such as "H []": real name lines have at least a short word in them.
      if (alnum(l) >= 3 && /[A-Za-z]{2}/.test(l)) parts.push(l);
      if (parts.length === 3) break;
    }
    const name = parts.join(' ').replace(/['’`"]+(?=\s|$)/g, '').trim();
    if (name) out.name = name.slice(0, 60);
  }

  const kind = kindIn(out.name ?? text);
  if (kind) out.kind = kind;

  // Expiration: the first date on or after a line mentioning it. Other dates (purchase, order) are ignored.
  const exp = lines.findIndex((l) => EXPIRES_LABEL.test(l));
  if (exp >= 0) {
    for (const l of lines.slice(exp, exp + 3)) {
      const iso = dateIn(l);
      if (iso) {
        out.expires = iso;
        break;
      }
    }
  }

  const order = orderIn(text);
  if (order) out.order = order;

  const number = /(?<![\d-])\d{16,30}(?![\d-])/.exec(text);
  if (number) out.number = number[0];

  return out;
}
