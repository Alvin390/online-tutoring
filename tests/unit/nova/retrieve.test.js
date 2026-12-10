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
    ['how do i block the ones who have not paid', 'blocking'],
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
  ])('%s → %s', (question, id) => {
    expect(top(question)).toBe(id);
  });
  it('lifts a note when a whole alias phrase is in the question, once per note', () => {
    const words = { synonyms: { pay: ['paid'] }, swahili: {}, stop: ['those', 'who', 'have', 'not'] };
    const notes = (aliases) => [
      { id: 'a', title: 'Alpha block', summary: 'block pay', aliases, keywords: [], faqs: [], uiLabels: [] },
      { id: 'b', title: 'Beta block pay', summary: 'block pay later', aliases: [], keywords: [], faqs: [], uiLabels: [] },
    ];
    const q = 'block those who have not paid';
    expect(top(q, { index: buildIndex(notes([]), words), min: 0 })).toBe('b');
    const index = buildIndex(notes(['block those who have not paid', 'not paid block']), words);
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
  it('normalizes text the same way for questions and notes', () => {
    expect(normalize('Students!')).toEqual(normalize('student'));
  });
});
