/**
 * Google, with the owner's own login — 016Fixes / 11 (the recipe proven in
 * phase 00: issues/016Fixes/plan/feasibility.md). The refresh token is the
 * Firebase CLI's (`firebase login:ci`), exchanged with the CLI's public OAuth
 * client for a short-lived access token. Neither is ever printed.
 */
export async function googleAccessToken({ refreshToken, clientId, clientSecret, fetchImpl = (...a) => fetch(...a) }) {
  if (!refreshToken) throw new Error('no Google login (GOOGLE_REFRESH_TOKEN)');
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret }),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.access_token) throw new Error(`Google sign-in failed (${res.status} ${json.error ?? ''}): mint a new token with firebase login:ci`);
  return json.access_token;
}

export class GoogleError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

/** A small client: g(method, url, body, { quota, ok }) and poll(base, operation). */
export function googleClient(token, { fetchImpl = (...a) => fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  async function g(method, url, body, { quota = null, ok = [200] } = {}) {
    const res = await fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(quota ? { 'x-goog-user-project': quota } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 200) }; }
    if (!ok.includes(res.status)) {
      const where = url.replace(/^https:\/\/([^/]+)\/.*$/, '$1');
      throw new GoogleError(`${method} ${where} → ${res.status} ${json?.error?.status ?? ''} ${json?.error?.message ?? ''}`.trim(), res.status, json);
    }
    return json;
  }
  async function poll(base, op, { quota = null, every = 3000, max = 200 } = {}) {
    let o = op;
    for (let i = 0; !o.done && i < max; i += 1) {
      await sleep(every);
      o = await g('GET', `${base}/${o.name}`, undefined, { quota });
    }
    if (!o.done) throw new Error(`Google operation did not finish (${o.name})`);
    if (o.error) throw new Error(`Google operation failed: ${o.error.message ?? JSON.stringify(o.error).slice(0, 200)}`);
    return o.response ?? o;
  }
  return { g, poll };
}
