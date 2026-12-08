import { toMs } from './planEnd';

/**
 * 017Fixes — when a school can renew. The red alert and the billing page's
 * Renew, Switch and Upgrade buttons use this ONE rule, so the alert can never
 * send someone to a page with nothing to press. Pure.
 */

/** @returns {{ open: boolean, deadline: number|null }} open: the red alert is on (dismissed or not) */
export function renewalState({ billingEnabled, inGrace, graceEndsAt, endsAt, countdownFrom }, now) {
  const deadline = endsAt ?? graceEndsAt ?? null;
  const inWindow = countdownFrom != null && deadline != null && now >= countdownFrom && now <= deadline;
  return { deadline, open: Boolean(billingEnabled) && deadline != null && (Boolean(inGrace) || inWindow) };
}

/**
 * When a month paid for now would start, if not at once: the end of the
 * current one (the server's paidWindow, api/_lib/subscription.js). null: at once.
 */
export function nextMonthStart(subscription, now) {
  if (!subscription) return null;
  const end = {
    active: toMs(subscription.currentPeriodEnd),
    cancelled: toMs(subscription.currentPeriodEnd),
    trialing: toMs(subscription.trialEndsAt) ?? toMs(subscription.currentPeriodEnd),
  }[subscription.status] ?? null;
  return end != null && end > now ? end : null;
}

/** A month paid for early and waiting to start, or null. */
export function paidAhead(subscription, now) {
  const from = toMs(subscription?.nextPeriodStart);
  const to = toMs(subscription?.currentPeriodEnd);
  if (from == null || to == null || from <= now) return null;
  return { from, to, tier: subscription.nextTier ?? subscription.tier ?? null };
}

/** "Wednesday, 9 December 2026", by Nairobi's calendar. */
export function longDay(ms) {
  return new Date(ms).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' });
}
