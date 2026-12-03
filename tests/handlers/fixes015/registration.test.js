import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, getTestDb, clearFirestore, setFlags, resetFakes, drainWaitUntil,
} from '../_worker.js';

/**
 * 015Fixes / 01 — registration and resubmit claim the M-Pesa code (owner
 * rulings 1-3, 6, 9, 10). A message whose code is already used — by another
 * student, or by the same phone in the other session — is refused in the
 * approved words, nothing is saved, and the submission is kept for the
 * teacher. Switch off: today's behaviour, no register written.
 */

const P = (n) => `+2547150${String(10000 + n).padStart(5, '0')}`;
const MSG = (code) => `${code} Confirmed. Ksh1,500.00 sent to FOCUS TUITION on 1/12/26 at 7:02 PM.`;
const nameOf = (phone) => `Student ${phone.slice(-2).replace(/\d/g, (d) => 'abcdefghij'[d])}`;
const WORDS = 'This M-Pesa message has already been used. Paste the message for your own payment, or ask your teacher.';
let db; let issueTicket;

const form = (session, phone, receiptMessage, extra = {}) => ({
  session, phone, studentName: nameOf(phone), class: 'Form 3', subjects: ['English', 'Kiswahili', 'Mathematics'], receiptMessage, ...extra,
});
const register = (body) => call('/api/student/register', { body });
const record = async (session, phone) => (await db.doc(`sessions/${session}/students/${phone}`).get()).data() ?? null;
const code = async (key) => (await db.doc(`mpesaCodes/${key}`).get()).data() ?? null;
const refusals = async () => (await db.collection('mpesaRefusals').get()).docs.map((d) => ({ id: d.id, ...d.data() }));

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  ({ issueTicket } = await import('../../../api/_lib/verifyTicket.js'));
});

async function setup(flags) {
  await clearFirestore();
  (await import('../../../api/_lib/sessions.js')).__resetSessionCache();
  resetFakes();
  await setFlags(db, { 'auth.legacyStudentRead': true, ...flags });
  await db.doc('subscription/current').set({ tier: 'gold', status: 'active' });
  for (const s of ['morning', 'evening']) {
    await db.doc(`sessions/${s}`).set({ slug: s, name: s === 'morning' ? 'Morning' : 'Evening', active: true, classes: ['Form 2', 'Form 3'] });
  }
}

describe('switch on, admission numbers off', () => {
  beforeEach(() => setup({ 'payments.oneUsePerMpesa': true }));

  it('the first registration claims the code', async () => {
    const res = await register(form('evening', P(1), MSG('UKA1B2C3D4')));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await code('UKA1B2C3D4')).toMatchObject({
      code: 'UKA1B2C3D4', holders: [`evening/${P(1)}`],
      uses: { [`reg:evening:${P(1)}`]: { kind: 'reg', state: 'pending', session: 'evening', phone: P(1) } },
    });
  });

  it('another student (another class) is refused in the words; nothing saved; the submission kept', async () => {
    await register(form('evening', P(1), MSG('UKA1B2C3D4')));
    const res = await register(form('evening', P(2), MSG('UKA1B2C3D4'), { class: 'Form 2' }));
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'mpesa_used', message: WORDS });
    expect(JSON.stringify(res.body)).not.toContain(P(1));
    expect(await record('evening', P(2))).toBeNull();
    await drainWaitUntil();
    const [kept] = await refusals();
    expect(kept).toMatchObject({
      kind: 'reg', session: 'evening', phone: P(2), code: 'UKA1B2C3D4', status: 'open',
      heldBy: { kind: 'reg', session: 'evening', phone: P(1) },
      submission: { action: 'register', studentName: nameOf(P(2)), class: 'Form 2', subjects: 'English, Kiswahili, Mathematics', receiptMessage: MSG('UKA1B2C3D4'), phoneVerified: false },
    });
  });

  it('the same phone in the other session is refused (each session is paid separately)', async () => {
    await register(form('morning', P(3), MSG('UKA1B2C3D4')));
    const res = await register(form('evening', P(3), MSG('UKA1B2C3D4')));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('mpesa_used');
    expect(await record('evening', P(3))).toBeNull();
  });

  it('the code is matched in any letter case and with O read as 0', async () => {
    await register(form('evening', P(4), MSG('UKO1B2C3D4')));
    const res = await register(form('evening', P(5), MSG('uk01b2c3d4')));
    expect(res.status).toBe(409);
  });

  it('a message with no code is registered and claims nothing', async () => {
    const res = await register(form('evening', P(6), 'Paid cash to the teacher on Monday'));
    expect(res.status).toBe(200);
    expect((await db.collection('mpesaCodes').get()).size).toBe(0);
  });

  it('already registered stays "already registered", not a refusal', async () => {
    await register(form('evening', P(7), MSG('UKA1B2C3D4')));
    const res = await register(form('evening', P(7), MSG('UKA1B2C3D4')));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('already_registered');
  });
});

