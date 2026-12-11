// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { answerQuestion } from '../../../api/_lib/nova/answer.js';
import { studentQuestion, countQuestion, tokensIn, stripTokens } from '../../../api/_lib/nova/studentIntent.js';
import { DEFAULT_PLANS } from '../../../api/_lib/plans.js';
import { SUGGESTIONS } from '../../../src/features/nova/suggestions.js';

/**
 * 021Fixes / 06: questions about students are recognised by code, before
 * retrieval and with no AI, so they work in a cool-down too. The browser
 * draws the card from the roster it already holds; the server only ever sees
 * [S1] tokens.
 */
const FEES_ON = { 'fees.enabled': true, 'sms.enabled': true, 'nova.enabled': true, 'registration.requireApproval': true, 'calendar.enabled': true };
function setup({ tier = 'silver', flags = FEES_ON, locked = false, coolDown = false } = {}) {
  const calls = { chat: [], embed: [] };
  const ctx = {
    plan: DEFAULT_PLANS[tier], tier, flags, locked, coolDown, prices: { bronze: 1500, silver: 3000, gold: 5000 }, shipped: 'A', learned: [],
    now: Date.parse('2026-12-11T06:00:00Z'),
    setupFor: async () => ({}),
    chat: async (req) => { calls.chat.push(req); return { ok: true, json: { intent: 'how_to', noteIds: [], reply: 'Here is how.', clarify: '' }, neurons: 3 }; },
    embed: async () => { calls.embed.push(1); return { notes: [], neurons: 0 }; },
  };
  return { ctx, calls };
}
const convo = (...texts) => texts.map((text, i) => ({ role: i % 2 ? 'nova' : 'teacher', text }));
const ask = (texts, ctx, lang = 'en') => answerQuestion({ messages: convo(...[].concat(texts)), page: { tab: 'students' }, lang }, ctx);

describe('tokens', () => {
  it('finds each token once, and strips them for retrieval', () => {
    expect(tokensIn('is [S1] or [S2] or [S1] blocked')).toEqual(['S1', 'S2']);
    expect(stripTokens('how do I unblock [S1]?')).toBe('how do I unblock ?');
  });
});

describe('a question about a student', () => {
  it.each([
    ['is [S1] blocked?', 'status'],
    ["what's [S1]'s balance", 'fees'],
    ['has [S1] paid', 'fees'],
    ['why is [S1] still blocked when she paid', 'fees'],
    ["what is [S1]'s phone number", 'phone'],
    ['call [S1]', 'phone'],
    ['[S1] admission number', 'admission'],
    ['[S1]', null],
    ['je [S1] amezuiwa?', 'status'],
    ['[S1] amelipa?', 'fees'],
  ])('"%s" → a student card (focus %s), with no AI', async (q, focus) => {
    const { ctx, calls } = setup();
    const r = await ask(q, ctx);
    expect(r.reply).toMatchObject({ type: 'student', students: ['S1'], focus });
    expect(r).toMatchObject({ intent: 'student', mode: 'none', neurons: 0, gap: null });
    expect(r.reply.text).toContain('[S1]');
    expect(calls.chat).toHaveLength(0);
  });
  it('works in a cool-down', async () => {
    expect((await ask('is [S1] blocked', setup({ coolDown: true }).ctx)).reply.type).toBe('student');
  });
  it('a how-to that names a student is still a how-to, with the token kept out of retrieval', async () => {
    const { ctx, calls } = setup();
    for (const q of ['how do I unblock [S1]?', 'can I move [S1] to the evening class', 'where do I see [S1] payments',
      'unblock [S1]', 'block [S1] please', 'send [S1] an SMS', 'approve [S1]', 'Hi Nova, remind [S1] to pay', 'mzuie [S1]', 'tuma ujumbe kwa [S1]']) {
      const r = await ask(q, ctx);
      expect(r.reply.type).not.toBe('student');
    }
    expect(calls.chat.length).toBeGreaterThan(0);
  });
  it('a follow-up that points back keeps the student', async () => {
    const r = await ask(['is [S1] blocked', 'Here is what your dashboard shows for [S1].', 'and her balance?'], setup().ctx);
    expect(r.reply).toMatchObject({ type: 'student', students: ['S1'], focus: 'fees' });
  });
  it('a locked school gets the locked reply, not a card', async () => {
    const r = await ask('is [S1] blocked', setup({ locked: true }).ctx);
    expect(r.reply.type).not.toBe('student');
  });
  it('answers in Swahili when asked to', async () => {
    const r = await ask('je [S1] amezuiwa?', setup().ctx, 'sw');
    expect(r.reply.text).toMatch(/\[S1\]/);
    expect(r.reply.text).not.toMatch(/Here/);
  });
});

