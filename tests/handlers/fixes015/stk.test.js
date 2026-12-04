import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, setFlags, resetFakes,
  externalCalls, fakes, SAFARICOM_IP, mpesaOnline, drainWaitUntil,
} from '../_worker.js';

/**
 * 015Fixes / 06 — Pay now payments in the register (ruling 7). A successful
 * real payment records its Safaricom receipt code as spent for the student
 * (`stk:<session>:<phone>`), after the ledger posting; also when a late
 * callback fills the receipt in. It never refuses (the money has moved): a
 * code someone else already holds is listed under Refused payments (Dismiss
 * only). Demo payments and the superadmin's test push are never recorded.
 */

const P = (n) => `+2547156${String(10000 + n).padStart(5, '0')}`;
let db; let gold; let teacher; let admin;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  gold = await userWithClaims('fx015-stk-gold', teacherClaims.gold);
  teacher = gold;
  admin = await userWithClaims('fx015-stk-admin', teacherClaims.superadmin);
});

const flagsOn = (extra = {}) => setFlags(db, { 'payments.daraja': true, 'fees.enabled': true, 'payments.oneUsePerMpesa': true, ...extra });

beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  (await import('../../../api/_lib/sessions.js')).__resetSessionCache();
  (await import('../../../api/_lib/daraja.js')).__resetCallbackSecretCache?.();
  await flagsOn();
  await mpesaOnline(db);
  await db.doc('subscription/current').set({ tier: 'gold', status: 'active' });
  (await import('../../../api/_lib/publicBootstrap.js')).invalidateBootstrap();
  await call('/api/sessions/manage', { token: gold, body: { action: 'bootstrap' } });
});

async function seedPayer(phone, balance, over = {}) {
  await db.doc(`sessions/morning/students/${phone}`).set({
    studentName: 'Payer Wanjiku', parentPhone: phone, class: 'Grade 8', subjects: 'Mathematics', receiptMessage: 'Paid cash at registration',
    registeredAt: new Date(), session: 'morning', blocked: true, approvalStatus: 'approved', receiptStatus: 'approved', feeBalance: balance, ...over,
  });
  await db.doc(`fees/accounts/items/morning__${phone}`).set({ phone, session: 'morning', balance });
}
const lastStk = () => externalCalls.filter((c) => /stkpush\/v1\/processrequest/.test(c.url)).at(-1);
const cbPath = () => new URL(lastStk().body.CallBackURL).pathname;
function callbackBody(checkoutRequestId, amount, receipt) {
  return { Body: { stkCallback: {
    MerchantRequestID: 'm', CheckoutRequestID: checkoutRequestId, ResultCode: 0, ResultDesc: 'ok',
    CallbackMetadata: { Item: [
      { Name: 'Amount', Value: amount },
      ...(receipt ? [{ Name: 'MpesaReceiptNumber', Value: receipt }] : []),
      { Name: 'PhoneNumber', Value: 254700000000 },
    ] },
  } } };
}
async function pay(phone, amount, receipt) {
  const init = await call('/api/payments/initiate', { body: { session: 'morning', phone } });
  expect(init.status, JSON.stringify(init.body)).toBe(200);
  const id = init.body.checkoutRequestId;
  const cb = await call(cbPath(), { ip: SAFARICOM_IP, body: callbackBody(id, amount, receipt) });
  expect(cb.status).toBe(200);
  return id;
}
const code = async (key) => (await db.doc(`mpesaCodes/${key}`).get()).data() ?? null;
const payments = async (phone) => (await db.collection(`fees/accounts/items/morning__${phone}/ledger`).get()).docs.filter((d) => d.data().type === 'payment');
const refusals = async () => (await db.collection('mpesaRefusals').get()).docs.map((d) => d.data());

