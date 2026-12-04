// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import worker from '../../../console/worker.js';
import { relayWebhook, RELAY_LOG_KEEP } from '../../../console/lib/relay.js';
import { addSchool, setStatus, readRegistry } from '../../../console/lib/registry.js';

/**
 * 016Fixes / 09 — the Paystack relay. Paystack's signature (live or test key)
 * or 401; the EXACT bytes and signature to every ready or suspended school,
 * in parallel; 200 when every school answered 2xx/4xx, 500 (Paystack
 * retries) on a timeout or 5xx; a log of the last 200 without the payload.
 */

const LIVE = 'sk_live_relay_test_key_0123456789';
const TEST = 'sk_test_relay_test_key_0123456789';
const PASSWORD = 'correct horse battery staple';
const sign = (key, raw) => createHmac('sha512', key).update(raw).digest('hex');
const RAW = '{"event":"charge.success","data":{"id":4242,"reference":"ref_relay_1","amount":799900,"customer":{"email":"payer@school.example"}}}';

function fakeKv() {
  const m = new Map();
  return {
    m,
    get: async (k, type) => { const v = m.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { m.delete(k); },
  };
}
let env; let calls; let answers;
const hook = (raw = RAW, signature = sign(LIVE, raw), opts = {}) => relayWebhook(new Request('https://console.example/paystack/webhook', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-paystack-signature': signature }, body: raw,
}), env, { fetchImpl: opts.fetchImpl ?? fakeFetch, now: 1_800_000_000_000, timeoutMs: opts.timeoutMs ?? 5000 });
async function fakeFetch(url, init) {
  calls.push({ url, body: Buffer.from(init.body).toString('utf8'), signature: init.headers['x-paystack-signature'] });
  const a = answers[new URL(url).host] ?? 200;
  if (a === 'hang') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  if (a === 'down') throw new Error('down');
  return new Response('{}', { status: a });
}

beforeEach(async () => {
  env = {
    CONSOLE_KV: fakeKv(), CONSOLE_KV_KEY: 'cd'.repeat(32), PAYSTACK_SECRET_KEY_LIVE: LIVE, PAYSTACK_SECRET_KEY_TEST: TEST,
    CONSOLE_PASSWORD: PASSWORD, CONSOLE_SESSION_SECRET: 'session-secret-for-tests', LOGIN_LIMITER: { limit: async () => ({ success: true }) },
  };
  calls = []; answers = {};
  for (const [name, host, status] of [['One', 'one.example', 'ready'], ['Two', 'two.example', 'suspended'], ['Three', 'three.example', 'provisioning'], ['Four', 'four.example', 'deleting'], ['Five', 'five.example', 'failed']]) {
    await addSchool(env.CONSOLE_KV, { name, url: `https://${host}` });
    const s = (await readRegistry(env.CONSOLE_KV)).find((x) => x.name === name);
    await setStatus(env.CONSOLE_KV, s.id, status);
  }
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the Paystack relay', () => {
  it('forwards the exact bytes and the signature to ready and suspended schools only', async () => {
    const res = await hook();
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.url).sort()).toEqual(['https://one.example/api/billing/webhook', 'https://two.example/api/billing/webhook']);
    for (const c of calls) { expect(c.body).toBe(RAW); expect(c.signature).toBe(sign(LIVE, RAW)); }
  });

  it('accepts the test key too, and records which', async () => {
    expect((await hook(RAW, sign(TEST, RAW))).status).toBe(200);
    expect(JSON.parse(env.CONSOLE_KV.m.get('relayLog'))[0].mode).toBe('test');
  });

  it('a bad or missing signature: 401, nothing forwarded, nothing logged', async () => {
    expect((await hook(RAW, sign('sk_live_someone_else_000000000', RAW))).status).toBe(401);
    expect((await hook(RAW, '')).status).toBe(401);
    expect((await hook(`${RAW} `, sign(LIVE, RAW))).status).toBe(401);
    expect(calls).toHaveLength(0);
    expect(env.CONSOLE_KV.m.get('relayLog')).toBeUndefined();
  });

  it('a 4xx from a school (not mine, wrong mode) is final: 200', async () => {
    answers['one.example'] = 409; answers['two.example'] = 401;
    expect((await hook()).status).toBe(200);
  });

  it('a 5xx, an unreachable school or a timeout: 500 so Paystack retries', async () => {
    answers['one.example'] = 503;
    expect((await hook()).status).toBe(500);
    answers['one.example'] = 'down';
    expect((await hook()).status).toBe(500);
    answers['one.example'] = 'hang';
    const res = await hook(RAW, sign(LIVE, RAW), { timeoutMs: 30 });
    expect(res.status).toBe(500);
    const [entry] = JSON.parse(env.CONSOLE_KV.m.get('relayLog'));
    expect(entry.results.find((r) => r.name === 'One')).toMatchObject({ status: 0, error: 'timeout' });
    expect(entry.answered).toBe(500);
  });

  it('the log: event, id, reference and answers; never the payload or the customer; the last 200', async () => {
    await hook();
    const [entry] = JSON.parse(env.CONSOLE_KV.m.get('relayLog'));
    expect(entry).toMatchObject({ mode: 'live', event: 'charge.success', eventId: 4242, reference: 'ref_relay_1', answered: 200 });
    expect(JSON.stringify(entry)).not.toMatch(/payer@|799900/);
    env.CONSOLE_KV.m.set('relayLog', JSON.stringify(Array.from({ length: RELAY_LOG_KEEP }, (_, i) => ({ at: i }))));
    await hook();
    const log = JSON.parse(env.CONSOLE_KV.m.get('relayLog'));
    expect(log).toHaveLength(RELAY_LOG_KEEP);
    expect(log[0].event).toBe('charge.success');
  });

  it('a failed log write does not change the answer (the schools have the event)', async () => {
    env.CONSOLE_KV.put = async () => { throw new Error('KV PUT failed: 429 Too Many Requests'); };
    const res = await hook();
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('only POST; through the Worker without a session; the log page needs one', async () => {
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
    const ctx = { waitUntil: () => {} };
    const viaWorker = await worker.fetch(new Request('https://console.example/paystack/webhook', {
      method: 'POST', headers: { 'x-paystack-signature': sign(LIVE, RAW) }, body: RAW,
    }), env, ctx);
    expect(viaWorker.status).toBe(200);
    expect((await worker.fetch(new Request('https://console.example/paystack/webhook'), env, ctx)).status).toBe(405);
    expect((await worker.fetch(new Request('https://console.example/api/relay'), env, ctx)).status).toBe(401);
    const cookie = ((await worker.fetch(new Request('https://console.example/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }),
    }), env, ctx)).headers.get('set-cookie') ?? '').split(';')[0];
    const log = await worker.fetch(new Request('https://console.example/api/relay', { headers: { cookie } }), env, ctx);
    expect(log.status).toBe(200);
    expect((await log.json()).entries[0].event).toBe('charge.success');
  });
});
