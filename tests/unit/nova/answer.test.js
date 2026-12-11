// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { answerQuestion } from '../../../api/_lib/nova/answer.js';
import { DEFAULT_PLANS } from '../../../api/_lib/plans.js';
import { FORBIDDEN_TOPICS } from '../../../nova/brain/text.js';

/**
 * 021Fixes / 04: the core of a chat reply, pure apart from the AI calls it is
 * handed. Each case is a teacher's real situation; the handler tests pin the
 * I/O around it.
 */
const FEES_ON = { 'fees.enabled': true, 'sms.enabled': true, 'nova.enabled': true };
const PRICES = { bronze: 1500, silver: 3000, gold: 5000 };

function setup({ tier = 'silver', flags = FEES_ON, locked = false, coolDown = false, model, meaning, setupState = {} } = {}) {
  const calls = { chat: [], embed: [] };
  const ctx = {
    plan: DEFAULT_PLANS[tier], tier, flags, locked, coolDown, prices: PRICES, shipped: 'A', learned: [],
    now: Date.parse('2026-12-11T06:00:00Z'), // 09:00 in Nairobi
    setupFor: async () => setupState,
    chat: async (req) => { calls.chat.push(req); return model ? model(req) : { ok: true, json: { intent: 'how_to', noteIds: [], reply: 'Here is how.', clarify: null }, neurons: 3 }; },
    embed: async (q, opts) => { calls.embed.push({ q, opts }); return meaning ? meaning(q, opts) : { notes: [], neurons: 0.02 }; },
  };
  return { ctx, calls };
}
const ask = (text, ctx, extra = {}) => answerQuestion({ messages: [{ role: 'teacher', text }], page: { tab: 'students' }, lang: 'en', ...extra }, ctx);
const reply = (json, neurons = 3) => () => ({ ok: true, json, neurons });

describe('small talk and off-limits topics', () => {
  it('greets back with no AI call, no gap and no neurons', async () => {
    const { ctx, calls } = setup();
    const r = await ask('Good morning Nova 👋', ctx);
    expect(r.reply.type).toBe('greeting');
    expect(r.reply.text).toMatch(/^Good morning!/);
    expect(r).toMatchObject({ mode: 'none', neurons: 0, gap: null, intent: 'greeting' });
    expect(calls.chat).toHaveLength(0);
    expect(calls.embed).toHaveLength(0);
  });
  it('answers small talk during a cool-down and on a locked school', async () => {
    expect((await ask('asante sana', setup({ coolDown: true }).ctx)).reply.type).toBe('thanks');
    const r = await ask('what can you do?', setup({ locked: true }).ctx);
    expect(r.reply.type).toBe('about');
    expect(r.reply.text).toMatch(/locked/);
  });
  it('never discusses the superadmin page or the console, and records the question', async () => {
    const { ctx, calls } = setup();
    for (const q of ['How do I get to the superadmin page?', 'what is the owner console']) {
      const r = await ask(q, ctx);
      expect(r.reply.type).toBe('off_topic');
      expect(r.reply.text).not.toMatch(FORBIDDEN_TOPICS);
      expect(r.gap).toMatchObject({ reason: 'forbidden_topic' });
    }
    expect(calls.chat).toHaveLength(0);
  });
});

