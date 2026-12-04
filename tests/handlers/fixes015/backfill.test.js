import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, userWithClaims, getTestDb, clearFirestore, setFlags, resetFakes,
} from '../_worker.js';

/**
 * 015Fixes / 07 — the backfill (rulings 5 and 11) and Shared before.
 * Seed: the same phone in both sessions with one message; two phones with
 * one message plus a third's waiting receipt; no code; an approved fee
 * receipt (its ledger reference = the record's message); a ledger payment
 * with another code; a Pay now payment; a staff record.
 */

const P = (n) => `+2547157${String(10000 + n).padStart(5, '0')}`;
const MSG = (code) => `${code} Confirmed. Ksh1,500.00 sent to FOCUS TUITION.`;
const DAY = (d) => new Date(Date.UTC(2026, 10, d, 9));
let db; let teacher; let backfill;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  teacher = await userWithClaims('fx015-backfill-teacher', { role: 'teacher' });
  backfill = await import('../../../api/_lib/mpesaBackfill.js');
});

const student = (session, phone, over) => db.doc(`sessions/${session}/students/${phone}`).set({
  studentName: 'Student', class: 'Form 3', subjects: 'English, Kiswahili, Mathematics', parentPhone: phone, session,
  blocked: false, approvalStatus: 'approved', receiptStatus: 'approved', feeBalance: 0, rejectionCount: 1, ...over,
});
const payment = (session, phone, id, reference, at) => db.doc(`fees/accounts/items/${session}__${phone}/ledger/${id}`)
  .set({ type: 'payment', amount: -1500, method: 'mpesa', reference, occurredAt: at });

beforeEach(async () => {
  await clearFirestore();
  (await import('../../../api/_lib/sessions.js')).__resetSessionCache();
  resetFakes();
  await setFlags(db, { 'auth.legacyStudentRead': true, 'fees.enabled': true, 'registration.requireApproval': true, 'payments.oneUsePerMpesa': true });
  await db.doc('subscription/current').set({ tier: 'gold', status: 'active' });
  await db.doc('sessions/evening').set({ slug: 'evening', name: 'Evening', active: true, classes: ['Form 3'] });
  await db.doc('sessions/morning').set({ slug: 'morning', name: 'Morning', active: true, classes: ['Form 3'] });

  // A: the same phone, both sessions, one message.
  await student('evening', P(1), { studentName: 'Amani Wanjiru', receiptMessage: MSG('UKA1A2B3C4'), registeredAt: DAY(2) });
  await student('morning', P(1), { studentName: 'Amani Wanjiru', receiptMessage: MSG('UKA1A2B3C4'), registeredAt: DAY(3) });
  // B: two phones, one message; a third sent it as a waiting fee receipt.
  await student('evening', P(2), { studentName: 'Baraka Otieno', receiptMessage: MSG('UKB1A2B3C4'), registeredAt: DAY(4) });
  await student('evening', P(3), { studentName: 'Chebet Njeri', receiptMessage: MSG('UKB1A2B3C4'), registeredAt: DAY(5), approvalStatus: 'pending', receiptStatus: 'pending' });
  await student('evening', P(9), { studentName: 'Imani Mutua', receiptMessage: 'Paid cash', registeredAt: DAY(1), blocked: true, pendingReceipt: MSG('UKB1A2B3C4'), receiptStatus: 'pending', receiptSubmittedAt: DAY(6) });
  // C: no code.
  await student('evening', P(4), { studentName: 'Daudi Kamau', receiptMessage: 'I paid cash to the teacher', registeredAt: DAY(1) });
  // D: an approved fee receipt (copied into receiptMessage; the ledger has its code).
  await student('evening', P(5), { studentName: 'Eshe Mwangi', receiptMessage: MSG('UKD1A2B3C4'), registeredAt: DAY(1) });
  await payment('evening', P(5), 'receipt_d', 'UKD1A2B3C4', DAY(8));
  // F: a ledger payment with another code than the message.
  await student('evening', P(6), { studentName: 'Faraji Odhiambo', receiptMessage: MSG('UKF1A2B3C4'), registeredAt: DAY(1) });
  await payment('evening', P(6), 'manual_f', 'UKG1A2B3C4', DAY(9));
  // G: a Pay now payment (its ledger posting mpesa_* is not counted twice).
  await student('morning', P(7), { studentName: 'Gathoni Wairimu', receiptMessage: 'Paid cash', registeredAt: DAY(1) });
  await db.doc('mpesa/transactions/items/ws_CO_1').set({ status: 'success', mpesaReceipt: 'UKS1A2B3C4', session: 'morning', phone: P(7), completedAt: DAY(10) });
  await payment('morning', P(7), 'mpesa_ws_CO_1', 'UKS1A2B3C4', DAY(10));
  // A staff record with a code.
  await student('morning', P(8), { studentName: 'Hawa Teacher', staff: true, receiptMessage: MSG('UKH1A2B3C4'), registeredAt: DAY(1) });
  for (const [s, p] of [['evening', P(5)], ['evening', P(6)], ['morning', P(7)]]) {
    await db.doc(`fees/accounts/items/${s}__${p}`).set({ session: s, phone: p, balance: 0 });
  }
});

