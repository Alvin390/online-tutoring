import { fetchSubscription } from './paystack.js';
import { publicProjection, cardSubscription } from './subscription.js';
import { readBillingSettings } from './billingSettings.js';

/**
 * 019Fixes — the card a school's plan renews from: its make, last four digits
 * and date. Never the number (Paystack alone has it), and never Paystack's
 * code for charging it, which stays in subscription/current.
 */

/** Paystack's `authorization` as { brand, last4, expMonth, expYear }; null if it is not a card we can charge again. */
export function cardFrom(authorization) {
  if (authorization?.channel !== 'card' || authorization.reusable !== true || !/^\d{4}$/.test(authorization.last4 ?? '')) return null;
  const month = Number(authorization.exp_month);
  const year = Number(authorization.exp_year);
  const dated = Number.isInteger(month) && month >= 1 && month <= 12 && Number.isInteger(year) && year >= 2000;
  return {
    brand: String(authorization.brand ?? '').trim().toLowerCase() || null,
    last4: authorization.last4,
    expMonth: dated ? month : null,
    expYear: dated ? year : null,
  };
}

/** What subscription/current keeps about it, or {} for anything but a card. */
export function cardPatch(authorization) {
  const card = cardFrom(authorization);
  return card ? { card, paystackAuthorizationCode: authorization.authorization_code ?? null } : {};
}

/**
 * Asks Paystack which card the subscription charges now, and saves it. Paystack
 * has no event for "the card was changed", so this is how we learn of it. The
 * charging code is saved with it: a plan change made later must charge the new
 * card. Throws when Paystack doesn't answer; what we know stays.
 */
export async function refreshCard(db, sub) {
  const code = cardSubscription(sub);
  if (!code) return null;
  const found = cardPatch((await fetchSubscription(code))?.authorization);
  const ref = db.doc('subscription/current');
  // null: looked, and it isn't a card (so the sweep doesn't ask every hour).
  await ref.set(found.card ? found : { card: null }, { merge: true });
  const [after, settings] = await Promise.all([ref.get(), readBillingSettings(db)]);
  const shown = publicProjection(after.data(), settings);
  await db.doc('subscription/public').set(shown, { merge: false });
  return shown;
}