describe('answering from the notes', () => {
  it('asks the model with the right note, and counts its neurons', async () => {
    const { ctx, calls } = setup({ model: reply({ intent: 'how_to', noteIds: ['blocking'], reply: '1. Tick the student.\n2. Press Block selected.', clarify: null }, 4.2) });
    const r = await ask('how do I block a student', ctx);
    expect(r).toMatchObject({ mode: 'ai', neurons: 4.2, gap: null, intent: 'how_to' });
    expect(r.reply).toMatchObject({ type: 'steps', written: false });
    expect(r.reply.notes[0]).toMatchObject({ id: 'blocking', availability: 'available' });
    expect(calls.chat[0].system).toMatch(/Blocking/);
  });
  it('a greeting in front of a question is not read as the topic', async () => {
    const { ctx } = setup();
    const r = await ask('Hi Nova, how do I approve new students?', ctx);
    // Approvals are switched off at this school: say so, never answer from an
    // unrelated note that happens to be available.
    expect(r.reply.notes[0].id).toBe('approvals');
    expect(r.reply.type).toBe('switched_off');
  });
  it('cuts an over-long model reply', async () => {
    const { ctx } = setup({ model: reply({ intent: 'how_to', noteIds: ['blocking'], reply: 'word '.repeat(400), clarify: '' }) });
    expect((await ask('how do I block a student', ctx)).reply.text.length).toBeLessThanOrEqual(900);
  });
  it('Bronze asking to block the ones who have not paid gets plain blocking, plus one Silver line', async () => {
    const { ctx, calls } = setup({ tier: 'bronze', model: reply({ intent: 'how_to', noteIds: ['blocking'], reply: '1. Tick them.\n2. Press Block selected.', clarify: null }) });
    const r = await ask('how do I block the ones who have not paid', ctx);
    expect(r.reply.notes[0].id).toBe('blocking');
    expect(r.reply.text.match(/Silver/g)).toHaveLength(1);
    expect(calls.chat[0].system).not.toMatch(/Add a new charge/);
    expect(calls.chat[0].system).toMatch(/does NOT include: Blocking for unpaid fees/);
  });
  it('Silver asking the same gets the fee-block steps', async () => {
    const { ctx, calls } = setup({ model: reply({ intent: 'how_to', noteIds: ['fee-blocks'], reply: '1. Tick them.', clarify: null }) });
    const r = await ask('how do I block the ones who have not paid', ctx);
    expect(r.reply.notes[0].id).toBe('fee-blocks');
    expect(calls.chat[0].system).toMatch(/Add a new charge/);
  });
  it('Bronze asking about recording a fee payment: the plan, its price, and no AI', async () => {
    const { ctx, calls } = setup({ tier: 'bronze' });
    const r = await ask('how do I record a fee payment', ctx);
    expect(r.reply).toMatchObject({ type: 'locked', written: true });
    expect(r.reply.notes[0]).toMatchObject({ id: 'record-payment', availability: 'locked_plan', requiredPlan: 'silver', priceKes: 3000 });
    expect(r.reply.text).toMatch(/Silver/);
    expect(r.reply.steps).toEqual([]);
    expect(calls.chat).toHaveLength(0);
  });
  it('a switch that is off is never sold as an upgrade', async () => {
    const { ctx } = setup({ tier: 'gold', flags: { ...FEES_ON, 'fees.enabled': false } });
    const r = await ask('how do I record a fee payment', ctx);
    expect(r.reply.type).toBe('switched_off');
    expect(r.reply.text).not.toMatch(/Silver|Gold|upgrade/i);
    expect(r.reply.steps).toEqual([]);
  });
  it('a feature that needs setting up says what to do first, instead of the steps', async () => {
    const { ctx } = setup({ setupState: { smsReady: false } });
    const r = await ask('how do I send an sms to all parents', ctx);
    expect(r.reply.type).toBe('needs_setup');
    expect(r.reply.text).toMatch(/Set up SMS|set up/i);
    expect(r.reply.steps).toEqual([]);
  });
});

describe('a locked school', () => {
  it('a non-billing question gets the renew reply, not a gap', async () => {
    const { ctx, calls } = setup({ locked: true });
    const r = await ask('how do I block a student', ctx);
    expect(r.reply.type).toBe('locked');
    expect(r.reply.text).toMatch(/renew/i);
    expect(r.gap).toBe(null);
    expect(calls.chat).toHaveLength(0);
    expect(calls.embed).toHaveLength(0);
  });
  it('a billing question is answered from the billing notes, written', async () => {
    const { ctx, calls } = setup({ locked: true });
    const r = await ask('how do I renew my subscription', ctx);
    expect(r.reply.notes[0].id).toBe('billing-renew');
    expect(r.reply.steps.length).toBeGreaterThan(0);
    expect(calls.chat).toHaveLength(0);
  });
});

