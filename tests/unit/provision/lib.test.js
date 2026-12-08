// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { verifyConsoleRequest } from '../../../api/_lib/consoleSignature.js';
import { signRequest } from '../../../scripts/provision/lib/sign.mjs';
import { runSteps, StepFailed, safeDetail } from '../../../scripts/provision/lib/steps.mjs';
import { schoolWranglerConfig, stripJsonComments } from '../../../scripts/provision/lib/schoolConfig.mjs';
import { pilotCommit } from '../../../scripts/provision/lib/pilotCommit.mjs';
import { googleClient } from '../../../scripts/provision/lib/google.mjs';
import { consoleApi } from '../../../scripts/provision/lib/consoleApi.mjs';
import { ownSecrets, sharedSecrets, OWN_NAMES, SHARED_NAMES, provisionSteps } from '../../../scripts/provision/lib/provisionSteps.mjs';

/**
 * 016Fixes / 11 — the provisioning scripts' pieces: the signature matches the
 * console's verifier byte for byte; the step runner resumes and reports; the
 * per-school Worker config; the pilot's commit; reports never carry secrets.
 */

describe('sign.mjs matches the console signature', () => {
  it('a workflow-signed request verifies (path with query, body)', () => {
    const ts = 1_800_000_000_000;
    const body = '{"id":"abc","step":"project","status":"ok"}';
    const h = signRequest('provision-secret', { method: 'POST', host: 'console.example', path: '/api/ops/report', timestamp: ts, body });
    expect(verifyConsoleRequest('provision-secret', {
      method: 'POST', host: 'console.example', path: '/api/ops/report', timestamp: h['x-console-timestamp'], signature: h['x-console-signature'], body, now: ts,
    }).ok).toBe(true);
    const g = signRequest('provision-secret', { method: 'GET', host: 'console.example', path: '/api/ops/job?id=one', timestamp: ts });
    const check = (path) => verifyConsoleRequest('provision-secret', { method: 'GET', host: 'console.example', path, timestamp: g['x-console-timestamp'], signature: g['x-console-signature'], now: ts }).ok;
    expect(check('/api/ops/job?id=one')).toBe(true);
    expect(check('/api/ops/job?id=two')).toBe(false);
  });
  it('refuses to sign without a secret', () => {
    expect(() => signRequest('', { method: 'GET', host: 'h', path: '/' })).toThrow();
  });
});

describe('the step runner', () => {
  const reporter = () => { const r = []; const fn = async (step, status, extra) => { r.push([step, status, extra?.detail ?? null]); }; fn.r = r; return fn; };
  it('skips what is done, runs the rest, reports each', async () => {
    const report = reporter();
    const ran = [];
    await runSteps([
      { name: 'a', done: async () => true, run: async () => ran.push('a') },
      { name: 'b', run: async () => { ran.push('b'); return { id: 'x' }; } },
    ], {}, report);
    expect(ran).toEqual(['b']);
    expect(report.r.map(([s, st]) => `${s}:${st}`)).toEqual(['a:running', 'a:skipped', 'b:running', 'b:ok']);
  });
  it('stops at the first failure, reports it scrubbed, and runs nothing after', async () => {
    const report = reporter();
    const later = vi.fn();
    await expect(runSteps([
      { name: 'a', run: async () => { throw new Error('boom ya29.A0AfB_secret-token sk_live_abcdef123456'); } },
      { name: 'b', run: later },
    ], {}, report)).rejects.toBeInstanceOf(StepFailed);
    expect(later).not.toHaveBeenCalled();
    const failed = report.r.find(([, st]) => st === 'failed');
    expect(failed[0]).toBe('a');
    expect(failed[2]).not.toMatch(/ya29|sk_live/);
  });
  it('a dry run touches nothing', async () => {
    const run = vi.fn();
    const out = await runSteps([{ name: 'a', run }], {}, async () => { throw new Error('no reports in a dry run'); }, { dryRun: true });
    expect(run).not.toHaveBeenCalled();
    expect(out).toEqual([{ step: 'a', status: 'dry_run' }]);
  });
});

describe('safeDetail', () => {
  it('scrubs tokens, keys, private keys, long hex and long base64', () => {
    const hex = 'ab'.repeat(32);
    const b64 = Buffer.alloc(32, 7).toString('base64');
    const text = `a ya29.abc-DEF_123 b 1//0gRefresh-Token c eyJhbGciOi.x.y d -----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY----- e ${hex} f ${b64} g`;
    const out = safeDetail(new Error(text));
    for (const bad of ['ya29', '1//0g', 'eyJhb', 'MIIE', hex, b64]) expect(out).not.toContain(bad);
    expect(out).toContain('a ');
    expect(out).toContain(' g');
  });
  it('keeps plain words, ids and status codes', () => {
    expect(safeDetail(new Error('POST firebase.googleapis.com → 403 PERMISSION_DENIED for ot-test-school-ab12'))).toBe('POST firebase.googleapis.com → 403 PERMISSION_DENIED for ot-test-school-ab12');
  });
});

