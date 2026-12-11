import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, setFlags, seedPlan, resetFakes, drainWaitUntil,
} from '../_worker.js';

/**
 * 021Fixes / 07 — the console's side of Nova on a school.
 *   POST /api/platform/nova  collect / setDay / addShare, signed with the
 *     school's CONSOLE_SECRET over the body (like /api/platform/admin)
 *   POST /api/nova/admin     the superadmin's Nova tab: view / setEnabled
 */
const HOST = 'validation.example';
let db; let token; let adminToken;
const today = () => new Date().toISOString().slice(0, 10);
const sha = (s) => createHash('sha256').update(s).digest('hex');
function signed(body, { ts = Date.now(), secret = process.env.CONSOLE_SECRET } = {}) {
  const path = '/api/platform/nova';
  const text = JSON.stringify(body);
  const sig = createHmac('sha256', secret).update(`POST\n${HOST}\n${path}\n${ts}\n${sha(text)}`).digest('hex');
  return call(path, { body: text, headers: { 'x-console-timestamp': String(ts), 'x-console-signature': sig } });
}
const fakeAi = () => ({
  async run(_m, input) {
    if (input.text) return { shape: [input.text.length, 2], data: input.text.map(() => [1, 0]) };
    return { choices: [{ message: { content: JSON.stringify({ intent: 'how_to', noteIds: ['blocking'], reply: 'Tick the student.', clarify: '' }) } }], usage: { neurons: 7 } };
  },
});
const ask = (text) => call('/api/nova/chat', { token, body: { messages: [{ role: 'teacher', text }], page: { tab: 'students' } }, env: { AI: fakeAi() } });
const admin = (body, as = adminToken) => call('/api/nova/admin', { token: as, body });

beforeAll(async () => {
  pinEnv({ NOVA_MODEL: '@cf/test/chat', NOVA_DEFAULT_SHARE: '600' });
  installFetchGuard();
  db = await getTestDb();
  token = await userWithClaims('fx021-pn-owner', teacherClaims.silver);
  adminToken = await userWithClaims('fx021-pn-admin', teacherClaims.superadmin);
});
beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  (await import('../../../api/nova/chat.js')).resetNovaStateCache();
  await setFlags(db, { 'nova.enabled': true, 'fees.enabled': true, 'billing.enabled': true });
  await seedPlan(db, 'silver');
});
afterEach(() => pinEnv({ NOVA_MODEL: '@cf/test/chat', NOVA_DEFAULT_SHARE: '600' }));

