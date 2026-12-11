// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { pageHtml } from '../../../console/page.js';
import { novaSummary, forClaude } from '../../../console/lib/novaPool.js';

/**
 * 021Fixes / 07 — the console's Nova section: per school, yesterday and the
 * last 7 days; a red row when 👎 is over 10% on 30 or more answers (the
 * "switch model" signal); the pool and the early run-outs.
 */
const NOW = Date.parse('2026-12-12T08:00:00Z');
const row = (name, over = {}) => ({ name, plan: 'silver', questions: 10, aiAnswers: 8, writtenAnswers: 2, neurons: 100, up: 5, down: 0, mismatch: 0, cooldowns: 0, gaps: [], weight: 2, ...over });
const days = {
  '2026-12-11': { date: '2026-12-11', ranOutEarly: true, schools: { a: row('Hill School', { neurons: 2700 }), b: row('Lake School', { aiAnswers: 30, writtenAnswers: 5, up: 20, down: 6, unanswered: 2, gaps: [{ sample: 'x', count: 9 }] }) } },
  '2026-12-10': { date: '2026-12-10', ranOutEarly: false, schools: { a: row('Hill School') } },
};
const shares = { '2026-12-11': { shares: { a: 3000, b: 6000 } } };

describe('novaSummary', () => {
  it('yesterday and 7 days per school, % of share, the 👎 rate and the red flag', () => {
    const s = novaSummary({ days, shares, now: NOW, pool: 9000 });
    expect(s).toMatchObject({ yesterday: '2026-12-11', pool: 9000, earlyDays: 1, daysWithFigures: 2, yesterdayNeurons: 2800 });
    const hill = s.rows.find((r) => r.name === 'Hill School');
    expect(hill).toMatchObject({ yesterday: { questions: 10, neurons: 2700, sharePct: 90 }, week: { questions: 20, neurons: 2800 }, flag: false });
    const lake = s.rows.find((r) => r.name === 'Lake School');
    // The 👎 rate is per answer (PLAN: "above 1 in 10"): 6 of 35.
    expect(lake).toMatchObject({ week: { answers: 35, up: 20, down: 6, downRate: 17, unanswered: 2 }, flag: true });
  });
  it('fewer than 30 answers: no flag, however many 👎', () => {
    const s = novaSummary({ days: { '2026-12-11': { schools: { a: row('Hill School', { aiAnswers: 5, writtenAnswers: 0, up: 0, down: 5 }) } } }, shares: {}, now: NOW, pool: 9000 });
    expect(s.rows[0].flag).toBe(false);
  });
});

describe('Copy for Claude (08)', () => {
  it('each question once per school at its latest count (the nightly lists are all-time), most asked first, masked again', () => {
    const d = {
      '2026-12-11': { date: '2026-12-11', schools: { a: { name: 'Hill School', gaps: [{ sample: 'print receipts', count: 5, tab: 'fees', reason: 'no_match' }, { sample: 'pay 0712345678 QHX12AB3CD', count: 1, tab: 'fees', reason: 'no_match' }] } } },
      '2026-12-10': { date: '2026-12-10', schools: { a: { name: 'Hill School', gaps: [{ sample: 'print receipts', count: 4, tab: 'fees', reason: 'no_match' }] }, b: { name: 'Lake School', gaps: [{ sample: 'print receipts', count: 2, tab: 'fees', reason: 'mismatch' }] } } },
    };
    const text = forClaude(d);
    expect(text).toMatch(/^Nova: questions it couldn't answer, last 7 days/);
    const lines = text.split('\n').filter((l) => l.startsWith('- '));
    expect(lines[0]).toBe('- "print receipts" · 5 times · Hill School · fees · no_match');
    expect(lines).toHaveLength(3);
    expect(text).not.toMatch(/\d{6,}|QHX12AB3CD/);
  });
});

describe('the Nova section on the page', () => {
  it('shows a row per school, red when flagged', async () => {
    const html = pageHtml('n');
    document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.lastIndexOf('</html>'));
    const summary = { ...novaSummary({ days, shares, now: NOW, pool: 9000 }), learned: { learnedWords: [{ phrase: 'time', noteId: 'sessions-classes' }], conflicts: [] }, forClaude: 'Nova: questions...' };
    vi.stubGlobal('fetch', vi.fn(async (path) => {
      const body = path === '/api/registry' ? { schools: [] } : path === '/api/schools' ? { rows: [], checkedAt: 0 } : path === '/api/relay' ? { entries: [] } : path === '/api/nova' ? summary : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const script = html.slice(html.indexOf('<script'), html.lastIndexOf('</script>')).replace(/^<script[^>]*>/, '');
    new Function(script)(); // eslint-disable-line no-new-func
    await new Promise((r) => setTimeout(r, 30));
    const rows = [...document.querySelectorAll('#nova-rows tr')];
    expect(rows.map((r) => r.cells[0].textContent)).toEqual(['Hill School', 'Lake School']);
    expect(rows[1].className).toBe('bad');
    expect([...document.querySelectorAll('#nova-learned li')].map((li) => li.firstChild.textContent)).toEqual(['“time” → sessions-classes']);
    expect(document.querySelector('#nova-learned li button').textContent).toBe('Remove');
    expect(document.getElementById('nova-copy').hidden).toBe(false);
    expect(document.getElementById('nova-note').textContent).toMatch(/9,000 neurons a day.*Yesterday 2,800 of them were used.*ran out before 6 pm on 1 of the last 2 days/);
  });
});
