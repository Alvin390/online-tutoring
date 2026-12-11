import { randomBytes } from 'node:crypto';
import { pageHtml } from './page.js';
import { configured, passwordMatches, issueCookie, clearCookie, hasSession } from './lib/session.js';
import { readRegistry, addSchool, editSchool, removeSchool, publicSchool, setStatus, isPilot, RegistryError } from './lib/registry.js';
import { schoolsTable } from './lib/table.js';
import { pilotsCommit, markBehind } from './lib/builds.js';
import { readSettings, saveDigestTo, runDigest } from './lib/digest.js';
import { runScheduled, readNovaSummary, removeLearned } from './lib/novaPool.js';
import { signedPost } from './lib/schoolCall.js';
import { readAudit, writeAudit } from './lib/consoleAudit.js';
import { relayWebhook, readRelayLog, RELAY_PATH } from './lib/relay.js';
import { openSecret } from './lib/secretBox.js';
import {
  checkSlug, checkSlugFree, checkLogins, checkState, projectIdFor, readRetired, retireSlug, welcomePack,
} from './lib/newSchool.js';
import {
  createJob, dispatchJob, readJob, listJobs, latestJobFor, recordStep, verifyOps, publicJob, isRetryable, JobError,
} from './lib/jobs.js';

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
 *   016Fixes Release C (session): POST /api/schools/new, POST /api/schools/setup,
 *                        GET /api/jobs, POST /api/jobs/retry, POST /api/fleet;
 *                        POST /api/delete now deletes (a GitHub workflow)
 *   GET  /api/ops/job, POST /api/ops/report   the workflows' signed calls
 *                        (PROVISION_SECRET; no session)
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
  const list = await readRegistry(env.CONSOLE_KV);
  const [rows, commit] = await Promise.all([schoolsTable(list, env, { now: checkedAt }), list.length > 1 ? pilotsCommit() : null]);
  return json(200, { rows: markBehind(rows, list, commit), checkedAt });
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
 * 016Fixes / 08 + 14: delete a school. The checks: the slug typed exactly,
 * the console password again (checked HERE, limited like sign-in), and for
 * the pilot an extra tick. Then: the school is suspended (no new activity),
 * marked Deleting, and the delete workflow removes its Worker and its Google
 * project; the console forgets it when the workflow reports done.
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
    const pilot = isPilot(school);
    if (pilot && body?.pilotConfirmed !== true) return fail(400, 'pilot_unconfirmed', 'Tick "This is the pilot school" to go on.');
    if (!school.workerName || !school.firebaseProjectId) return fail(409, 'no_ids', 'Enter the Worker and project id in Edit first.');
    // Asked twice (a double click): the delete already under way, never a second one.
    const last = school.status === 'deleting' ? await latestJobFor(env.CONSOLE_KV, school.id, 'delete') : null;
    if (last && last.state !== 'done') {
      if (!isRetryable(last)) return json(202, { ok: true, job: publicJob(last), message: 'It is already being deleted.' });
      const again = await dispatchJob(env, last);
      await writeAudit(env.CONSOLE_KV, { action: 'school.delete', school, detail: { job: last.id }, outcome: again.ok ? 'started again' : 'waiting (GitHub)' });
      return json(202, { ok: true, job: publicJob(last), message: again.message });
    }
    if (school.status === 'ready' || school.status === 'suspended') {
      await signedPost(school, env, '/api/platform/admin', { action: 'suspend', message: 'This school is closing.' }).catch(() => null);
    }
    await setStatus(env.CONSOLE_KV, school.id, 'deleting');
    const job = await createJob(env.CONSOLE_KV, { kind: 'delete', schoolId: school.id, pilotConfirmed: pilot });
    const started = await dispatchJob(env, job);
    await writeAudit(env.CONSOLE_KV, { action: 'school.delete', school, detail: { job: job.id }, outcome: started.ok ? 'started' : 'waiting (GitHub)' });
    return json(202, { ok: true, job: publicJob(job), message: started.message });
  } catch (err) {
    if (err instanceof RegistryError || err instanceof JobError) return fail(err.status, err.code, err.message);
    throw err;
  }
}

/**
 * 016Fixes / 12: "Create school". Everything is checked first; the three
 * passwords are checked and DROPPED (the page keeps them until the school is
 * up, then calls /api/schools/setup). The school's console secret is made
 * here and sealed; the workflow reads it over its signed call.
 */
