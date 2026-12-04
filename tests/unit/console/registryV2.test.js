// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import worker from '../../../console/worker.js';
import { setSecret, readRegistry, schoolSecret } from '../../../console/lib/registry.js';
import { sealSecret, openSecret } from '../../../console/lib/secretBox.js';
import { fetchSchoolStatus } from '../../../console/lib/fetchStatus.js';

/**
 * 016Fixes / 06 — the console's registry v2 (owner answer 7): console-only
 * name and contact details, the deployment ids (entered once by hand), a
 * status, and each school's secret SEALED with CONSOLE_KV_KEY — never in the
 * raw KV value, never sent to the page. A v1 entry is read as v2. Editing the
 * name calls no school.
 */

const BASE = 'https://console.example';
const PASSWORD = 'correct horse battery staple';
const KEY = 'ab'.repeat(32);
const SCHOOL_SECRET = 'pilot-own-console-secret-0123456789';

function fakeKv() {
  const m = new Map();
  return {
    m,
    get: async (k, type) => { const v = m.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { m.delete(k); },
  };
}
let env; let cookie;
const req = (path, { method = 'GET', body } = {}) => new Request(`${BASE}${path}`, {
  method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const go = (path, opts) => worker.fetch(req(path, opts), env, { waitUntil: () => {} });
const registry = (body) => go('/api/registry', { method: 'POST', body });
const list = async () => (await (await go('/api/registry')).json()).schools;

beforeEach(async () => {
  env = {
    CONSOLE_PASSWORD: PASSWORD, CONSOLE_SESSION_SECRET: 'session-secret-for-tests', CONSOLE_SECRET: 'shared-console-secret',
    CONSOLE_KV_KEY: KEY, CONSOLE_KV: fakeKv(), LOGIN_LIMITER: { limit: async () => ({ success: true }) },
  };
  cookie = null;
  const res = await go('/login', { method: 'POST', body: { password: PASSWORD } });
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
});

describe('the secret box', () => {
  it('seals and opens; another key or a changed byte fails; no key fails', () => {
    const sealed = sealSecret(env, SCHOOL_SECRET);
    expect(sealed).not.toContain(SCHOOL_SECRET);
    expect(sealed).toMatch(/^v1\./);
    expect(openSecret(env, sealed)).toBe(SCHOOL_SECRET);
    expect(sealSecret(env, SCHOOL_SECRET)).not.toBe(sealed); // a fresh IV each time
    expect(() => openSecret({ CONSOLE_KV_KEY: 'cd'.repeat(32) }, sealed)).toThrow();
    const [v, iv, body] = sealed.split('.');
    const flipped = Buffer.from(body, 'base64url'); flipped[0] ^= 1;
    expect(() => openSecret(env, `${v}.${iv}.${flipped.toString('base64url')}`)).toThrow();
    expect(() => sealSecret({}, SCHOOL_SECRET)).toThrow(/CONSOLE_KV_KEY/);
  });
});

describe('registry v2', () => {
  it('add with details; edit name and contact; the list has v2 fields and no secret', async () => {
    let res = await registry({ action: 'add', name: 'Hill School', url: 'https://hill.example', contact: { person: 'Ms Wanjiru', phone: '+254 700 000 001', email: 'office@hill.example', location: 'Nyeri' } });
    expect(res.status, await res.clone().text()).toBe(200);
    const [s] = await list();
    expect(s).toMatchObject({ name: 'Hill School', url: 'https://hill.example', status: 'ready', v: 2, hasSecret: false, contact: { person: 'Ms Wanjiru', location: 'Nyeri' } });
    expect(typeof s.createdAt).toBe('number');
    res = await registry({ action: 'edit', id: s.id, name: 'Hill Academy', contact: { person: 'Mr Otieno', notes: 'Pays on the 5th.' } });
    expect(res.status).toBe(200);
    const [after] = await list();
    expect(after.name).toBe('Hill Academy');
    expect(after.contact).toEqual({ person: 'Mr Otieno', notes: 'Pays on the 5th.' });
    expect(after.url).toBe('https://hill.example');
  });

  it('contact fields are checked: email and phone shapes, lengths, known fields only', async () => {
    const add = (contact) => registry({ action: 'add', name: 'X', url: `https://x${Math.random().toString(36).slice(2, 7)}.example`, contact });
    expect((await add({ email: 'not-an-email' })).status).toBe(400);
    expect((await add({ phone: 'call me' })).status).toBe(400);
    expect((await add({ person: 'x'.repeat(81) })).status).toBe(400);
    expect((await add({ notes: 'x'.repeat(1001) })).status).toBe(400);
    expect((await add({ twitter: '@x' })).status).toBe(400);
    expect((await add({ email: 'a@b.example', phone: '0712 345 678' })).status).toBe(200);
  });

  it('slug, Worker and project id: entered once (a hand-made school), then fixed; the address never changes here', async () => {
    await registry({ action: 'add', name: 'Pilot', url: 'https://pilot.example' });
    const [s] = await list();
    let res = await registry({ action: 'edit', id: s.id, slug: 'pilot', workerName: 'online-tutoring', firebaseProjectId: 'online-tutoring-6d71a' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await list())[0]).toMatchObject({ slug: 'pilot', workerName: 'online-tutoring', firebaseProjectId: 'online-tutoring-6d71a' });
    res = await registry({ action: 'edit', id: s.id, slug: 'other' });
    expect(res.status).toBe(409);
    await registry({ action: 'edit', id: s.id, url: 'https://evil.example' });
    expect((await list())[0].url).toBe('https://pilot.example');
    expect((await registry({ action: 'edit', id: s.id, firebaseProjectId: 'Not A Project' })).status).toBe(400);
  });

  it('a secret is sealed in KV (not readable in the raw value) and never returned; the page cannot set one', async () => {
    await registry({ action: 'add', name: 'Pilot', url: 'https://pilot.example', secret: 'page-sent-secret-should-be-ignored' });
    const [s] = await list();
    expect(s.hasSecret).toBe(false);
    await setSecret(env.CONSOLE_KV, env, s.id, SCHOOL_SECRET);
    const raw = [...env.CONSOLE_KV.m.values()].join(' ');
    expect(raw).not.toContain(SCHOOL_SECRET);
    expect(raw).not.toContain('page-sent-secret');
    const body = await (await go('/api/registry')).text();
    expect(body).not.toContain(SCHOOL_SECRET);
    expect(body).not.toMatch(/"secret"/);
    expect(JSON.parse(body).schools[0].hasSecret).toBe(true);
    const stored = (await readRegistry(env.CONSOLE_KV))[0];
    expect(schoolSecret(stored, env)).toEqual({ secret: SCHOOL_SECRET, source: 'sealed' });
  });

  it('a v1 entry is read as v2 (nothing lost) and saved as v2 at the first edit', async () => {
    await env.CONSOLE_KV.put('registry', JSON.stringify([{ id: 'pilot001', name: 'Pilot', url: 'https://pilot.example', secretRef: 'CONSOLE_SECRET' }]));
    const [s] = await list();
    expect(s).toMatchObject({ id: 'pilot001', name: 'Pilot', url: 'https://pilot.example', secretRef: 'CONSOLE_SECRET', status: 'ready', contact: {}, slug: null, v: 2 });
    await registry({ action: 'edit', id: 'pilot001', contact: { person: 'Owner' } });
    const stored = JSON.parse(env.CONSOLE_KV.m.get('registry'))[0];
    expect(stored).toMatchObject({ v: 2, id: 'pilot001', secretRef: 'CONSOLE_SECRET', contact: { person: 'Owner' } });
  });

  it('editing the name calls no school', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    await registry({ action: 'add', name: 'Pilot', url: 'https://pilot.example' });
    const [s] = await list();
    await registry({ action: 'edit', id: s.id, name: 'Renamed' });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('signing with the sealed secret', () => {
  it('a school with a sealed secret is signed with it (not the shared one); a reference still works', async () => {
    await registry({ action: 'add', name: 'Pilot', url: 'https://pilot.example' });
    const [s] = await list();
    await setSecret(env.CONSOLE_KV, env, s.id, SCHOOL_SECRET);
    const school = (await readRegistry(env.CONSOLE_KV))[0];
    const now = 1_764_900_000_000;
    let seen;
    const fetchImpl = async (url, init) => { seen = init.headers; return new Response(JSON.stringify({ plan: null }), { status: 200 }); };
    await fetchSchoolStatus(school, env, { fetchImpl, now });
    const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    const expected = createHmac('sha256', SCHOOL_SECRET).update(`GET\npilot.example\n/api/platform/status\n${now}\n${empty}`).digest('hex');
    expect(seen['x-console-signature']).toBe(expected);

    const viaRef = await fetchSchoolStatus({ id: 'x', url: 'https://ref.example', secretRef: 'CONSOLE_SECRET' }, env, { fetchImpl, now });
    expect(viaRef.reachable).toBe(true);
    const noKey = await fetchSchoolStatus(school, { ...env, CONSOLE_KV_KEY: undefined }, { fetchImpl, now });
    expect(noKey).toMatchObject({ reachable: false });
  });
});