describe('the school Worker config', () => {
  const base = readFileSync('wrangler.jsonc', 'utf8');
  it('is the pilot config with the school\'s name, SELF, one cron and workers.dev', () => {
    const c = schoolWranglerConfig(base, { workerName: 'test-school' });
    const pilot = JSON.parse(stripJsonComments(base));
    expect(c.name).toBe('test-school');
    expect(c.workers_dev).toBe(true);
    expect(c.services.find((s) => s.binding === 'SELF').service).toBe('test-school');
    expect(c.triggers.crons).toEqual(pilot.triggers.crons);
    expect(c.triggers.crons).toEqual(['* * * * *']);
    expect(c.$schema).toBeUndefined();
    expect(c.main).toBe(pilot.main);
    expect(c.assets).toEqual(pilot.assets);
    expect(c.vars).toEqual(pilot.vars);
  });
  it('carries no per-Worker store that a school would share (KV, D1, R2, queues, DOs)', () => {
    const c = schoolWranglerConfig(base, { workerName: 'test-school' });
    for (const k of ['kv_namespaces', 'd1_databases', 'r2_buckets', 'queues', 'durable_objects']) expect(c[k]).toBeUndefined();
  });
  it('no var shares a name with a secret the school is given', () => {
    const c = schoolWranglerConfig(base, { workerName: 'test-school' });
    for (const name of Object.keys(c.vars ?? {})) expect([...OWN_NAMES, ...SHARED_NAMES]).not.toContain(name);
  });
  it('refuses the pilot\'s names and bad names', () => {
    for (const n of ['online-tutoring', 'x-online-tutoring', 'online-tutoring-console', 'Bad_Name', '', '-a']) {
      expect(() => schoolWranglerConfig(base, { workerName: n })).toThrow();
    }
  });
  it('strips comments but not // inside strings', () => {
    expect(JSON.parse(stripJsonComments('{ // c\n "a": "http://x", /* b */ "b": [1,], }'))).toEqual({ a: 'http://x', b: [1] });
  });
});

describe('the pilot\'s commit', () => {
  it('is read from its monitoring chunk', async () => {
    const pages = {
      'https://p.example/': '<script type="module" src="/assets/index-AbC_12-x.js"></script>',
      'https://p.example/assets/index-AbC_12-x.js': 'import("./monitoring-Zz9_q.js")... "assets/monitoring-Zz9_q.js"',
      'https://p.example/assets/monitoring-Zz9_q.js': 'x={release:f("2.0.0","22292c7"),dist:1}',
    };
    const fetchImpl = async (u) => ({ text: async () => pages[u] ?? '' });
    expect(await pilotCommit({ url: 'https://p.example', fetchImpl })).toEqual({ commit: '22292c7', entry: '/assets/index-AbC_12-x.js' });
  });
  it('fails loudly when the build carries no commit', async () => {
    const fetchImpl = async (u) => ({ text: async () => (u.endsWith('/') ? '/assets/index-a.js' : 'assets/monitoring-b.js') });
    await expect(pilotCommit({ url: 'https://p.example', fetchImpl })).rejects.toThrow(/no commit/);
  });
});

describe('the console client', () => {
  it('waits for KV to catch up: a 404 then 200 succeeds; spaced calls', async () => {
    const answers = [404, 409, 200];
    const seen = [];
    const fetchImpl = async (url, init) => { seen.push([url, init.headers['x-console-signature']]); const s = answers.shift(); return new Response(JSON.stringify(s === 200 ? { job: { id: 'j' } } : { error: { code: 'not_found' } }), { status: s }); };
    const api = consoleApi({ url: 'https://console.example', secret: 's', fetchImpl, sleep: async () => {}, gapMs: 0 });
    expect(await api.job('j')).toEqual({ job: { id: 'j' } });
    expect(seen).toHaveLength(3);
    expect(seen[0][0]).toBe('https://console.example/api/ops/job?id=j');
  });
  it('a 401 is final', async () => {
    let n = 0;
    const api = consoleApi({ url: 'https://console.example', secret: 's', fetchImpl: async () => { n += 1; return new Response('{}', { status: 401 }); }, sleep: async () => {}, gapMs: 0 });
    await expect(api.report('j', 'a', 'ok')).rejects.toThrow(/401/);
    expect(n).toBe(1);
  });
});

