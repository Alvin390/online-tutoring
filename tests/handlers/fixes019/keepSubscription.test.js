import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, setFlags, externalCalls, fakes, resetFakes,
} from '../_worker.js';

/**
 * 019Fixes — "Keep my subscription" after cancelling. Paystack never switches a
 * cancelled subscription back on ("cannot be reactivated", seen in test mode
 * 2026-12-08), and the app only changed its own records: the school was told it
 * renews, was never charged, and locked at the period end. Keeping it now starts
 * a new subscription on the saved card, first charged when the paid month ends.
 */

const OWNER = 'fx019-keep';
const D = 86_400_000;
const END = Date.now() + 12 * D;
let db; let token;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  token = await userWithClaims(OWNER, teacherClaims.gold, { email: 'keep019@harness.example' });
});
beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  await setFlags(db, { 'billing.enabled': true });
  await db.doc(`users/${OWNER}`).set({ role: 'teacher', email: 'keep019@harness.example' });
});

const seed = (over = {}) => db.doc('subscription/current').set({
  status: 'active', tier: 'gold', renewalMode: 'auto', ownerUid: OWNER, currentPeriodStart: new Date(END - 30 * D), currentPeriodEnd: new Date(END),
  paystackCustomerCode: 'CUS_owner', paystackSubscriptionCode: 'SUB_old', paystackEmailToken: 'tok_old', paystackAuthorizationCode: 'AUTH_card', paystackPlanCode: 'PLN_gold', ...over,
});
const CANCELLED = { status: 'cancelled', cancelAtPeriodEnd: true };
const sub = async () => (await db.doc('subscription/current').get()).data();
const manage = (action, extra = {}) => call('/api/billing/manage', { token, body: { action, ...extra } });
const posts = (path) => externalCalls.filter((c) => c.url.startsWith('https://api.paystack.co') && c.method === 'POST' && new URL(c.url).pathname === path);

describe('Keep my subscription', () => {
  it('a card school, cancelled here: a new subscription takes the next payment when the paid month ends', async () => {
    await seed();
    fakes.paystack.subscriptions.SUB_old = { status: 'active' };
    expect((await manage('cancel')).status).toBe(200);
    fakes.paystack.subscriptions.SUB_old = { status: 'non-renewing' };
    const res = await manage('resume');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.manualRenewalNeeded).toBe(false);
    const made = posts('/subscription');
    expect(made).toHaveLength(1);
    expect(made[0].body).toMatchObject({ customer: 'CUS_owner', plan: 'PLN_gold', authorization: 'AUTH_card' });
    expect(Date.parse(made[0].body.start_date)).toBe(END);
    const s = await sub();
    expect(s).toMatchObject({ status: 'active', cancelAtPeriodEnd: false, renewalMode: 'auto', paystackPlanCode: 'PLN_gold' });
    expect(s.paystackSubscriptionCode).toMatch(/^SUB_fake_/);
    expect(s.paystackEmailToken).toMatch(/^tok_\d/);
    expect(s.currentPeriodEnd.toMillis()).toBe(END);
    expect((await db.doc('subscription/public').get()).data()).toMatchObject({ renews: true, cancelAtPeriodEnd: false });
  });

  it('uses the card Paystack holds now, if it was changed', async () => {
    await seed(CANCELLED);
    fakes.paystack.subscriptions.SUB_old = { status: 'non-renewing', authorization: { authorization_code: 'AUTH_newer', channel: 'card', reusable: true, last4: '5559', exp_month: '03', exp_year: '2031', brand: 'mastercard' } };
    await manage('resume');
    expect(posts('/subscription')[0].body.authorization).toBe('AUTH_newer');
  });

  it('a month already paid ahead on another plan: renews on that plan', async () => {
    await seed({ ...CANCELLED, nextTier: 'bronze', nextPeriodStart: new Date(END - 5 * D) });
    fakes.paystack.subscriptions.SUB_old = { status: 'non-renewing' };
    await manage('resume');
    expect(posts('/subscription')[0].body.plan).toBe('PLN_bronze');
  });

  it('if Paystack never got the cancel, it is still on: no second subscription to charge twice', async () => {
    await seed(CANCELLED);
    fakes.paystack.subscriptions.SUB_old = { status: 'active' };
    expect((await manage('resume')).status).toBe(200);
    expect(posts('/subscription')).toHaveLength(0);
    expect(await sub()).toMatchObject({ status: 'active', renewalMode: 'auto', paystackSubscriptionCode: 'SUB_old', cancelAtPeriodEnd: false });
  });

  it('pressed twice at once: one subscription', async () => {
    await seed(CANCELLED);
    fakes.paystack.subscriptions.SUB_old = { status: 'non-renewing' };
    await Promise.all([manage('resume'), manage('resume')]);
    expect(posts('/subscription')).toHaveLength(1);
  });

  it('if the card can\'t be set up again: the plan is kept, and the teacher is told to pay by hand', async () => {
    await seed(CANCELLED);
    fakes.paystack.subscriptions.SUB_old = { status: 'non-renewing' };

    await db.doc('subscription/current').set({ paystackAuthorizationCode: null }, { merge: true });
    const res = await manage('resume');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ manualRenewalNeeded: true });
    const s = await sub();
    expect(s).toMatchObject({ status: 'active', cancelAtPeriodEnd: false, renewalMode: 'manual' });
    expect((await db.doc('subscription/public').get()).data()).toMatchObject({ renews: false, countdownFrom: END - 48 * 3_600_000 });
  });

  it.each([[500], [429], [404]])('Paystack not telling us whether the old one is off (%i): nothing changes, nothing is started', async (status) => {
    await seed(CANCELLED);
    fakes.paystack.fail = { '/subscription/SUB_old': status };
    expect((await manage('resume')).status).toBeGreaterThanOrEqual(400);
    expect(posts('/subscription')).toHaveLength(0);
    expect(await sub()).toMatchObject({ ...CANCELLED, renewalMode: 'auto' });
  });

  it('Paystack news of the cancel, arriving after the plan was kept, does not cancel it again', async () => {
    await seed();
    await manage('cancel');
    // Kept, but the new subscription's code is not saved yet.
    await db.doc('subscription/current').set({ status: 'active', cancelAtPeriodEnd: false }, { merge: true });
    const raw = JSON.stringify({ id: 190_500, event: 'subscription.not_renew', data: { domain: 'test', subscription_code: 'SUB_old', customer: { customer_code: 'CUS_owner' } } });
    const sig = createHmac('sha512', process.env.PAYSTACK_SECRET_KEY_TEST).update(raw).digest('hex');
    await call('/api/billing/webhook', { body: raw, headers: { 'x-paystack-signature': sig } });
    expect(await sub()).toMatchObject({ status: 'active', cancelAtPeriodEnd: false });
  });

  it('an M-Pesa school: no Paystack at all', async () => {
    await seed({ ...CANCELLED, renewalMode: 'manual', paystackSubscriptionCode: null });
    const res = await manage('resume');
    expect(res.body).toMatchObject({ ok: true, manualRenewalNeeded: false });
    expect(posts('/subscription')).toHaveLength(0);
    expect(await sub()).toMatchObject({ status: 'active', cancelAtPeriodEnd: false });
  });

  it('too late, the month has ended: says to renew, and starts nothing', async () => {
    await seed({ ...CANCELLED, status: 'expired', currentPeriodEnd: new Date(Date.now() - D) });
    expect((await manage('resume')).status).toBe(409);
    expect(posts('/subscription')).toHaveLength(0);
    expect((await sub()).status).toBe('expired');
  });
});

