import { signRequest } from './sign.mjs';

/**
 * The owner console, seen from a workflow — 016Fixes / 11. Two signed calls
 * (PROVISION_SECRET):
 *   GET  /api/ops/job?id=…   the job: what to make, update or delete
 *   POST /api/ops/report     one step's outcome
 * A report never carries a secret: callers pass ids and plain words only.
 */
export function consoleApi({ url, secret, fetchImpl = (...a) => fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), gapMs = 1100 }) {
  const base = new URL(url);
  let last = 0;
  // Each report rewrites one KV key (about one write per second): space the
  // calls, and retry a 429/5xx a few times. KV is eventually consistent across
  // Cloudflare's locations (up to ~60 s): the owner's click wrote the job in
  // one place and the runner may reach the console through another, so a
  // 404 (job not seen yet) or 409 (school not seen yet) is retried for ~2 min.
  const SETTLE_TRIES = 24;
  const SETTLE_MS = 5000;
  async function call(method, path, body) {
    const text = body === undefined ? '' : JSON.stringify(body);
    let settle = 0;
    for (let attempt = 1; ; attempt += 1) {
      const wait = last + gapMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      const headers = { 'content-type': 'application/json', ...signRequest(secret, { method, host: base.host, path, body: text }) };
      let res;
      try { res = await fetchImpl(`${base.origin}${path}`, { method, headers, body: method === 'GET' ? undefined : text }); } catch (err) {
        if (attempt < 4) { await sleep(1500 * attempt); continue; }
        throw err;
      }
      let json = null;
      try { json = await res.json(); } catch { /* none */ }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) { await sleep(1500 * attempt); continue; }
      if ((res.status === 404 || res.status === 409) && settle < SETTLE_TRIES) { settle += 1; attempt -= 1; await sleep(SETTLE_MS); continue; }
      if (!res.ok) throw new Error(`console ${method} ${path.split('?')[0]} → ${res.status} ${json?.error?.code ?? ''}`.trim());
      return json;
    }
  }
  return {
    job: (id) => call('GET', `/api/ops/job?id=${encodeURIComponent(id)}`),
    report: (id, step, status, { detail, data } = {}) => call('POST', '/api/ops/report', {
      id, step, status, ...(detail ? { detail: String(detail).slice(0, 500) } : {}), ...(data ? { data } : {}),
    }),
  };
}
