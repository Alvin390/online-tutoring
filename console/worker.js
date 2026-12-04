import { randomBytes } from 'node:crypto';
import { pageHtml } from './page.js';
import { configured, passwordMatches, issueCookie, clearCookie, hasSession } from './lib/session.js';
import { readRegistry, addSchool, editSchool, removeSchool, publicSchool, setStatus, isPilot, RegistryError } from './lib/registry.js';
import { schoolsTable } from './lib/table.js';
import { readSettings, saveDigestTo, runDigest } from './lib/digest.js';
import { signedPost } from './lib/schoolCall.js';
import { readAudit, writeAudit } from './lib/consoleAudit.js';
import { relayWebhook, readRelayLog, RELAY_PATH } from './lib/relay.js';

/**
 * The owner console — 013Fixes / 38 (owner suggestion 9). A separate Worker
 * (console/wrangler.jsonc), read-only towards the schools: it lists each
 * school's status from its signed status link (phase 37); changes are made
 * in each school's own superadmin.
 *
 *   GET  /               the page (sign-in form until signed in; no data in it)
 *   POST /login          { password } → the session cookie (owner password)
 *   POST /logout
 *   GET  /api/registry   the schools listed          (session)
 *   POST /api/registry   { action: add|edit|remove, … }   (session, JSON;
 *                        016Fixes / 06: v2 details; secrets never in or out)
 *   GET  /api/schools    one row per school, checked now  (session; 38b)
 *   GET/POST /api/settings  the daily digest's address   (session; 38c)
 *   POST /paystack/webhook  016Fixes / 09: the Paystack relay (Paystack's
 *                        signature, no session; console/lib/relay.js)
 *   GET  /api/relay      the relay's delivery log      (session)
 *   scheduled            the daily digest (console/lib/digest.js)
 */

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'cross-origin-opener-policy': 'same-origin',
};

export const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', ...SECURITY, ...headers },
});
export const fail = (status, code, message) => json(status, { error: { code, message } });

