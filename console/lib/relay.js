import { createHmac, timingSafeEqual } from 'node:crypto';
import { readRegistry } from './registry.js';

/**
 * The Paystack relay — 016Fixes / 09 (owner answer 10). Paystack sends every
 * event of the owner's one account to ONE webhook URL; each school must see
 * them all and keep its own (the Release H ownership rule, the wrong-mode
 * refusal, the event-id guard — all in the school, unchanged).
 *
 *   1. Verify Paystack's signature (HMAC-SHA512 of the raw body) with the
 *      account's live or test key. Neither → 401, nothing forwarded.
 *   2. Forward the EXACT bytes and Paystack's signature header to every school
 *      that is ready or suspended, in parallel, 5 s each.
 *   3. 200 when every school answered 2xx or 4xx (4xx = not mine / wrong
 *      mode: final); 500 when one timed out or answered 5xx, so Paystack
 *      retries (schools that have the event drop the repeat).
 *      Known trade-off: a school's 409 wrong_mode exists so Paystack retries
 *      an event that reached an isolate still on the old mode (≤ 30 s after a
 *      mode switch). Through the relay it is final, because test events also
 *      reach schools on live (and the other way round) and must not retry
 *      forever. So switch a school's Paystack mode outside payment hours.
 *
 * The delivery log (KV "relayLog", the last 200) keeps the event id, type,
 * reference and each school's answer — never the payload or the customer.
 * The free plan's 50 subrequests per invocation bound this to ~45 schools.
 *
 * NOTE for provisioning: a school must not set PAYSTACK_ENFORCE_IP=true while
 * it is fed by the relay (the relay's address is not one of Paystack's).
 */

export const RELAY_PATH = '/paystack/webhook';
export const SCHOOL_WEBHOOK_PATH = '/api/billing/webhook';
export const RELAY_TIMEOUT_MS = 5_000;
export const RELAY_LOG_KEEP = 200;
const MAX_BODY = 1_000_000;
const LOG_KEY = 'relayLog';
const DELIVER_TO = new Set(['ready', 'suspended']);

const matches = (key, raw, signature) => {
  if (!key || typeof signature !== 'string' || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  const expected = createHmac('sha512', key).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
};

/** 'live' | 'test' | null — which of the account's keys signed these bytes. */
export function paystackSigner(env, raw, signature) {
  if (matches(env?.PAYSTACK_SECRET_KEY_LIVE, raw, signature)) return 'live';
  if (matches(env?.PAYSTACK_SECRET_KEY_TEST, raw, signature)) return 'test';
  return null;
}

export async function readRelayLog(kv) {
  const list = await kv.get(LOG_KEY, 'json');
  return Array.isArray(list) ? list : [];
}

async function deliver(school, env, raw, signature, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const init = {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-paystack-signature': signature },
    body: raw,
    signal: controller.signal,
  };
  try {
    const url = `${school.url}${SCHOOL_WEBHOOK_PATH}`;
    const binding = school.binding ? env?.[school.binding] : null;
    const res = typeof binding?.fetch === 'function' ? await binding.fetch(new Request(url, init)) : await fetchImpl(url, init);
    return { id: school.id, name: school.name, status: res.status };
  } catch {
    return { id: school.id, name: school.name, status: 0, error: controller.signal.aborted ? 'timeout' : 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/** POST /paystack/webhook (no session: Paystack's signature is the proof). */
export async function relayWebhook(request, env, { fetchImpl = (...a) => fetch(...a), now = Date.now(), timeoutMs = RELAY_TIMEOUT_MS } = {}) {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (request.method !== 'POST') return reply(405, { error: { code: 'method_not_allowed' } });
  const raw = Buffer.from(await request.arrayBuffer());
  if (raw.length > MAX_BODY) return reply(413, { error: { code: 'payload_too_large' } });
  const signature = request.headers.get('x-paystack-signature') ?? '';
  const mode = paystackSigner(env, raw, signature);
  if (!mode) {
    console.warn(JSON.stringify({ level: 'warn', msg: 'Relay: Paystack signature refused' }));
    return reply(401, { error: { code: 'invalid_signature' } });
  }

  let event = {};
  try { event = JSON.parse(raw.toString('utf8')); } catch { /* forwarded as is; the schools decide */ }
  const schools = (await readRegistry(env.CONSOLE_KV)).filter((s) => DELIVER_TO.has(s.status));
  const results = await Promise.all(schools.map((s) => deliver(s, env, raw, signature, fetchImpl, timeoutMs)));
  const retry = results.some((r) => r.status === 0 || r.status >= 500);

  const entry = {
    at: now,
    mode,
    eventId: event?.data?.id ?? event?.id ?? null,
    event: typeof event?.event === 'string' ? event.event : null,
    reference: typeof event?.data?.reference === 'string' ? event.data.reference.slice(0, 100) : null,
    results,
    answered: retry ? 500 : 200,
  };
  // The log never changes Paystack's answer: the schools already have the
  // event. (KV allows ~1 write/s per key, so two events together can 429.)
  try {
    const log = await readRelayLog(env.CONSOLE_KV);
    await env.CONSOLE_KV.put(LOG_KEY, JSON.stringify([entry, ...log].slice(0, RELAY_LOG_KEEP)));
  } catch (err) {
    console.warn(JSON.stringify({ level: 'warn', msg: 'Relay log not written', error: String(err?.message ?? err).slice(0, 200) }));
  }
  console.log(JSON.stringify({ level: retry ? 'warn' : 'info', msg: 'Relay delivered', event: entry.event, schools: results.length, retry }));
  return reply(retry ? 500 : 200, { ok: !retry, delivered: results.length });
}
