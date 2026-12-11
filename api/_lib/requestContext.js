import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-invocation context — Phase 13 / 08 C3.
 *
 * Carries the Worker's `ctx.waitUntil` to code that has no `req` in hand —
 * above all `tryWriteAudit`, called from ~60 places, many inside helpers. With
 * it, an audit write no longer sits on the response path (one Google round
 * trip on every mutation) yet is still guaranteed to finish: the runtime keeps
 * the invocation alive until every waitUntil promise settles.
 *
 * Outside a Worker invocation (scripts, direct unit tests) there is no
 * context and callers simply await as before.
 */

const store = new AsyncLocalStorage();

export function runInRequestContext(context, fn) {
  return store.run(context, fn);
}

/**
 * 013Fixes / 37: the deployed Worker version (the CF_VERSION_METADATA
 * binding): { id, tag, timestamp }, or null outside a deployed Worker.
 */
export function workerVersion() {
  const v = store.getStore()?.version;
  if (!v?.id) return null;
  return { id: v.id, tag: v.tag || null, timestamp: v.timestamp || null };
}

/**
 * Hands `promise` to the invocation's waitUntil when there is one.
 * @returns {boolean} true if deferred; false = no context, caller should await
 */
export function deferToBackground(promise) {
  const ctx = store.getStore();
  if (typeof ctx?.waitUntil !== 'function') return false;
  ctx.waitUntil(promise);
  return true;
}

/**
 * Cloudflare's in-memory rate limiter (the CHECKIN_PASS_LIMITER binding,
 * wrangler.jsonc) — 002Fixes / 07. No Firestore write, no added latency.
 * Bindings are not in process.env, so the Worker puts it in this context.
 * Fails OPEN, like the Firestore limiter: without the binding (scripts, tests,
 * a plan without it) or if it errors, the request is allowed.
 * @returns {Promise<boolean>}
 */
export async function edgeLimitAllows(key) {
  const limiter = store.getStore()?.passLimiter;
  if (typeof limiter?.limit !== 'function') return true;
  try {
    const { success } = await limiter.limit({ key });
    return success !== false;
  } catch {
    return true;
  }
}

/** 021Fixes / 04: the Workers AI binding, or null (scripts, tests, no binding). */
export function aiBinding() {
  return store.getStore()?.ai ?? null;
}

/**
 * 021Fixes / 04: Nova's burst limit (NOVA_BURST, 10 a minute per teacher).
 * Fails open like edgeLimitAllows: no binding or an error allows the call.
 */
export async function novaBurstAllows(key) {
  const limiter = store.getStore()?.novaBurst;
  if (typeof limiter?.limit !== 'function') return true;
  try {
    const { success } = await limiter.limit({ key });
    return success !== false;
  } catch {
    return true;
  }
}
