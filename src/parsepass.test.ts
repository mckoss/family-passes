import { describe, expect, it } from 'vitest';
import { parsePassText } from './parsepass';

// What text recognition returns for a wallet-app screenshot of a pass: the status bar and icons
// come out as noise around the real lines. (The numbers here are made up.)
const WALLET = [
  '203@ePOPO ® 56 wll €2»',
  '¢ 2 9',
  'Sie',
  'Washington State Ferries',
  'H []',
  'Mu-Cl Vehicle U22',
  '[J',
  '20 Ride',
  'Description',
  '1234567890123456789012',
  'PLU Expiration Date',
  '502895271AWOPK 02/20/27',
  'Order Number',
  '20261023-12345678',
  '4 ® [|',
].join('\n');

describe('parsePassText', () => {
  it('reads a wallet screenshot of a vehicle pass', () => {
    expect(parsePassText(WALLET)).toEqual({
      name: 'Mu-Cl Vehicle U22 20 Ride',
      kind: 'vehicle',
      total: 20,
      expires: '2027-02-20',
      order: '20261023-12345678',
      number: '1234567890123456789012',
    });
  });

  it('reads a passenger pass', () => {
    const text = 'Washington State Ferries\nMu-Cl Adult 10 Ride\nDescription\nExpiration Date\n1/5/2027';
    expect(parsePassText(text)).toEqual({ name: 'Mu-Cl Adult 10 Ride', kind: 'passenger', total: 10, expires: '2027-01-05' });
  });

  it('takes the date beside the expiration label, not other dates', () => {
    const text = 'Purchased 10/23/26\nExpiration Date 02/20/27';
    expect(parsePassText(text).expires).toBe('2027-02-20');
    expect(parsePassText('Purchased 10/23/26').expires).toBeUndefined();
  });

  it('rejects impossible dates', () => {
    expect(parsePassText('Expiration Date 13/45/27').expires).toBeUndefined();
  });

  it('does not mistake the order number for the pass number', () => {
    const out = parsePassText('Order Number\n20261023-12345678901');
    expect(out.number).toBeUndefined();
    expect(out.order).toBe('20261023-12345678901');
  });

  it('strips a trailing foot mark from the name', () => {
    expect(parsePassText("Washington State Ferries\nVehicle U22' 20 Ride\nDescription").name).toBe('Vehicle U22 20 Ride');
  });

  it('returns nothing for unrelated text', () => {
    expect(parsePassText('hello world\n42')).toEqual({});
    expect(parsePassText('')).toEqual({});
  });
});
