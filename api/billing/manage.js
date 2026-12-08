import { createHandler } from '../_lib/handler.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { z, tierSchema } from '../_lib/validate.js';
import { ApiError, badRequest, notFound } from '../_lib/errors.js';
import {
  disableSubscription,
  createSubscription,
  fetchSubscription,
  planCodeForTier,
} from '../_lib/paystack.js';
import { STATUS, publicProjection, toMillis } from '../_lib/subscription.js';
import { setUserClaims } from '../_lib/claims.js';
import { tryWriteAudit, AuditAction } from '../_lib/audit.js';
import { TIER_RANK } from '../_lib/auth.js';
import { invalidatePlanCache } from '../_lib/schoolPlan.js';
import { readBillingSettings } from '../_lib/billingSettings.js';
import { planPrices } from '../_lib/planPrices.js';

/**
 * Cancel, downgrade, and superadmin grant — Phase 03 D8.
 *
 * Upgrades are NOT here: an upgrade takes payment immediately (Q7), so it goes
 * through /api/billing/initialize like any other purchase. Routing a
 * money-taking action through an endpoint called "manage" would make it too
 * easy to forget it charges.
 *
 * Downgrades take effect at currentPeriodEnd (Q6) via `scheduledTierChange`.
 * Data from the lost tier is retained and hidden, never deleted — nothing is
 * destroyed at a tier boundary, ever.
 */

const schema = z
  .object({
    action: z.enum(['cancel', 'resume', 'schedule_downgrade', 'cancel_downgrade', 'grant']),
    tier: tierSchema.optional(),
  })
  .strict();

/**
 * 019Fixes — starts the card's automatic payments again, from the end of the
 * month already paid for. Always a NEW subscription: Paystack refuses to switch
 * a cancelled one back on ("cannot be reactivated"). Throws if it can't.
 * @returns what subscription/current keeps about it
 */
async function renewFromCard(sub, authorization = sub.paystackAuthorizationCode) {
  const startDate = toMillis(sub.currentPeriodEnd);
  if (!sub.paystackCustomerCode || !authorization || !startDate) throw new Error('No saved card to charge.');
  const plan = planCodeForTier(sub.nextTier ?? sub.tier);
  const created = await createSubscription({ customer: sub.paystackCustomerCode, plan, authorization, startDate });
  if (!created?.subscription_code) throw new Error('Paystack gave no subscription.');
  return {
    renewalMode: 'auto',
    paystackSubscriptionCode: created.subscription_code,
    paystackEmailToken: created.email_token ?? null,
    paystackPlanCode: plan,
    paystackAuthorizationCode: authorization,
  };
}

/** Paystack's words for a subscription it will not charge again, and for one it will. */
const STOPPED = new Set(['non-renewing', 'cancelled', 'complete', 'completed']);
const CHARGING = new Set(['active', 'attention']);

const RENEW_BY_HAND = 'Your plan stays as it is, but please renew manually at the end of this period.';