describe('the school\'s secrets', () => {
  const ctx = {
    job: { consoleSecret: 'c'.repeat(64), url: 'https://test-school.example.workers.dev' },
    webConfig: { apiKey: 'AIza-test', authDomain: 'ot-x.firebaseapp.com', projectId: 'ot-x', appId: '1:2:web:3', messagingSenderId: '2', storageBucket: 'ot-x.firebasestorage.app' },
    bucket: 'ot-x.firebasestorage.app',
    saKey: vi.fn(async () => '{"type":"service_account"}'),
  };
  it('makes only the missing ones (a re-run never rotates a key)', async () => {
    const all = await ownSecrets(ctx, []);
    expect(Object.keys(all).sort()).toEqual(OWN_NAMES.filter((n) => n !== 'FIREBASE_WEB_MEASUREMENT_ID').sort());
    expect(Buffer.from(all.APP_ENCRYPTION_KEY, 'base64')).toHaveLength(32);
    expect(all.CONSOLE_SECRET).toBe(ctx.job.consoleSecret);
    ctx.saKey.mockClear();
    const some = await ownSecrets(ctx, OWN_NAMES.filter((n) => n !== 'CRON_SECRET'));
    expect(Object.keys(some)).toEqual(['CRON_SECRET']);
    expect(ctx.saKey).not.toHaveBeenCalled();
  });
  it('shared ones only from the list, never extras', () => {
    expect(sharedSecrets({ PAYSTACK_SECRET_KEY_TEST: 'sk_test_x', EXTRA: 'nope', HASHBACK_API_KEY: '' })).toEqual({ PAYSTACK_SECRET_KEY_TEST: 'sk_test_x' });
  });
  it('the provisioning order', () => {
    expect(provisionSteps().map((s) => s.name)).toEqual(['project', 'firebase', 'billing', 'apis', 'firestore', 'auth', 'webapp', 'storage', 'rules', 'budget', 'worker', 'health']);
  });
});

describe('the Google client', () => {
  const spreading = { error: { status: 'PERMISSION_DENIED', message: 'Caller does not have required permission to use project ot-x.' } };
  const client = (answers) => { const sleep = vi.fn(async () => {}); const fetchImpl = vi.fn(async () => { const [s, b] = answers.length > 1 ? answers.shift() : answers[0]; return new Response(JSON.stringify(b), { status: s }); }); return { ...googleClient('t', { fetchImpl, sleep }), sleep, fetchImpl }; };
  it('waits while a new project spreads through Google, also where 403 is an accepted answer', async () => {
    const c = client([[403, spreading], [403, spreading], [200, { fine: true }]]);
    expect(await c.g('GET', 'https://x.googleapis.com/a', undefined, { quota: 'ot-x', ok: [200, 403] })).toEqual({ fine: true });
    expect(c.sleep).toHaveBeenCalledTimes(2);
  });
  it('gives up after a few minutes, and never waits on a plain refusal', async () => {
    const c = client([[403, spreading]]);
    await expect(c.g('GET', 'https://x.googleapis.com/a', undefined, { quota: 'ot-x' })).rejects.toThrow(/403/);
    expect(c.fetchImpl).toHaveBeenCalledTimes(19);
    const d = client([[403, { error: { message: 'The caller does not have permission' } }]]);
    await expect(d.g('GET', 'https://x.googleapis.com/a', undefined, { quota: 'ot-x' })).rejects.toThrow(/403/);
    expect(d.fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('the health step', () => {
  const health = provisionSteps().find((x) => x.name === 'health');
  const ctx = (answers) => ({ job: { url: 'https://s.example', projectId: 'ot-s', consoleSecret: 'x' }, sleep: async () => {}, healthTries: 5, fetchImpl: async (u) => answers(new URL(u).pathname) });
  it("rides out Cloudflare's placeholder page while the new address spreads", async () => {
    let n = 0;
    const out = await health.run(ctx((p) => { n += 1; return n === 2 ? new Response('<!DOCTYPE html>') : new Response(JSON.stringify(p === '/api/public/bootstrap' ? { firebase: { projectId: 'ot-s' } } : {})); }));
    expect(out).toEqual({ healthy: true });
  });
  it('a school serving another project never passes', async () => {
    await expect(health.run(ctx(() => new Response(JSON.stringify({ firebase: { projectId: 'other' } }))))).rejects.toThrow(/own sign-in settings/);
  });
});
