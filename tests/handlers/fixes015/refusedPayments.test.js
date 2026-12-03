import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, userWithClaims, getTestDb, clearFirestore, setFlags, resetFakes, drainWaitUntil,
} from '../_worker.js';

/**
 * 015Fixes / 05 — Refused payments (owner rulings 1 and 10). A refused
 * registration, resubmit or fee receipt is kept with what the student sent;
 * the teacher's Accept puts it through as if it had never been refused (a
 * registration lands in Approvals, a fee receipt in Receipt to review) and
 * allows the code for that student. Dismiss closes it. "Keep both" on a
 * duplicate pair allows their shared code for both.
 */

const P = (n) => `+2547154${String(10000 + n).padStart(5, '0')}`;
const MSG = (code) => `${code} Confirmed. Ksh1,500.00 sent to FOCUS TUITION on 1/12/26 at 7:02 PM.`;
const NAMES = { 1: 'Amani Wanjiru', 2: 'Baraka Otieno', 3: 'Chebet Njeri', 4: 'Daudi Kamau', 5: 'Eshe Mwangi', 6: 'Faraji Odhiambo' };
let db; let teacher; let issueTicket;

const register = (n, receiptMessage, extra = {}) => call('/api/student/register', {
  body: { session: 'evening', phone: P(n), studentName: NAMES[n], class: 'Form 3', subjects: ['English', 'Kiswahili', 'Mathematics'], receiptMessage, ...extra },
});
const mpesa = (body, token = teacher) => call('/api/students/mpesa', { token, body });
const record = async (n) => (await db.doc(`sessions/evening/students/${P(n)}`).get()).data() ?? null;
const code = async (key) => (await db.doc(`mpesaCodes/${key}`).get()).data() ?? null;
const setSwitch = (extra = {}) => setFlags(db, { 'auth.legacyStudentRead': true, 'fees.enabled': true, 'payments.oneUsePerMpesa': true, ...extra });

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  teacher = await userWithClaims('fx015-refused-teacher', { role: 'teacher' });
  ({ issueTicket } = await import('../../../api/_lib/verifyTicket.js'));
});

beforeEach(async () => {
  await clearFirestore();
  (await import('../../../api/_lib/sessions.js')).__resetSessionCache();
  resetFakes();
  await setSwitch();
  await db.doc('subscription/current').set({ tier: 'gold', status: 'active' });
  await db.doc('sessions/evening').set({ slug: 'evening', name: 'Evening', active: true, classes: ['Form 3'] });
});

async function refusedRegistration() {
  expect((await register(1, MSG('UKR1A2B3C4'))).status).toBe(200);
  expect((await register(2, MSG('UKR1A2B3C4'))).status).toBe(409);
  await drainWaitUntil();
}

