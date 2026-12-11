import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, setFlags, seedPlan, resetFakes,
} from '../_worker.js';

/**
 * 021Fixes / 04 — Nova's chat endpoint: the I/O around answerQuestion (whose
 * branches are unit-tested in tests/unit/nova/answer.test.js). Workers AI is a
 * fake binding passed in `env`, like the check-in limiter (002Fixes / 07).
 */
const OWNER = 'fx021-owner';
const ADMIN = 'fx021-admin';
let db; let token; let adminToken; let studentToken;

/** A fake AI binding: chat replies from `answer`, embeddings far from everything. */
function fakeAi(answer = () => ({ intent: 'how_to', noteIds: ['blocking'], reply: '1. Tick the student.\n2. Press Block selected.', clarify: null })) {
  const runs = [];
  return {
    runs,
    async run(model, input) {
      runs.push({ model, input });
      if (input.text) return { shape: [input.text.length, 2], data: input.text.map((_, i) => (i === 0 ? [1, 0] : [0, 1])) };
      const out = answer(input);
      if (out instanceof Error) throw out;
      return { choices: [{ message: { content: typeof out === 'string' ? out : JSON.stringify(out) } }], usage: { neurons: 7.5 } };
    },
  };
}
const ask = (text, { as = token, AI = fakeAi(), limiter, ...body } = {}) =>
  call('/api/nova/chat', { token: as, body: { messages: [{ role: 'teacher', text }], page: { tab: 'students' }, ...body }, env: { AI, ...(limiter ? { NOVA_BURST: limiter } : {}) } });
const today = () => new Date().toISOString().slice(0, 10);
const usage = async () => (await db.doc(`nova/usage/days/${today()}`).get()).data();
const subreq = (res) => Number(/subreq;desc="(\d+)"/.exec(res.headers.get('server-timing'))?.[1]);

beforeAll(async () => {
  pinEnv({ NOVA_MODEL: '@cf/test/chat', NOVA_DEFAULT_SHARE: '600', NOVA_MODEL_OPTIONS: '{"chat_template_kwargs":{"enable_thinking":false}}', PERF_TIMING: '1' });
  installFetchGuard();
  db = await getTestDb();
  token = await userWithClaims(OWNER, teacherClaims.silver);
  adminToken = await userWithClaims(ADMIN, teacherClaims.superadmin);
  studentToken = await userWithClaims('fx021-student', { role: 'student', phone: '+254700000021' });
});
beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  (await import('../../../api/nova/chat.js')).resetNovaStateCache();
  (await import('../../../api/_lib/nova/meaning.js')).resetMeaningCache();
  await setFlags(db, { 'nova.enabled': true, 'fees.enabled': true, 'billing.enabled': true });
  await seedPlan(db, 'silver');
});

describe('a question answered by the AI', () => {
  it('returns steps, counts the question and its neurons, and stays within the subrequest budget', async () => {
    const AI = fakeAi();
    const res = await ask('how do I block a student', { AI });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ type: 'steps', written: false, quota: { share: 60, low: false } });
    expect(res.body.notes[0].id).toBe('blocking');
    expect(AI.runs[0].model).toBe('@cf/test/chat');
    expect(AI.runs[0].input.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(await usage()).toMatchObject({ questions: 1, aiAnswers: 1, neurons: 7.5, byIntent: { how_to: 1 } });
    expect(subreq(res)).toBeLessThanOrEqual(6);
  });
  it('a model reply naming the superadmin page never reaches the teacher', async () => {
    const res = await ask('how do I block a student', { AI: fakeAi(() => ({ intent: 'how_to', noteIds: ['blocking'], reply: 'Ask the superadmin on the console.', clarify: null })) });
    expect(res.body.written).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/superadmin|console/i);
  });
});

