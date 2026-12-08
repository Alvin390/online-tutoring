// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { pageHtml } from '../../../console/page.js';
import { pilotsCommit, markBehind } from '../../../console/lib/builds.js';

/**
 * 016Fixes / 12, 13 — "New school" in the page: the form, live progress, the
 * setup sent once the school is up (with exactly what was typed), the welcome
 * pack without passwords, Retry on a failure; the release buttons.
 */

const PILOT = { id: 'p1', name: 'Pilot', url: 'https://online-tutoring.alvinkariuki07.workers.dev', slug: 'pilot', workerName: 'online-tutoring', status: 'ready', contact: {}, pilot: true };
const NEW = { id: 'n1', name: 'Test School', url: 'https://test-school.acct.workers.dev', slug: 'test-school', workerName: 'test-school', status: 'provisioning', contact: {}, pilot: false };
const WELCOME = { name: 'Test School', link: NEW.url, superadminLink: `${NEW.url}/superadmin`, ownerEmail: 'owner@school.example', superadminEmail: 's@school.example', developerEmail: 'd@school.example', plan: 'Gold: gift (no end date)', firstSteps: ['one', 'two'] };

let schools; let job; let posts; let setupAnswers;
const $ = (id) => document.getElementById(id);
const set = (id, value, ev = 'input') => { $(id).value = value; $(id).dispatchEvent(new Event(ev)); };
const flush = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); };
const submit = async () => { $('new-form').dispatchEvent(new Event('submit', { cancelable: true })); await flush(1); };

beforeEach(async () => {
  vi.useFakeTimers();
  schools = [PILOT]; posts = []; setupAnswers = [];
  job = { id: 'job-00000001', kind: 'provision', schoolId: 'n1', state: 'running', steps: [], createdAt: 0, retryable: false };
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal('fetch', vi.fn(async (path, init) => {
    const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body); posts.push([path, body]);
      if (path === '/api/schools/new') { schools = [PILOT, NEW]; return answer(202, { ok: true, school: NEW, job, message: 'Started on GitHub.' }); }
      if (path === '/api/schools/setup') { const a = setupAnswers.shift() ?? [200, { ok: true, welcome: WELCOME }]; return answer(...a); }
      if (path === '/api/jobs/retry') { job = { ...job, state: 'running', retryable: false, steps: [] }; return answer(202, { ok: true, job }); }
      return answer(202, { ok: true, job: { ...job, kind: 'fleet', targets: ['n1'], mode: body.action }, message: 'Started on GitHub.' });
    }
    if (path === '/api/registry') return answer(200, { schools });
    if (path === '/api/schools') return answer(200, { rows: [{ id: 'p1', name: 'Pilot', reachable: true, version: 'abc', logins: { superadmin: 'super@owner.example', developer: 'd***@x' } }, { id: 'n1', name: 'Test School', reachable: true, version: 'def', behind: true }], checkedAt: 0 });
    if (path.startsWith('/api/jobs?id=')) return answer(200, { job });
    if (path === '/api/jobs') return answer(200, { jobs: [job] });
    return answer(200, {});
  }));
  const html = pageHtml('n');
  document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.lastIndexOf('</html>'));
  new Function(html.slice(html.indexOf('<script'), html.lastIndexOf('</script>')).replace(/^<script[^>]*>/, ''))(); // eslint-disable-line no-new-func
  await flush(50);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function fill() {
  $('new-open').click();
  set('n-name', 'Test School'); set('n-kind', 'gift', 'change'); set('n-tier', 'gold');
  for (const [k, e] of [['owner', 'owner@school.example'], ['superadmin', 's@school.example'], ['developer', 'd@school.example']]) {
    set(`n-${k}-email`, e); set(`n-${k}-pass`, `${k}-password-123`); set(`n-${k}-pass2`, `${k}-password-123`);
  }
}

describe('the form', () => {
  it('suggests the address from the name until it is typed; shows the fields of the chosen start', () => {
    $('new-open').click();
    set('n-name', "St. Mary's  School"); expect($('n-slug').value).toBe('st-mary-s-school');
    set('n-slug', 'marys'); set('n-name', 'Other'); expect($('n-slug').value).toBe('marys');
    const shown = () => [...document.querySelectorAll('[data-kind]')].filter((el) => !el.hidden).map((el) => el.dataset.kind);
    expect(new Set(shown())).toEqual(new Set(['gift']));
    set('n-kind', 'paid', 'change'); expect(new Set(shown())).toEqual(new Set(['paid']));
    set('n-kind', 'not_started', 'change'); expect(shown()).toEqual([]);
  });
  it("starts from the pilot's superadmin email; a masked one is left out", () => {
    $('new-open').click();
    expect($('n-superadmin-email').value).toBe('super@owner.example');
    expect($('n-developer-email').value).toBe('');
  });
});