describe('switch on, admission numbers on', () => {
  beforeEach(() => setup({ 'payments.oneUsePerMpesa': true, 'checkin.admissionNumbers': true }));

  it('claims in the numbers transaction; a second student is refused with no number given', async () => {
    const first = await register(form('evening', P(11), MSG('UKA1B2C3D4'), { ticket: issueTicket({ session: 'evening', phone: P(11) }) }));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.number.digits).toMatch(/^\d{4}$/);
    const res = await register(form('evening', P(12), MSG('UKA1B2C3D4'), { ticket: issueTicket({ session: 'evening', phone: P(12) }) }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('mpesa_used');
    expect(await record('evening', P(12))).toBeNull();
    const numbers = (await db.collection('sessions/evening/numbers').get()).docs.map((d) => d.data().phone);
    expect(numbers).toEqual([P(11)]);
    await drainWaitUntil();
    expect((await refusals())[0].submission).toMatchObject({ action: 'register', phoneVerified: true });
  });

  it('a retry of the same registration gets the same answer', async () => {
    const body = form('evening', P(13), MSG('UKA1B2C3D4'), { ticket: issueTicket({ session: 'evening', phone: P(13) }) });
    const first = await register(body);
    const again = await register(body);
    expect(again.status).toBe(200);
    expect(again.body.number.digits).toBe(first.body.number.digits);
  });
});

describe('resubmit (a rejected registration)', () => {
  beforeEach(() => setup({ 'payments.oneUsePerMpesa': true }));

  const reject = (phone) => db.doc(`sessions/evening/students/${phone}`).set({ approvalStatus: 'rejected', rejectionReason: 'Wrong receipt' }, { merge: true });
  const resubmit = (phone, receiptMessage) => call('/api/student/resubmit', {
    body: { session: 'evening', phone, studentName: nameOf(phone), class: 'Form 3', subjects: ['English', 'Kiswahili', 'Mathematics'], receiptMessage },
  });

  it('with its own code is fine', async () => {
    await register(form('evening', P(21), MSG('UKA1B2C3D4')));
    await reject(P(21));
    const res = await resubmit(P(21), MSG('UKA1B2C3D4'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it("with another student's code is refused, nothing changed, the submission kept", async () => {
    await register(form('evening', P(22), MSG('UKA1B2C3D4')));
    await register(form('evening', P(23), MSG('UKB1B2C3D4')));
    await reject(P(23));
    const res = await resubmit(P(23), MSG('UKA1B2C3D4'));
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'mpesa_used', message: WORDS });
    expect((await record('evening', P(23))).approvalStatus).toBe('rejected');
    await drainWaitUntil();
    expect((await refusals())[0]).toMatchObject({ kind: 'reg', phone: P(23), submission: { action: 'resubmit', receiptMessage: MSG('UKA1B2C3D4') } });
  });

  it('with a new code: claimed, and the old code released for its real owner', async () => {
    await register(form('evening', P(24), MSG('UKA1B2C3D4')));
    await reject(P(24));
    const res = await resubmit(P(24), MSG('UKC1B2C3D4'));
    expect(res.status).toBe(200);
    expect(await code('UKA1B2C3D4')).toBeNull();
    expect((await code('UKC1B2C3D4')).holders).toEqual([`evening/${P(24)}`]);
    const owner = await register(form('evening', P(25), MSG('UKA1B2C3D4')));
    expect(owner.status).toBe(200);
  });
});

describe('switch off', () => {
  beforeEach(() => setup({ 'payments.oneUsePerMpesa': false }));

  it('today: two students with one code both register (another class), nothing written to the register', async () => {
    expect((await register(form('evening', P(31), MSG('UKA1B2C3D4')))).status).toBe(200);
    expect((await register(form('evening', P(32), MSG('UKA1B2C3D4'), { class: 'Form 2' }))).status).toBe(200);
    expect((await db.collection('mpesaCodes').get()).size).toBe(0);
    expect((await db.collection('mpesaRefusals').get()).size).toBe(0);
  });
});
