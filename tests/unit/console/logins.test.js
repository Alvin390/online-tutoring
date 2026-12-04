// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import worker from '../../../console/worker.js';
import { setSecret } from '../../../console/lib/registry.js';

/**
 * 016Fixes / 07 — the logins panel: change a school's superadmin or developer
 * login. The request carries the new values, signed for THAT school over the
 * body; the password is checked before sending (twice, 12+, not the email),
 * and is absent from KV, logs and the response. The school's refusal shows.
 */

const BASE = 'https://console.example';
const PASSWORD = 'correct horse battery staple';
const SCHOOL_SECRET = 'hill-school-own-secret-0123456789';
const NEW_PASSWORD = 'Brand-new-superadmin-pass-42';

function fakeKv() {
  const m = new Map();
  return {
    m,
    get: async (k, type) => { const v = m.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { m.delete(k); },
  };
}
let env; let cookie; let schoolId; let calls; let answer; let logs;
const req = (path, { method = 'GET', body } = {}) => new Request(`${BASE}${path}`, {
  method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const go = (path, opts) => worker.fetch(req(path, opts), env, { waitUntil: () => {} });
const change = (body) => go('/api/logins', { method: 'POST', body: { id: schoolId, ...body } });

beforeEach(async () => {
  env = {
    CONSOLE_PASSWORD: PASSWORD, CONSOLE_SESSION_SECRET: 'session-secret-for-tests', CONSOLE_KV_KEY: 'ab'.repeat(32),
    CONSOLE_KV: fakeKv(), LOGIN_LIMITER: { limit: async () => ({ success: true }) },
  };
  cookie = null;
  cookie = ((await go('/login', { method: 'POST', body: { password: PASSWORD } })).headers.get('set-cookie') ?? '').split(';')[0];
  await go('/api/registry', { method: 'POST', body: { action: 'add', name: 'Hill School', url: 'https://hill.example' } });
  schoolId = (await (await go('/api/registry')).json()).schools[0].id;
  await setSecret(env.CONSOLE_KV, env, schoolId, SCHOOL_SECRET);
  calls = [];
  answer = { status: 200, body: { ok: true, kind: 'superadmin', email: 'new-super@hill.example' } };
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  }));
  logs = [];
  for (const k of ['log', 'info', 'warn', 'error']) vi.spyOn(console, k).mockImplementation((...a) => logs.push(a.join(' ')));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the logins panel', () => {
  it('sends the new values to that school, signed over the body with its own secret', async () => {
    const res = await change({ kind: 'superadmin', email: 'New-Super@hill.example', password: NEW_PASSWORD, passwordAgain: NEW_PASSWORD });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe('https://hill.example/api/platform/admin');
    expect(JSON.parse(init.body)).toEqual({ action: 'setSuperadmin', email: 'new-super@hill.example', password: NEW_PASSWORD });
    const ts = init.headers['x-console-timestamp'];
    const sha = createHash('sha256').update(init.body).digest('hex');
    const expected = createHmac('sha256', SCHOOL_SECRET).update(`POST\nhill.example\n/api/platform/admin\n${ts}\n${sha}`).digest('hex');
    expect(init.headers['x-console-signature']).toBe(expected);
  });

  it('the password is absent from KV, the logs and the response; the audit says what changed', async () => {
    const res = await change({ kind: 'developer', password: NEW_PASSWORD, passwordAgain: NEW_PASSWORD });
    const text = await res.text();
    expect(text).not.toContain(NEW_PASSWORD);
    expect([...env.CONSOLE_KV.m.values()].join(' ')).not.toContain(NEW_PASSWORD);
    expect(logs.join(' ')).not.toContain(NEW_PASSWORD);
    const { entries } = await (await go('/api/audit')).json();
    expect(entries[0]).toMatchObject({ action: 'login.developer', school: { id: schoolId, name: 'Hill School' }, detail: { email: false, password: true }, outcome: 'done' });
  });

  it('refused before sending: passwords not the same, too short, the email; nothing to change; an unknown login', async () => {
    expect((await change({ kind: 'superadmin', password: NEW_PASSWORD, passwordAgain: `${NEW_PASSWORD}x` })).status).toBe(400);
    expect((await change({ kind: 'superadmin', password: 'short', passwordAgain: 'short' })).status).toBe(400);
    expect((await change({ kind: 'superadmin', email: 'same-as-pass@hill.example', password: 'same-as-pass@hill.example', passwordAgain: 'same-as-pass@hill.example' })).status).toBe(400);
    expect((await change({ kind: 'superadmin' })).status).toBe(400);
    expect((await change({ kind: 'owner', password: NEW_PASSWORD, passwordAgain: NEW_PASSWORD })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("the school's refusal is shown (and audited as refused)", async () => {
    answer = { status: 409, body: { error: { code: 'email_taken', message: 'Another login already uses that email.' } } };
    const res = await change({ kind: 'superadmin', email: 'taken@hill.example' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toEqual({ code: 'email_taken', message: 'Another login already uses that email.' });
    const { entries } = await (await go('/api/audit')).json();
    expect(entries[0].outcome).toBe('refused (409)');
  });

  it('a school that cannot be reached: 502 with the reason', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    const res = await change({ kind: 'developer', email: 'dev@hill.example' });
    expect(res.status).toBe(502);
  });

  it('needs a session', async () => {
    cookie = null;
    expect((await change({ kind: 'developer', email: 'dev@hill.example' })).status).toBe(401);
  });
});
