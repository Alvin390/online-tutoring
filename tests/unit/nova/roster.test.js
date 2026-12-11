import { describe, it, expect } from 'vitest';
import { redactTurns, restoreTokens } from '../../../src/features/nova/roster/redact.js';
import { rosterRecords, countFor } from '../../../src/features/nova/roster/rosterView.js';

/**
 * 021Fixes / 06: names and phone numbers are swapped for [S1] tokens before
 * a question leaves the browser, and counts are read from the same search
 * index the Students tab filters with, so "Show them" lands on that many rows.
 */
const st = (id, studentName, extra = {}) => ({ id, studentName, parentPhone: id, class: 'Form 2', ...extra });
const roster = (over = {}) => ({
  loading: false,
  tabs: [{ id: 'morning', name: 'Morning' }, { id: 'evening', name: 'Evening' }],
  sessions: [{ id: 'morning', name: 'Morning' }, { id: 'evening', name: 'Evening' }],
  studentsBySession: {
    morning: [
      st('254711000001', 'Brian Otieno', { blocked: true, feeBalance: 1500 }),
      st('254711000002', 'Grace Wanjiru', { feeBalance: 0 }),
      st('254711000003', 'Achieng Atieno', { approvalStatus: 'pending' }),
    ],
    evening: [
      st('254711000004', 'Brian Kamau', { feeBalance: 200, scheduledBlock: { batchId: 'b1', atMs: Date.parse('2026-12-20T05:00:00Z') } }),
      st('254711000005', 'Mercy Neema Wambui', { approvalStatus: 'rejected' }),
    ],
  },
  staffBySession: { morning: [st('254722000009', 'Peter Mwangi', { staff: true })], evening: [] },
  pendingApprovals: [st('254711000003', 'Achieng Atieno', { approvalStatus: 'pending' }), st('254733000001', 'Faith Hidden', { approvalStatus: 'pending' })],
  ...over,
});
const records = () => rosterRecords(roster()).all;
const one = (text) => redactTurns([{ role: 'teacher', text }], records());