describe('the list', () => {
  it('shows the refused student, what they tried, and who holds it', async () => {
    await refusedRegistration();
    const res = await mpesa({ action: 'list' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.refusals).toEqual([expect.objectContaining({
      kind: 'reg', action: 'register', session: 'evening', sessionName: 'Evening', phone: P(2),
      name: 'Baraka Otieno', class: 'Form 3', code: 'UKR1A2B3C4', heldBy: 'Amani Wanjiru, Form 3, Evening',
      canAccept: true, tries: 1,
    })]);
  });

  it('is for the teacher only', async () => {
    expect((await call('/api/students/mpesa', { body: { action: 'list' } })).status).toBe(401);
  });
});

describe('Accept', () => {
  it('a refused registration lands in Approvals, the code allowed for them; the row goes', async () => {
    await refusedRegistration();
    const [row] = (await mpesa({ action: 'list' })).body.refusals;
    const res = await mpesa({ action: 'accept', id: row.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await record(2)).toMatchObject({
      studentName: 'Baraka Otieno', class: 'Form 3', subjects: 'English, Kiswahili, Mathematics', receiptMessage: MSG('UKR1A2B3C4'),
      approvalStatus: 'pending', receiptStatus: 'pending', blocked: false, feeBalance: 0, parentPhone: P(2), session: 'evening',
    });
    const doc = await code('UKR1A2B3C4');
    expect(doc.holders).toEqual([`evening/${P(1)}`, `evening/${P(2)}`]);
    expect(doc.allowed[`evening/${P(2)}`]).toMatchObject({ by: 'fx015-refused-teacher' });
    // A sibling (another name) sharing the payment just accepted: not held.
    expect((await record(2)).duplicateHold).toBeUndefined();
    expect((await mpesa({ action: 'list' })).body.refusals).toEqual([]);
    const audit = (await db.collection('audit').where('action', '==', 'mpesa.refusal_accepted').get()).size;
    expect(audit).toBe(1);
  });

  it('the same student again under another number (same name and class): accepted, but held as a duplicate', async () => {
    expect((await register(1, MSG('UKR1A2B3C4'))).status).toBe(200);
    const again = await call('/api/student/register', {
      body: { session: 'evening', phone: P(6), studentName: NAMES[1], class: 'Form 3', subjects: ['English', 'Kiswahili', 'Mathematics'], receiptMessage: MSG('UKR1A2B3C4') },
    });
    expect(again.status).toBe(409);
    await drainWaitUntil();
    const [row] = (await mpesa({ action: 'list' })).body.refusals;
    expect((await mpesa({ action: 'accept', id: row.id })).status).toBe(200);
    expect(await record(6)).toMatchObject({ studentName: NAMES[1], duplicateHold: true, duplicateOf: P(1) });
  });

  it('admission numbers on: the accepted registration is given a number and confirmed', async () => {
    await setSwitch({ 'checkin.admissionNumbers': true });
    expect((await register(1, MSG('UKR1A2B3C4'), { ticket: issueTicket({ session: 'evening', phone: P(1) }) })).status).toBe(200);
    expect((await register(3, MSG('UKR1A2B3C4'), { ticket: issueTicket({ session: 'evening', phone: P(3) }) })).status).toBe(409);
    await drainWaitUntil();
    const [row] = (await mpesa({ action: 'list' })).body.refusals;
    expect((await mpesa({ action: 'accept', id: row.id })).status).toBe(200);
    const r = await record(3);
    expect(r.admissionNumber).toMatch(/^\d{4}$/);
    expect(r.phoneVerifiedAt).toBeTruthy();
    expect(r.numberGivenAt).toBeTruthy();
  });

  it('a refused fee receipt becomes the receipt to review', async () => {
    await register(1, MSG('UKR1A2B3C4'));
    await register(4, 'Paid cash at registration');
    await db.doc(`sessions/evening/students/${P(4)}`).set({ approvalStatus: 'approved', blocked: true, blockReason: 'Unpaid fees', blockedAt: new Date() }, { merge: true });
    expect((await call('/api/student/receipt', { body: { session: 'evening', phone: P(4), receiptMessage: MSG('UKR1A2B3C4') } })).status).toBe(409);
    await drainWaitUntil();
    const [row] = (await mpesa({ action: 'list' })).body.refusals;
    expect(row).toMatchObject({ kind: 'fee', action: 'fee', name: 'Daudi Kamau' });
    expect((await mpesa({ action: 'accept', id: row.id })).status).toBe(200);
    expect(await record(4)).toMatchObject({ pendingReceipt: MSG('UKR1A2B3C4'), receiptStatus: 'pending' });
    expect((await code('UKR1A2B3C4')).uses[`fee:evening:${P(4)}`]).toMatchObject({ state: 'pending' });
  });

  it('a refused fee receipt for a student unblocked since: answered in words, nothing written', async () => {
    await register(1, MSG('UKR1A2B3C4'));
    await register(4, 'Paid cash at registration');
    await db.doc(`sessions/evening/students/${P(4)}`).set({ approvalStatus: 'approved', blocked: true, blockReason: 'Unpaid fees', blockedAt: new Date() }, { merge: true });
    expect((await call('/api/student/receipt', { body: { session: 'evening', phone: P(4), receiptMessage: MSG('UKR1A2B3C4') } })).status).toBe(409);
    await drainWaitUntil();
    await db.doc(`sessions/evening/students/${P(4)}`).set({ blocked: false }, { merge: true });
    const [row] = (await mpesa({ action: 'list' })).body.refusals;
    const res = await mpesa({ action: 'accept', id: row.id });
    expect(res.body.error).toEqual({ code: 'cannot_accept', message: 'Daudi Kamau is no longer blocked. Nothing to accept: dismiss this.' });
    expect((await record(4)).pendingReceipt).toBeUndefined();
    expect((await code('UKR1A2B3C4')).uses[`fee:evening:${P(4)}`]).toBeUndefined();
  });

  it('a refused resubmit is applied while the registration is still rejected', async () => {
    await register(1, MSG('UKR1A2B3C4'));
    await register(5, MSG('UKR5F6G7H8'));
    await db.doc(`sessions/evening/students/${P(5)}`).set({ approvalStatus: 'rejected', rejectionReason: 'Wrong receipt' }, { merge: true });
    const resubmit = await call('/api/student/resubmit', {
      body: { session: 'evening', phone: P(5), studentName: NAMES[5], class: 'Form 3', subjects: ['English', 'Kiswahili', 'Mathematics'], receiptMessage: MSG('UKR1A2B3C4') },
    });
    expect(resubmit.status).toBe(409);
    await drainWaitUntil();
    const [row] = (await mpesa({ action: 'list' })).body.refusals;
    expect((await mpesa({ action: 'accept', id: row.id })).status).toBe(200);
    expect(await record(5)).toMatchObject({ approvalStatus: 'pending', receiptMessage: MSG('UKR1A2B3C4'), rejectionReason: null });
    expect(await code('UKR5F6G7H8')).toBeNull();
  });

  it('a registration that can no longer go through (the number registered since) is answered in words; the row stays', async () => {
    await refusedRegistration();
    await register(2, MSG('UKR9Z8Y7X6'));
    const [row] = (await mpesa({ action: 'list' })).body.refusals;
    const res = await mpesa({ action: 'accept', id: row.id });
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'cannot_accept', message: 'Baraka Otieno has registered since, with another message. Nothing to accept: dismiss this.' });
    expect((await mpesa({ action: 'list' })).body.refusals).toHaveLength(1);
  });
});

