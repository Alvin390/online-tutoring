import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, userWithClaims, getTestDb, clearFirestore, setFlags, resetFakes,
} from '../_worker.js';

/**
 * 015Fixes / 03 — the teacher's edit of a receipt message, and moving a
 * student to another number. An edit to a code another student holds is
 * refused with the teacher's words (who holds it); "Use it anyway" allows
 * it. A new code releases the old one. A move takes the student's codes to
 * the new number. Switch off: as today.
 */

const P = (n) => `+2547152${String(10000 + n).padStart(5, '0')}`;
const MSG = (code) => `${code} Confirmed. Ksh1,500.00 sent to FOCUS TUITION on 1/12/26 at 7:02 PM.`;
const NAMES = { 1: 'Amani Wanjiru', 2: 'Baraka Otieno', 3: 'Chebet Njeri', 4: 'Daudi Kamau', 5: 'Eshe Mwangi', 6: 'Faraji Odhiambo', 7: 'Gathoni Wairimu' };
let db; let teacher;

const register = (n, receiptMessage) => call('/api/student/register', {
  body: { session: 'evening', phone: P(n), studentName: NAMES[n], class: 'Form 3', subjects: ['English', 'Kiswahili', 'Mathematics'], receiptMessage },
});
const edit = (phone, changes, extra = {}) => call('/api/student/update', { token: teacher, body: { session: 'evening', phone, changes, ...extra } });
const record = async (phone) => (await db.doc(`sessions/evening/students/${phone}`).get()).data() ?? null;
const code = async (key) => (await db.doc(`mpesaCodes/${key}`).get()).data() ?? null;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  teacher = await userWithClaims('fx015-edit-teacher', { role: 'teacher' });
});

async function setup(on) {
  await clearFirestore();
  (await import('../../../api/_lib/sessions.js')).__resetSessionCache();
  resetFakes();
  await setFlags(db, { 'auth.legacyStudentRead': true, 'payments.oneUsePerMpesa': on });
  await db.doc('subscription/current').set({ tier: 'gold', status: 'active' });
  await db.doc('sessions/evening').set({ slug: 'evening', name: 'Evening', active: true, classes: ['Form 3'] });
}

describe('switch on: the teacher edits a receipt message', () => {
  beforeEach(() => setup(true));

  it("to another student's code: refused with who holds it; nothing changed", async () => {
    await register(1, MSG('UKE1A2B3C4'));
    await register(2, MSG('UKE5F6G7H8'));
    const res = await edit(P(2), { receiptMessage: MSG('UKE1A2B3C4') });
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'mpesa_used', message: 'This M-Pesa message is already used by Amani Wanjiru, Form 3, Evening.' });
    expect((await record(P(2))).receiptMessage).toBe(MSG('UKE5F6G7H8'));
  });

  it('"Use it anyway" saves it and allows the code for this student', async () => {
    await register(1, MSG('UKE1A2B3C4'));
    await register(2, MSG('UKE5F6G7H8'));
    const res = await edit(P(2), { receiptMessage: MSG('UKE1A2B3C4') }, { allowShared: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await record(P(2))).receiptMessage).toBe(MSG('UKE1A2B3C4'));
    const doc = await code('UKE1A2B3C4');
    expect(Object.keys(doc.uses).sort()).toEqual([`reg:evening:${P(1)}`, `reg:evening:${P(2)}`]);
    expect(doc.allowed[`evening/${P(2)}`]).toMatchObject({ by: 'fx015-edit-teacher' });
    expect(await code('UKE5F6G7H8')).toBeNull(); // the old message's code is released
  });

  it('to a new code: claimed, and the old code released', async () => {
    await register(3, MSG('UKE1A2B3C4'));
    const res = await edit(P(3), { receiptMessage: MSG('UKE9Z8Y7X6') });
    expect(res.status).toBe(200);
    expect(await code('UKE1A2B3C4')).toBeNull();
    expect((await code('UKE9Z8Y7X6')).holders).toEqual([`evening/${P(3)}`]);
  });

  it('the same code with the text tidied: saved, the register unchanged', async () => {
    await register(4, MSG('UKE1A2B3C4'));
    const before = await code('UKE1A2B3C4');
    const res = await edit(P(4), { receiptMessage: `UKE1A2B3C4 Confirmed. Paid for Form 3.` });
    expect(res.status).toBe(200);
    expect((await code('UKE1A2B3C4')).uses).toEqual(before.uses);
  });

  it('an edit that does not touch the message is untouched by the register', async () => {
    await register(1, MSG('UKE1A2B3C4'));
    await register(5, MSG('UKE1A2B3C5'));
    expect((await edit(P(5), { studentName: 'Eshe Mwangi Njoki' })).status).toBe(200);
  });
});

describe('switch on: moving to another number', () => {
  beforeEach(() => setup(true));

  it("the student's codes go with them; the code is still refused to others", async () => {
    await register(6, MSG('UKE1A2B3C4'));
    const res = await edit(P(6), {}, { newPhone: P(16) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const doc = await code('UKE1A2B3C4');
    expect(Object.keys(doc.uses)).toEqual([`reg:evening:${P(16)}`]);
    expect(doc.uses[`reg:evening:${P(16)}`].phone).toBe(P(16));
    expect(doc.holders).toEqual([`evening/${P(16)}`]);
    expect((await register(7, MSG('UKE1A2B3C4'))).status).toBe(409);
  });

  it("a move with a message another student holds is refused before anything moves", async () => {
    await register(1, MSG('UKE1A2B3C4'));
    await register(6, MSG('UKE5F6G7H8'));
    const res = await edit(P(6), { receiptMessage: MSG('UKE1A2B3C4') }, { newPhone: P(16) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('mpesa_used');
    expect(await record(P(6))).not.toBeNull();
    expect(await record(P(16))).toBeNull();
  });

  it('a move with a new message: moved, the new code claimed for the new number, the old released', async () => {
    await register(6, MSG('UKE5F6G7H8'));
    const res = await edit(P(6), { receiptMessage: MSG('UKE9Z8Y7X6') }, { newPhone: P(16) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await code('UKE5F6G7H8')).toBeNull();
    expect((await code('UKE9Z8Y7X6')).holders).toEqual([`evening/${P(16)}`]);
  });
});

describe('switch off', () => {
  beforeEach(() => setup(false));

  it("today: an edit to another student's code is saved, nothing written to the register", async () => {
    await register(1, MSG('UKE1A2B3C4'));
    await register(2, MSG('UKE5F6G7H8'));
    expect((await edit(P(2), { receiptMessage: MSG('UKE1A2B3C4') })).status).toBe(200);
    expect((await db.collection('mpesaCodes').get()).size).toBe(0);
  });
});
