import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, setFlags, seedPlan, resetFakes } from '../_worker.js';

/** 021Fixes / 05 — 👍, 👎 and "Doesn't match my screen" on a Nova answer. */
let db; let token; let studentToken;
const today = () => new Date().toISOString().slice(0, 10);
const send = (body, as = token) => call('/api/nova/feedback', { token: as, body });

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  token = await userWithClaims('fx021-fb-owner', teacherClaims.silver);
  studentToken = await userWithClaims('fx021-fb-student', { role: 'student', phone: '+254700000022' });
});
beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  await setFlags(db, { 'nova.enabled': true });
  await seedPlan(db, 'silver');
});

describe('feedback', () => {
  it('counts each kind on the day\u2019s usage', async () => {
    expect((await send({ kind: 'up', noteIds: ['blocking'], tab: 'students', intent: 'how_to' })).status).toBe(200);
    await send({ kind: 'up', noteIds: ['blocking'], tab: 'students', intent: 'how_to' });
    await send({ kind: 'down', noteIds: ['blocking'], tab: 'students', intent: 'how_to' });
    const day = (await db.doc(`nova/usage/days/${today()}`).get()).data();
    expect(day.feedback).toEqual({ up: 2, down: 1 });
    expect(day.feedbackByNote).toEqual({ blocking: { up: 2, down: 1 } });
    expect((await db.collection('nova/gaps/items').get()).size).toBe(0);
  });
  it('keeps counts for note ids with hyphens', async () => {
    expect((await send({ kind: 'up', noteIds: ['fee-balances'], tab: 'fees', intent: 'how_to' })).status).toBe(200);
    expect((await send({ kind: 'down', noteIds: ['student-search', 'fee-balances'], tab: 'students', intent: 'how_to' })).status).toBe(200);
    const day = (await db.doc(`nova/usage/days/${today()}`).get()).data();
    expect(day.feedbackByNote).toEqual({ 'fee-balances': { up: 1, down: 1 }, 'student-search': { down: 1 } });
  });
  it('a mismatch also writes a gap, with the question masked', async () => {
    await send({ kind: 'mismatch', noteIds: ['blocking'], tab: 'students', intent: 'how_to', question: 'call 0712345678 how do I block' });
    const gaps = (await db.collection('nova/gaps/items').get()).docs.map((d) => d.data());
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ reason: 'mismatch', noteIds: ['blocking'], tab: 'students', count: 1 });
    expect(gaps[0].sample).not.toMatch(/0712345678/);
  });
  it('refuses a student, Nova switched off, and a question on 👍', async () => {
    expect((await send({ kind: 'up', noteIds: [], tab: 'students', intent: 'how_to' }, studentToken)).status).toBe(403);
    expect((await send({ kind: 'up', noteIds: [], tab: 'students', intent: 'how_to', question: 'x' })).status).toBe(400);
    await setFlags(db, { 'nova.enabled': false });
    expect((await send({ kind: 'up', noteIds: [], tab: 'students', intent: 'how_to' })).status).toBe(403);
  });
});
