import { describe, it, expect } from 'vitest';
import { cardName, cardExpiry, cardWarning } from '@/features/billing/card/cardExpiry';

/** 019Fixes — a card works to the end of the month printed on it, by Nairobi's calendar (UTC+3). */
const card = { brand: 'visa', last4: '4081', expMonth: 8, expYear: 2027 };
const at = (iso) => Date.parse(iso);

describe('when the warning shows', () => {
  it.each([
    ['2027-07-31T20:59:59Z', null], //       31 July, 23:59 in Nairobi
    ['2027-07-31T21:00:00Z', 'expiring'], // 1 August in Nairobi
    ['2027-08-31T20:59:59Z', 'expiring'], // 31 August, 23:59
    ['2027-08-31T21:00:00Z', 'expired'], //  1 September
    ['2028-01-10T00:00:00Z', 'expired'],
  ])('%s: %s', (when, want) => expect(cardWarning(card, at(when))).toBe(want));

  it('a December card, over the new year', () => {
    const dec = { ...card, expMonth: 12 };
    expect(cardWarning(dec, at('2027-12-31T20:59:59Z'))).toBe('expiring');
    expect(cardWarning(dec, at('2027-12-31T21:00:00Z'))).toBe('expired');
  });

  it('no card, or one whose date we don\'t know: none', () => {
    expect(cardWarning(null, at('2027-08-10T00:00:00Z'))).toBeNull();
    expect(cardWarning({ ...card, expMonth: null, expYear: null }, at('2027-08-10T00:00:00Z'))).toBeNull();
  });
});

describe('how the card reads', () => {
  it.each([['visa', 'Visa ending 4081'], ['mastercard', 'Mastercard ending 4081'], ['american express', 'American Express ending 4081'], [null, 'Card ending 4081']])('%s', (brand, want) => {
    expect(cardName({ ...card, brand })).toBe(want);
  });
  it('its date, as on the card', () => {
    expect(cardExpiry(card)).toBe('08/27');
    expect(cardExpiry({ ...card, expMonth: null })).toBeNull();
  });
});