describe('the console link', () => {
  it('refuses an unsigned or wrongly signed call', async () => {
    expect((await call('/api/platform/nova', { body: { action: 'collect', date: today() } })).status).toBe(401);
    expect((await signed({ action: 'collect', date: today() }, { secret: 'not-the-secret' })).status).toBe(401);
  });
  it('collect: the day\u2019s counts, the plan, and the top gaps as masked samples only', async () => {
    await db.doc(`nova/usage/days/${today()}`).set({
      questions: 12, aiAnswers: 7, writtenAnswers: 3, neurons: 81.5, cooldowns: 2, unanswered: 5, poolEmptyAt: Date.parse(`${today()}T10:00:00Z`),
      feedback: { up: 4, down: 1, mismatch: 1 }, byIntent: { how_to: 9, student: 3 },
    });
    for (let i = 0; i < 25; i += 1) {
      await db.doc(`nova/gaps/items/g${i}`).set({ count: i + 1, sample: `plonk wibble ${i} [number]`, tab: 'fees', reason: 'no_match', plan: 'silver', lastAt: new Date() });
    }
    const res = await signed({ action: 'collect', date: today() });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      date: today(), plan: 'silver', locked: false, novaOn: true,
      questions: 12, aiAnswers: 7, writtenAnswers: 3, neurons: 81.5, cooldowns: 2, unanswered: 5,
      up: 4, down: 1, mismatch: 1, poolEmptyAt: Date.parse(`${today()}T10:00:00Z`), phrases: [],
    });
    expect(res.body.gaps).toHaveLength(20);
    expect(res.body.gaps[0]).toEqual({ sample: 'plonk wibble 24 [number]', count: 25, tab: 'fees', reason: 'no_match' });
  });
  it('collect: the wordings teachers taught, most recent first, at most 5 teachers each, and whether the school is a demo (08)', async () => {
    await db.doc('nova/learning/phrases/p1').set({ phrase: 'time', noteId: 'sessions-classes', teachers: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'], lastAt: new Date(Date.now() - 1000) });
    await db.doc('nova/learning/phrases/p2').set({ phrase: 'money', noteId: 'billing-renew', teachers: ['a1'], lastAt: new Date() });
    const res = await signed({ action: 'collect', date: today() });
    expect(res.body.demo).toBe(false);
    expect(res.body.phrases.map((p) => p.phrase)).toEqual(['money', 'time']);
    expect(res.body.phrases[1]).toMatchObject({ noteId: 'sessions-classes', teachers: ['a1', 'a2', 'a3', 'a4', 'a5'] });
    expect(typeof res.body.phrases[1].lastAt).toBe('number');
  });
  it('collect resolves a "not in the notes" gap a release now answers; other reasons stay open (08)', async () => {
    const base = { count: 5, tab: 'students', plan: 'silver', status: 'open', lastAt: new Date() };
    await db.doc('nova/gaps/items/r1').set({ ...base, sample: 'how do I block a student', reason: 'no_match' });
    await db.doc('nova/gaps/items/r2').set({ ...base, sample: 'qwerty zxcvb plonk', reason: 'no_match' });
    await db.doc('nova/gaps/items/r3').set({ ...base, sample: 'how do I block a student', reason: 'mismatch' });
    const res = await signed({ action: 'collect', date: today() });
    const status = async (id) => (await db.doc(`nova/gaps/items/${id}`).get()).data().status;
    expect(await status('r1')).toBe('resolved');
    expect(await status('r2')).toBe('open');
    expect(await status('r3')).toBe('open');
    expect(res.body.gaps.map((g) => g.sample).sort()).toEqual(['how do I block a student', 'qwerty zxcvb plonk']);
  });
  it('collect on a day with no questions is all zeros', async () => {
    const res = await signed({ action: 'collect', date: '2026-01-01' });
    expect(res.body).toMatchObject({ questions: 0, neurons: 0, gaps: [], poolEmptyAt: null });
  });
  it('setDay, then addShare, are what the chat uses; addShare for another day is ignored', async () => {
    expect((await signed({ action: 'setDay', date: today(), shareNeurons: 1500, learnedWords: [] })).status).toBe(200);
    expect((await signed({ action: 'addShare', date: today(), extraNeurons: 300 })).body).toMatchObject({ ok: true, applied: true });
    expect((await signed({ action: 'addShare', date: '2026-01-01', extraNeurons: 999 })).body).toMatchObject({ ok: true, applied: false });
    (await import('../../../api/nova/chat.js')).resetNovaStateCache();
    const res = await ask('how do I block a student');
    expect(res.body.quota.share).toBe(180); // (1500 + 300) / 10 neurons a question
    const state = (await db.doc('nova/state').get()).data();
    expect(state).toMatchObject({ date: today(), shareNeurons: 1500, extraNeurons: 300 });
  });
  it('a new day\u2019s setDay resets the extra and keeps the pool-empty marker out', async () => {
    await db.doc('nova/state').set({ date: '2026-01-01', shareNeurons: 10, extraNeurons: 50, poolEmptyUntil: new Date(Date.now() + 3600e3) });
    await signed({ action: 'setDay', date: today(), shareNeurons: 900, learnedWords: [] });
    const state = (await db.doc('nova/state').get()).data();
    expect(state).toMatchObject({ date: today(), shareNeurons: 900, extraNeurons: 0 });
  });
});

describe('the superadmin\u2019s Nova tab', () => {
  it('superadmin only', async () => {
    expect((await admin({ action: 'view' }, token)).status).toBe(403);
  });
  it('view: today\u2019s share and use, the last 30 days, and the top unanswered questions', async () => {
    await signed({ action: 'setDay', date: today(), shareNeurons: 1200, learnedWords: [] });
    await db.doc(`nova/usage/days/${today()}`).set({ date: today(), questions: 5, aiAnswers: 4, writtenAnswers: 1, neurons: 40, feedback: { up: 2, down: 1 } });
    await db.doc('nova/usage/days/2025-01-01').set({ date: '2025-01-01', questions: 99 });
    await db.doc('nova/gaps/items/a').set({ count: 3, sample: 'how do I x', tab: 'fees', reason: 'no_match', lastAt: new Date() });
    const res = await admin({ action: 'view' });
    expect(res.status).toBe(200);
    expect(res.body.today).toMatchObject({ date: today(), share: 1200, used: 40, left: 1160 });
    expect(res.body.today.resetsAt).toMatch(/T00:00:00.000Z$/);
    expect(res.body.days.map((d) => d.date)).toEqual([today()]);
    expect(res.body.days[0]).toMatchObject({ questions: 5, aiAnswers: 4, writtenAnswers: 1, up: 2, down: 1 });
    expect(res.body.gaps).toEqual([{ sample: 'how do I x', count: 3, tab: 'fees', reason: 'no_match', lastAt: expect.any(Number) }]);
    expect(res.body.enabled).toBe(true);
  });
  it('setEnabled switches Nova for this school, and is audited', async () => {
    const res = await admin({ action: 'setEnabled', enabled: false });
    expect(res.status).toBe(200);
    await drainWaitUntil();
    expect((await db.doc('config/flags').get()).data()['nova.enabled']).toBe(false);
    const audit = (await db.collection('audit').where('action', '==', 'nova.switch').get()).docs.map((d) => d.data());
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ after: { enabled: false } });
  });
});
