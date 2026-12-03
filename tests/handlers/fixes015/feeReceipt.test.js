import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, userWithClaims, getTestDb, clearFirestore, setFlags, resetFakes, drainWaitUntil,
} from '../_worker.js';

/**
 * 015Fixes / 02 — a blocked student's fee receipt claims its M-Pesa code
 * (owner rulings 2, 3, 6, 10). Re-pasting the same message while it waits is
 * fine; a message already approved, the student's own registration message,
 * or anyone else's is refused in the words, nothing saved, the submission
 * kept. A corrected paste releases the first code. Switch off: as today.
 */

const P = (n) => `+2547151${String(10000 + n).padStart(5, '0')}`;
const MSG = (code) => `${code} Confirmed. Ksh2,000.00 sent to FOCUS TUITION on 2/12/26 at 6:15 PM.`;
const WORDS = 'This M-Pesa message has already been used. Paste the message for your own payment, or ask your teacher.';
let db; let teacher;

const seedStudent = (phone, receiptMessage, extra = {}) => db.doc(`sessions/evening/students/${phone}`).set({
  studentName: 'Kid', parentPhone: phone, class: 'Form 3', subjects: 'English', session: 'evening',
  registeredAt: new Date('2026-10-01T06:00:00Z'), approvalStatus: 'approved', receiptStatus: 'approved', feeBalance: 2000,
  receiptMessage, blocked: true, blockReason: 'Unpaid fees', blockedAt: new Date(), ...extra,
});
const pay = (phone, receiptMessage) => call('/api/student/receipt', { body: { session: 'evening', phone, receiptMessage } });
const record = async (phone) => (await db.doc(`sessions/evening/students/${phone}`).get()).data();
const code = async (key) => (await db.doc(`mpesaCodes/${key}`).get()).data() ?? null;
const refusals = async () => (await db.collection('mpesaRefusals').get()).docs.map((d) => d.data());
const register = (phone, receiptMessage) => call('/api/student/register', {
  body: { session: 'evening', phone, studentName: 'New Kid', class: 'Form 3', subjects: ['English', 'Kiswahili', 'Mathematics'], receiptMessage },
});

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  teacher = await userWithClaims('fx015-fee-teacher', { role: 'teacher' });
});

async function setup(on) {
  await clearFirestore();
  (await import('../../../api/_lib/sessions.js')).__resetSessionCache();
  resetFakes();
  await setFlags(db, { 'auth.legacyStudentRead': true, 'fees.enabled': true, 'payments.oneUsePerMpesa': on });
  await db.doc('subscription/current').set({ tier: 'gold', status: 'active' });
  await db.doc('sessions/evening').set({ slug: 'evening', name: 'Evening', active: true, classes: ['Form 3'] });
}

describe('switch on', () => {
  beforeEach(() => setup(true));

  it('a new code is claimed as a pending fee use', async () => {
    await seedStudent(P(1), 'Paid cash at registration');
    const res = await pay(P(1), MSG('UKF1A2B3C4'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await code('UKF1A2B3C4')).uses).toEqual({
      [`fee:evening:${P(1)}`]: expect.objectContaining({ kind: 'fee', state: 'pending', session: 'evening', phone: P(1) }),
    });
  });

  it("another student's registration code is refused; nothing saved; the submission kept", async () => {
    await register(P(2), MSG('UKF1A2B3C4'));
    await seedStudent(P(3), 'Paid cash');
    const res = await pay(P(3), MSG('UKF1A2B3C4'));
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'mpesa_used', message: WORDS });
    expect((await record(P(3))).pendingReceipt).toBeUndefined();
    await drainWaitUntil();
    expect(await refusals()).toEqual([expect.objectContaining({
      kind: 'fee', session: 'evening', phone: P(3), code: 'UKF1A2B3C4', status: 'open',
      heldBy: { kind: 'reg', session: 'evening', phone: P(2) }, submission: { action: 'fee', receiptMessage: MSG('UKF1A2B3C4') },
    })]);
  });

  it("the student's own registration message is refused (one message, one use)", async () => {
    await register(P(4), MSG('UKF1A2B3C4'));
    await db.doc(`sessions/evening/students/${P(4)}`).set({ blocked: true, blockReason: 'Unpaid fees', blockedAt: new Date(), approvalStatus: 'approved' }, { merge: true });
    const res = await pay(P(4), MSG('UKF1A2B3C4'));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('mpesa_used');
  });

  it('the same message re-pasted while waiting is fine', async () => {
    await seedStudent(P(5), 'Paid cash');
    expect((await pay(P(5), MSG('UKF1A2B3C4'))).status).toBe(200);
    expect((await pay(P(5), MSG('UKF1A2B3C4'))).status).toBe(200);
  });

  it('a corrected paste releases the first code for its real owner', async () => {
    await seedStudent(P(6), 'Paid cash');
    await pay(P(6), MSG('UKF1A2B3C4'));
    expect((await pay(P(6), MSG('UKF9Z8Y7X6'))).status).toBe(200);
    expect(await code('UKF1A2B3C4')).toBeNull();
    expect((await code('UKF9Z8Y7X6')).holders).toEqual([`evening/${P(6)}`]);
    await seedStudent(P(7), 'Paid cash');
    expect((await pay(P(7), MSG('UKF1A2B3C4'))).status).toBe(200);
  });

  it('a message with no code is accepted and claims nothing', async () => {
    await seedStudent(P(9), 'Paid cash');
    expect((await pay(P(9), 'I paid the teacher in cash on Monday')).status).toBe(200);
    expect((await db.collection('mpesaCodes').get()).size).toBe(0);
  });
});

describe('switch off', () => {
  beforeEach(() => setup(false));

  it("today: another student's code is accepted, nothing written to the register", async () => {
    await register(P(11), MSG('UKF1A2B3C4'));
    await seedStudent(P(12), 'Paid cash');
    expect((await pay(P(12), MSG('UKF1A2B3C4'))).status).toBe(200);
    expect((await db.collection('mpesaCodes').get()).size).toBe(0);
  });
});
