import { createHandler } from '../_lib/handler.js';
import { getDb } from '../_lib/firebaseAdmin.js';
import { z } from '../_lib/validate.js';
import { ApiError } from '../_lib/errors.js';
import { cardPageLink } from '../_lib/paystack.js';
import { cardSubscription } from '../_lib/subscription.js';
import { refreshCard } from '../_lib/card.js';

/**
 * The school's card — 019Fixes.
 *
 *   refresh  which card Paystack charges now (asked when the billing page opens
 *            and on the way back from Paystack)
 *   change   Paystack's own page for changing it. The link is a key to the
 *            subscription for a day: it goes to the teacher who asked, and is
 *            never stored, logged or audited.
 */

const schema = z.object({ action: z.enum(['refresh', 'change']) }).strict();

export default createHandler({
  method: 'POST',
  auth: true,
  role: 'teacher',
  schema,
  rateLimit: { bucket: 'billing_card', limit: 60, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ body, log }) => {
    const db = getDb();
    const sub = (await db.doc('subscription/current').get()).data() ?? null;
    const code = cardSubscription(sub);

    if (body.action === 'refresh') {
      const shown = code ? await refreshCard(db, sub) : null;
      return { card: shown?.card ?? null, canChangeCard: shown?.canChangeCard === true };
    }

    if (!code) throw new ApiError(409, 'no_card', 'Your plan is not renewing from a card, so there is no card to change.');
    let url;
    try {
      url = await cardPageLink(code);
    } catch (err) {
      // Paystack's own words ("status: cancelled") mean nothing to a teacher.
      if (err?.code !== 'paystack_error') throw err;
      log.warn('Paystack gave no card page', { status: err.status });
    }
    if (!/^https:\/\/([a-z0-9-]+\.)*paystack\.(com|co)\//.test(url ?? '')) {
      throw new ApiError(409, 'no_card_page', 'Paystack could not open the page for changing your card. Please try again later, or press Help to reach us.');
    }
    return { url };
  },
});
