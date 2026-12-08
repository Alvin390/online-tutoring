// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker from '../../../console/worker.js';
import { setSecret } from '../../../console/lib/registry.js';

/**
 * 016Fixes / 08 — suspend and reactivate from the console (signed calls; the
 * console status follows the school's answer), and the delete request's
 * checks: the slug typed exactly, the console password again (refused
 * SERVER-side), the pilot's extra tick; then (Release C) the school is
 * suspended, marked Deleting, and a delete job starts. Each request is audited.
 */

const BASE = 'https://console.example';
const PASSWORD = 'correct horse battery staple';

function fakeKv() {
  const m = new Map();
  return {
    m,
    get: async (k, type) => { const v = m.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { m.delete(k); },
  };
}
let env; let cookie; let calls; let answer;
const req = (path, { method = 'GET', body } = {}) => new Request(`${BASE}${path}`, {
  method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const go = (path, opts) => worker.fetch(req(path, opts), env, { waitUntil: () => {} });
const post = (path, body) => go(path, { method: 'POST', body });
const schools = async () => (await (await go('/api/registry')).json()).schools;
const auditOf = async () => (await (await go('/api/audit')).json()).entries;

async function addSchool(name, url, extra = {}) {
  await post('/api/registry', { action: 'add', name, url });
  const s = (await schools()).find((x) => x.url === url);
  if (Object.keys(extra).length) await post('/api/registry', { action: 'edit', id: s.id, ...extra });
  await setSecret(env.CONSOLE_KV, env, s.id, `${name.replace(/\W/g, '')}-secret-0123456789abcdef`);
  return s.id;
}

beforeEach(async () => {
  env = {
    CONSOLE_PASSWORD: PASSWORD, CONSOLE_SESSION_SECRET: 'session-secret-for-tests', CONSOLE_KV_KEY: 'ab'.repeat(32),
    CONSOLE_KV: fakeKv(), LOGIN_LIMITER: { limit: async () => ({ success: true }) },
  };
  cookie = null;
  cookie = ((await post('/login', { password: PASSWORD })).headers.get('set-cookie') ?? '').split(';')[0];
  calls = [];
  answer = { status: 200, body: { ok: true } };
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null, signed: Boolean(init?.headers?.['x-console-signature']) });
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('suspend and reactivate', () => {
  it('suspend: the signed call with the message; the status becomes suspended; audited without the message', async () => {
    const id = await addSchool('Hill School', 'https://hill.example');
    const res = await post('/api/suspension', { id, action: 'suspend', message: 'Call the office.' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(calls).toEqual([{ url: 'https://hill.example/api/platform/admin', body: { action: 'suspend', message: 'Call the office.' }, signed: true }]);
    expect((await schools())[0].status).toBe('suspended');
    const [a] = await auditOf();
    expect(a).toMatchObject({ action: 'school.suspend', school: { id }, detail: { message: true }, outcome: 'done' });
    expect(JSON.stringify(await auditOf())).not.toContain('Call the office');
  });

  it('reactivate: the signed call; the status returns to ready', async () => {
    const id = await addSchool('Hill School', 'https://hill.example');
    await post('/api/suspension', { id, action: 'suspend' });
    const res = await post('/api/suspension', { id, action: 'reactivate' });
    expect(res.status).toBe(200);
    expect(calls[1].body).toEqual({ action: 'reactivate' });
    expect((await schools())[0].status).toBe('ready');
  });

  it('the school refuses or is down: the status does not change', async () => {
    const id = await addSchool('Hill School', 'https://hill.example');
    answer = { status: 401, body: { error: { code: 'unauthorized', message: 'Not allowed.' } } };
    expect((await post('/api/suspension', { id, action: 'suspend' })).status).toBe(401);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect((await post('/api/suspension', { id, action: 'suspend' })).status).toBe(502);
    expect((await schools())[0].status).toBe('ready');
  });
});

describe('the delete request', () => {
  it('the slug typed exactly and the password, checked on the server; then suspended, Deleting, and a delete job', async () => {
    const id = await addSchool('Hill School', 'https://hill.example', { slug: 'hill', workerName: 'hill', firebaseProjectId: 'ot-hill-ab12' });
    expect((await post('/api/delete', { id, slug: 'Hill', password: PASSWORD })).status).toBe(400);
    const wrong = await post('/api/delete', { id, slug: 'hill', password: 'not the password' });
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error.code).toBe('wrong_password');
    expect(calls).toHaveLength(0);
    const ok = await post('/api/delete', { id, slug: 'hill', password: PASSWORD });
    expect(ok.status).toBe(202);
    const out = await ok.json();
    expect(out.job.kind).toBe('delete');
    expect(out.job.state).toBe('waiting');
    expect(out.message).toMatch(/GitHub is not connected/);
    expect(calls.map((c) => [c.url, c.body?.action, c.signed])).toEqual([['https://hill.example/api/platform/admin', 'suspend', true]]);
    const [s] = await schools();
    expect(s.status).toBe('deleting');
    const entries = await auditOf();
    expect(entries.map((e) => e.outcome)).toEqual(['waiting (GitHub)', 'refused (password)']);
    expect(JSON.stringify(entries)).not.toContain(PASSWORD);
  });

  it('no slug yet: refused until one is entered; no Worker or project id: refused too', async () => {
    const id = await addSchool('Hill School', 'https://hill.example');
    expect((await post('/api/delete', { id, slug: '', password: PASSWORD })).status).toBe(409);
    await post('/api/registry', { action: 'edit', id, slug: 'hill' });
    const r = await post('/api/delete', { id, slug: 'hill', password: PASSWORD });
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe('no_ids');
    expect(calls).toHaveLength(0);
  });

  it('the pilot needs the extra tick', async () => {
    const id = await addSchool('Pilot', 'https://online-tutoring.alvinkariuki07.workers.dev', { slug: 'pilot', workerName: 'online-tutoring' });
    expect((await schools())[0].pilot).toBe(true);
    expect((await post('/api/delete', { id, slug: 'pilot', password: PASSWORD })).status).toBe(400);
    expect((await (await post('/api/delete', { id, slug: 'pilot', password: PASSWORD, pilotConfirmed: true })).json()).error.code).toBe('no_ids');
    expect(calls).toHaveLength(0);
  });

  it('limited like the sign-in', async () => {
    const id = await addSchool('Hill School', 'https://hill.example', { slug: 'hill' });
    env.LOGIN_LIMITER = { limit: async () => ({ success: false }) };
    expect((await post('/api/delete', { id, slug: 'hill', password: PASSWORD })).status).toBe(429);
  });
});
