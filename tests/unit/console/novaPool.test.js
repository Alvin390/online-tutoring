// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import {
  computeShares, computeLeftovers, runNovaCollect, runNovaShare, runNovaAfternoonCollect, runNovaAfternoonShare, novaAlertFor, CONSOLE_CRON, jobAt, removeLearned,
} from '../../../console/lib/novaPool.js';
import worker from '../../../console/worker.js';

/**
 * 021Fixes / 07 — the console shares the free Workers AI pool between the
 * schools by package, hands spare neurons to busy schools in the afternoon,
 * and tells the owner when the pool keeps running out. One signed call per
 * school per run, so each run stays inside the console's subrequest limit
 * however many schools there are.
 */
function fakeKv() {
  const m = new Map();
  return {
    m,
    get: async (k, type) => { const v = m.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { m.delete(k); },
  };
}
const NIGHT = Date.parse('2026-12-12T00:00:30Z'); // collects 2026-12-11, sets 2026-12-12
const school = (id, status = 'ready') => ({ id, name: `School ${id}`, url: `https://${id}.example`, status });
const day = (plan, over = {}) => ({ date: '2026-12-11', plan, locked: false, novaOn: true, questions: 10, aiAnswers: 8, writtenAnswers: 2, neurons: 100, up: 1, down: 0, mismatch: 0, cooldowns: 0, poolEmptyAt: null, gaps: [], phrases: [], ...over });
/** A signedPost stub: answers from `answers[id][action]`, records every call. */
function poster(answers) {
  const calls = [];
  const post = vi.fn(async (s, _env, path, body) => {
    calls.push({ id: s.id, path, body });
    const a = answers[s.id]?.[body.action];
    if (a instanceof Error || a === undefined) return { ok: false, status: 0, error: 'no answer' };
    return { ok: true, status: 200, body: a };
  });
  return { post, calls };
}

describe('computeShares', () => {
  it('Bronze, Silver, Gold → 1:2:3 of the pool', () => {
    expect(computeShares({ schools: [{ id: 'b', weight: 1 }, { id: 's', weight: 2 }, { id: 'g', weight: 3 }], poolNeurons: 9000 }))
      .toEqual({ b: 1500, s: 3000, g: 4500 });
  });
  it('a weight-0 school gets 0; one school alone gets everything; the remainder goes to the heaviest', () => {
    expect(computeShares({ schools: [{ id: 'a', weight: 2 }, { id: 'l', weight: 0 }], poolNeurons: 9000 })).toEqual({ a: 9000, l: 0 });
    expect(computeShares({ schools: [{ id: 'a', weight: 1 }, { id: 'b', weight: 2 }], poolNeurons: 100 })).toEqual({ a: 33, b: 67 });
    expect(computeShares({ schools: [{ id: 'l', weight: 0 }], poolNeurons: 9000 })).toEqual({ l: 0 });
    expect(computeShares({ schools: [{ id: 'a', weight: 1 }, { id: 'b', weight: 2 }, { id: 'c', weight: 3 }, { id: 'd', weight: 1 }], poolNeurons: 9000 }))
      .toEqual({ a: 1285, b: 2571, c: 3859, d: 1285 });
  });
});

describe('computeLeftovers', () => {
  it('only schools that used 80% or more of their share receive, by weight', () => {
    const shares = { a: 1500, b: 3000, c: 4500 };
    expect(computeLeftovers({ used: { a: 1400, b: 3000, c: 100 }, shares, weights: { a: 1, b: 2, c: 3 }, poolNeurons: 9000 }))
      .toEqual({ a: 1500, b: 3000 });
  });
  it('nobody busy, or nothing left → nothing handed out', () => {
    expect(computeLeftovers({ used: { a: 10 }, shares: { a: 1500 }, weights: { a: 1 }, poolNeurons: 9000 })).toEqual({});
    expect(computeLeftovers({ used: { a: 9000 }, shares: { a: 9000 }, weights: { a: 1 }, poolNeurons: 9000 })).toEqual({});
  });
});

describe('the night', () => {
  const schools = [school('b'), school('s'), school('g'), school('locked'), school('gone'), school('new', 'provisioning')];
  const answers = {
    b: { collect: day('bronze'), setDay: { ok: true } },
    s: { collect: day('silver', { poolEmptyAt: Date.parse('2026-12-11T10:00:00Z') }), setDay: { ok: true } },
    g: { collect: day('gold'), setDay: new Error('down') },
    locked: { collect: day('gold', { locked: true }), setDay: { ok: true } },
    gone: { setDay: { ok: true } },
  };
  it('00:00 collects yesterday from every ready school, one call each, and keeps the day', async () => {
    const env = { CONSOLE_KV: fakeKv() };
    const { post, calls } = poster(answers);
    const r = await runNovaCollect(env, { post, now: NIGHT, schools });
    expect(calls.map((c) => `${c.id}:${c.body.action}:${c.body.date}`)).toEqual(['b:collect:2026-12-11', 's:collect:2026-12-11', 'g:collect:2026-12-11', 'locked:collect:2026-12-11', 'gone:collect:2026-12-11']);
    expect(r).toMatchObject({ date: '2026-12-11', collected: 4, failed: ['gone'] });
    const kept = await env.CONSOLE_KV.get('nova:day:2026-12-11', 'json');
    expect(kept.total).toMatchObject({ questions: 40, neurons: 400 });
    expect(kept.ranOutEarly).toBe(true); // School s ran dry at 13:00 Nairobi
    expect(kept.schools.b).toMatchObject({ name: 'School b', plan: 'bronze', questions: 10 });
  });
  it('00:05 sets the day\'s shares by weight; a locked school gets 0; one not reached is left on its default; one failure stops nothing', async () => {
    const env = { CONSOLE_KV: fakeKv(), NOVA_DAILY_NEURONS: '9000' };
    await runNovaCollect(env, { post: poster(answers).post, now: NIGHT, schools });
    const { post, calls } = poster(answers);
    const r = await runNovaShare(env, { post, now: NIGHT + 5 * 60e3, schools });
    const set = Object.fromEntries(calls.map((c) => [c.id, c.body]));
    // weights: b 1, s 2, g 3, locked 0 → 6 parts of 9000. "gone" wasn't reached
    // at midnight: no call, so it keeps the school's default share if it's back.
    expect(set.b).toMatchObject({ action: 'setDay', date: '2026-12-12', shareNeurons: 1500, learnedWords: [] });
    expect(set.s.shareNeurons).toBe(3000);
    expect(set.g.shareNeurons).toBe(4500);
    expect(set.locked.shareNeurons).toBe(0);
    expect(set.gone).toBeUndefined();
    expect(r).toMatchObject({ date: '2026-12-12', set: 3, failed: ['g'], skipped: ['gone'] });
    expect((await env.CONSOLE_KV.get('nova:shares:2026-12-12', 'json')).shares.g).toBe(4500);
  });
  it('50 schools: each run is still one call per school', async () => {
    const many = Array.from({ length: 50 }, (_, i) => school(`s${i}`));
    const all = Object.fromEntries(many.map((s) => [s.id, { collect: day('silver'), setDay: { ok: true } }]));
    const env = { CONSOLE_KV: fakeKv() };
    const a = poster(all);
    await runNovaCollect(env, { post: a.post, now: NIGHT, schools: many });
    const b = poster(all);
    await runNovaShare(env, { post: b.post, now: NIGHT + 300e3, schools: many });
    expect(a.calls).toHaveLength(50);
    expect(b.calls).toHaveLength(50);
  });
});

describe('learned wordings at night (08)', () => {
  const ph = (phrase, noteId, teachers) => ({ phrase, noteId, teachers, lastAt: 1 });
  it('collect adopts wordings 3 teachers taught (any schools); share sends them; a removed one stops', async () => {
    const env = { CONSOLE_KV: fakeKv() };
    const schools = [school('a'), school('b'), school('d')];
    const answers = {
      a: { collect: day('silver', { phrases: [ph('time', 'sessions-classes', ['t1', 't2'])] }), setDay: { ok: true } },
      b: { collect: day('gold', { phrases: [ph('time', 'sessions-classes', ['t3']), ph('money', 'billing-renew', ['t4', 't5'])] }), setDay: { ok: true } },
      d: { collect: day('gold', { demo: true, phrases: [ph('money', 'billing-renew', ['t6'])] }), setDay: { ok: true } },
    };
    await runNovaCollect(env, { post: poster(answers).post, now: NIGHT, schools });
    const { post, calls } = poster(answers);
    await runNovaShare(env, { post, now: NIGHT + 300e3, schools });
    expect(calls[0].body.learnedWords).toEqual([{ phrase: 'time', noteId: 'sessions-classes' }]);

    await removeLearned(env, { phrase: 'time', noteId: 'sessions-classes' });
    await runNovaCollect(env, { post: poster(answers).post, now: NIGHT + 86_400_000, schools });
    const again = poster(answers);
    await runNovaShare(env, { post: again.post, now: NIGHT + 86_400_000 + 300e3, schools });
    expect(again.calls[0].body.learnedWords).toEqual([]);
  });
});

describe('the afternoon', () => {
  it('14:00 collects today; 14:05 hands what is left to the busy schools', async () => {
    const env = { CONSOLE_KV: fakeKv(), NOVA_DAILY_NEURONS: '9000' };
    const AFTERNOON = Date.parse('2026-12-12T11:00:30Z');
    await env.CONSOLE_KV.put('nova:shares:2026-12-12', JSON.stringify({ shares: { a: 3000, b: 6000 }, weights: { a: 1, b: 2 } }));
    const answers = { a: { collect: day('bronze', { date: '2026-12-12', neurons: 2900 }), addShare: { ok: true, applied: true } }, b: { collect: day('silver', { date: '2026-12-12', neurons: 100 }), addShare: { ok: true } } };
    const schools = [school('a'), school('b')];
    await runNovaAfternoonCollect(env, { post: poster(answers).post, now: AFTERNOON, schools });
    const { post, calls } = poster(answers);
    const r = await runNovaAfternoonShare(env, { post, now: AFTERNOON + 300e3, schools });
    expect(calls).toEqual([{ id: 'a', path: '/api/platform/nova', body: { action: 'addShare', date: '2026-12-12', extraNeurons: 6000 } }]);
    expect(r).toMatchObject({ handedOut: 6000 });
  });
});

describe('the weekly alert', () => {
  const days = (flags) => Object.fromEntries(flags.map((early, i) => [`2026-12-${String(5 + i).padStart(2, '0')}`, { ranOutEarly: early }]));
  it('3 early days in 7 → one alert; none again within 7 days', () => {
    const a = novaAlertFor({ days: days([true, false, true, false, true, false, false]), lastAlertAt: null, now: NIGHT });
    expect(a.subject).toMatch(/Nova ran out before 6 pm on 3 days/);
    expect(a.text).toMatch(/Workers Paid plan/);
    expect(novaAlertFor({ days: days([true, true, true, true, false, false, false]), lastAlertAt: NIGHT - 2 * 86_400_000, now: NIGHT })).toBeNull();
    expect(novaAlertFor({ days: days([true, true, false, false, false, false, false]), lastAlertAt: null, now: NIGHT })).toBeNull();
  });
});

describe('the console Worker', () => {
  // The free plan allows 5 cron triggers per ACCOUNT, one per school plus the
  // console: one expression for all the console's jobs keeps that budget.
  it('one cron trigger; the time picks the job', async () => {
    const { readFileSync } = await import('node:fs');
    const conf = readFileSync(new URL('../../../console/wrangler.jsonc', import.meta.url), 'utf8');
    expect(JSON.parse(conf.replace(/^\s*\/\/.*$/gm, '')).triggers.crons).toEqual([CONSOLE_CRON]);
    const at = (iso) => jobAt(Date.parse(iso));
    expect(at('2026-12-12T00:00:00Z')).toBe('nova-collect');
    expect(at('2026-12-12T00:05:00Z')).toBe('nova-share');
    expect(at('2026-12-12T04:00:00Z')).toBe('digest');
    expect(at('2026-12-12T04:05:00Z')).toBeNull();
    expect(at('2026-12-12T11:00:00Z')).toBe('nova-afternoon-collect');
    expect(at('2026-12-12T11:05:00Z')).toBe('nova-afternoon-share');
    // A late run (the scheduler can lag by seconds) still finds its job.
    expect(at('2026-12-12T00:05:40Z')).toBe('nova-share');
    const env = { CONSOLE_KV: fakeKv() };
    const r = await worker.scheduled({ cron: '5 0 * * *', scheduledTime: NIGHT + 300e3 }, env, { waitUntil: () => {} });
    expect(r).toMatchObject({ job: 'nova-share' });
  });
});
