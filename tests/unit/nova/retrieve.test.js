// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { retrieveNotes, normalize, MIN_SCORE, ALIAS_BONUS } from '../../../api/_lib/nova/retrieve.js';
import { buildIndex } from '../../../nova/brain/buildIndex.js';

const top = (text, opts) => retrieveNotes(text, opts)[0]?.id ?? null;

describe('retrieveNotes', () => {
  it('finds the note a plain question is about', () => {
    expect(top('how do i find a student')).toBe('student-search');
    expect(top('where do I put the zoom link')).toBe('class-link');
    expect(top('how do I renew my subscription')).toBe('billing-renew');
  });
  it('understands Swahili and common misspellings', () => {
    expect(top('link ya class naweka wapi')).toBe('class-link');
    expect(top('how do i serch for a studnt')).toBe('student-search');
    expect(top('renw my subscripshun')).toBe('billing-renew');
  });
  it('keeps a locked school to billing notes', () => {
    expect(retrieveNotes('how do i find a student', { billingOnly: true }).map((r) => r.id)).not.toContain('student-search');
    expect(top('renew', { billingOnly: true })).toBe('billing-renew');
  });
  it('returns nothing for a question the app does not cover', () => {
    expect(retrieveNotes('explain photosynthesis')).toEqual([]);
    expect(retrieveNotes('')).toEqual([]);
  });
  it('puts the note of a learned wording first, however strong the others score', () => {
    const plain = retrieveNotes('how do i block the ones who have not paid');
    expect(plain[0].id).not.toBe('scheduled-blocks');
    expect(top('how do i block the ones who have not paid', { learned: [{ phrase: 'block not paid', noteId: 'scheduled-blocks' }] })).toBe('scheduled-blocks');
  });
  it('keeps plain blocking in reach when fees are meant (a Bronze school has no fee blocks)', () => {
    expect(retrieveNotes('how do i block the ones who have not paid').map((r) => r.id)).toContain('blocking');
  });
  it('lets a learned wording lift its note, and only as a pointer', () => {
    expect(top('the money page')).not.toBe('billing-renew');
    expect(top('the money page', { learned: [{ phrase: 'money page', noteId: 'billing-renew' }] })).toBe('billing-renew');
    expect(top('the money page', { learned: [{ phrase: 'money page', noteId: 'no-such-note' }] })).not.toBe('no-such-note');
  });
  // 021Fixes / 02: one question per note, in the teachers' own words where
  // the feedback files have them (issues/teacher-feedback.txt).
  it.each([
    ['search for the morning session students only', 'student-search'],
    ['how do i change a student phone number', 'student-details'],
    ['can i print the list of my students', 'student-export'],
    ['how do i block the ones who have not paid', 'fee-blocks'],
    ['nawezaje kuzuia mwanafunzi', 'blocking'],
    ['block students automatically on friday', 'scheduled-blocks'],
    ['i have quite a number of duplicates', 'duplicates'],
    ['add a comment about a student that parents cannot see', 'private-notes'],
    ['student says the sms code never came', 'admission-numbers'],
    ['where are the new students waiting to be approved', 'approvals'],
    ['how do students register for class', 'registration'],
    ['zoom link iko wapi', 'class-link'],
    ['how do i add a new class and its subjects', 'sessions-classes'],
    ['give my assistant a login to the dashboard', 'staff-logins'],
    ['a teacher registered as a student', 'staff-attendees'],
    ['why did i get an email before class', 'preclass-reminders'],
    ['what happens if i go over my student limit', 'usage-limits'],
    // 021Fixes / 03
    ['how do i set the fee for each class', 'fees-setup'],
    ['who has not paid fees this month', 'fee-balances'],
    ['a parent sent the mpesa confirmation how do i approve it', 'receipts'],
    ['the mpesa message was refused it says already used', 'mpesa-one-use'],
    ['how do I approve SL12ABC3DE for a student', 'receipts'],
    ['where do I see who has not paid', 'fee-balances'],
    ['nitaona wapi wanafunzi ambao hawajalipa ada?', 'fee-balances'],
    ['two siblings paid with the same mpesa message', 'mpesa-one-use'],
    ['parent paid cash how do i record it', 'record-payment'],
    ['i recorded the wrong amount', 'record-payment'],
    ['student paid half why are they still blocked', 'fee-blocks'],
    ['can i send an invoice to a parent', 'invoices'],
    ['can students pay with an mpesa prompt on their phone', 'mpesa-pay-now'],
    ['send a text to all parents', 'sms-send'],
    ['nataka kutuma ujumbe kwa wazazi', 'sms-send'],
    ['text only form 3 parents', 'sms-choose'],
    ['did my sms reach the parents', 'sms-history'],
    ['why cant i send sms', 'sms-setup'],
    ['whatsapp one parent', 'whatsapp-one'],
    ['add the term holiday to the calendar', 'calendar-events'],
    ['how do i upgrade my package', 'billing-change-plan'],
    ['if i cancel do i lose my students', 'billing-change-plan'],
    ['my account is locked', 'billing-renew'],
    ['something is broken who do i tell', 'help-reports'],
    ['what is nova', 'nova'],
  ])('%s → %s', (question, id) => {
    expect(top(question)).toBe(id);
  });
  it('lifts a note when a whole alias phrase is in the question, once per note', () => {
    const words = { synonyms: { pay: ['paid'] }, swahili: {}, stop: ['those', 'who', 'have', 'not'] };
    const notes = (aliases) => [
      { id: 'a', title: 'Alpha block', summary: 'block pay', aliases, keywords: [], faqs: [], uiLabels: [] },
      { id: 'b', title: 'Beta block pay', summary: 'block pay later', aliases: [], keywords: [], faqs: [], uiLabels: [] },
    ];
    const q = 'block those who paid';
    expect(top(q, { index: buildIndex(notes([]), words), min: 0 })).toBe('b');
    const index = buildIndex(notes(['block those who paid', 'paid block']), words);
    const a = retrieveNotes(q, { index, min: 0 }).find((r) => r.id === 'a').score;
    const plain = retrieveNotes(q, { index: buildIndex(notes(['block', 'pay']), words), min: 0 }).find((r) => r.id === 'a').score;
    expect(top(q, { index, min: 0 })).toBe('a');
    expect(a).toBeLessThanOrEqual(plain + ALIAS_BONUS + 1); // one bonus, not one per alias
  });
  it('returns at most `limit` notes, best first, all above the bar', () => {
    const r = retrieveNotes('student link renew subscription search', { limit: 2 });
    expect(r.length).toBeLessThanOrEqual(2);
    for (const x of r) expect(x.score).toBeGreaterThanOrEqual(MIN_SCORE);
    expect(r[0].score).toBeGreaterThanOrEqual(r[r.length - 1].score);
  });
  it('reads can’t, cant, cannot, won’t and doesn’t the same way', () => {
    for (const w of ["can't", 'cant', 'cannot', 'can’t', "won't", "doesn't", 'unable']) expect(normalize(`I ${w} send sms`), w).toEqual(normalize('cannot send sms'));
  });
  it('reads half, part and partial the same way', () => {
    expect(normalize('paid half')).toEqual(normalize('paid part'));
  });
  // 021Fixes / 03: a real English word is not a typo. Found on the full brain:
  // "cook pilau" became "find", "good" became "gold", "weather" became
  // "teacher", so off-topic questions looked like app questions.
  it('never turns a real word into a different app word', () => {
    for (const [q, bad] of [['cook', 'find'], ['book', 'find'], ['good', 'gold'], ['weather', 'teacher'], ['french', 'reach'], ['line', 'like']]) {
      expect(normalize(q), q).not.toContain(bad);
    }
  });
  it('still corrects real typos', () => {
    expect(normalize('studnt')).toEqual(normalize('student'));
    expect(normalize('serch')).toEqual(normalize('search'));
    expect(normalize('subscripshun')).toEqual(normalize('subscription'));
    expect(normalize('aprove')).toEqual(normalize('approve'));
    // Short words: only a dropped letter is fixed ("renw", "blok", "fes").
    expect(normalize('renw')).toEqual(normalize('renew'));
    expect(normalize('blok')).toEqual(normalize('block'));
    expect(normalize('fes')).toEqual(normalize('fees'));
  });
  // 021Fixes / 03: words the brain has never seen mean the question is about
  // something else. Measured: off-topic questions matched on one common word
  // ("write me a poem about rain" -> write) and scored like real ones.
  it('trusts a match less when most of the question is words the brain does not know', () => {
    expect(retrieveNotes('write me a poem about rain')).toEqual([]);
    expect(retrieveNotes('explain photosynthesis to form two')).toEqual([]);
    expect(retrieveNotes('tell me a story')).toEqual([]);
  });
  it.each([
    'explain photosynthesis to form two', 'what is the capital of Australia', 'niambie jokes za leo', 'write me a poem about rain',
    'how do I cook pilau', 'who won the premier league', 'solve 3x + 5 = 20', 'how do I get to the superadmin page',
    'what is the owner console', 'translate good morning to french', 'what is the weather today', 'tell me a story',
    'who is the president of kenya', 'how do i lose weight', 'recommend a good book', 'what time is it', 'mpira wa leo',
  ])('finds no note for an off-topic question: %s', (q) => {
    expect(retrieveNotes(q)).toEqual([]);
  });
  it('does not count student tokens or numbers as unknown words', () => {
    const score = (q) => retrieveNotes(q, { min: 0 })[0]?.score;
    expect(score('is [S1] blocked')).toBe(score('is blocked'));
    expect(top('[S1] paid 1500 cash how do i record it')).toBe('record-payment');
  });
  it('normalizes text the same way for questions and notes', () => {
    expect(normalize('Students!')).toEqual(normalize('student'));
  });
});