describe('cancelling with a downgrade waiting', () => {
  const WAITING = { tier: 'bronze', newSubscriptionCode: 'SUB_next', newEmailToken: 'tok_next', previousSubscriptionCode: 'SUB_old', previousEmailToken: 'tok_old' };

  it('if Paystack does not turn it off, the school is not told it is cancelled: it would still be charged', async () => {
    await seed({ scheduledTierChange: WAITING });
    fakes.paystack.subscriptions.SUB_next = { status: 'active' };
    fakes.paystack.fail = { '/subscription/disable': 400 };
    expect((await manage('cancel')).status).toBeGreaterThanOrEqual(400);
    expect(await sub()).toMatchObject({ status: 'active', scheduledTierChange: WAITING });
  });

  it('if it was already off, the cancel goes through', async () => {
    await seed({ scheduledTierChange: WAITING });
    fakes.paystack.subscriptions.SUB_next = { status: 'non-renewing' };
    fakes.paystack.fail = { '/subscription/disable': 400 };
    expect((await manage('cancel')).status).toBe(200);
    expect(await sub()).toMatchObject({ ...CANCELLED, scheduledTierChange: null });
  });

  it('turns off the subscription that would have been charged, then can be kept', async () => {
    await seed({ scheduledTierChange: { tier: 'bronze', newSubscriptionCode: 'SUB_next', newEmailToken: 'tok_next', previousSubscriptionCode: 'SUB_old', previousEmailToken: 'tok_old' } });
    await manage('cancel');
    expect(posts('/subscription/disable').map((c) => c.body)).toContainEqual({ code: 'SUB_next', token: 'tok_next' });
    expect(await sub()).toMatchObject({ ...CANCELLED, scheduledTierChange: null });
    fakes.paystack.subscriptions.SUB_old = { status: 'non-renewing' };
    await manage('resume');
    expect(posts('/subscription')[0].body.plan).toBe('PLN_gold');
  });
});

describe('"Keep Gold instead" of a waiting downgrade', () => {
  const waiting = { tier: 'bronze', newSubscriptionCode: 'SUB_next', newEmailToken: 'tok_next', previousSubscriptionCode: 'SUB_old', previousEmailToken: 'tok_old' };

  it('turns the cheaper one off and starts Gold again from the period end', async () => {
    await seed({ scheduledTierChange: waiting });
    const res = await manage('cancel_downgrade');
    expect(res.body).toMatchObject({ ok: true, manualRenewalNeeded: false });
    expect(posts('/subscription/disable').map((c) => c.body.code)).toEqual(['SUB_next']);
    expect(posts('/subscription')[0].body).toMatchObject({ plan: 'PLN_gold', authorization: 'AUTH_card' });
    const s = await sub();
    expect(s).toMatchObject({ renewalMode: 'auto', scheduledTierChange: null, tier: 'gold' });
    expect(s.paystackSubscriptionCode).toMatch(/^SUB_fake_/);
  });
});