export default createHandler({
  method: 'POST',
  auth: true,
  role: 'teacher',
  schema,
  rateLimit: { bucket: 'billing_manage', limit: 20, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ body, user, log }) => {
    const { action, tier } = body;
    const db = getDb();
    const ref = db.doc('subscription/current');

    const snap = await ref.get();
    const sub = snap.exists ? snap.data() : null;

    // 'grant' is superadmin-only and is the one action that needs no
    // subscription to already exist.
    if (action === 'grant') {
      if (user.role !== 'superadmin') {
        throw badRequest('Only a superadmin can grant a tier without payment.', 'forbidden');
      }
      if (!tier) throw badRequest('A tier is required to grant.');

      const now = Date.now();
      const patch = {
        tier,
        status: STATUS.ACTIVE,
        renewalMode: 'manual',
        grantedBySuperadmin: true,
        currentPeriodStart: new Date(now),
        nextPeriodStart: null, nextTier: null, // 013Fixes / 20: no queued period under a comp
        // Deliberately far out. The cron skips grantedBySuperadmin records
        // entirely, so this date is documentation rather than an expiry.
        currentPeriodEnd: new Date(now + 365 * 24 * 60 * 60 * 1000),
        graceEndsAt: null,
        cancelAtPeriodEnd: false,
        updatedAt: FieldValue.serverTimestamp(),
      };

      await ref.set(patch, { merge: true });
      invalidatePlanCache();
      await db.doc('subscription/public').set(publicProjection({ ...sub, ...patch }, await readBillingSettings(db)), { merge: false });

      await tryWriteAudit(
        {
          action: AuditAction.TIER_GRANTED_BY_SUPERADMIN,
          actor: user.uid,
          actorRole: user.role,
          target: 'subscription/current',
          before: sub ? { tier: sub.tier, status: sub.status } : null,
          after: { tier, status: STATUS.ACTIVE, grantedBySuperadmin: true },
          context: { requestId: log.requestId },
        },
        log
      );

      log.info('Tier granted by superadmin', { tier });
      return { ok: true, tier, status: STATUS.ACTIVE, grantedBySuperadmin: true };
    }

    if (!sub) throw notFound('There is no subscription to manage yet.');

    const before = { status: sub.status, tier: sub.tier, cancelAtPeriodEnd: sub.cancelAtPeriodEnd };

    switch (action) {
      case 'cancel': {
        // Reversible until the period actually ends. The UI states the exact
        // date access stops, so nobody cancels expecting an immediate refund.
        // 019Fixes: with a downgrade waiting, the cheaper subscription is the
        // one still due to be charged (the current one is already off).
        const waiting = sub.scheduledTierChange?.newSubscriptionCode ? sub.scheduledTierChange : null;
        const code = waiting ? waiting.newSubscriptionCode : sub.paystackSubscriptionCode;
        const emailToken = waiting ? waiting.newEmailToken : sub.paystackEmailToken;
        let turnedOff = false;
        if (code && (emailToken || waiting)) {
          try {
            await disableSubscription({ code, token: emailToken });
            turnedOff = true;
          } catch (err) {
            // The waiting one's code goes with the schedule below, so it could
            // never be turned off later: be sure that it is off.
            if (waiting && !STOPPED.has((await fetchSubscription(code))?.status)) throw err;
            // Local cancellation still stands. Better to honour the teacher's
            // intent than to fail on a provider hiccup.
            log.error('Paystack disable failed; cancelling locally', err);
          }
        }

        const patch = {
          cancelAtPeriodEnd: true,
          status: STATUS.CANCELLED,
          ...(waiting ? { scheduledTierChange: null } : {}),
          // Paystack will report it; that must not cancel a plan kept meanwhile.
          ...(turnedOff ? { disabledByApp: FieldValue.arrayUnion(code) } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        };
        await ref.set(patch, { merge: true });
        invalidatePlanCache();
        await db.doc('subscription/public').set(publicProjection({ ...sub, ...patch }, await readBillingSettings(db)), { merge: false });

        await tryWriteAudit(
          {
            action: AuditAction.SUBSCRIPTION_CANCELLED,
            actor: user.uid,
            actorRole: user.role,
            target: 'subscription/current',
            before,
            after: { status: STATUS.CANCELLED, cancelAtPeriodEnd: true },
            context: { requestId: log.requestId },
          },
          log
        );

        return {
          ok: true,
          status: STATUS.CANCELLED,
          accessUntil: toMillis(sub.currentPeriodEnd),
        };
      }

      case 'resume': {
        if (sub.cancelAtPeriodEnd !== true) {
          throw badRequest('This subscription is not scheduled to cancel.');
        }
        const end = toMillis(sub.currentPeriodEnd);
        if (end != null && end <= Date.now()) {
          throw new ApiError(409, 'already_ended', 'Your plan has already ended. Choose a plan below to start again.');
        }

        // 019Fixes: a card school was told it renews, but Paystack never charged
        // it again. Ask Paystack first (nothing changes if it can't answer): if
        // the cancel never reached it, the subscription is still on, and a second
        // one would charge twice.
        const byCard = sub.renewalMode === 'auto' && Boolean(sub.paystackSubscriptionCode) && sub.grantedBySuperadmin !== true;
        const held = byCard ? await fetchSubscription(sub.paystackSubscriptionCode) : null;
        if (byCard && !STOPPED.has(held?.status) && !CHARGING.has(held?.status)) {
          throw new ApiError(502, 'paystack_unclear', 'Could not check with Paystack. Please try again in a moment.');
        }
        const restart = byCard && STOPPED.has(held.status);

        // Kept first, as a plan paid by hand, so a second press starts nothing
        // and a card that can't be set up again gets the usual reminders.
        await db.runTransaction(async (tx) => {
          const current = (await tx.get(ref)).data();
          if (current?.cancelAtPeriodEnd !== true) throw badRequest('This subscription is not scheduled to cancel.');
          tx.set(ref, {
            cancelAtPeriodEnd: false,
            status: STATUS.ACTIVE,
            ...(restart ? { renewalMode: 'manual' } : {}),
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        });

        let manualRenewalNeeded = false;
        if (restart) {
          try {
            const onPaystack = held?.authorization?.reusable === true ? held.authorization.authorization_code : null;
            await ref.set(await renewFromCard(sub, onPaystack ?? sub.paystackAuthorizationCode), { merge: true });
          } catch (err) {
            log.error('Could not start the card payments again', err);
            manualRenewalNeeded = true;
          }
        }
        invalidatePlanCache();
        const after = (await ref.get()).data();
        await db.doc('subscription/public').set(publicProjection(after, await readBillingSettings(db)), { merge: false });

        await tryWriteAudit(
          {
            action: AuditAction.SUBSCRIPTION_CHANGED,
            actor: user.uid,
            actorRole: user.role,
            before,
            after: { status: STATUS.ACTIVE, cancelAtPeriodEnd: false, renewalMode: after.renewalMode ?? null },
            context: { requestId: log.requestId, change: 'resume' },
          },
          log
        );

        return { ok: true, status: STATUS.ACTIVE, manualRenewalNeeded, ...(manualRenewalNeeded ? { note: RENEW_BY_HAND } : {}) };
      }

      case 'schedule_downgrade': {
        if (!tier) throw badRequest('A target tier is required.');

        const currentRank = TIER_RANK[sub.tier] ?? 0;
        const targetRank = TIER_RANK[tier] ?? 0;

        if (targetRank >= currentRank) {
          throw badRequest(
            'That is not a downgrade. Upgrades take effect immediately and are paid for at checkout.',
            'not_a_downgrade'
          );
        }
        if (sub.scheduledTierChange?.tier) {
          throw badRequest(
            'A plan change is already scheduled. Keep your current plan first, then choose again.',
            'already_scheduled'
          );
        }

        const effectiveAt = sub.currentPeriodEnd ?? null;
        const schedule = { tier, effectiveAt };

        /*
         * Phase 13 / 05 D1 — a CARD downgrade really changes the plan.
         *
         * Before, this only wrote `scheduledTierChange`; Paystack kept billing
         * the old, higher plan, and the renewal webhook then set the LOWER tier
         * (validated: charged KES 9,999 for Gold, landed as Bronze). Now:
         *
         *   1. create the cheaper subscription, first debit at period end;
         *   2. disable the current one (already paid to period end, so access
         *      continues);
         *   3. if (2) fails, disable what (1) created — there is never a moment
         *      with two live subscriptions that both charge.
         *
         * `paystackSubscriptionCode` keeps pointing at the paid one until the
         * cheaper plan's first charge arrives (webhook).
         */
        const card = sub.renewalMode === 'auto'
          && sub.paystackSubscriptionCode && sub.paystackEmailToken
          && sub.paystackAuthorizationCode && sub.paystackCustomerCode;

        if (card) {
          const created = await createSubscription({
            customer: sub.paystackCustomerCode,
            plan: planCodeForTier(tier),
            authorization: sub.paystackAuthorizationCode,
            startDate: toMillis(effectiveAt) ?? Date.now(),
          });

          try {
            await disableSubscription({ code: sub.paystackSubscriptionCode, token: sub.paystackEmailToken });
          } catch (err) {
            log.error('Could not disable the current subscription; rolling back the new one', err);
            try {
              await disableSubscription({ code: created.subscription_code, token: created.email_token });
            } catch (rollbackErr) {
              log.error('Rollback of the new subscription ALSO failed', rollbackErr);
              await tryWriteAudit(
                { action: AuditAction.SUBSCRIPTION_CHANGED, actor: user.uid, actorRole: user.role,
                  target: 'subscription/current',
                  after: { orphanedSubscription: created.subscription_code, reason: 'downgrade_rollback_failed' },
                  context: { requestId: log.requestId, needsManualAction: true } },
                log
              );
            }
            throw err;
          }

          schedule.newSubscriptionCode = created.subscription_code;
          schedule.newEmailToken = created.email_token ?? null;
          schedule.previousSubscriptionCode = sub.paystackSubscriptionCode;
          schedule.previousEmailToken = sub.paystackEmailToken;
        }

        const patch = {
          scheduledTierChange: schedule,
          // 013Fixes / 39: the current subscription was just turned off by the
          // app (it runs to the period end); Paystack's disable event for it
          // must not cancel the school.
          ...(schedule.previousSubscriptionCode ? { disabledByApp: FieldValue.arrayUnion(schedule.previousSubscriptionCode) } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        };
        await ref.set(patch, { merge: true });
        invalidatePlanCache();
        await db.doc('subscription/public').set(publicProjection({ ...sub, ...patch }, await readBillingSettings(db)), { merge: false });

        await tryWriteAudit(
          {
            action: AuditAction.SUBSCRIPTION_CHANGED,
            actor: user.uid,
            actorRole: user.role,
            before,
            after: { scheduledTier: tier, effectiveAt: toMillis(effectiveAt), paystackPlanSwitched: Boolean(card) },
            context: { requestId: log.requestId, change: 'downgrade_scheduled' },
          },
          log
        );

        return {
          ok: true,
          scheduledTier: tier,
          effectiveAt: toMillis(effectiveAt),
          // Reassurance that matters: a downgrade must never read as data loss.
          note: 'Your data from the higher tier is kept and hidden, and comes back if you upgrade again.',
          newPriceKes: (await planPrices(db)).prices[tier],
        };
      }

      // Phase 13 / 05 D3 — undo a scheduled downgrade before it takes effect.
      case 'cancel_downgrade': {
        const scheduled = sub.scheduledTierChange;
        if (!scheduled?.tier) throw badRequest('No plan change is scheduled.', 'nothing_scheduled');

        let manualRenewalNeeded = false;
        let renewals = {};

        if (scheduled.newSubscriptionCode) {
          try {
            await disableSubscription({ code: scheduled.newSubscriptionCode, token: scheduled.newEmailToken });
          } catch (err) {
            log.error('Could not disable the scheduled replacement subscription', err);
            await tryWriteAudit(
              { action: AuditAction.SUBSCRIPTION_CHANGED, actor: user.uid, actorRole: user.role,
                target: 'subscription/current',
                after: { subscription: scheduled.newSubscriptionCode, disabled: false, reason: 'undo_disable_failed' },
                context: { requestId: log.requestId, needsManualAction: true } },
              log
            );
            throw err;
          }

          try {
            renewals = await renewFromCard(sub);
          } catch (err) {
            // The cheaper plan is off, but the original could not be started
            // again: no automatic renewal at period end. The teacher is told
            // plainly and the case is flagged for a human.
            log.error('Could not start the original subscription again', err);
            manualRenewalNeeded = true;
            await tryWriteAudit(
              { action: AuditAction.SUBSCRIPTION_CHANGED, actor: user.uid, actorRole: user.role,
                target: 'subscription/current',
                after: { subscription: scheduled.previousSubscriptionCode, enabled: false, reason: 'undo_enable_failed' },
                context: { requestId: log.requestId, needsManualAction: true } },
              log
            );
          }
        }

        const patch = {
          scheduledTierChange: null,
          ...(manualRenewalNeeded ? { renewalMode: 'manual' } : renewals),
          updatedAt: FieldValue.serverTimestamp(),
        };
        await ref.set(patch, { merge: true });
        invalidatePlanCache();
        await db.doc('subscription/public').set(publicProjection({ ...sub, ...patch }, await readBillingSettings(db)), { merge: false });

        await tryWriteAudit(
          {
            action: AuditAction.SUBSCRIPTION_CHANGED,
            actor: user.uid,
            actorRole: user.role,
            before: { ...before, scheduledTier: scheduled.tier },
            after: { scheduledTier: null, manualRenewalNeeded },
            context: { requestId: log.requestId, change: 'downgrade_cancelled' },
          },
          log
        );

        return {
          ok: true,
          tier: sub.tier,
          manualRenewalNeeded,
          ...(manualRenewalNeeded
            ? { note: RENEW_BY_HAND }
            : {}),
        };
      }

      default:
        throw badRequest('Unknown action.');
    }
  },
});