describe('when the AI is not used or fails', () => {
  it('a cool-down gives the written steps', async () => {
    const { ctx, calls } = setup({ coolDown: true });
    const r = await ask('how do I block a student', ctx);
    expect(r.reply).toMatchObject({ type: 'steps', written: true, cooldown: true });
    expect(r.reply.steps.length).toBeGreaterThan(0);
    expect(calls.chat).toHaveLength(0);
  });
  it('broken JSON or an empty pool gives the written steps, never an error', async () => {
    for (const fail of [{ ok: false, reason: 'bad_json', neurons: 2 }, { ok: false, reason: 'pool_empty', neurons: 0 }, { ok: false, reason: 'timeout', neurons: 0 }]) {
      const r = await ask('how do I block a student', setup({ model: () => fail }).ctx);
      expect(r.reply).toMatchObject({ type: 'steps', written: true });
      expect(r.poolEmpty).toBe(fail.reason === 'pool_empty');
      expect(r.neurons).toBe(fail.neurons);
    }
  });
  it('a model reply naming the superadmin page is thrown away', async () => {
    const { ctx } = setup({ model: reply({ intent: 'how_to', noteIds: ['blocking'], reply: 'Ask your superadmin in the console.', clarify: null }) });
    const r = await ask('how do I block a student', ctx);
    expect(r.reply.written).toBe(true);
    expect(JSON.stringify(r.reply)).not.toMatch(FORBIDDEN_TOPICS);
    expect(r.gap).toMatchObject({ reason: 'forbidden_topic' });
  });
  it('links and HTML are stripped from the model reply; unknown note ids dropped', async () => {
    const { ctx } = setup({ model: reply({ intent: 'how_to', noteIds: ['made-up', 'blocking'], reply: 'Go to <b>Students</b> at https://evil.example/x now.', clarify: null }) });
    const r = await ask('how do I block a student', ctx);
    expect(r.reply.text).toBe('Go to Students at now.');
    expect(r.reply.notes.map((n) => n.id)).toEqual(['blocking']);
  });
});

describe('questions the brain has no words for', () => {
  it('notes found but the model says they do not answer it: a gap, never the wrong steps', async () => {
    const { ctx } = setup({ model: reply({ intent: 'unknown', noteIds: [], reply: '', clarify: null }) });
    const r = await ask('how do I block a student from another school', ctx);
    expect(r.reply.type).toBe('gap');
    expect(r.reply.steps).toEqual([]);
    expect(r.gap).toMatchObject({ reason: 'model_unknown' });
  });
  it('runs the setup checks once for all the notes found', async () => {
    const seen = [];
    const { ctx } = setup();
    ctx.setupFor = async (ids) => { seen.push(ids); return { smsReady: true }; };
    await ask('how do I send an sms to all parents', ctx);
    expect(seen).toHaveLength(1);
  });
  it('offers the notes nearest in meaning as chips, with no chat call', async () => {
    const { ctx, calls } = setup({ meaning: () => ({ notes: [{ id: 'student-details', score: 0.55 }, { id: 'duplicates', score: 0.5 }], neurons: 0.02 }) });
    const r = await ask('the parent got a new line, the old one is on the record', ctx);
    expect(r.reply.type).toBe('clarify');
    // The meaning chips first; 08 tops them up with a near keyword match.
    expect(r.reply.notes.map((n) => n.id).slice(0, 2)).toEqual(['student-details', 'duplicates']);
    expect(r.reply.notes.length).toBeLessThanOrEqual(3);
    expect(r).toMatchObject({ neurons: 0.02, gap: null });
    expect(calls.chat).toHaveLength(0);
  });
  it('tops the meaning chips up with near keyword matches (above half the bar), at most 3 (08)', async () => {
    const { ctx } = setup({ meaning: () => ({ notes: [{ id: 'calendar-events', score: 0.5 }], neurons: 0.02 }) });
    const r = await ask('the timetable', ctx);
    expect(r.reply.type).toBe('clarify');
    // "the timetable" scores under the bar: sessions-classes 4.2, calendar 3.7, scheduled-blocks 3.2.
    expect(r.reply.notes.map((n) => n.id)).toEqual(['calendar-events', 'sessions-classes', 'scheduled-blocks']);
  });
  it('no meaning chips: no keyword chips either, so off-topic stays a kind redirect (08)', async () => {
    const { ctx } = setup({ model: reply({ intent: 'off_topic', noteIds: [], reply: 'x', clarify: null }, 0.5) });
    expect((await ask('the timetable for my bus', ctx)).reply.type).not.toBe('clarify');
  });
  it('off-topic: a kind redirect and no gap', async () => {
    const { ctx } = setup({ model: reply({ intent: 'off_topic', noteIds: [], reply: 'x', clarify: null }, 0.5) });
    const r = await ask('how do I cook pilau', ctx);
    expect(r.reply.type).toBe('off_topic');
    expect(r.gap).toBe(null);
  });
  it('an app question Nova cannot answer is a gap, with the sample masked', async () => {
    const { ctx } = setup({ model: reply({ intent: 'unknown', noteIds: [], reply: 'x', clarify: null }, 0.5) });
    const r = await ask('why does 0712345678 see a grey screen on the class page', ctx);
    expect(r.reply.type).toBe('gap');
    expect(r.gap).toMatchObject({ reason: 'no_match', tab: 'students' });
    expect(r.gap.sample).not.toMatch(/0712345678/);
  });
  it('in a cool-down, a miss is a gap reply without any AI', async () => {
    const { ctx, calls } = setup({ coolDown: true });
    const r = await ask('why does the class page go grey', ctx);
    expect(r.reply.type).toBe('gap');
    expect(calls.chat).toHaveLength(0);
    expect(calls.embed).toHaveLength(0);
  });
});