describe('the daily share', () => {
  it('a used-up share gives written steps with no AI call', async () => {
    await db.doc(`nova/usage/days/${today()}`).set({ neurons: 600 });
    const AI = fakeAi();
    const res = await ask('how do I block a student', { AI });
    expect(res.body).toMatchObject({ type: 'steps', written: true, cooldown: true, quota: { left: 0, low: true } });
    expect(res.body.quota.resetsAt).toMatch(/T00:00:00.000Z$/);
    expect(AI.runs).toHaveLength(0);
    expect(await usage()).toMatchObject({ questions: 1, writtenAnswers: 1, cooldowns: 1 });
    expect((await usage()).lastAiAt).toBeUndefined();
  });
  it('an empty Cloudflare pool: written now, and no AI call until midnight UTC', async () => {
    const first = await ask('how do I block a student', { AI: fakeAi(() => new Error('4006: you have used up your daily free allocation of 10,000 neurons')) });
    expect(first.body).toMatchObject({ written: true, quota: { left: 0 } });
    expect((await db.doc('nova/state').get()).data().poolEmptyUntil).toBeTruthy();
    // 07: when the pool ran dry today, for the console's "ran out before 6 pm".
    expect(typeof (await usage()).poolEmptyAt).toBe('number');
    (await import('../../../api/nova/chat.js')).resetNovaStateCache();
    const AI = fakeAi();
    await ask('how do I block a student', { AI });
    expect(AI.runs).toHaveLength(0);
  });
  it('broken JSON from the model is a written answer, never a 500', async () => {
    const res = await ask('how do I block a student', { AI: fakeAi(() => '{"intent": "how_to"') });
    expect(res.status).toBe(200);
    expect(res.body.written).toBe(true);
    expect(await usage()).toMatchObject({ modelErrors: { bad_json: 1 } });
  });
});

describe('plans, locks and gaps', () => {
  it('a superadmin on a Bronze school hears what the school\u2019s teachers hear', async () => {
    await seedPlan(db, 'bronze');
    const res = await ask('how do I record a fee payment', { as: adminToken });
    expect(res.body).toMatchObject({ type: 'locked' });
    expect(res.body.notes[0]).toMatchObject({ id: 'record-payment', requiredPlan: 'silver' });
  });
  it('a locked school reaches Nova and gets the billing-only answers', async () => {
    await seedPlan(db, 'silver', { status: 'locked' });
    const AI = fakeAi();
    const blockQ = await ask('how do I block a student', { AI });
    expect(blockQ.status).toBe(200);
    expect(blockQ.body.type).toBe('locked');
    const renew = await ask('how do I renew my subscription', { AI });
    expect(renew.body.notes[0].id).toBe('billing-renew');
    expect(AI.runs).toHaveLength(0);
  });
  it('an unknown app question is recorded once per wording, masked', async () => {
    const unknown = fakeAi(() => ({ intent: 'unknown', noteIds: [], reply: '', clarify: null }));
    const q = 'why does 0712345678 get a grey screen on the class page';
    const res = await ask(q, { AI: unknown });
    expect(res.body.type).toBe('gap');
    // The heaviest path: a keyword miss, the meaning call, the model, the gap write.
    expect(subreq(res)).toBeLessThanOrEqual(6);
    await ask(q, { AI: unknown });
    const gaps = (await db.collection('nova/gaps/items').get()).docs.map((d) => d.data());
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ count: 2, tab: 'students', reason: 'no_match', plan: 'silver' });
    expect(gaps[0].sample).not.toMatch(/0712345678/);
    // 08: open again whenever it recurs, and counted per day for the email.
    expect(gaps[0]).toMatchObject({ status: 'open', byDay: { [today()]: 2 } });
    // 07: the day's count of unanswered questions, for the console's 7 days.
    expect(await usage()).toMatchObject({ unanswered: 2 });
  });
  it('a greeting costs nothing and writes no gap', async () => {
    const AI = fakeAi();
    const res = await ask('habari za asubuhi', { AI });
    expect(res.body.type).toBe('greeting');
    expect(AI.runs).toHaveLength(0);
    expect(await usage()).toMatchObject({ questions: 1, neurons: 0, byIntent: { greeting: 1 } });
    expect((await db.collection('nova/gaps/items').get()).size).toBe(0);
  });
  it('021Fixes / 06: a student or count question needs no AI, and only tokens arrive', async () => {
    const AI = fakeAi();
    const a = await ask('is [S1] blocked?', { AI });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ type: 'student', students: ['S1'], focus: 'status', intent: 'student' });
    const b = await ask('how many students are waiting for approval?', { AI });
    expect(b.body).toMatchObject({ type: 'count', count: { status: 'waiting' } });
    expect(AI.runs).toHaveLength(0);
    expect(await usage()).toMatchObject({ questions: 2, neurons: 0, byIntent: { student: 1, count: 1 } });
  });
});

