// @vitest-environment node
import { describe, it, expect } from 'vitest';
import INDEX from '../../../nova/brain/index.generated.json';
import { retrieveNotes, MIN_SCORE } from '../../../api/_lib/nova/retrieve.js';
import { SUGGESTIONS, suggestionsFor } from '../../../src/features/nova/suggestions.js';
import { DEFAULT_PLANS } from '../../../api/_lib/plans.js';

/**
 * 021Fixes / 05: a starter question is the teacher's first tap. It must land
 * on its note, first and above the bar, and only be offered where the school
 * can use that note.
 */
const all = Object.entries(SUGGESTIONS).flatMap(([tab, list]) => list.map((s) => [tab, s]));

describe('starter questions', () => {
  it.each(all.map(([tab, s]) => [tab, s.q, s]))('%s: "%s" lands on its note', (_tab, _q, s) => {
    const [first] = retrieveNotes(s.q);
    expect(first?.id).toBe(s.note);
    expect(first.score).toBeGreaterThanOrEqual(MIN_SCORE);
  });
  it.each(all.map(([tab, s]) => [tab, s.note, s]))('%s: %s carries its note\u2019s plan feature and switches', (_tab, _id, s) => {
    const note = INDEX.notes[s.note];
    expect(s.feature).toBe(note.planFeature);
    expect([...s.flags].sort()).toEqual([...note.flags].sort());
  });
  it('shows no fee starters on Bronze, and billing starters on a locked school', () => {
    expect(suggestionsFor('fees', { features: DEFAULT_PLANS.bronze.features, flags: { 'fees.enabled': true } })).toEqual([]);
    expect(suggestionsFor('fees', { features: DEFAULT_PLANS.silver.features, flags: { 'fees.enabled': true } })).toHaveLength(3);
    expect(suggestionsFor('students', { features: DEFAULT_PLANS.gold.features, flags: {}, locked: true })[0]).toMatch(/renew/);
  });
});