const code = async (key) => (await db.doc(`mpesaCodes/${key}`).get()).data() ?? null;
const run = async () => {
  const plan = await backfill.planBackfill(db, { now: DAY(20) });
  return { plan, applied: await backfill.applyBackfill(db, plan.codes) };
};
const mpesa = (body) => call('/api/students/mpesa', { token: teacher, body });

describe('the backfill', () => {
  it('a dry run writes nothing and gives the counts', async () => {
    const { counts } = await backfill.planBackfill(db, { now: DAY(20) });
    expect((await db.collection('mpesaCodes').get()).size).toBe(0);
    expect(counts).toMatchObject({
      records: 10, staff: 1, staffWithCode: 1, noCode: 3, reg: 6, regSpent: 5, feePending: 1, feeSpent: 2, stk: 1,
      ledgerPayments: 3, ledgerWithCode: 2, codes: 7, shared: 2, sharedHolders: 5,
      sharedSamePhoneBothSessions: 1, sharedDifferentPhones: 1, sharedInvolvesStaff: 0,
    });
  });

  it('applies each use as it happened; shared codes allowed for every holder', async () => {
    await run();
    expect(await code('UKA1A2B3C4')).toMatchObject({
      shared: true, holders: [`evening/${P(1)}`, `morning/${P(1)}`],
      uses: { [`reg:evening:${P(1)}`]: { state: 'spent' }, [`reg:morning:${P(1)}`]: { state: 'spent' } },
      allowed: { [`evening/${P(1)}`]: { by: 'backfill' }, [`morning/${P(1)}`]: { by: 'backfill' } },
    });
    const b = await code('UKB1A2B3C4');
    expect(b.holders.sort()).toEqual([`evening/${P(2)}`, `evening/${P(3)}`, `evening/${P(9)}`].sort());
    expect(b.uses[`reg:evening:${P(3)}`].state).toBe('pending');
    expect(b.uses[`fee:evening:${P(9)}`]).toMatchObject({ kind: 'fee', state: 'pending' });
    expect(b.uses[`reg:evening:${P(2)}`].at.toMillis()).toBe(DAY(4).getTime());
    expect(await code('UKD1A2B3C4')).toMatchObject({
      shared: false, allowed: {}, uses: { [`fee:evening:${P(5)}`]: { state: 'spent', receiptId: 'backfill:receipt_d' } },
    });
    expect(Object.keys((await code('UKD1A2B3C4')).uses)).toEqual([`fee:evening:${P(5)}`]);
    expect((await code('UKF1A2B3C4')).uses[`reg:evening:${P(6)}`]).toBeTruthy();
    expect((await code('UKG1A2B3C4')).uses[`fee:evening:${P(6)}`]).toMatchObject({ state: 'spent', receiptId: 'backfill:manual_f' });
    expect(await code('UKS1A2B3C4')).toMatchObject({ uses: { [`stk:morning:${P(7)}`]: { state: 'spent', receiptId: 'ws_CO_1' } } });
    expect(Object.keys((await code('UKS1A2B3C4')).uses)).toHaveLength(1);
    expect(await code('UKH1A2B3C4')).toBeTruthy();
  });

  it('a rerun writes nothing more, and keeps what the switch claimed since', async () => {
    await run();
    // Since the switch went on: a third student allowed by the teacher, and the waiting receipt approved.
    const b = await code('UKB1A2B3C4');
    await db.doc('mpesaCodes/UKB1A2B3C4').set({
      ...b,
      uses: { ...b.uses, [`fee:evening:${P(9)}`]: { ...b.uses[`fee:evening:${P(9)}`], state: 'spent', receiptId: 'receipt_x' } },
      reviewed: { [`evening/${P(2)}`]: { decision: 'keep', by: 't' } },
    });
    const again = await run();
    expect(again.applied).toEqual({ written: 0, unchanged: 7 });
    const after = await code('UKB1A2B3C4');
    expect(after.uses[`fee:evening:${P(9)}`]).toMatchObject({ state: 'spent', receiptId: 'receipt_x' });
    expect(after.reviewed[`evening/${P(2)}`]).toMatchObject({ decision: 'keep' });
  });
});

