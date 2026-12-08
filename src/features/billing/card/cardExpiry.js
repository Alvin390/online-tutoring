/**
 * 019Fixes — the school's card in words, and when to warn about it. Pure.
 * card: { brand, last4, expMonth, expYear } (api/_lib/card.js).
 */

const NAIROBI_MS = 3 * 60 * 60 * 1000; // UTC+3 all year
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Visa ending 4081" */
export function cardName(card) {
  const brand = (card?.brand || 'card').replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
  return `${brand} ending ${card?.last4}`;
}

/** "08/27", as printed on the card; null if we don't know it. */
export function cardExpiry(card) {
  if (!card?.expMonth || !card?.expYear) return null;
  return `${String(card.expMonth).padStart(2, '0')}/${String(card.expYear).slice(-2)}`;
}

export const cardMonth = (card) => MONTHS[card.expMonth - 1];

/**
 * A card works to the end of the month printed on it. Warned from that month's
 * first day (Nairobi): plans renew monthly, so that is always before the first
 * payment it would miss.
 * @returns {'expiring'|'expired'|null}
 */
export function cardWarning(card, now) {
  if (!cardExpiry(card)) return null;
  const today = new Date(now + NAIROBI_MS);
  const monthsLeft = (card.expYear - today.getUTCFullYear()) * 12 + (card.expMonth - 1 - today.getUTCMonth());
  if (monthsLeft > 0) return null;
  return monthsLeft === 0 ? 'expiring' : 'expired';
}