async function newSchool(request, env) {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  if (!env.WORKERS_SUBDOMAIN || !env.CONSOLE_KV_KEY) return fail(503, 'not_set_up', 'Creating schools is not set up on this console yet.');
  const { body, error } = await readJson(request);
  if (error) return error;
  try {
    const slug = checkSlug(body?.slug);
    checkState(body?.state);
    checkLogins(body?.logins);
    checkSlugFree(slug, await readRegistry(env.CONSOLE_KV), await readRetired(env.CONSOLE_KV));
    const list = await addSchool(env.CONSOLE_KV, {
      name: body?.name, contact: body?.contact, url: `https://${slug}.${env.WORKERS_SUBDOMAIN}.workers.dev`,
      slug, workerName: slug, firebaseProjectId: projectIdFor(slug), status: 'provisioning',
      secret: randomBytes(32).toString('hex'),
    }, env);
    const school = list.find((s) => s.slug === slug);
    const job = await createJob(env.CONSOLE_KV, { kind: 'provision', schoolId: school.id });
    const started = await dispatchJob(env, job);
    await writeAudit(env.CONSOLE_KV, { action: 'school.create', school, detail: { job: job.id, state: body.state.kind, tier: body.state.tier }, outcome: started.ok ? 'started' : 'waiting (GitHub)' });
    return json(202, { ok: true, school: publicSchool(school), job: publicJob({ ...job, dispatch: started }), message: started.message });
  } catch (err) {
    if (err instanceof RegistryError || err instanceof JobError) return fail(err.status, err.code, err.message);
    throw err;
  }
}

/**
 * 016Fixes / 12: once the school is up, the console itself sends the three
 * logins and the first state to its signed setup (the passwords go straight
 * from here to the school, never through GitHub; nothing is kept). Then the
 * school is Ready and the welcome pack is shown once (no passwords).
 */
async function finishSetup(request, env) {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  const { body, error } = await readJson(request);
  if (error) return error;
  try {
    const school = await findSchool(env, body?.id);
    if (school.status !== 'provisioning' && school.status !== 'ready') return fail(409, 'wrong_state', 'This school is not waiting for its setup.');
    const state = checkState(body?.state);
    const logins = checkLogins(body?.logins);
    const r = await signedPost(school, env, '/api/platform/setup', { owner: logins.owner, superadmin: logins.superadmin, developer: logins.developer, state }, { timeoutMs: 20_000 });
    await writeAudit(env.CONSOLE_KV, { action: 'school.setup', school, detail: { state: state.kind, tier: state.tier }, outcome: r.ok ? 'done' : `refused (${r.status})` });
    // 404: the Worker is not there yet, or its console secret is not live yet.
    if (r.status === 0 || r.status === 404 || r.status >= 500) return fail(409, 'not_ready', 'The school is not answering yet. Wait for its last step, then try again.');
    if (!r.ok) return fail(r.status === 409 ? 409 : 400, r.body?.error?.code ?? 'school_refused', r.body?.error?.message ?? r.error ?? 'The school refused.');
    const saved = await setStatus(env.CONSOLE_KV, school.id, 'ready');
    return json(200, { ok: true, school: publicSchool(saved), welcome: welcomePack(saved, logins, state) });
  } catch (err) {
    if (err instanceof RegistryError) return fail(err.status, err.code, err.message);
    throw err;
  }
}

async function jobs(request, env) {
  if (request.method !== 'GET') return fail(405, 'method_not_allowed', 'Not allowed.');
  const id = new URL(request.url).searchParams.get('id');
  if (id) {
    const job = await readJob(env.CONSOLE_KV, id);
    return job ? json(200, { job: publicJob(job) }) : fail(404, 'not_found', 'No such job.');
  }
  return json(200, { jobs: (await listJobs(env.CONSOLE_KV)).map(publicJob) });
}

/** Re-runs a failed or waiting job (each step skips what is already done). */
async function retryJob(request, env) {
  const { body, error } = await readJson(request);
  if (error) return error;
  const job = await readJob(env.CONSOLE_KV, body?.id);
  if (!job) return fail(404, 'not_found', 'No such job.');
  if (!isRetryable(job)) return fail(409, 'not_retryable', 'Only a failed, waiting or stuck job can be run again.');
  if (job.kind === 'provision' && job.schoolId) {
    const school = (await readRegistry(env.CONSOLE_KV)).find((s) => s.id === job.schoolId);
    if (!school) return fail(409, 'gone', 'That school is no longer listed.');
    if (school.status === 'failed') await setStatus(env.CONSOLE_KV, school.id, 'provisioning');
  }
  const started = await dispatchJob(env, job);
  await writeAudit(env.CONSOLE_KV, { action: `job.retry.${job.kind}`, school: null, detail: { job: job.id }, outcome: started.ok ? 'started' : 'waiting (GitHub)' });
  return json(started.ok ? 202 : 200, { ok: started.ok, job: publicJob(await readJob(env.CONSOLE_KV, job.id) ?? job), message: started.message });
}

