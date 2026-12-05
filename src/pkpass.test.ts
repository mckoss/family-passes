import { describe, expect, it } from 'vitest';
import { isPkpass, parsePassJson, PkpassError, readPkpass } from './pkpass';
import { makeZip, wsfPassJson } from './zipfixture';

const NUMBER = '9876543210987654321098';
const wsf = (title: string, expires = '04/03/27') => JSON.parse(wsfPassJson({ number: NUMBER, title, expires }));

describe('parsePassJson', () => {
  it('reads a WSF passenger pass', () => {
    expect(parsePassJson(wsf('Mu-Cl Adult Passenger 10 Ride'))).toEqual({
      number: NUMBER,
      qr: true,
      parsed: { name: 'Mu-Cl Adult Passenger 10 Ride', kind: 'passenger', total: 10, expires: '2027-04-03', order: '20261023-12345678' },
    });
  });

  it('reads a WSF vehicle pass', () => {
    const { parsed } = parsePassJson(wsf("Mu-Cl Vehicle U22' 20 Ride", '02/20/27'));
    expect(parsed).toMatchObject({ kind: 'vehicle', total: 20, expires: '2027-02-20' });
  });

  it('prefers the QR code when the file lists several kinds of code', () => {
    const pass = wsf('Vehicle 20 Ride');
    pass.barcodes = [
      { format: 'PKBarcodeFormatPDF417', message: 'OTHER' },
      { format: 'PKBarcodeFormatQR', message: NUMBER },
    ];
    expect(parsePassJson(pass)).toMatchObject({ number: NUMBER, qr: true });
  });

  it('falls back to the older single barcode entry', () => {
    const pass = wsf('Vehicle 20 Ride');
    delete pass.barcodes;
    expect(parsePassJson(pass)).toMatchObject({ number: NUMBER, qr: true });
  });

  it('says when the only code is not a QR code', () => {
    const pass = wsf('Vehicle 20 Ride');
    delete pass.barcode;
    pass.barcodes = [{ format: 'PKBarcodeFormatCode128', message: 'ABC123' }];
    expect(parsePassJson(pass)).toMatchObject({ number: 'ABC123', qr: false });
  });

  it('reports a pass with no code at all', () => {
    const pass = wsf('Vehicle 20 Ride');
    delete pass.barcode;
    delete pass.barcodes;
    const result = parsePassJson(pass);
    expect(result.number).toBeNull();
    expect(result.parsed.total).toBe(20);
  });

  it('uses the pass-wide expiration date when there is one', () => {
    const pass = wsf('Vehicle 20 Ride', '01/01/30');
    pass.expirationDate = '2027-08-31T23:59:00-07:00';
    expect(parsePassJson(pass).parsed.expires).toBe('2027-08-31');
  });

  it('reads a membership pass from another issuer', () => {
    const { number, qr, parsed } = parsePassJson({
      organizationName: 'City Museum',
      description: 'Membership card',
      storeCard: {
        primaryFields: [{ key: 'name', label: 'Member', value: 'Pat Example' }],
        secondaryFields: [{ key: 'level', label: 'Level', value: 'Family' }],
        auxiliaryFields: [{ key: 'exp', label: 'Expires', value: '2027-08-31' }],
      },
      barcodes: [{ format: 'PKBarcodeFormatQR', message: '358000111' }],
    });
    expect(number).toBe('358000111');
    expect(qr).toBe(true);
    expect(parsed).toEqual({ name: 'Pat Example', expires: '2027-08-31' });
  });

  it('names the pass from its description when it has no primary field', () => {
    expect(parsePassJson({ description: 'Ten ride card', organizationName: 'Org' }).parsed.name).toBe('Ten ride card');
    expect(parsePassJson({ organizationName: 'Org' }).parsed.name).toBe('Org');
  });

  it('ignores fields of the wrong shape', () => {
    const { parsed } = parsePassJson({
      description: 'Vehicle 20 Ride',
      generic: { primaryFields: 'nope', auxiliaryFields: [null, 7, { label: 'Expiration Date', value: 20270403 }, { label: 'Order', value: {} }] },
      barcodes: 'nope',
      barcode: [],
    });
    expect(parsed).toEqual({ name: 'Vehicle 20 Ride', kind: 'vehicle', total: 20 });
  });

  it('clips over-long text to what the form accepts', () => {
    const pass = wsf('Vehicle 20 Ride ' + 'x'.repeat(200));
    pass.generic.auxiliaryFields[1].value = '9'.repeat(200);
    const { parsed } = parsePassJson(pass);
    expect(parsed.name).toHaveLength(60);
    expect(parsed.order).toHaveLength(40);
  });

  it('refuses a document that is not a pass', () => {
    expect(() => parsePassJson([])).toThrow(PkpassError);
    expect(() => parsePassJson('pass')).toThrow(PkpassError);
    expect(() => parsePassJson(null)).toThrow(PkpassError);
  });
});

describe('readPkpass', () => {
  it('opens a pass file', async () => {
    const file = await makeZip({ 'icon.png': new Uint8Array([1, 2, 3]), 'pass.json': wsfPassJson({ number: NUMBER, title: 'Mu-Cl Adult Passenger 10 Ride', expires: '04/03/27' }) });
    expect(await readPkpass(file)).toMatchObject({ number: NUMBER, qr: true, parsed: { kind: 'passenger', total: 10 } });
  });

  it('accepts a pass.json that starts with a byte-order mark', async () => {
    const file = await makeZip({ 'pass.json': '﻿' + wsfPassJson({ number: NUMBER, title: 'Vehicle 20 Ride', expires: '04/03/27' }) });
    expect((await readPkpass(file)).number).toBe(NUMBER);
  });

  it('refuses a zip with no pass in it', async () => {
    await expect(readPkpass(await makeZip({ 'readme.txt': 'hello' }))).rejects.toThrow('isn’t an Apple Wallet pass');
  });

  it('refuses a file that is not a zip', async () => {
    await expect(readPkpass(new TextEncoder().encode('not a zip at all, but long enough to search'))).rejects.toThrow(PkpassError);
  });

  it('refuses a pass whose description is not valid JSON', async () => {
    await expect(readPkpass(await makeZip({ 'pass.json': '{ nope' }))).rejects.toThrow('couldn’t be read');
  });
});

describe('isPkpass', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
  it('goes by name, type or content', () => {
    expect(isPkpass({ name: 'AppleWallet_1.PKPASS', type: '' }, png)).toBe(true);
    expect(isPkpass({ name: 'download', type: 'application/vnd.apple.pkpass' }, png)).toBe(true);
    expect(isPkpass({ name: 'download.bin', type: 'application/octet-stream' }, zip)).toBe(true);
    expect(isPkpass({ name: 'pass.png', type: 'image/png' }, png)).toBe(false);
  });
});
