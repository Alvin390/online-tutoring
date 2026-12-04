import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, getTestDb, clearFirestore, setFlags, userWithClaims, teacherClaims, resetFakes,
} from '../_worker.js';

/**
 * 015Fixes / 04 — approval is the final check (owner ruling 7). Approving
 * marks the message's use spent, BEFORE any payment is recorded; a code
 * another student holds is refused with who holds it and the ledger is
 * untouched, unless the teacher approves anyway (allowed). A receipt from
 * before the switch is claimed at approval. Approving twice posts once.
 * In bulk, a refused student is skipped ('mpesaUsed') and the rest go on.
 */

const P = (n) => `+2547153${String(10000 + n).padStart(5, '0')}`;
const MSG = (code) => `${code} Confirmed. Ksh2,000.00 sent to FOCUS TUITION on 2/12/26 at 6:15 PM.`;
let db; let gold;

const seed = (n, extra = {}) => db.doc(`sessions/morning/students/${P(n)}`).set({
  studentName: `Student ${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[n % 26]}`, parentPhone: P(n), class: 'Form 3', subjects: 'English',
  receiptMessage: 'Paid cash at registration', registeredAt: new Date('2026-10-01T06:00:00Z'), session: 'morning',
  blocked: true, blockReason: 'Unpaid fees', approvalStatus: 'approved', receiptStatus: 'approved', feeBalance: 0, ...extra,
});
const owe = (n, amount) => call('/api/fees/post', { token: gold, body: { session: 'morning', phone: P(n), type: 'invoice', amount } });
const pay = (n, code) => call('/api/student/receipt', { body: { session: 'morning', phone: P(n), receiptMessage: MSG(code) } });
const approve = (n, extra = {}) => call('/api/fees/approveReceipt', { token: gold, body: { session: 'morning', phone: P(n), ...extra } });
const bulk = (...ns) => call('/api/students/bulk', { token: gold, body: { action: 'approveReceipts', items: ns.map((n) => ({ session: 'morning', phone: P(n) })) } });
const student = async (n) => (await db.doc(`sessions/morning/students/${P(n)}`).get()).data();
const payments = async (n) => (await db.collection(`fees/accounts/items/morning__${P(n)}/ledger`).where('type', '==', 'payment').get()).docs.map((d) => d.data());
const code = async (key) => (await db.doc(`mpesaCodes/${key}`).get()).data() ?? null;
const setSwitch = (on) => setFlags(db, { 'auth.legacyStudentRead': true, 'fees.enabled': true, 'payments.oneUsePerMpesa': on });

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  gold = await userWithClaims('fx015-approve-gold', teacherClaims.gold);
});

beforeEach(async () => {
  await clearFirestore();
  (await import('../../../api/_lib/sessions.js')).__resetSessionCache();
  resetFakes();
  await setSwitch(true);
  await db.doc('subscription/current').set({ tier: 'gold', status: 'active' });
  await db.doc('sessions/morning').set({ slug: 'morning', name: 'Morning', active: true, classes: ['Form 3'] });
});

/** Two students pasted one message before the switch (nothing in the register). */
async function sharedBeforeTheSwitch() {
  await setSwitch(false);
  await seed(1); await seed(2);
  await owe(1, 2000); await owe(2, 2000);
  expect((await pay(1, 'UKP1A2B3C4')).status).toBe(200);
  expect((await pay(2, 'UKP1A2B3C4')).status).toBe(200);
  await setSwitch(true);
}

describe('single approval', () => {
  it('a receipt from before the switch is claimed and spent at approval', async () => {
    await setSwitch(false);
    await seed(3); await owe(3, 2000);
    await pay(3, 'UKP9Z8Y7X6');
    await setSwitch(true);
    const res = await approve(3, { payment: 'full' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const use = (await code('UKP9Z8Y7X6')).uses[`fee:morning:${P(3)}`];
    expect(use).toMatchObject({ kind: 'fee', state: 'spent' });
    expect(use.receiptId).toMatch(/^receipt_/);
  });

  it('held by another student: refused with who holds it; the ledger untouched', async () => {
    await sharedBeforeTheSwitch();
    expect((await approve(1, { payment: 'full' })).status).toBe(200);
    const res = await approve(2, { payment: 'full' });
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'mpesa_used', message: `This M-Pesa message is already used by Student B, Form 3, Morning.` });
    expect(await payments(2)).toEqual([]);
    expect((await student(2)).receiptStatus).toBe('pending');
  });

  it('"Approve anyway" approves, records the payment and allows the code', async () => {
    await sharedBeforeTheSwitch();
    await approve(1, { payment: 'full' });
    const res = await approve(2, { payment: 'full', allowShared: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await payments(2)).toHaveLength(1);
    expect((await code('UKP1A2B3C4')).allowed[`morning/${P(2)}`]).toMatchObject({ by: 'fx015-approve-gold' });
  });

  it('approving twice posts once', async () => {
    await seed(4); await owe(4, 2000);
    await pay(4, 'UKP5F6G7H8');
    expect((await approve(4, { payment: 'full' })).status).toBe(200);
    const again = await approve(4, { amount: 2000, reference: 'UKP5F6G7H8' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await payments(4)).toHaveLength(1);
  });

  it('approved, then pasted again for the next payment: refused', async () => {
    await seed(5); await owe(5, 2000);
    await pay(5, 'UKP1A2B3C4');
    expect((await approve(5, { payment: 'full' })).status).toBe(200);
    await db.doc(`sessions/morning/students/${P(5)}`).set({ blocked: true, blockReason: 'Unpaid fees', blockedAt: new Date() }, { merge: true });
    const res = await pay(5, 'UKP1A2B3C4');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('mpesa_used');
  });

  it('a message with no code is approved as before, nothing claimed', async () => {
    await seed(6); await owe(6, 2000);
    await call('/api/student/receipt', { body: { session: 'morning', phone: P(6), receiptMessage: 'I paid cash to the teacher on Monday' } });
    expect((await approve(6, { payment: 'full' })).status).toBe(200);
    expect((await db.collection('mpesaCodes').get()).size).toBe(0);
  });
});

describe('bulk approval', () => {
  it('a student whose code is held is skipped (mpesaUsed); the rest approved', async () => {
    await sharedBeforeTheSwitch();
    await seed(7); await owe(7, 2000); await pay(7, 'UKP7Q7Q7Q7');
    const res = await bulk(1, 2, 7);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.skipped).toEqual({ mpesaUsed: 1 });
    expect(res.body.done).toBe(2);
    expect(await payments(1)).toHaveLength(1);
    expect(await payments(2)).toEqual([]);
    expect(await payments(7)).toHaveLength(1);
    expect((await student(2)).receiptStatus).toBe('pending');
  });
});

describe('switch off', () => {
  it('today: both shared receipts are approved, nothing written to the register', async () => {
    await sharedBeforeTheSwitch();
    await setSwitch(false);
    expect((await approve(1, { payment: 'full' })).status).toBe(200);
    expect((await approve(2, { payment: 'full' })).status).toBe(200);
    expect((await db.collection('mpesaCodes').get()).size).toBe(0);
  });
});
