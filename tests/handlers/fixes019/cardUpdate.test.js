import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, setFlags, externalCalls, fakes, resetFakes, drainWaitUntil,
} from '../_worker.js';

/**
 * 019Fixes — a school that pays by card sees which card it is and changes it on
 * Paystack's own page. Card numbers never come near us; the card page's link is
 * a key to the subscription, so it goes to the teacher and nowhere else.
 */

const OWNER = 'fx019-owner';
const D = 86_400_000;
const END = Date.now() + 20 * D;
let db; let token;

/** The authorization as Paystack's API really sends it. */
const VISA = { authorization_code: 'AUTH_visa', bin: '408408', last4: '4081', exp_month: '12', exp_year: '2030', channel: 'card', card_type: 'visa ', bank: 'TEST BANK', country_code: 'KE', brand: 'visa', reusable: true, signature: 'SIG_1', account_name: null };
const MASTER = { ...VISA, authorization_code: 'AUTH_master', last4: '5559', exp_month: '03', exp_year: '2031', card_type: 'mastercard debit', brand: 'mastercard', signature: 'SIG_2' };
const MPESA = { authorization_code: 'AUTH_mpesa', last4: 'X123', exp_month: '12', exp_year: '9999', channel: 'mobile_money', brand: 'M-PESA', reusable: false };
const visaCard = { brand: 'visa', last4: '4081', expMonth: 12, expYear: 2030 };
const masterCard = { brand: 'mastercard', last4: '5559', expMonth: 3, expYear: 2031 };

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  token = await userWithClaims(OWNER, teacherClaims.gold, { email: 'owner019@harness.example' });
});
beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  await setFlags(db, { 'billing.enabled': true });
  await db.doc(`users/${OWNER}`).set({ role: 'teacher', email: 'owner019@harness.example' });
});

const seed = (over = {}) => db.doc('subscription/current').set({
  status: 'active', tier: 'gold', renewalMode: 'auto', ownerUid: OWNER, currentPeriodStart: new Date(END - 30 * D), currentPeriodEnd: new Date(END),
  paystackCustomerCode: 'CUS_owner', paystackSubscriptionCode: 'SUB_live', paystackEmailToken: 'tok', paystackAuthorizationCode: 'AUTH_old', ...over,
});
const sub = async () => (await db.doc('subscription/current').get()).data();
const pub = async () => (await db.doc('subscription/public').get()).data();
const card = (action, as = token) => call('/api/billing/card', { token: as, body: { action } });
const asked = (path) => externalCalls.filter((c) => c.url.startsWith('https://api.paystack.co') && new URL(c.url).pathname === path);

let seq = 19_000;
async function webhook(event, data) {
  seq += 1;
  const raw = JSON.stringify({ id: seq, event, data: { domain: 'test', ...data } });
  const sig = createHmac('sha512', process.env.PAYSTACK_SECRET_KEY_TEST).update(raw).digest('hex');
  const res = await call('/api/billing/webhook', { body: raw, headers: { 'x-paystack-signature': sig } });
  expect(res.status).toBe(200);
  expect(res.body.deferred).toBeUndefined();
  return res;
}

describe('the card shown', () => {
  it('is the one Paystack holds now, and nothing else about it reaches the teacher', async () => {
    await seed();
    fakes.paystack.subscriptions.SUB_live = { status: 'active', authorization: VISA };
    const res = await card('refresh');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.card).toEqual(visaCard);
    expect((await pub()).card).toEqual(visaCard);
    expect(JSON.stringify([res.body, await pub()])).not.toMatch(/AUTH_|SIG_|408408|TEST BANK|SUB_/);
  });

  it('after a change, the new card is shown, and is the one a later downgrade charges', async () => {
    await seed({ card: visaCard });
    fakes.paystack.subscriptions.SUB_live = { status: 'active', authorization: MASTER };
    expect((await card('refresh')).body.card).toEqual(masterCard);
    expect(await sub()).toMatchObject({ card: masterCard, paystackAuthorizationCode: 'AUTH_master' });
    const res = await call('/api/billing/manage', { token, body: { action: 'schedule_downgrade', tier: 'bronze' } });
    expect(res.status).toBe(200);
    expect(asked('/subscription')[0].body.authorization).toBe('AUTH_master');
  });

  it('with a downgrade waiting, is the card of the subscription that will be charged', async () => {
    await seed({ scheduledTierChange: { tier: 'bronze', newSubscriptionCode: 'SUB_next', newEmailToken: 't2', previousSubscriptionCode: 'SUB_live' } });
    fakes.paystack.subscriptions.SUB_live = { status: 'cancelled', authorization: VISA };
    fakes.paystack.subscriptions.SUB_next = { status: 'active', authorization: MASTER };
    expect((await card('refresh')).body.card).toEqual(masterCard);
    expect((await card('change')).body.url).toContain('/SUB_nextx');
  });

  it('Paystack not answering leaves the card we know alone', async () => {
    await seed({ card: visaCard });
    fakes.paystack.fail = { '/subscription/SUB_live': 500 };
    expect((await card('refresh')).status).toBe(502);
    expect((await sub()).card).toEqual(visaCard);
  });
});

