import { describe, it, expect } from 'vitest';
import { learnedPhrase } from '../../../api/_lib/nova/learn.js';
import { retrieveNotes } from '../../../api/_lib/nova/retrieve.js';

/**
 * 021Fixes / 08 — layer 1: the wording a teacher confirmed by picking a chip.
 * Stored redacted and normalized; it only ever points to a note, never says
 * anything itself.
 */
const top = (q, learned) => retrieveNotes(q, { learned })[0]?.id;

describe('learnedPhrase', () => {
  it('is the normalized question: no student tokens, digits, codes or filler', () => {
    expect(learnedPhrase('Hi Nova, how do I renw [S1] plan 0712345678?')).toBe('renew plan');
    expect(learnedPhrase('QHX12AB3CD imeingia wapi')).toMatch(/^mpesa/);
    expect(learnedPhrase('[S1] [S2]')).toBeNull();
    expect(learnedPhrase('x'.repeat(30) + ' ' + 'y'.repeat(30) + ' ' + 'z'.repeat(30)).length).toBeLessThanOrEqual(80);
  });
  it('a wording that points back to the last answer is not learned', () => {
    expect(learnedPhrase('and how do I undo it?')).toBeNull();
  });
});

describe('a learned wording, round trip', () => {
  it('the same question, typo and all, finds the learned note first', () => {
    const learned = [{ phrase: learnedPhrase('where is the timetabel'), noteId: 'sessions-classes' }];
    expect(top('where is the timetabel', learned)).toBe('sessions-classes');
  });
  it('a wording of words the brain has never seen still reaches its note', () => {
    const q = 'ile kitu ya kuzima';
    expect(retrieveNotes(q)).toEqual([]);
    expect(top(q, [{ phrase: learnedPhrase(q), noteId: 'blocking' }])).toBe('blocking');
  });
  it('a short learned wording does not take over a longer, different question', () => {
    const learned = [{ phrase: 'money page', noteId: 'billing-renew' }];
    expect(top('the money page', learned)).toBe('billing-renew');
    expect(top('how do i send an sms reminder to every parent about the money page', learned)).toBe('sms-send');
  });
});