describe('choosing a chip', () => {
  it('answers from the chosen note directly, never chips again', async () => {
    const { ctx, calls } = setup({ model: reply({ intent: 'how_to', noteIds: ['invoices'], reply: 'Invoices are...', clarify: 'Which one?' }) });
    const r = await ask('the paper the parents get', ctx, { pick: { noteId: 'invoices' } });
    expect(r.reply.type).not.toBe('clarify');
    expect(r.reply.notes[0].id).toBe('invoices');
    expect(calls.embed).toHaveLength(0);
    expect(r.picked).toBe('invoices');
  });
  it('ignores a made-up pick, and a non-billing pick on a locked school', async () => {
    expect((await ask('how do I block a student', setup().ctx, { pick: { noteId: 'nope' } })).reply.notes[0].id).toBe('blocking');
    expect((await ask('x', setup({ locked: true }).ctx, { pick: { noteId: 'blocking' } })).reply.type).toBe('locked');
  });
});

describe('none of these', () => {
  it('records the original question as a gap, with no AI and no chips', async () => {
    const { ctx, calls } = setup();
    const r = await ask('the parent got a new line, the old one is on the record', ctx, { none: true });
    expect(r.reply.type).toBe('gap');
    expect(r.gap).toMatchObject({ reason: 'none_of_these' });
    expect(r.intent).toBe('none_of_these');
    expect(calls.chat).toHaveLength(0);
    expect(calls.embed).toHaveLength(0);
  });
});

describe('a conversation', () => {
  const convo = (...turns) => turns.map((text, i) => ({ role: i % 2 ? 'nova' : 'teacher', text }));
  it('a short follow-up keeps the topic', async () => {
    const { ctx } = setup({ model: reply({ intent: 'how_to', noteIds: ['blocking'], reply: 'Press Cancel Block.', clarify: null }) });
    const r = await answerQuestion({ messages: convo('how do I block a student', '1. Tick the student. 2. Press Block selected.', 'and how do I undo it?'), page: { tab: 'students' }, lang: 'en' }, ctx);
    expect(r.reply.notes[0].id).toBe('blocking');
  });
  it.each(['and how do I undo it?', 'what about for many at once?', 'na kuiondoa je?'])('a short turn that points back is read with the previous question: %s', async (q) => {
    const { ctx } = setup({ model: reply({ intent: 'how_to', noteIds: [], reply: 'Press Cancel Block.', clarify: null }) });
    const r = await answerQuestion({ messages: convo('how do I block a student', '1. Tick the student. 2. Press Block selected.', q), page: { tab: 'students' }, lang: 'en' }, ctx);
    expect(r.reply.notes[0].id).toBe('blocking');
  });
  it.each(['what about sending an sms?', 'Je, ninawezaje kutuma SMS?'])('a follow-up that names a new topic moves to it: %s', async (q) => {
    const { ctx } = setup({ model: reply({ intent: 'how_to', noteIds: [], reply: 'Open Messages.', clarify: null }) });
    const r = await answerQuestion({ messages: convo('how do I block a student', '1. Tick the student. 2. Press Block selected.', q), page: { tab: 'students' }, lang: 'en' }, ctx);
    expect(r.reply.notes[0].id).toBe('sms-send');
  });
  it('a new topic is not pinned by Nova’s last reply', async () => {
    const { ctx } = setup({ model: reply({ intent: 'how_to', noteIds: ['sms-send'], reply: 'Open Messages.', clarify: null }) });
    const r = await answerQuestion({ messages: convo('how do I block a student', 'Tick the student, press Block selected, choose the reason and confirm. Blocked students cannot join.', 'thanks, now how do I send an sms to everyone'), page: { tab: 'students' }, lang: 'en' }, ctx);
    expect(r.reply.notes[0].id).toBe('sms-send');
  });
  it('sends history as data, masked, and never the phone numbers or M-Pesa codes', async () => {
    const { ctx, calls } = setup();
    await answerQuestion({ messages: convo('my number is 0712345678', 'ok', 'how do I approve SL12ABC3DE for a student'), page: { tab: 'students' }, lang: 'en' }, ctx);
    const sent = JSON.stringify(calls.chat[0].messages);
    expect(sent).not.toMatch(/0712345678|SL12ABC3DE/);
    expect(sent).toMatch(/<teacher>/);
  });
});