describe('Change card', () => {
  it('gives the teacher Paystack\'s page, and keeps no copy of the link', async () => {
    await seed();
    fakes.paystack.subscriptions.SUB_live = { status: 'active', authorization: VISA };
    const res = await card('change');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.url).toBe('https://paystack.com/manage/subscriptions/SUB_livex?subscription_token=fake.token.here');
    await drainWaitUntil();
    const stored = JSON.stringify([await sub(), await pub() ?? null, (await db.collection('audit').get()).docs.map((d) => d.data())]);
    expect(stored).not.toContain('fake.token');
  });

  it('says so plainly when Paystack has no page for it', async () => {
    await seed();
    fakes.paystack.subscriptions.SUB_live = { status: 'cancelled', authorization: VISA };
    const res = await card('change');
    expect(res.status).toBe(409);
    expect(res.body.error.message).not.toMatch(/status: cancelled/);
  });

  it.each([
    ['M-Pesa', { renewalMode: 'manual' }],
    ['a gift', { grantedBySuperadmin: true }],
    ['cancelled', { status: 'cancelled', cancelAtPeriodEnd: true }],
    ['locked (a renewal takes a new card)', { status: 'locked' }],
    ['no subscription at Paystack', { paystackSubscriptionCode: null }],
  ])('is not offered: %s', async (_n, over) => {
    await seed({ card: visaCard, ...over });
    expect((await card('refresh')).body).toEqual({ card: null, canChangeCard: false });
    expect((await card('change')).status).toBe(409);
    expect(externalCalls.filter((c) => c.url.includes('paystack'))).toHaveLength(0);
  });

  it('needs a teacher', async () => {
    await seed();
    expect((await card('change', null)).status).toBe(401);
  });
});

describe('Paystack\'s events keep the card up to date', () => {
  it.each([
    ['a renewal charge', 'charge.success', { reference: 'r1', amount: 999900, channel: 'card', plan: { plan_code: 'PLN_gold' }, customer: { customer_code: 'CUS_owner' }, authorization: MASTER }],
    ['the invoice three days before', 'invoice.create', { subscription: { subscription_code: 'SUB_live' }, customer: { customer_code: 'CUS_owner' }, authorization: MASTER }],
    ['a new card subscription', 'subscription.create', { subscription_code: 'SUB_new', email_token: 't', customer: { customer_code: 'CUS_owner' }, plan: { plan_code: 'PLN_gold' }, next_payment_date: new Date(END).toISOString(), authorization: MASTER }],
  ])('%s', async (_n, event, data) => {
    await seed({ card: visaCard });
    await webhook(event, data);
    expect(await sub()).toMatchObject({ card: masterCard, paystackAuthorizationCode: 'AUTH_master' });
    expect((await pub()).card).toEqual(masterCard);
  });

  it('an invoice for some other subscription of the same customer changes nothing about the card', async () => {
    await seed({ card: visaCard });
    await webhook('invoice.create', { subscription: { subscription_code: 'SUB_other' }, customer: { customer_code: 'CUS_owner' }, authorization: MASTER });
    expect((await sub()).card).toEqual(visaCard);
  });

  it('paying by M-Pesa is not a card', async () => {
    await seed();
    await db.doc('billing/checkouts/items/ref_mpesa').set({ customerCode: 'CUS_owner', amountKes: 9999, renewalMode: 'manual' });
    await webhook('charge.success', { reference: 'ref_mpesa', amount: 999900, channel: 'mobile_money', metadata: { uid: OWNER, tier: 'gold', renewalMode: 'manual' }, customer: { customer_code: 'CUS_owner' }, authorization: MPESA });
    expect((await sub()).card ?? null).toBeNull();
    expect((await pub())).toMatchObject({ card: null, canChangeCard: false });
  });
});

describe('the small charge Paystack makes to check a new card', () => {
  it.each([['with the plan on it', { plan: { plan_code: 'PLN_gold' } }], ['with this teacher on it', { metadata: { uid: OWNER } }], ['bare', {}]])('is never a month\'s payment: %s', async (_n, extra) => {
    await seed({ paymentFailedAt: new Date() });
    const before = await sub();
    await webhook('charge.success', { reference: 'T_check', amount: 1000, channel: 'card', customer: { customer_code: 'CUS_owner' }, authorization: MASTER, ...extra });
    const after = await sub();
    for (const k of ['status', 'tier', 'currentPeriodStart', 'currentPeriodEnd', 'paymentFailedAt', 'lastPaymentAt', 'renewalMode']) expect(after[k], k).toEqual(before[k]);
    expect((await db.collection('billing/payments/items').get()).size).toBe(0);
  });
});

describe('the hourly sweep', () => {
  const sweep = () => call('/api/cron/subscriptionSweep', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, body: {} });

  it('finds the card of a school already paying by card', async () => {
    await seed();
    fakes.paystack.subscriptions.SUB_live = { status: 'active', authorization: VISA };
    expect((await sweep()).status).toBe(200);
    expect((await pub())).toMatchObject({ card: visaCard, canChangeCard: true });
    await sweep();
    expect(asked('/subscription/SUB_live')).toHaveLength(1); // once, not every hour
  });

  it('carries on when Paystack does not answer', async () => {
    await seed();
    fakes.paystack.fail = { '/subscription/SUB_live': 500 };
    expect((await sweep()).status).toBe(200);
  });

  it('asks nothing for a school that does not pay by card', async () => {
    await seed({ renewalMode: 'manual' });
    await sweep();
    expect(asked('/subscription/SUB_live')).toHaveLength(0);
  });
});