describe('Dismiss', () => {
  it('closes the row; a new try by the student opens it again', async () => {
    await refusedRegistration();
    const [row] = (await mpesa({ action: 'list' })).body.refusals;
    expect((await mpesa({ action: 'dismiss', id: row.id })).status).toBe(200);
    expect((await mpesa({ action: 'list' })).body.refusals).toEqual([]);
    expect((await register(2, MSG('UKR1A2B3C4'))).status).toBe(409);
    await drainWaitUntil();
    expect((await mpesa({ action: 'list' })).body.refusals).toEqual([expect.objectContaining({ id: row.id, tries: 2 })]);
  });
});

describe('"Keep both" on a duplicate pair', () => {
  it('allows their shared code for both', async () => {
    await setSwitch({ 'payments.oneUsePerMpesa': false });
    await register(1, MSG('UKR1A2B3C4'));
    await register(6, MSG('UKR1A2B3C4'));
    await setSwitch();
    const res = await call('/api/students/duplicates', { token: teacher, body: { action: 'keepBoth', session: 'evening', a: P(1), b: P(6) } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const doc = await code('UKR1A2B3C4');
    expect(Object.keys(doc.allowed).sort()).toEqual([`evening/${P(1)}`, `evening/${P(6)}`]);
    expect(Object.keys(doc.uses).sort()).toEqual([`reg:evening:${P(1)}`, `reg:evening:${P(6)}`]);
  });
});
