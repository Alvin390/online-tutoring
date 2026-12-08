// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker from '../../../console/worker.js';
import { checkSlug, checkLogins, checkState, checkSlugFree, projectIdFor, METHODS, welcomePack, SLUG_HOLD_MS } from '../../../console/lib/newSchool.js';
import { readRegistry, setStatus, addSchool as addRaw } from '../../../console/lib/registry.js';
import { openSecret } from '../../../console/lib/secretBox.js';
import { signRequest } from '../../../scripts/provision/lib/sign.mjs';
import { setupBodySchema } from '../../../api/platform/setup.js';
import { PAYMENT_METHODS } from '../../../api/_lib/payments.js';

/**
 * 016Fixes / 11–14 on the console: "New school" (everything checked first,
 * passwords never kept), the jobs the GitHub workflows run (dispatch with the
 * job id only; signed reads and reports), finishing the setup (the console
 * sends the logins straight to the school), Retry, fleet release / rollback,
 * and delete (forgotten only when the workflow reports done).
 */

const BASE = 'https://console.example';
const PASSWORD = 'correct horse battery staple';
const PROVISION_SECRET = 'provision-secret-for-tests-0123456789';

function fakeKv() {
  const m = new Map();
  return {
    m,
    get: async (k, type) => { const v = m.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { m.delete(k); },
  };
}
let env; let cookie; let calls; let answers;
const req = (path, { method = 'GET', body, headers = {} } = {}) => new Request(`${BASE}${path}`, {
  method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const go = (path, opts) => worker.fetch(req(path, opts), env, { waitUntil: () => {} });
const post = (path, body) => go(path, { method: 'POST', body });
const ops = (method, path, body) => {
  const text = body === undefined ? '' : JSON.stringify(body);
  const headers = signRequest(PROVISION_SECRET, { method, host: 'console.example', path, body: text });
  return worker.fetch(new Request(`${BASE}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'GET' ? undefined : text }), env, {});
};

const logins = () => ({
  owner: { email: 'owner@school.example', password: 'owner-password-1234', passwordAgain: 'owner-password-1234' },
  superadmin: { email: 'super@school.example', password: 'super-password-1234', passwordAgain: 'super-password-1234' },
  developer: { email: 'dev@school.example', password: 'dev-password-12345', passwordAgain: 'dev-password-12345' },
});
const newBody = (extra = {}) => ({ name: 'Test School', slug: 'test-school', contact: { phone: '0700000000' }, state: { kind: 'gift', tier: 'gold' }, logins: logins(), ...extra });

beforeEach(async () => {
  env = {
    CONSOLE_PASSWORD: PASSWORD, CONSOLE_SESSION_SECRET: 'session-secret-for-tests', CONSOLE_KV_KEY: 'ab'.repeat(32),
    CONSOLE_KV: fakeKv(), LOGIN_LIMITER: { limit: async () => ({ success: true }) },
    WORKERS_SUBDOMAIN: 'acct', PROVISION_SECRET, GITHUB_REPO: 'owner/repo',
  };
  cookie = null;
  cookie = ((await post('/login', { password: PASSWORD })).headers.get('set-cookie') ?? '').split(';')[0];
  calls = []; answers = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null });
    const a = answers.shift() ?? { status: 200, body: { ok: true } };
    return new Response(a.status === 204 ? null : JSON.stringify(a.body ?? {}), { status: a.status });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the checks (the school\'s setup rules, applied first)', () => {
  it('addresses: format, reserved, the pilot\'s preview pattern', () => {
    expect(checkSlug(' Test-School ')).toBe('test-school');
    for (const bad of ['ab', '1abc', 'a--b', 'abc-', 'x'.repeat(23), 'admin', 'my-online-tutoring', 'deadbeef-x', 'a_b']) expect(() => checkSlug(bad)).toThrow();
    expect(projectIdFor('x'.repeat(22))).toMatch(/^ot-x{22}-[a-z0-9]{4}$/);
    expect(projectIdFor('x'.repeat(22)).length).toBeLessThanOrEqual(30);
  });
  it('the same payment methods as the school', () => {
    expect([...METHODS].sort()).toEqual([...PAYMENT_METHODS].sort());
  });
  it('whatever the console accepts, the school\'s setup accepts', () => {
    const l = checkLogins(logins());
    const now = Date.now();
    for (const raw of [
      { kind: 'gift', tier: 'gold' }, { kind: 'gift', tier: 'silver', until: now + 86_400_000 },
      { kind: 'trial', tier: 'bronze', days: '30' },
      { kind: 'paid', tier: 'gold', months: 3, amountKes: '7999', method: 'mpesa', code: 'ABC123XYZ0', note: 'first term', paidAt: now - 1000 },
      { kind: 'not_started', tier: 'silver' },
    ]) {
      const state = checkState(raw, now);
      const r = setupBodySchema.safeParse({ owner: l.owner, superadmin: l.superadmin, developer: l.developer, state });
      expect(r.success, JSON.stringify(state)).toBe(true);
    }
  });
  it('refuses what the school would refuse', () => {
    const l = logins();
    expect(() => checkLogins({ ...l, developer: { ...l.developer, email: l.owner.email } })).toThrow(/different/);
    expect(() => checkLogins({ ...l, owner: { ...l.owner, passwordAgain: 'x' } })).toThrow(/not the same/);
    expect(() => checkLogins({ ...l, owner: { email: 'a@b.example', password: 'short', passwordAgain: 'short' } })).toThrow(/12/);
    expect(() => checkLogins({ ...l, owner: { email: 'longemail@b.example', password: 'LONGEMAIL@B.EXAMPLE', passwordAgain: 'LONGEMAIL@B.EXAMPLE' } })).toThrow(/cannot be the email/);
    for (const s of [{ kind: 'trial', tier: 'gold', days: 91 }, { kind: 'paid', tier: 'gold', months: 1, amountKes: 1, method: 'platform' }, { kind: 'gift', tier: 'platinum' }, { kind: 'gift', tier: 'gold', until: 1 }, { kind: 'x', tier: 'gold' }]) {
      expect(() => checkState(s)).toThrow();
    }
  });
  it('an address used now, or released less than 30 days ago, is not free', () => {
    const now = 1_800_000_000_000;
    expect(() => checkSlugFree('a1b', [{ slug: 'a1b' }])).toThrow();
    expect(() => checkSlugFree('a1b', [], [{ slug: 'a1b', at: now - 1000 }], now)).toThrow(/30 days/);
    expect(checkSlugFree('a1b', [], [{ slug: 'a1b', at: now - SLUG_HOLD_MS - 1 }], now)).toBe('a1b');
  });
  it('the welcome pack has links and emails, never a password', () => {
    const l = checkLogins(logins());
    const pack = welcomePack({ name: 'Test School', url: 'https://test-school.acct.workers.dev' }, l, { kind: 'trial', tier: 'gold', days: 14 });
    expect(pack.superadminLink).toBe('https://test-school.acct.workers.dev/superadmin');
    expect(pack.plan).toBe('Gold: 14-day trial');
    expect(JSON.stringify(pack)).not.toMatch(/password-123/);
  });
});

describe('POST /api/schools/new', () => {
  it('not set up on this console: 503', async () => {
    delete env.WORKERS_SUBDOMAIN;
    expect((await post('/api/schools/new', newBody())).status).toBe(503);
  });

  it('lists the school as Provisioning with a sealed secret, and starts the workflow with the job id ONLY', async () => {
    env.GITHUB_DISPATCH_TOKEN = 'github_pat_test';
    answers.push({ status: 204 });
    const r = await post('/api/schools/new', newBody());
    expect(r.status).toBe(202);
    const out = await r.json();
    expect(out.school).toMatchObject({ name: 'Test School', slug: 'test-school', workerName: 'test-school', status: 'provisioning', url: 'https://test-school.acct.workers.dev', hasSecret: true });
    expect(out.school.firebaseProjectId).toMatch(/^ot-test-school-[a-z0-9]{4}$/);
    expect(out.job).toMatchObject({ kind: 'provision', state: 'running' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.github.com/repos/owner/repo/actions/workflows/provision-school.yml/dispatches');
    expect(calls[0].body).toEqual({ ref: 'master', inputs: { job_id: out.job.id } });
    expect(calls[0].init.headers.authorization).toBe('Bearer github_pat_test');
    // The passwords are nowhere in the console's store.
    const store = JSON.stringify([...env.CONSOLE_KV.m.values()]);
    for (const p of ['owner-password-1234', 'super-password-1234', 'dev-password-12345', 'owner@school.example']) expect(store).not.toContain(p);
  });

  it('without GitHub connected the job waits, and says so', async () => {
    const out = await (await post('/api/schools/new', newBody())).json();
    expect(out.job.state).toBe('waiting');
    expect(out.message).toMatch(/not connected/);
    expect(calls).toHaveLength(0);
  });

  it('a bad field: refused before anything is made', async () => {
    const r = await post('/api/schools/new', newBody({ state: { kind: 'trial', tier: 'gold', days: 0 } }));
    expect(r.status).toBe(400);
    expect(await readRegistry(env.CONSOLE_KV)).toHaveLength(0);
    expect((await post('/api/schools/new', newBody({ slug: 'x-online-tutoring' }))).status).toBe(400);
  });

  it('the same address twice: 409', async () => {
    await post('/api/schools/new', newBody());
    expect((await post('/api/schools/new', newBody({ name: 'Other' }))).status).toBe(409);
  });
});

describe('the workflow\'s signed calls', () => {
  async function made() {
    const out = await (await post('/api/schools/new', newBody())).json();
    return out;
  }

  it('unsigned or wrongly signed: 401; with no PROVISION_SECRET: 404', async () => {
    const { job } = await made();
    cookie = null;
    expect((await go(`/api/ops/job?id=${job.id}`)).status).toBe(401);
    const h = signRequest('wrong-secret', { method: 'GET', host: 'console.example', path: `/api/ops/job?id=${job.id}` });
    expect((await worker.fetch(new Request(`${BASE}/api/ops/job?id=${job.id}`, { headers: h }), env, {})).status).toBe(401);
    delete env.PROVISION_SECRET;
    expect((await ops('GET', `/api/ops/job?id=${job.id}`)).status).toBe(404);
  });

  it('a signature is for one job id', async () => {
    const { job } = await made();
    const h = signRequest(PROVISION_SECRET, { method: 'GET', host: 'console.example', path: '/api/ops/job?id=other-job-id' });
    expect((await worker.fetch(new Request(`${BASE}/api/ops/job?id=${job.id}`, { headers: h }), env, {})).status).toBe(401);
  });

  it('the job: the ids and the school\'s console secret (provision only)', async () => {
    const { job, school } = await made();
    const r = await ops('GET', `/api/ops/job?id=${job.id}`);
    expect(r.status).toBe(200);
    const { job: j } = await r.json();
    expect(j).toMatchObject({ kind: 'provision', slug: 'test-school', workerName: 'test-school', projectId: school.firebaseProjectId, url: school.url, pilot: false });
    const [stored] = await readRegistry(env.CONSOLE_KV);
    expect(j.consoleSecret).toBe(openSecret(env, stored.secret));
    expect(j.consoleSecret).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reports: steps recorded; a failure marks the school Failed; Retry starts it again', async () => {
    const { job } = await made();
    expect((await ops('POST', '/api/ops/report', { id: job.id, step: 'project', status: 'running' })).status).toBe(200);
    expect((await ops('POST', '/api/ops/report', { id: job.id, step: 'project', status: 'ok', detail: '12 s', data: { projectNumber: '123', nested: { no: 1 } } })).status).toBe(200);
    expect((await ops('POST', '/api/ops/report', { id: job.id, step: 'billing', status: 'failed', detail: 'quota' })).status).toBe(200);
    const { job: seen } = await (await go(`/api/jobs?id=${job.id}`)).json();
    expect(seen.state).toBe('failed');
    expect(seen.failedAt).toBe('billing');
    expect(seen.steps.map((s) => `${s.step}:${s.status}`)).toEqual(['project:ok', 'billing:failed']);
    expect(seen.steps[0].data).toEqual({ projectNumber: '123' });
    expect((await readRegistry(env.CONSOLE_KV))[0].status).toBe('failed');

    env.GITHUB_DISPATCH_TOKEN = 'github_pat_test';
    answers.push({ status: 204 });
    const retry = await post('/api/jobs/retry', { id: job.id });
    expect(retry.status).toBe(202);
    expect((await readRegistry(env.CONSOLE_KV))[0].status).toBe('provisioning');
    expect((await post('/api/jobs/retry', { id: job.id })).status).toBe(409);
  });

  it('a run that fails, then finishes (re-run on GitHub): the school waits for its setup again', async () => {
    const { job } = await made();
    await ops('POST', '/api/ops/report', { id: job.id, step: 'health', status: 'failed' });
    await ops('POST', '/api/ops/report', { id: job.id, step: 'health', status: 'ok' });
    await ops('POST', '/api/ops/report', { id: job.id, step: 'done', status: 'ok' });
    expect((await readRegistry(env.CONSOLE_KV))[0].status).toBe('provisioning');
    expect((await post('/api/schools/setup', { id: (await readRegistry(env.CONSOLE_KV))[0].id, state: { kind: 'gift', tier: 'gold' }, logins: logins() })).status).toBe(200);
  });

  it('a bad report is refused', async () => {
    const { job } = await made();
    expect((await ops('POST', '/api/ops/report', { id: job.id, step: 'x', status: 'maybe' })).status).toBe(400);
    expect((await ops('POST', '/api/ops/report', { id: 'no-such-job-000', step: 'x', status: 'ok' })).status).toBe(404);
  });
});

describe('finishing the setup', () => {
  it('the console sends the logins and state to the school, signed; Ready; the welcome pack once', async () => {
    const { school } = await (await post('/api/schools/new', newBody())).json();
    answers.push({ status: 200, body: { ok: true } });
    const r = await post('/api/schools/setup', { id: school.id, state: { kind: 'gift', tier: 'gold' }, logins: logins() });
    expect(r.status).toBe(200);
    const out = await r.json();
    expect(out.school.status).toBe('ready');
    expect(out.welcome.ownerEmail).toBe('owner@school.example');
    expect(JSON.stringify(out)).not.toContain('owner-password-1234');
    const call = calls.at(-1);
    expect(call.url).toBe('https://test-school.acct.workers.dev/api/platform/setup');
    expect(call.init.headers['x-console-signature']).toMatch(/^[0-9a-f]{64}$/);
    expect(call.body.owner).toEqual({ email: 'owner@school.example', password: 'owner-password-1234' });
    expect(call.body.owner.passwordAgain).toBeUndefined();
    expect(JSON.stringify([...env.CONSOLE_KV.m.values()])).not.toContain('owner-password-1234');
  });

  it('the school not up yet: 409 not_ready, still Provisioning', async () => {
    const { school } = await (await post('/api/schools/new', newBody())).json();
    answers.push({ status: 503, body: {} });
    const r = await post('/api/schools/setup', { id: school.id, state: { kind: 'gift', tier: 'gold' }, logins: logins() });
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe('not_ready');
    expect((await readRegistry(env.CONSOLE_KV))[0].status).toBe('provisioning');
  });
});

describe('fleet release and rollback', () => {
  beforeEach(async () => {
    await addRaw(env.CONSOLE_KV, { name: 'Pilot', url: 'https://online-tutoring.alvinkariuki07.workers.dev', workerName: 'online-tutoring' }, env);
    await addRaw(env.CONSOLE_KV, { name: 'A', url: 'https://a-school.acct.workers.dev', slug: 'a-school', workerName: 'a-school', firebaseProjectId: 'ot-a-school-ab12' }, env);
    await addRaw(env.CONSOLE_KV, { name: 'B', url: 'https://b-school.acct.workers.dev', slug: 'b-school', workerName: 'b-school', firebaseProjectId: 'ot-b-school-ab12', status: 'suspended' }, env);
    await addRaw(env.CONSOLE_KV, { name: 'C', url: 'https://c-school.acct.workers.dev', slug: 'c-school', workerName: 'c-school', firebaseProjectId: 'ot-c-school-ab12', status: 'provisioning' }, env);
  });

  it('release: every ready or suspended school except the pilot', async () => {
    const out = await (await post('/api/fleet', { action: 'release' })).json();
    const { job } = await (await ops('GET', `/api/ops/job?id=${out.job.id}`)).json();
    expect(job.kind).toBe('fleet');
    expect(job.mode).toBe('release');
    expect(job.targets.map((t) => t.slug).sort()).toEqual(['a-school', 'b-school']);
    expect(job.consoleSecret).toBeUndefined();
  });

  it('rollback: one school; never the pilot', async () => {
    const list = await readRegistry(env.CONSOLE_KV);
    const pilot = list.find((s) => s.workerName === 'online-tutoring');
    const a = list.find((s) => s.slug === 'a-school');
    expect((await post('/api/fleet', { action: 'rollback', id: pilot.id })).status).toBe(400);
    const out = await (await post('/api/fleet', { action: 'rollback', id: a.id })).json();
    expect(out.job.targets).toEqual([a.id]);
  });
});

describe('fleet, one at a time', () => {
  it('a second roll back while one runs is refused (it would put the school forward again)', async () => {
    env.GITHUB_DISPATCH_TOKEN = 'github_pat_test';
    await addRaw(env.CONSOLE_KV, { name: 'A', url: 'https://a-school.acct.workers.dev', slug: 'a-school', workerName: 'a-school', firebaseProjectId: 'ot-a-school-ab12' }, env);
    const [a] = await readRegistry(env.CONSOLE_KV);
    const first = await (await post('/api/fleet', { action: 'rollback', id: a.id })).json();
    expect((await post('/api/fleet', { action: 'rollback', id: a.id })).status).toBe(409);
    expect((await post('/api/fleet', { action: 'release' })).status).toBe(409);
    await ops('POST', '/api/ops/report', { id: first.job.id, step: 'done', status: 'ok' });
    expect((await post('/api/fleet', { action: 'release' })).status).toBe(202);
  });
});

describe('delete, end to end on the console', () => {
  it('the workflow reads the job, reports done, and the console forgets the school (one audit line kept; slug held)', async () => {
    await addRaw(env.CONSOLE_KV, { name: 'Gone School', url: 'https://gone-school.acct.workers.dev', slug: 'gone-school', workerName: 'gone-school', firebaseProjectId: 'ot-gone-school-ab12', secret: 'f'.repeat(64) }, env);
    const [s] = await readRegistry(env.CONSOLE_KV);
    await env.CONSOLE_KV.put('relayLog', JSON.stringify([{ at: 1, results: [{ id: s.id, name: 'Gone School', status: 200 }, { id: 'other', name: 'Other', status: 200 }] }]));
    const started = await (await post('/api/delete', { id: s.id, slug: 'gone-school', password: PASSWORD })).json();
    const { job } = await (await ops('GET', `/api/ops/job?id=${started.job.id}`)).json();
    expect(job).toMatchObject({ kind: 'delete', workerName: 'gone-school', projectId: 'ot-gone-school-ab12', pilotConfirmed: false });
    expect(job.consoleSecret).toBeUndefined();
    expect((await readRegistry(env.CONSOLE_KV))[0].status).toBe('deleting');

    expect((await ops('POST', '/api/ops/report', { id: job.id, step: 'worker', status: 'ok' })).status).toBe(200);
    expect(await readRegistry(env.CONSOLE_KV)).toHaveLength(1);
    expect((await ops('POST', '/api/ops/report', { id: job.id, step: 'done', status: 'ok' })).status).toBe(200);
    expect(await readRegistry(env.CONSOLE_KV)).toHaveLength(0);
    const relay = JSON.parse(env.CONSOLE_KV.m.get('relayLog'));
    expect(relay[0].results.map((r) => r.id)).toEqual(['other']);
    const audit = (await (await go('/api/audit')).json()).entries;
    expect(audit[0].outcome).toMatch(/^deleted Gone School on \d{4}-\d{2}-\d{2}$/);
    expect(JSON.stringify([...env.CONSOLE_KV.m.values()])).not.toContain('f'.repeat(64));
    expect((await post('/api/schools/new', newBody({ slug: 'gone-school' }))).status).toBe(409);
  });

  it('asked twice: one delete job, one run; a failed one is started again, not doubled', async () => {
    env.GITHUB_DISPATCH_TOKEN = 'github_pat_test';
    await addRaw(env.CONSOLE_KV, { name: 'Gone School', url: 'https://gone-school.acct.workers.dev', slug: 'gone-school', workerName: 'gone-school', firebaseProjectId: 'ot-gone-school-ab12' }, env);
    const [s] = await readRegistry(env.CONSOLE_KV);
    const ask = async () => (await post('/api/delete', { id: s.id, slug: 'gone-school', password: PASSWORD })).json();
    const runs = () => calls.filter((c) => c.url.includes('delete-school.yml')).length;
    const first = await ask(); const second = await ask();
    expect(second.job.id).toBe(first.job.id);
    expect(second.message).toMatch(/already/);
    expect(runs()).toBe(1);
    await ops('POST', '/api/ops/report', { id: first.job.id, step: 'worker', status: 'failed' });
    expect((await ask()).job.id).toBe(first.job.id);
    expect(runs()).toBe(2);
    expect((await (await go('/api/jobs')).json()).jobs).toHaveLength(1);
  });

  it('a failed delete leaves the school listed (Deleting) for a retry', async () => {
    await addRaw(env.CONSOLE_KV, { name: 'Gone School', url: 'https://gone-school.acct.workers.dev', slug: 'gone-school', workerName: 'gone-school', firebaseProjectId: 'ot-gone-school-ab12' }, env);
    const [s] = await readRegistry(env.CONSOLE_KV);
    await setStatus(env.CONSOLE_KV, s.id, 'ready');
    const started = await (await post('/api/delete', { id: s.id, slug: 'gone-school', password: PASSWORD })).json();
    await ops('POST', '/api/ops/report', { id: started.job.id, step: 'access', status: 'failed', detail: 'Google will not show project' });
    const list = await readRegistry(env.CONSOLE_KV);
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe('deleting');
  });
});