describe('redaction', () => {
  it('one name shared by two students is one token with two matches', () => {
    const { turns, map } = one('is brian blocked?');
    expect(turns[0].text).toBe('is [S1] blocked?');
    expect(map.S1.typed).toBe('brian');
    expect(map.S1.keys.sort()).toEqual(['evening/254711000004', 'morning/254711000001']);
  });
  it('a full name is one student, and wins over the first name alone', () => {
    const { turns, map } = one('Has Brian Kamau paid?');
    expect(turns[0].text).toBe('Has [S1] paid?');
    expect(map.S1.keys).toEqual(['evening/254711000004']);
  });
  it('a phone number is a token, matched to its student in any form', () => {
    for (const phone of ['0711000002', '+254 711 000 002', '711-000-002']) {
      const { turns, map } = one(`call ${phone} please`);
      expect(turns[0].text).toBe('call [S1] please');
      expect(map.S1.keys).toEqual(['morning/254711000002']);
    }
    const unknown = one('who is 0799999999');
    expect(unknown.turns[0].text).toBe('who is [S1]');
    expect(unknown.map.S1.keys).toEqual([]);
  });
  it('a common word that is also a name is left alone unless it is written as a name', () => {
    expect(one('what is the grace period').turns[0].text).toBe('what is the grace period');
    expect(one('is Grace Wanjiru blocked').turns[0].text).toBe('is [S1] blocked');
    expect(one('has Grace paid').turns[0].text).toBe('has [S1] paid');
    expect(one('neema ni nini').turns[0].text).toBe('neema ni nini');
  });
  it('plan names and app words are never students', () => {
    const r = rosterRecords(roster({ studentsBySession: { morning: [st('254711000010', 'Silver Gold')], evening: [] } })).all;
    expect(redactTurns([{ role: 'teacher', text: 'what does silver include' }], r).turns[0].text).toBe('what does silver include');
  });
  it('one map for the whole conversation: the same student keeps one token', () => {
    const { turns, map } = redactTurns([
      { role: 'teacher', text: 'is Achieng blocked' },
      { role: 'nova', text: "Here's what your dashboard shows for Achieng." },
      { role: 'teacher', text: 'and Grace Wanjiru?' },
    ], records());
    expect(turns.map((t) => t.text)).toEqual(['is [S1] blocked', "Here's what your dashboard shows for [S1].", 'and [S2]?']);
    expect(Object.keys(map)).toEqual(['S1', 'S2']);
  });
  it('a possessive keeps its ending outside the token', () => {
    expect(one("what's Achieng's balance?").turns[0].text).toBe("what's [S1]'s balance?");
    expect(one('is Brian Otieno’s fee paid').turns[0].text).toBe('is [S1]’s fee paid');
    expect(one("the Kamaus' balance").turns[0].text).toBe("the Kamaus' balance");
  });
  it('with no roster, names already met in the chat are still caught', () => {
    const extras = [{ typed: 'Brian Otieno', keys: ['morning/254711000001'] }, { typed: 'achieng', keys: ['morning/254711000003'] }, { typed: 'Grace', keys: ['morning/254711000002'] }];
    const { turns, map } = redactTurns([{ role: 'teacher', text: "is Brian Otieno's balance paid, and achieng? what is the grace period" }], [], extras);
    // The stop-name rule still holds for names met before.
    expect(turns[0].text).toBe("is [S1]'s balance paid, and [S2]? what is the grace period");
    expect(map.S1.keys).toEqual(['morning/254711000001']);
  });
  it('restores tokens to the words the teacher typed', () => {
    const { map } = one('is brian blocked');
    expect(restoreTokens("Here's what your dashboard shows for [S1].", map)).toBe("Here's what your dashboard shows for brian.");
    expect(restoreTokens('[S9] stays', map)).toBe('[S9] stays');
  });
  it('2,000 students: the name index and a redaction take under 30 ms', () => {
    // The search records are the dashboard's own, already built and cached
    // per snapshot; what Nova adds is its name index and the redaction.
    const word = (n) => { let w = ''; do { w = String.fromCharCode(97 + (n % 26)) + w; n = Math.floor(n / 26); } while (n); return w; };
    const big = { ...roster(), studentsBySession: { morning: Array.from({ length: 2000 }, (_, i) => st(`2547${String(i).padStart(8, '0')}`, `Kid${word(i)} Surname${word(i % 97)}`)), evening: [] } };
    const all = rosterRecords(big).all;
    const t0 = performance.now();
    const { turns } = redactTurns([{ role: 'teacher', text: `is Kid${word(1999)} Surname${word(1999 % 97)} blocked and has Kid${word(5)} paid` }], all);
    const first = performance.now() - t0;
    const t1 = performance.now();
    redactTurns([{ role: 'teacher', text: `and Kid${word(7)}?` }], all);
    expect(turns[0].text).toBe('is [S1] blocked and has [S2] paid');
    expect(first).toBeLessThan(30);
    expect(performance.now() - t1).toBeLessThan(5);
  });
});

describe('counts', () => {
  it('match the Students tab filters, and link to them', () => {
    const r = roster();
    expect(countFor('blocked', r)).toMatchObject({ n: 1, href: '/dashboard/students?status=blocked&scope=all' });
    expect(countFor('owing', r)).toMatchObject({ n: 2, href: '/dashboard/students?status=owes&scope=all' });
    expect(countFor('scheduled', r).n).toBe(1);
    expect(countFor('rejected', r).n).toBe(1);
    expect(countFor('all', r)).toMatchObject({ n: 5, href: '/dashboard/students?scope=all' });
    expect(countFor('staff', r)).toMatchObject({ n: 1, href: '/dashboard/staff' });
  });
  it('waiting is the Approvals badge, which covers every session', () => {
    expect(countFor('waiting', roster())).toMatchObject({ n: 2, href: '/dashboard/approvals' });
  });
  it('names up to 5 of them', () => {
    expect(countFor('owing', roster()).names).toEqual(['Brian Otieno', 'Brian Kamau']);
  });
});