describe('a Pay now payment', () => {
  it('records its receipt code as spent; pasting its message afterwards is refused', async () => {
    await seedPayer(P(1), 1500);
    const id = await pay(P(1), 1500, 'UKS1A2B3C4');
    expect(await code('UKS1A2B3C4')).toMatchObject({
      code: 'UKS1A2B3C4', holders: [`morning/${P(1)}`],
      uses: { [`stk:morning:${P(1)}`]: { kind: 'stk', session: 'morning', phone: P(1), state: 'spent', receiptId: id } },
    });
    expect(await code('UKS1A2B3C4')).not.toHaveProperty(['allowed', `morning/${P(1)}`]);

    // Someone else pastes that payment's message to register: refused.
    await db.doc('sessions/morning').set({ classes: ['Grade 8'] }, { merge: true });
    const reg = await call('/api/student/register', {
      body: { session: 'morning', phone: P(2), studentName: 'Other Child', class: 'Grade 8', subjects: ['Mathematics'], receiptMessage: 'UKS1A2B3C4 Confirmed. Ksh1,500.00 sent' },
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(409);
    expect(reg.body.error.code).toBe('mpesa_used');
  });

  it('a callback delivered twice changes nothing more', async () => {
    await seedPayer(P(3), 900);
    const id = await pay(P(3), 900, 'UKS3A2B3C4');
    const before = await code('UKS3A2B3C4');
    expect((await call(cbPath(), { ip: SAFARICOM_IP, body: callbackBody(id, 900, 'UKS3A2B3C4') })).status).toBe(200);
    expect(await code('UKS3A2B3C4')).toEqual(before);
  });

  it('a code someone else already used: the payment still posts, the code is recorded, and it is listed (Dismiss only)', async () => {
    await db.doc('mpesaCodes/UKS4A2B3C4').set({
      code: 'UKS4A2B3C4', holders: [`morning/${P(9)}`], allowed: {}, shared: false,
      uses: { [`reg:morning:${P(9)}`]: { kind: 'reg', session: 'morning', phone: P(9), state: 'pending', at: new Date() } },
    });
    await db.doc(`sessions/morning/students/${P(9)}`).set({ studentName: 'First Holder', class: 'Grade 8', parentPhone: P(9), session: 'morning', registeredAt: new Date() });
    await seedPayer(P(4), 700);
    await pay(P(4), 700, 'UKS4A2B3C4');
    await drainWaitUntil();
    expect(await payments(P(4))).toHaveLength(1);
    const doc = await code('UKS4A2B3C4');
    expect(doc.uses[`stk:morning:${P(4)}`]).toMatchObject({ state: 'spent' });
    expect(doc.allowed[`morning/${P(4)}`]).toBeUndefined();
    expect(await refusals()).toEqual([expect.objectContaining({ kind: 'stk', session: 'morning', phone: P(4), code: 'UKS4A2B3C4', submission: null, status: 'open' })]);
    const list = await call('/api/students/mpesa', { token: teacher, body: { action: 'list' } });
    expect(list.body.refusals).toEqual([expect.objectContaining({ kind: 'stk', canAccept: false, heldBy: 'First Holder, Grade 8, Morning Session' })]);
  });

  it('a late callback filling the receipt in records it', async () => {
    await seedPayer(P(5), 800);
    const init = await call('/api/payments/initiate', { body: { session: 'morning', phone: P(5) } });
    const id = init.body.checkoutRequestId;
    await db.doc(`mpesa/transactions/items/${id}`).set({ initiatedAt: new Date(Date.now() - 10 * 60_000) }, { merge: true });
    fakes.daraja.queryResultCode = '0';
    expect((await call('/api/cron/mpesaReconcile', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, body: {} })).status).toBe(200);
    expect(await code('UKS5A2B3C4')).toBeNull();
    expect((await call(cbPath(), { ip: SAFARICOM_IP, body: callbackBody(id, 800, 'UKS5A2B3C4') })).status).toBe(200);
    expect((await code('UKS5A2B3C4')).uses[`stk:morning:${P(5)}`]).toMatchObject({ state: 'spent', receiptId: id });
  });

  it('switch off: nothing written', async () => {
    await flagsOn({ 'payments.oneUsePerMpesa': false });
    await seedPayer(P(6), 600);
    await pay(P(6), 600, 'UKS6A2B3C4');
    expect(await payments(P(6))).toHaveLength(1);
    expect(await code('UKS6A2B3C4')).toBeNull();
  });
});

describe('never recorded', () => {
  it('a Demo payment', async () => {
    expect((await call('/api/admin/daraja', { token: admin, body: { action: 'setMode', mode: 'demo' } })).status).toBe(200);
    await seedPayer(P(7), 500);
    const init = await call('/api/payments/initiate', { body: { session: 'morning', phone: P(7) } });
    expect(init.status, JSON.stringify(init.body)).toBe(200);
    const id = init.body.checkoutRequestId;
    expect((await db.doc(`mpesa/demo/items/${id}`).get()).exists).toBe(true);
    expect((await call(cbPath(), { ip: SAFARICOM_IP, body: callbackBody(id, 500, 'UKS7A2B3C4') })).status).toBe(200);
    expect(await code('UKS7A2B3C4')).toBeNull();
  });
});