function page() {
  const nonce = randomBytes(16).toString('base64');
  return new Response(pageHtml(nonce), {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...SECURITY,
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}

async function readJson(request) {
  if (!String(request.headers.get('content-type') ?? '').includes('application/json')) return { error: fail(415, 'json_only', 'Send JSON.') };
  try { return { body: await request.json() }; } catch { return { error: fail(400, 'bad_json', 'That was not valid JSON.') }; }
}

async function login(request, env) {
  if (!configured(env)) return fail(503, 'not_set_up', 'The console is not set up yet.');
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (typeof env.LOGIN_LIMITER?.limit === 'function') {
    const { success } = await env.LOGIN_LIMITER.limit({ key: `login:${ip}` }).catch(() => ({ success: true }));
    if (success === false) return fail(429, 'too_many_tries', 'Too many tries. Wait a minute.');
  }
  const { body, error } = await readJson(request);
  if (error) return error;
  if (!passwordMatches(env, body?.password)) {
    console.warn(JSON.stringify({ level: 'warn', msg: 'Console sign-in refused' }));
    return fail(401, 'wrong_password', 'Wrong password.');
  }
  return json(200, { ok: true }, { 'set-cookie': issueCookie(env) });
}

async function registry(request, env) {
  const out = (list) => json(200, { schools: list.map(publicSchool) });
  if (request.method === 'GET') return out(await readRegistry(env.CONSOLE_KV));
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  const { body, error } = await readJson(request);
  if (error) return error;
  try {
    // 016Fixes / 06: a secret never comes from the page (provisioning seals it).
    const { secret: _never, status: _status, ...fields } = body ?? {}; // eslint-disable-line no-unused-vars
    if (body?.action === 'add') return out(await addSchool(env.CONSOLE_KV, fields, env));
    if (body?.action === 'edit') return out(await editSchool(env.CONSOLE_KV, fields));
    if (body?.action === 'remove') return out(await removeSchool(env.CONSOLE_KV, String(body.id ?? '')));
    return fail(400, 'bad_action', 'Unknown action.');
  } catch (err) {
    if (err instanceof RegistryError) return fail(err.status, err.code, err.message);
    throw err;
  }
}

/** 38b: every school's row, checked now (in parallel, 5 s each). */
async function schools(request, env) {
  if (request.method !== 'GET') return fail(405, 'method_not_allowed', 'Not allowed.');
  const checkedAt = Date.now();
  const rows = await schoolsTable(await readRegistry(env.CONSOLE_KV), env, { now: checkedAt });
  return json(200, { rows, checkedAt });
}

/** 38c: the daily digest's address (a console setting). */
async function settings(request, env) {
  if (request.method === 'GET') return json(200, await readSettings(env.CONSOLE_KV));
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  const { body, error } = await readJson(request);
  if (error) return error;
  try {
    return json(200, await saveDigestTo(env.CONSOLE_KV, body?.digestTo));
  } catch (err) {
    if (err?.status === 400) return fail(400, err.code, err.message);
    throw err;
  }
}

async function findSchool(env, id) {
  const school = (await readRegistry(env.CONSOLE_KV)).find((s) => s.id === String(id ?? ''));
  if (!school) throw new RegistryError(404, 'not_found', 'That school is not listed.');
  return school;
}

const LOGIN_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/**
 * 016Fixes / 07: change a school's superadmin or developer login. The
 * password is checked here (typed twice, 12+ characters, not the email), sent
 * once in the signed request, and never kept, logged or returned.
 */
async function logins(request, env) {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  const { body, error } = await readJson(request);
  if (error) return error;
  try {
    const school = await findSchool(env, body?.id);
    const kind = body?.kind;
    if (kind !== 'superadmin' && kind !== 'developer') return fail(400, 'bad_kind', 'Which login: superadmin or developer?');
    const email = String(body?.email ?? '').trim().toLowerCase();
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!email && !password) return fail(400, 'nothing_to_change', 'Give a new email, a new password, or both.');
    if (email && (email.length > 320 || !LOGIN_EMAIL.test(email))) return fail(400, 'bad_email', 'That email does not look right.');
    if (password) {
      if (password !== body?.passwordAgain) return fail(400, 'password_mismatch', 'The two passwords are not the same.');
      if (password.length < 12 || password.length > 256) return fail(400, 'weak_password', 'Use at least 12 characters.');
      if (email && password.toLowerCase() === email) return fail(400, 'weak_password', 'A password cannot be the email.');
    }
    const r = await signedPost(school, env, '/api/platform/admin', {
      action: kind === 'superadmin' ? 'setSuperadmin' : 'setDeveloper',
      ...(email ? { email } : {}), ...(password ? { password } : {}),
    });
    await writeAudit(env.CONSOLE_KV, {
      action: `login.${kind}`, school, detail: { email: Boolean(email), password: Boolean(password) }, outcome: r.ok ? 'done' : `refused (${r.status})`,
    });
    if (!r.ok) return fail(r.status >= 400 && r.status < 500 ? r.status : 502, r.body?.error?.code ?? 'school_refused', r.error ?? 'The school refused.');
    return json(200, { ok: true, kind, email: r.body?.email ?? null });
  } catch (err) {
    if (err instanceof RegistryError) return fail(err.status, err.code, err.message);
    throw err;
  }
}

/**
 * 016Fixes / 08: suspend or reactivate a school (owner answer 9). The signed
 * `admin` call first; the console's status follows only when the school
 * agreed. The message is the school's to show; it is not kept here.
 */
async function suspension(request, env) {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  const { body, error } = await readJson(request);
  if (error) return error;
  try {
    const school = await findSchool(env, body?.id);
    const action = body?.action;
    if (action !== 'suspend' && action !== 'reactivate') return fail(400, 'bad_action', 'Suspend or reactivate?');
    const message = String(body?.message ?? '').trim();
    if (message.length > 300) return fail(400, 'bad_message', 'The message is up to 300 characters.');
    const r = await signedPost(school, env, '/api/platform/admin', action === 'suspend' ? { action, ...(message ? { message } : {}) } : { action });
    await writeAudit(env.CONSOLE_KV, { action: `school.${action}`, school, detail: { message: Boolean(message) }, outcome: r.ok ? 'done' : `refused (${r.status})` });
    if (!r.ok) return fail(r.status >= 400 && r.status < 500 ? r.status : 502, r.body?.error?.code ?? 'school_refused', r.error ?? 'The school refused.');
    const saved = await setStatus(env.CONSOLE_KV, school.id, action === 'suspend' ? 'suspended' : 'ready');
    return json(200, { ok: true, school: publicSchool(saved) });
  } catch (err) {
    if (err instanceof RegistryError) return fail(err.status, err.code, err.message);
    throw err;
  }
}

/**
 * 016Fixes / 08: the delete request's checks (the work itself is phase 14):
 * the school's slug typed exactly, the console password again (checked HERE,
 * limited like sign-in), and for the pilot an extra tick. Audited.
 */
async function deleteRequest(request, env) {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (typeof env.LOGIN_LIMITER?.limit === 'function') {
    const { success } = await env.LOGIN_LIMITER.limit({ key: `delete:${ip}` }).catch(() => ({ success: true }));
    if (success === false) return fail(429, 'too_many_tries', 'Too many tries. Wait a minute.');
  }
  const { body, error } = await readJson(request);
  if (error) return error;
  try {
    const school = await findSchool(env, body?.id);
    if (!school.slug) return fail(409, 'no_slug', "Enter this school's slug in Edit first.");
    if (String(body?.slug ?? '') !== school.slug) return fail(400, 'slug_mismatch', "Type the school's slug exactly.");
    if (!passwordMatches(env, body?.password)) {
      await writeAudit(env.CONSOLE_KV, { action: 'school.delete', school, outcome: 'refused (password)' });
      return fail(401, 'wrong_password', 'Wrong password.');
    }
    if (isPilot(school) && body?.pilotConfirmed !== true) return fail(400, 'pilot_unconfirmed', 'Tick "This is the pilot school" to go on.');
    await writeAudit(env.CONSOLE_KV, { action: 'school.delete', school, outcome: 'confirmed (not available yet)' });
    return fail(501, 'not_yet', 'The checks passed, but deleting a school arrives with Release C. Nothing was removed.');
  } catch (err) {
    if (err instanceof RegistryError) return fail(err.status, err.code, err.message);
    throw err;
  }
}

async function relayLog(request, env) {
  if (request.method !== 'GET') return fail(405, 'method_not_allowed', 'Not allowed.');
  return json(200, { entries: await readRelayLog(env.CONSOLE_KV) });
}

async function audit(request, env) {
  if (request.method !== 'GET') return fail(405, 'method_not_allowed', 'Not allowed.');
  return json(200, { entries: await readAudit(env.CONSOLE_KV) });
}

/** Routes for the signed-in console. */
export const API_ROUTES = {
  '/api/registry': registry, '/api/schools': schools, '/api/settings': settings,
  '/api/logins': logins, '/api/audit': audit, '/api/suspension': suspension, '/api/delete': deleteRequest,
  '/api/relay': relayLog,
};

export async function handle(request, env, ctx) {
  const { pathname } = new URL(request.url);
  if (pathname === '/' && request.method === 'GET') return page();
  if (pathname === '/login' && request.method === 'POST') return login(request, env);
  if (pathname === RELAY_PATH) return relayWebhook(request, env);
  if (pathname === '/logout' && request.method === 'POST') return json(200, { ok: true }, { 'set-cookie': clearCookie() });
  if (pathname.startsWith('/api/')) {
    if (!hasSession(request, env)) return fail(401, 'signed_out', 'Sign in first.');
    const route = API_ROUTES[pathname];
    if (!route) return fail(404, 'not_found', 'Not found.');
    if (request.method === 'POST' && !String(request.headers.get('content-type') ?? '').includes('application/json')) {
      return fail(415, 'json_only', 'Send JSON.');
    }
    return route(request, env, ctx);
  }
  return fail(404, 'not_found', 'Not found.');
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', msg: 'Console error', error: String(err?.message ?? err) }));
      return fail(500, 'internal_error', 'Something went wrong.');
    }
  },

  // 013Fixes / 38c: the daily digest (console/wrangler.jsonc triggers).
  scheduled(_controller, env, ctx) {
    const job = runDigest(env).then((r) => console.log(JSON.stringify({ level: 'info', msg: 'Console digest', ...r })));
    if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(job);
    return job;
  },
};
