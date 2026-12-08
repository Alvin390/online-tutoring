import { randomUUID } from 'node:crypto';
import { createHandler } from '../_lib/handler.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { z, tierSchema } from '../_lib/validate.js';
import {
  findOrCreateCustomer,
  initializeTransaction,
  planCodeForTier,
} from '../_lib/paystack.js';
import { planPrices } from '../_lib/planPrices.js';
import { badRequest } from '../_lib/errors.js';
import { tryWriteAudit, AuditAction } from '../_lib/audit.js';
import { isEarlyRenewal } from '../_lib/subscription.js';
import { readBillingSettings } from '../_lib/billingSettings.js';

/**
 * Checkout — Phase 03 D3.
 *
 * THE CONSTRAINT THAT SHAPES THIS ENDPOINT:
 *
 * Paystack's recurring endpoint (Charge Authorization) accepts card or bank
 * only — paystack_docs.txt:1345 — and Subscriptions require a reusable
 * authorization (line 1890). Mobile-money authorizations are not reusable.
 *
 * Therefore a teacher who pays by M-Pesa CANNOT be auto-charged. Handled by
 * branching, not by hiding:
 *
 *   card / bank  → renewalMode 'auto'   → Paystack Subscription, charges itself
 *   mobile_money → renewalMode 'manual' → one-off charge, reminders, re-pay
 *
 * The consequence is stated in the UI at the moment of choice, not buried in
 * terms — see BillingPage.
 *
 * SECURITY: the amount is NEVER taken from the request body. The schema is
 * `.strict()`, so a body carrying `amount` is rejected outright rather than
 * ignored, and the price is looked up server-side from the tier. This is the
 * classic mass-assignment hole in a checkout flow.
 */

const schema = z
  .object({
    tier: tierSchema,
    // 'bank' is deliberately absent. Direct bank debit is not enabled on a
    // Kenyan Paystack account — every attempt returned "No active channel to
    // process transaction" (paystack_docs.txt:4949). Accepting a value the
    // provider will always reject just moves the failure later.
    channel: z.enum(['card', 'mobile_money']),
  })
  .strict();

export default createHandler({
  method: 'POST',
  auth: true,
  role: 'teacher',
  schema,
  rateLimit: { bucket: 'billing_initialize', limit: 10, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ body, user, log }) => {
    const { tier, channel } = body;

    if (!user.email) {
      throw badRequest('Your account has no email address, which Paystack requires.');
    }

    const db = getDb();
    // Card is the only channel Paystack can auto-charge on this account:
    // mobile-money authorizations are not reusable (paystack_docs.txt:1345).
    const isAuto = channel === 'card';
    const renewalMode = isAuto ? 'auto' : 'manual';

    // Server-generated, recorded BEFORE the redirect, so the webhook can be
    // correlated even if the browser dies between here and the payment page.
    const reference = `sub_${tier}_${randomUUID().replace(/-/g, '')}`;

    const baseUrl = process.env.PUBLIC_BASE_URL ?? '';
    const callbackUrl = `${baseUrl}/billing?ref=${encodeURIComponent(reference)}`;

    // 013Fixes / 25: the price is the Paystack plan's (cached; stored copy
    // or code price if Paystack can't answer).
    const [customer, { prices }] = await Promise.all([
      findOrCreateCustomer({ email: user.email }),
      planPrices(db),
    ]);
    const amountKes = prices[tier];

    // 017Fixes: paid while the red alert is on, the new month starts when this
    // one ends. For a card that means a one-off charge now: with a plan,
    // Paystack would start its monthly cycle today and the days left would be
    // lost. The webhook then starts the card's automatic renewals from the end
    // of the month paid for.
    const currentRef = db.doc('subscription/current');
    const [currentSnap, settings] = await Promise.all([currentRef.get(), readBillingSettings(db)]);
    const renewal = isEarlyRenewal(currentSnap.exists ? currentSnap.data() : null, Date.now(), settings);
    const planCode = isAuto ? planCodeForTier(tier) : null;

    await db.collection('billing').doc('checkouts').collection('items').doc(reference).set({
      reference,
      tier,
      channel,
      renewalMode,
      uid: user.uid,
      customerCode: customer.customer_code,
      amountKes,
      renewal,
      status: 'initialized',
      createdAt: FieldValue.serverTimestamp(),
    });

    // Phase 13 / 05 D4: remember whose subscription this is, so renewal
    // webhooks (which carry no metadata) can still sync the owner's claims.
    // Only onto an existing record — a first purchase gets it from the
    // charge.success webhook's metadata instead.
    if (currentSnap.exists) {
      await currentRef.set({ ownerUid: user.uid }, { merge: true });
    }

    const transaction = await initializeTransaction({
      email: user.email,
      reference,
      callbackUrl,
      channels: isAuto ? [channel] : ['mobile_money'],
      // The amount always goes, for every channel — Paystack requires it even
      // when a plan is supplied, and the plan's price takes precedence
      // (paystack_docs.txt:8014). Card additionally passes the plan, which is
      // what makes Paystack create the recurring subscription; mobile money is
      // a one-off charge at the same price.
      amountKes,
      ...(planCode && !renewal ? { planCode } : {}),
      metadata: {
        uid: user.uid,
        tier,
        renewalMode,
        periodMonths: 1,
      },
    });

    log.info('Checkout initialized', { tier, channel, renewalMode });

    await tryWriteAudit(
      {
        action: AuditAction.SUBSCRIPTION_CREATED,
        actor: user.uid,
        actorRole: user.role,
        target: reference,
        after: { tier, channel, renewalMode, amountKes },
        context: { requestId: log.requestId },
      },
      log
    );

    return {
      authorizationUrl: transaction.authorization_url,
      reference,
      tier,
      renewalMode,
      amountKes,
      // Surfaced so the UI can restate the consequence after payment, per the
      // "told at the moment of choice" requirement.
      autoRenews: isAuto,
    };
  },
});