describe('021Fixes / 07: when the AI is unreachable', () => {
  it('marks the first failure, keeps it on the next, and clears it on a success', async () => {
    const state = async () => (await db.doc('nova/state').get()).data() ?? {};
    const fresh = async () => (await import('../../../api/nova/chat.js')).resetNovaStateCache();
    await ask('how do I block a student', { AI: fakeAi(() => new Error('upstream 502')) });
    const since = (await state()).aiDownSince;
    expect(typeof since).toBe('number');
    await fresh();
    await ask('how do I block a student', { AI: fakeAi(() => new Error('upstream 502')) });
    expect((await state()).aiDownSince).toBe(since);
    await fresh();
    await ask('how do I block a student', { AI: fakeAi() });
    expect((await state()).aiDownSince ?? null).toBeNull();
    // The sweep's check when another instance's cache missed the marker.
    expect((await usage()).lastAiAt).toBeGreaterThan(since);
  });
  it('an empty pool is not "unreachable"', async () => {
    await ask('how do I block a student', { AI: fakeAi(() => new Error('4006: you have used up your daily free allocation of 10,000 neurons')) });
    expect((await db.doc('nova/state').get()).data().aiDownSince ?? null).toBeNull();
  });
});

describe('who may ask', () => {
  it('Nova switched off → 403; a student → 403; too fast → 429', async () => {
    await setFlags(db, { 'nova.enabled': false });
    expect((await ask('hi')).status).toBe(403);
    await setFlags(db, { 'nova.enabled': true });
    expect((await ask('hi', { as: studentToken })).status).toBe(403);
    const busy = await ask('hi', { limiter: { limit: async () => ({ success: false }) } });
    expect(busy.status).toBe(429);
    expect(busy.body.error.code ?? busy.body.code).toBe('nova_busy');
  });
  it('takes Nova\u2019s own long reply back as history', async () => {
    const res = await call('/api/nova/chat', { token, env: { AI: fakeAi() }, body: { messages: [{ role: 'teacher', text: 'how do I block a student' }, { role: 'nova', text: 'x'.repeat(900) }, { role: 'teacher', text: 'and how do I undo it?' }] } });
    expect(res.status).toBe(200);
  });
  it('an SMS question stays within the subrequest budget (setup checks read once)', async () => {
    const res = await ask('how do I send an sms to all parents', { AI: fakeAi(() => ({ intent: 'how_to', noteIds: ['sms-send'], reply: 'Open Messages.', clarify: null })) });
    expect(res.status).toBe(200);
    expect(subreq(res)).toBeLessThanOrEqual(6);
  });
  it('refuses a conversation that does not end with the teacher', async () => {
    const res = await call('/api/nova/chat', { token, body: { messages: [{ role: 'teacher', text: 'hi' }, { role: 'nova', text: 'Hello' }] } });
    expect(res.status).toBe(400);
  });
});

describe('learning from a picked chip (08)', () => {
  const phrases = async () => (await db.collection('nova/learning/phrases').get()).docs.map((d) => d.data());
  it('records the wording for the chosen note, once per teacher, as a hash', async () => {
    await ask('where is the timetabel [S1]', { pick: { noteId: 'sessions-classes' } });
    await ask('where is the timetabel [S1]', { pick: { noteId: 'sessions-classes' } });
    let [p] = await phrases();
    expect(p).toMatchObject({ noteId: 'sessions-classes' });
    expect(p.phrase).not.toMatch(/s1|\[/i);
    expect(p.teachers).toHaveLength(1);
    expect(p.teachers[0]).toMatch(/^[0-9a-f]{12}$/);
    expect(p.teachers[0]).not.toContain(OWNER);
    await ask('where is the timetabel', { as: adminToken, pick: { noteId: 'sessions-classes' } });
    [p] = await phrases();
    expect(p.teachers).toHaveLength(2);
  });
  it('a wording that points back, or a question that was not a chip, teaches nothing', async () => {
    await ask('and how do I undo it?', { pick: { noteId: 'blocking' } });
    await ask('where is the timetabel');
    expect(await phrases()).toEqual([]);
  });
});