describe('creating a school', () => {
  it('progress, then the setup with exactly what was typed, then the welcome pack without passwords', async () => {
    fill(); await submit();
    expect(posts[0][0]).toBe('/api/schools/new');
    expect(posts[0][1]).toMatchObject({ name: 'Test School', slug: 'test-school', state: { kind: 'gift', tier: 'gold' } });
    expect($('n-owner-pass').value).toBe('');
    expect($('new-form').hidden).toBe(true);
    job = { ...job, steps: [{ step: 'project', status: 'ok', detail: '12 s' }, { step: 'firebase', status: 'running' }] };
    await flush(5000);
    expect([...document.querySelectorAll('#progress-steps li')].map((l) => l.textContent)).toEqual(['project: done (12 s)', 'firebase: working…']);
    expect(posts.filter(([p]) => p === '/api/schools/setup')).toHaveLength(0);

    setupAnswers.push([409, { error: { code: 'not_ready', message: 'not yet' } }]);
    job = { ...job, state: 'done' };
    await flush(5000); await flush(10000);
    const setups = posts.filter(([p]) => p === '/api/schools/setup');
    expect(setups).toHaveLength(2);
    expect(setups[1][1].id).toBe('n1');
    expect(setups[1][1].logins.owner).toEqual({ email: 'owner@school.example', password: 'owner-password-123', passwordAgain: 'owner-password-123' });
    expect($('welcome').hidden).toBe(false);
    expect($('welcome').textContent).toContain('owner@school.example');
    expect(document.body.innerHTML).not.toContain('-password-123');
    await flush(60000);
    expect(posts.filter(([p]) => p === '/api/schools/setup')).toHaveLength(2);
  });

  it('a failed step: which one, why, and Retry', async () => {
    fill(); await submit();
    job = { ...job, state: 'failed', failedAt: 'billing', retryable: true, steps: [{ step: 'billing', status: 'failed', detail: 'quota' }] };
    await flush(5000);
    expect($('progress-state').textContent).toBe('Failed at billing.');
    expect($('progress-steps').textContent).toContain('quota');
    $('progress-retry').click(); await flush(1);
    expect(posts.at(-1)).toEqual(['/api/jobs/retry', { id: 'job-00000001' }]);
    expect($('progress-retry').hidden).toBe(true);
  });

  it('a refused setup reopens the form for that school, with the reason', async () => {
    fill(); await submit();
    setupAnswers.push([400, { error: { code: 'invalid_body', message: 'Bad email.' } }]);
    job = { ...job, state: 'done' };
    await flush(5000);
    expect($('new-form').hidden).toBe(false);
    expect($('new-details').hidden).toBe(true);
    expect($('new-error').textContent).toContain('Bad email.');
  });
});

describe('releases', () => {
  it('"Release to all schools" starts a fleet release', async () => {
    $('fleet-go').click(); await flush(1);
    expect(posts).toEqual([['/api/fleet', { action: 'release' }]]);
  });
  it("marks a school that is not on the pilot's build", () => {
    expect($('rows').textContent).toContain('def (not the pilot');
    expect($('rows').textContent).not.toContain('abc (not the pilot');
  });
});

describe('the version a school runs', () => {
  it("is its commit tag; compared with the pilot's commit; unknown is never marked", () => {
    const list = [PILOT, NEW, NEW, NEW];
    const rows = [{ version: '1234567' }, { version: 'abcdef1' }, { version: '7654321' }, { version: '—' }];
    expect(markBehind(rows, list, 'abcdef1').map((r) => r.behind)).toEqual([false, false, true, false]);
    expect(markBehind(rows, list, null).some((r) => r.behind)).toBe(false);
    // An 8-character id is Cloudflare's own (no tag): unknown.
    expect(markBehind([{}, { version: '12345678' }], list, 'abcdef1')[1].behind).toBe(false);
  });
  it('the pilot not answering never breaks the table', async () => {
    vi.useRealTimers();
    expect(await pilotsCommit({ fetchImpl: async () => { throw new Error('down'); } })).toBeNull();
  });
});