describe('Shared before', () => {
  it('lists each shared code with its students; Refuse only for a registration', async () => {
    await run();
    const res = await mpesa({ action: 'shared' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.codes.map((c) => c.code)).toEqual(['UKA1A2B3C4', 'UKB1A2B3C4']);
    const b = res.body.codes[1];
    expect(b.students.find((s) => s.phone === P(3))).toMatchObject({ name: 'Chebet Njeri', class: 'Form 3', sessionName: 'Evening', kinds: ['reg'], canRefuse: true, registeredAt: DAY(5).getTime() });
    expect(b.students.find((s) => s.phone === P(9))).toMatchObject({ kinds: ['fee'], canRefuse: false });
    const refuseFee = await mpesa({ action: 'refuse', key: 'UKB1A2B3C4', session: 'evening', phone: P(9) });
    expect(refuseFee.status).toBe(409);
    expect(refuseFee.body.error.code).toBe('cannot_accept');
  });

  it('Keep: reviewed and still allowed; the code goes once every student is reviewed', async () => {
    await run();
    expect((await mpesa({ action: 'keep', key: 'UKA1A2B3C4', session: 'evening', phone: P(1) })).status).toBe(200);
    expect((await mpesa({ action: 'keep', key: 'UKA1A2B3C4', session: 'morning', phone: P(1) })).status).toBe(200);
    const a = await code('UKA1A2B3C4');
    expect(a.allowed[`evening/${P(1)}`]).toBeTruthy();
    expect(a.reviewed[`morning/${P(1)}`]).toMatchObject({ decision: 'keep', by: 'fx015-backfill-teacher' });
    expect((await mpesa({ action: 'shared' })).body.codes.map((c) => c.code)).toEqual(['UKB1A2B3C4']);
    expect((await db.collection('audit').where('action', '==', 'mpesa.shared_kept').get()).size).toBe(2);
  });

  it('Refuse: back to rejected in the student words, no strike; the same message is refused, their own goes through', async () => {
    await run();
    expect((await mpesa({ action: 'refuse', key: 'UKB1A2B3C4', session: 'evening', phone: P(2) })).status).toBe(200);
    const r = (await db.doc(`sessions/evening/students/${P(2)}`).get()).data();
    expect(r).toMatchObject({
      approvalStatus: 'rejected', rejectedBy: 'fx015-backfill-teacher', rejectionCount: 1,
      rejectionReason: 'This M-Pesa message has already been used. Paste the message for your own payment, or ask your teacher.',
    });
    expect(r.resubmitBlockedUntil).toBeUndefined();
    const b = await code('UKB1A2B3C4');
    expect(b.uses[`reg:evening:${P(2)}`]).toBeUndefined();
    expect(b.allowed[`evening/${P(2)}`]).toBeUndefined();
    expect(b.holders).not.toContain(`evening/${P(2)}`);

    const resubmit = (receiptMessage) => call('/api/student/resubmit', {
      body: { session: 'evening', phone: P(2), studentName: 'Baraka Otieno', class: 'Form 3', subjects: ['English', 'Kiswahili', 'Mathematics'], receiptMessage },
    });
    const same = await resubmit(MSG('UKB1A2B3C4'));
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe('mpesa_used');
    const own = await resubmit(MSG('UKB9Z8Y7X6'));
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect((await db.doc(`sessions/evening/students/${P(2)}`).get()).data().approvalStatus).toBe('pending');
  });
});
