import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore,
  setFlags, externalCalls, fakes, resetFakes,
} from '../_worker.js';
import { addCalendarMonth } from '../../../api/_lib/subscription.js';

/**
 * 017Fixes — paying while the red alert is on (the owner: "if it was to expire
 * on Wednesday and I renew on Monday, the cycle just adds on top from
 * Wednesday"). M-Pesa or card, renewing, switching or upgrading: the new month
 * starts when the current one ends. Each test goes through the real checkout,
 * then Paystack's webhook.
 */

const OWNER = 'fx017-owner';
const D = 86_400_000;
let db; let token; let END;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  token = await userWithClaims(OWNER, teacherClaims.gold, { email: 'owner017@harness.example' });
});

beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  await setFlags(db, { 'billing.enabled': true });
  await db.doc(`users/${OWNER}`).set({ role: 'teacher', email: 'owner017@harness.example' });
  END = Date.now() + 1.5 * D; // inside the 48-hour alert
});

const seed = (over = {}) => db.doc('subscription/current').set({
  status: 'active', tier: 'silver', renewalMode: 'manual', ownerUid: OWNER, currentPeriodStart: new Date(END - 30 * D), currentPeriodEnd: new Date(END), ...over,
});
const sub = async () => (await db.doc('subscription/current').get()).data();
const pub = async () => (await db.doc('subscription/public').get()).data();
const ms = (t) => t?.toMillis?.() ?? null;
const paystack = (path) => externalCalls.filter((c) => c.url.startsWith('https://api.paystack.co') && new URL(c.url).pathname === path);

async function webhook(event) {
  const raw = JSON.stringify(event);
  const sig = createHmac('sha512', process.env.PAYSTACK_SECRET_KEY_TEST).update(raw).digest('hex');
  return call('/api/billing/webhook', { body: raw, headers: { 'x-paystack-signature': sig } });
}
let seq = 17_000;
const id = () => { seq += 1; return seq; };