/**
 * 016Fixes / 13: "Release to all schools" (the build the pilot runs goes to
 * every other ready or suspended school, one at a time, stopping at the first
 * failure), or "Roll back" one school to its previous version.
 */
async function fleet(request, env) {
  const { body, error } = await readJson(request);
  if (error) return error;
  const all = await readRegistry(env.CONSOLE_KV);
  let targets;
  let mode;
  if (body?.action === 'release') {
    mode = 'release';
    targets = all.filter((s) => (s.status === 'ready' || s.status === 'suspended') && !isPilot(s) && s.workerName).map((s) => s.id);
    if (!targets.length) return fail(400, 'no_schools', 'There is no school besides the pilot to release to.');
  } else if (body?.action === 'rollback') {
    mode = 'rollback';
    const school = all.find((s) => s.id === String(body?.id ?? ''));
    if (!school) return fail(404, 'not_found', 'That school is not listed.');
    if (isPilot(school)) return fail(400, 'pilot', 'Roll the pilot back with its own release flow (promote its previous version).');
    if (!school.workerName) return fail(409, 'no_worker', 'This school has no Worker.');
    targets = [school.id];
  } else return fail(400, 'bad_action', 'Release or roll back?');
  // One at a time: a roll back sent twice would put the school forward again.
  const busy = (await listJobs(env.CONSOLE_KV)).find((j) => j.kind === 'fleet' && j.state !== 'done' && !isRetryable(j));
  if (busy) return fail(409, 'busy', 'A release or roll back is already running. Wait for it to finish.');
  const job = await createJob(env.CONSOLE_KV, { kind: 'fleet', targets, mode });
  const started = await dispatchJob(env, job);
  await writeAudit(env.CONSOLE_KV, { action: `fleet.${mode}`, school: null, detail: { job: job.id, schools: targets.length }, outcome: started.ok ? 'started' : 'waiting (GitHub)' });
  return json(202, { ok: started.ok, job: publicJob(job), message: started.message });
}

/** The workflows' view of their job (signed). */
async function opsJob(request, env) {
  if (request.method !== 'GET') return fail(405, 'method_not_allowed', 'Not allowed.');
  const check = await verifyOps(request, env);
  if (!check.ok) return fail(check.status, check.code, 'Not allowed.');
  const job = await readJob(env.CONSOLE_KV, new URL(request.url).searchParams.get('id'));
  if (!job) return fail(404, 'not_found', 'No such job.');
  const all = await readRegistry(env.CONSOLE_KV);
  const view = (s) => ({ id: s.id, slug: s.slug, workerName: s.workerName, projectId: s.firebaseProjectId, url: s.url, status: s.status, pilot: isPilot(s) });
  if (job.kind === 'fleet') {
    return json(200, { job: { id: job.id, kind: job.kind, mode: job.mode, targets: (job.targets ?? []).map((id) => all.find((s) => s.id === id)).filter(Boolean).map(view) } });
  }
  const school = all.find((s) => s.id === job.schoolId);
  if (!school) return fail(409, 'gone', 'That school is no longer listed.');
  const { id: schoolId, ...rest } = view(school);
  const out = { ...rest, schoolId, id: job.id, kind: job.kind };
  if (job.kind === 'provision') out.consoleSecret = school.secret ? openSecret(env, school.secret) : null;
  if (job.kind === 'delete') out.pilotConfirmed = job.pilotConfirmed === true;
  return json(200, { job: out });
}

