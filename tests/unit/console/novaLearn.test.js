// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { adoptPhrases, MAX_LEARNED } from '../../../console/lib/novaLearn.js';

/**
 * 021Fixes / 08 — the console adopts a wording for every school once 3
 * different teachers (across any schools) picked the same note for it.
 */
const c = (schoolId, phrase, noteId, teachers, lastAt = 1) => ({ schoolId, phrase, noteId, teachers, lastAt });

describe('adoptPhrases', () => {
  it('2 teachers: not adopted; 3 across two schools: adopted', () => {
    expect(adoptPhrases([c('a', 'timetable', 'sessions-classes', ['t1', 't2'])]).learnedWords).toEqual([]);
    const r = adoptPhrases([c('a', 'timetable', 'sessions-classes', ['t1', 't2']), c('b', 'timetable', 'sessions-classes', ['t9'])]);
    expect(r.learnedWords).toEqual([{ phrase: 'timetable', noteId: 'sessions-classes' }]);
  });
  it('the same teacher hash counts once', () => {
    expect(adoptPhrases([c('a', 'timetable', 'sessions-classes', ['t1', 't1', 't1'])]).learnedWords).toEqual([]);
  });
  it('a wording claimed by two notes is adopted for neither, and listed', () => {
    const r = adoptPhrases([c('a', 'timetable', 'sessions-classes', ['t1', 't2', 't3']), c('b', 'timetable', 'calendar-events', ['t4', 't5', 't6'])]);
    expect(r.learnedWords).toEqual([]);
    expect(r.conflicts).toEqual([{ phrase: 'timetable', noteIds: ['calendar-events', 'sessions-classes'] }]);
  });
  it('a removed wording is not adopted again', () => {
    const r = adoptPhrases([c('a', 'timetable', 'sessions-classes', ['t1', 't2', 't3'])], { blocked: ['timetable|sessions-classes'] });
    expect(r.learnedWords).toEqual([]);
  });
  it('demo schools teach nothing (the owner demoing chips is one person)', () => {
    const r = adoptPhrases([c('a', 'timetable', 'sessions-classes', ['t1', 't2']), c('demo', 'timetable', 'sessions-classes', ['t3'])], { demoSchools: ['demo'] });
    expect(r.learnedWords).toEqual([]);
  });
  it('at most 500, the most recent first', () => {
    const many = Array.from({ length: 501 }, (_, i) => c('a', `phrase ${i}`, 'blocking', ['t1', 't2', 't3'], i));
    const r = adoptPhrases(many);
    expect(MAX_LEARNED).toBe(500);
    expect(r.learnedWords).toHaveLength(500);
    expect(r.learnedWords[0].phrase).toBe('phrase 500');
    expect(r.learnedWords.some((w) => w.phrase === 'phrase 0')).toBe(false);
  });
});
