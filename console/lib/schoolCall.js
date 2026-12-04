import { signConsoleRequest } from '../../api/_lib/consoleSignature.js';
import { schoolSecret } from './registry.js';

/**
 * A signed console WRITE to one school — 016Fixes / 07-08: POST a JSON body
 * to the school's /api/platform/* endpoint, signed with that school's own
 * secret over the body (api/_lib/consoleSignature.js). Never throws: the
 * school's answer, or { ok: false, status: 0, error } when it can't be reached.
 * The body (which may carry a password) is never logged or kept.
 */

export const CALL_TIMEOUT_MS = 10_000;

export async function signedPost(school, env, path, body, { fetchImpl = (...a) => fetch(...a), now = Date.now(), timeoutMs = CALL_TIMEOUT_MS } = {}) {
  let secret;
  try { ({ secret } = schoolSecret(school, env)); } catch { return { ok: false, status: 0, error: 'the school secret cannot be opened (check CONSOLE_KV_KEY)' }; }
  if (!secret) return { ok: false, status: 0, error: 'no secret for this school' };
  const text = JSON.stringify(body ?? {});
  const host = new URL(school.url).host;
  const headers = { 'content-type': 'application/json', ...signConsoleRequest(secret, { method: 'POST', host, path, timestamp: now, body: text }) };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${school.url}${path}`;
    const binding = school.binding ? env?.[school.binding] : null;
    const res = typeof binding?.fetch === 'function'
      ? await binding.fetch(new Request(url, { method: 'POST', headers, body: text, signal: controller.signal }))
      : await fetchImpl(url, { method: 'POST', headers, body: text, signal: controller.signal });
    let answer = null;
    try { answer = await res.json(); } catch { /* none */ }
    return { ok: res.ok, status: res.status, body: answer, error: res.ok ? null : (answer?.error?.message ?? `HTTP ${res.status}`) };
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted) return { ok: false, status: 0, error: `no answer within ${Math.round(timeoutMs / 1000)} s` };
    return { ok: false, status: 0, error: 'no answer: the school may be down' };
  } finally {
    clearTimeout(timer);
  }
}