describe('a count', () => {
  it.each([
    ['how many students are waiting for approval?', 'waiting'],
    ['how many are blocked', 'blocked'],
    ['who is blocked?', 'blocked'],
    ['how many blocks are scheduled', 'scheduled'],
    ['who has not paid?', 'owing'],
    ["who hasn't paid yet", 'owing'],
    ['how many students owe fees', 'owing'],
    ['which students are duplicates', 'duplicates'],
    ['how many teachers do I have', 'staff'],
    ['how many students do I have', 'all'],
    ['how many were rejected', 'rejected'],
    ['wanafunzi wangapi wamezuiwa', 'blocked'],
    ['nani hajalipa', 'owing'],
    ['show me blocked students', 'blocked'],
    ['list the students who owe', 'owing'],
    ['which ones are waiting', 'waiting'],
  ])('"%s" → a %s count, with no AI', async (q, status) => {
    const { ctx, calls } = setup();
    const r = await ask(q, ctx);
    expect(r.reply).toMatchObject({ type: 'count', count: { status } });
    expect(r).toMatchObject({ intent: 'count', mode: 'none', neurons: 0, gap: null });
    expect(calls.chat).toHaveLength(0);
  });
  it.each([
    'how many students can I have',
    'how many students does my plan allow',
    'how many SMS can I send',
    'how do I see who is blocked',
    'where do I see who has not paid?',
    'who can see my notes',
    'how do I block a student',
    'show me how to block a student',
    'which button blocks a student',
    'which option blocks students for unpaid fees',
    'show me where the approvals are',
  ])('"%s" is not a count', (q) => {
    expect(countQuestion(q)).toBeNull();
    expect(studentQuestion(q)).toBeNull();
  });
  it('owing on Bronze, or with fees off, gets the usual locked answer, not a count', async () => {
    expect((await ask('who has not paid?', setup({ tier: 'bronze' }).ctx)).reply.type).toBe('locked');
    expect((await ask('who has not paid?', setup({ flags: { 'nova.enabled': true } }).ctx)).reply.type).not.toBe('count');
  });
  it('blocked still counts on Bronze', async () => {
    expect((await ask('how many are blocked', setup({ tier: 'bronze' }).ctx)).reply.type).toBe('count');
  });
});

describe('the starter questions still get their how-to answer', () => {
  const all = Object.values(SUGGESTIONS).flat();
  it.each(all.map((s) => [s.q]))('"%s"', async (q) => {
    const r = await ask(q, setup({ tier: 'gold', flags: { ...FEES_ON, 'checkin.admissionNumbers': true } }).ctx);
    expect(['student', 'count']).not.toContain(r.reply.type);
  });
});

describe('with a greeting in front', () => {
  it('reads the question after it', () => {
    expect(studentQuestion('Hi Nova, is [S1] blocked?')).toEqual({ tokens: ['S1'], focus: 'status' });
    expect(studentQuestion('hello, how do I unblock [S1]?')).toBeNull();
    expect(countQuestion('Good morning! how many are blocked')).toBe('blocked');
  });
});