/** A workflow's step report (signed). The last step of a delete removes the school here. */
async function opsReport(request, env) {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  const check = await verifyOps(request, env);
  if (!check.ok) return fail(check.status, check.code, 'Not allowed.');
  let body;
  try { body = JSON.parse(check.raw); } catch { return fail(400, 'bad_json', 'Bad JSON.'); }
  try {
    const job = await recordStep(env.CONSOLE_KV, body?.id, body ?? {});
    const all = await readRegistry(env.CONSOLE_KV);
    const school = all.find((s) => s.id === job.schoolId);
    if (job.kind === 'provision' && body.status === 'failed' && school?.status === 'provisioning') await setStatus(env.CONSOLE_KV, school.id, 'failed');
    // Up after all (a re-run started on GitHub, without Retry here): waiting for its setup again.
    if (job.kind === 'provision' && body.step === 'done' && body.status === 'ok' && school?.status === 'failed') await setStatus(env.CONSOLE_KV, school.id, 'provisioning');
    if (job.kind === 'delete' && body.step === 'done' && body.status === 'ok' && school) await forgetSchool(env, school);
    return json(200, { ok: true, state: job.state });
  } catch (err) {
    if (err instanceof JobError || err instanceof RegistryError) return fail(err.status, err.code, err.message);
    throw err;
  }
}

/** 016Fixes / 14: no trace but the audit line (its entry, sealed secret, relay records). */
async function forgetSchool(env, school, now = Date.now()) {
  await removeSchool(env.CONSOLE_KV, school.id);
  await retireSlug(env.CONSOLE_KV, school.slug, now);
  const log = await readRelayLog(env.CONSOLE_KV);
  const scrubbed = log.map((e) => ({ ...e, results: (e.results ?? []).filter((r) => r.id !== school.id) }));
  await env.CONSOLE_KV.put('relayLog', JSON.stringify(scrubbed)).catch(() => {});
  await writeAudit(env.CONSOLE_KV, { action: 'school.deleted', school: { id: school.id, name: school.name }, detail: { on: new Date(now).toISOString().slice(0, 10) }, outcome: `deleted ${school.name} on ${new Date(now).toISOString().slice(0, 10)}` });
}

async function relayLog(request, env) {
  if (request.method !== 'GET') return fail(405, 'method_not_allowed', 'Not allowed.');
  return json(200, { entries: await readRelayLog(env.CONSOLE_KV) });
}

// 021Fixes / 07: Nova's use per school, from the nightly records.
// 08: POST { action: 'remove', phrase, noteId } drops a learned wording.
async function nova(request, env) {
  if (request.method === 'GET') return json(200, await readNovaSummary(env));
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Not allowed.');
  const { body, error } = await readJson(request);
  if (error) return error;
  if (body?.action !== 'remove' || typeof body.phrase !== 'string' || typeof body.noteId !== 'string' || body.phrase.length > 120 || body.noteId.length > 60) {
    return fail(400, 'invalid_body', 'Not a valid request.');
  }
  return json(200, await removeLearned(env, { phrase: body.phrase, noteId: body.noteId }));
}

async function audit(request, env) {
  if (request.method !== 'GET') return fail(405, 'method_not_allowed', 'Not allowed.');
  return json(200, { entries: await readAudit(env.CONSOLE_KV) });
}

/** Routes for the signed-in console. */
export const API_ROUTES = {
  '/api/registry': registry, '/api/schools': schools, '/api/settings': settings,
  '/api/logins': logins, '/api/audit': audit, '/api/suspension': suspension, '/api/delete': deleteRequest,
  '/api/relay': relayLog, '/api/nova': nova,
  '/api/schools/new': newSchool, '/api/schools/setup': finishSetup,
  '/api/jobs': jobs, '/api/jobs/retry': retryJob, '/api/fleet': fleet,
};

/** The workflows' signed routes (no session; PROVISION_SECRET). */
export const OPS_ROUTES = { '/api/ops/job': opsJob, '/api/ops/report': opsReport };

export async function handle(request, env, ctx) {
  const { pathname } = new URL(request.url);
  if (pathname === '/' && request.method === 'GET') return page();
  if (pathname === '/login' && request.method === 'POST') return login(request, env);
  if (pathname === RELAY_PATH) return relayWebhook(request, env);
  if (pathname === '/logout' && request.method === 'POST') return json(200, { ok: true }, { 'set-cookie': clearCookie() });
  if (OPS_ROUTES[pathname]) return OPS_ROUTES[pathname](request, env, ctx);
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

  // One cron trigger (console/wrangler.jsonc); the time picks the job:
  // the daily digest (013Fixes / 38c) or Nova's pool (021Fixes / 07).
  scheduled(controller, env, ctx) {
    const at = controller?.scheduledTime ?? Date.now();
    const job = runScheduled(env, at, { runDigest }).then((r) => {
      console.log(JSON.stringify({ level: 'info', msg: r.job === 'digest' ? 'Console digest' : 'Console scheduled', ...r }));
      return r;
    });
    if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(job);
    return job;
  },
};