/** Through our checkout, then Paystack's charge for it (its own metadata echoed back). */
async function pay(tier, channel, { reusable = channel === 'card' } = {}) {
  const res = await call('/api/billing/initialize', { token, body: { tier, channel } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const started = paystack('/transaction/initialize').at(-1).body;
  const hook = await webhook({
    id: id(), event: 'charge.success',
    data: {
      id: id(), reference: res.body.reference, amount: started.amount, channel, metadata: started.metadata,
      customer: { customer_code: 'CUS_owner' }, plan: started.plan ? { plan_code: started.plan } : {},
      authorization: { reusable, authorization_code: 'AUTH_new' },
    },
  });
  expect(hook.status).toBe(200);
  return { started, reference: res.body.reference };
}

describe('while the red alert is on', () => {
  it('M-Pesa renewal: the new month starts at the old end, and the school is told both dates', async () => {
    await seed();
    const { reference } = await pay('silver', 'mobile_money');
    const s = await sub();
    expect(s).toMatchObject({ status: 'active', tier: 'silver', nextTier: 'silver', renewalMode: 'manual' });
    expect(ms(s.nextPeriodStart)).toBe(END);
    expect(ms(s.currentPeriodEnd)).toBe(addCalendarMonth(END));
    const p = await pub();
    expect(ms(p.nextPeriodStart)).toBe(END);
    expect(p.nextTier).toBe('silver');
    expect(p.countdownFrom).toBeGreaterThan(Date.now()); // the red alert is off
    const record = (await call('/api/billing/payments', { token, body: {} })).body.items.find((x) => x.id === `paystack_${reference}`);
    expect(record).toMatchObject({ tier: 'silver', periodFrom: END, periodTo: addCalendarMonth(END) });
  });

  it.each([['bronze'], ['gold']])('M-Pesa for another plan (%s): today\'s plan runs to its end, then the one paid for', async (tier) => {
    await seed();
    await pay(tier, 'mobile_money');
    const s = await sub();
    expect(s).toMatchObject({ tier: 'silver', nextTier: tier });
    expect(ms(s.nextPeriodStart)).toBe(END);
  });

  it('a plan chosen at renewal replaces a scheduled downgrade, and never cuts the current plan short', async () => {
    await seed({ tier: 'gold', scheduledTierChange: { tier: 'silver', effectiveAt: new Date(END) } });
    await pay('silver', 'mobile_money');
    expect(await sub()).toMatchObject({ tier: 'gold', nextTier: 'silver', scheduledTierChange: null });
  });

  it('card: charged once now with no plan (Paystack would start today), then renews itself from the new end', async () => {
    await seed({ status: 'trialing', trialEndsAt: new Date(END) });
    const { started } = await pay('gold', 'card');
    expect(started).toMatchObject({ channels: ['card'] });
    expect(started.plan).toBeUndefined();
    const created = paystack('/subscription');
    expect(created).toHaveLength(1);
    expect(created[0].body).toMatchObject({ customer: 'CUS_owner', plan: 'PLN_gold', authorization: 'AUTH_new' });
    expect(Date.parse(created[0].body.start_date)).toBe(addCalendarMonth(END));
    let s = await sub();
    expect(s).toMatchObject({ status: 'trialing', nextTier: 'gold', renewalMode: 'auto' });
    expect(s.paystackSubscriptionCode).toMatch(/^SUB_fake_/);

    // Paystack's own news of that subscription changes no dates and turns nothing off.
    await webhook({ id: id(), event: 'subscription.create', data: { subscription_code: s.paystackSubscriptionCode, email_token: 't', customer: { customer_code: 'CUS_owner' }, plan: { plan_code: 'PLN_gold' }, next_payment_date: new Date(Date.now() + 5 * D).toISOString() } });
    s = await sub();
    expect(s.status).toBe('trialing');
    expect(ms(s.nextPeriodStart)).toBe(END);
    expect(ms(s.currentPeriodEnd)).toBe(addCalendarMonth(END));
    expect(paystack('/subscription/disable')).toHaveLength(0);
  });

  it('card, but Paystack won\'t set up the renewals: the month is kept, it renews by hand, and it is flagged', async () => {
    await seed();
    fakes.paystack.fail = { '/subscription': 400 };
    await pay('silver', 'card');
    const s = await sub();
    expect(s).toMatchObject({ status: 'active', renewalMode: 'manual', nextTier: 'silver' });
    expect(ms(s.currentPeriodEnd)).toBe(addCalendarMonth(END));
    expect((await db.collection('audit').where('context.needsManualAction', '==', true).get()).size).toBe(1);
  });

  it('a failed card, paid by M-Pesa: the old card subscription is turned off and its news doesn\'t cancel the school', async () => {
    await seed({ renewalMode: 'auto', paymentFailedAt: new Date(Date.now() - D), paystackCustomerCode: 'CUS_owner', paystackSubscriptionCode: 'SUB_old', paystackEmailToken: 'tok_old' });
    await pay('silver', 'mobile_money');
    expect(paystack('/subscription/disable').map((c) => c.body.code)).toEqual(['SUB_old']);
    await webhook({ id: id(), event: 'subscription.disable', data: { subscription_code: 'SUB_old', customer: { customer_code: 'CUS_owner' } } });
    expect(await sub()).toMatchObject({ status: 'active', cancelAtPeriodEnd: false, renewalMode: 'manual' });
  });

  it('when the old month ends, the sweep moves the school into the month it paid for', async () => {
    await seed();
    await pay('gold', 'mobile_money');
    await db.doc('subscription/current').set({ nextPeriodStart: new Date(Date.now() - 1000) }, { merge: true });
    await call('/api/cron/subscriptionSweep', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, body: {} });
    expect(await sub()).toMatchObject({ status: 'active', tier: 'gold', nextPeriodStart: null, nextTier: null });
  });
});

describe('otherwise, as before', () => {
  it('a locked school\'s card payment uses the plan and starts now', async () => {
    await seed({ status: 'locked', currentPeriodEnd: new Date(Date.now() - D) });
    const { started } = await pay('silver', 'card');
    expect(started.plan).toBe('PLN_silver');
    const s = await sub();
    expect(s).toMatchObject({ status: 'active', nextPeriodStart: null });
    expect(paystack('/subscription')).toHaveLength(0);
  });

  it('before the alert, a card upgrade uses the plan and starts now', async () => {
    END = Date.now() + 20 * D;
    await seed();
    const { started } = await pay('gold', 'card');
    expect(started.plan).toBe('PLN_gold');
    expect(await sub()).toMatchObject({ tier: 'gold', nextPeriodStart: null });
  });
});
