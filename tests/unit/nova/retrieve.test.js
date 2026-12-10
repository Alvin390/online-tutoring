// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { retrieveNotes, normalize, MIN_SCORE } from '../../../api/_lib/nova/retrieve.js';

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
