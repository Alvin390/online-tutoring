import { randomUUID } from 'node:crypto';
import { verifyConsoleRequest } from '../../api/_lib/consoleSignature.js';

/**
 * Jobs — 016Fixes / 11, 13, 14. A job is one GitHub Actions run the console
 * asked for: make a school (provision), release to the schools (fleet), or
 * delete one (delete). The workflow reads its job and reports each step back
 * with signed calls (PROVISION_SECRET; the same signature scheme as the
 * school's console link). KV key `job:<id>`, index `jobs` (newest 50).
 */
export const WORKFLOWS = Object.freeze({ provision: 'provision-school.yml', fleet: 'fleet-deploy.yml', delete: 'delete-school.yml' });
export const STEP_STATUSES = Object.freeze(['running', 'ok', 'skipped', 'failed']);
const INDEX = 'jobs';
const KEEP = 50;

export class JobError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export async function readJob(kv, id) {
  if (!/^[a-z0-9-]{8,40}$/.test(String(id ?? ''))) return null;
  return kv.get(`job:${id}`, 'json');
}

/** KV refuses more than about one write a second to one key (429): wait and try again. */
export async function putPatiently(kv, key, value, options, { tries = 4, waitMs = 1200 } = {}) {
  for (let i = 1; ; i += 1) {
    try { await kv.put(key, value, options); return; } catch (err) {
      if (i >= tries) throw err;
      await new Promise((r) => { setTimeout(r, waitMs); });
    }
  }
}

async function saveJob(kv, job) {
  await putPatiently(kv, `job:${job.id}`, JSON.stringify(job), { expirationTtl: 90 * 86_400 });
  return job;
}

/** Longer than any workflow's timeout (30 min): a job silent this long has died on GitHub. */
export const STUCK_MS = 40 * 60_000;
export const isRetryable = (job, now = Date.now()) => job.state === 'failed' || job.state === 'waiting'
  || ((job.state === 'running' || job.state === 'queued') && now - job.updatedAt > STUCK_MS);

export async function listJobs(kv) {
  const ids = (await kv.get(INDEX, 'json')) ?? [];
  const jobs = await Promise.all(ids.map((id) => readJob(kv, id)));
  return jobs.filter(Boolean);
}

export async function createJob(kv, { kind, schoolId = null, targets = null, mode = null, pilotConfirmed = false }, now = Date.now()) {
  if (!WORKFLOWS[kind]) throw new JobError(400, 'bad_kind', 'Unknown job.');
  const job = {
    id: randomUUID(), kind, schoolId, targets, mode, pilotConfirmed: pilotConfirmed === true,
    state: 'queued', steps: [], createdAt: now, updatedAt: now, dispatch: null, attempts: 0,
  };
  await saveJob(kv, job);
  const ids = ((await kv.get(INDEX, 'json')) ?? []).filter((x) => x !== job.id);
  await putPatiently(kv, INDEX, JSON.stringify([job.id, ...ids].slice(0, KEEP)));
  return job;
}

/**
 * Asks GitHub to run the job's workflow (workflow_dispatch, input job_id
 * ONLY: no names, emails or passwords pass through GitHub). Without a
 * dispatch token the job waits, and says so.
 */
export async function dispatchJob(env, job, { fetchImpl = (...a) => fetch(...a), now = Date.now() } = {}) {
  const repo = env.GITHUB_REPO;
  const token = env.GITHUB_DISPATCH_TOKEN;
  let result;
  if (!repo || !token) {
    result = { ok: false, at: now, message: 'GitHub is not connected yet (GITHUB_DISPATCH_TOKEN). The job waits.' };
  } else {
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOWS[job.kind]}/dispatches`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
          'user-agent': 'online-tutoring-console', 'content-type': 'application/json',
        },
        body: JSON.stringify({ ref: env.GITHUB_REF || 'master', inputs: { job_id: job.id } }),
      });
      result = res.ok ? { ok: true, at: now, message: 'Started on GitHub.' }
        : { ok: false, at: now, message: `GitHub refused to start it (${res.status}).` };
    } catch {
      result = { ok: false, at: now, message: 'GitHub could not be reached.' };
    }
  }
  job.dispatch = result;
  job.attempts = (job.attempts ?? 0) + (result.ok ? 1 : 0);
  job.state = result.ok ? 'running' : 'waiting';
  if (result.ok) { // a fresh run: the last run's failure no longer stands
    job.steps = (job.steps ?? []).filter((s) => s.status !== 'failed' && s.status !== 'running');
    delete job.failedAt;
  }
  job.updatedAt = now;
  await saveJob(env.CONSOLE_KV, job);
  return result;
}

/** A workflow's signed call: { ok, raw } or a Response-ready refusal. */
export async function verifyOps(request, env, { now = Date.now() } = {}) {
  if (!env.PROVISION_SECRET) return { ok: false, status: 404, code: 'not_found' };
  const url = new URL(request.url);
  const raw = request.method === 'GET' ? '' : await request.text();
  if (raw.length > 20_000) return { ok: false, status: 413, code: 'too_large' };
  const check = verifyConsoleRequest(env.PROVISION_SECRET, {
    // Path AND query: the job id is in the query, so a signature is for one job.
    method: request.method, host: url.host, path: `${url.pathname}${url.search}`,
    timestamp: request.headers.get('x-console-timestamp'), signature: request.headers.get('x-console-signature'), body: raw, now,
  });
  if (!check.ok) return { ok: false, status: 401, code: 'unauthorized' };
  return { ok: true, raw };
}

/** Records one reported step. Returns the updated job. */
export async function recordStep(kv, id, { step, status, detail, data }, now = Date.now()) {
  const job = await readJob(kv, id);
  if (!job) throw new JobError(404, 'not_found', 'No such job.');
  if (!/^[a-z][a-z0-9:_-]{0,60}$/.test(String(step ?? '')) || !STEP_STATUSES.includes(status)) throw new JobError(400, 'bad_report', 'Bad report.');
  const entry = { step, status, at: now, ...(detail ? { detail: String(detail).slice(0, 500) } : {}), ...(data && typeof data === 'object' ? { data: cleanData(data) } : {}) };
  job.steps = [...(job.steps ?? []).filter((s) => s.step !== step), entry];
  if (status === 'failed') { job.state = 'failed'; job.failedAt = step; }
  else if (step === 'done' && status === 'ok') { job.state = 'done'; delete job.failedAt; }
  else if (job.state !== 'done') { job.state = 'running'; delete job.failedAt; }
  job.updatedAt = now;
  await saveJob(kv, job);
  return job;
}

/** Ids and plain values only (no nested objects, short strings). */
function cleanData(data) {
  const out = {};
  for (const [k, v] of Object.entries(data).slice(0, 12)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 120);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

export function publicJob(job) {
  if (!job) return null;
  const { id, kind, schoolId, targets, mode, state, steps, createdAt, updatedAt, dispatch, failedAt, attempts } = job;
  return { id, kind, schoolId, targets, mode, state, steps, createdAt, updatedAt, dispatch, failedAt: failedAt ?? null, attempts, retryable: isRetryable(job) };
}

/** The latest job of a kind for a school (the page's progress, Retry). */
export async function latestJobFor(kv, schoolId, kind) {
  return (await listJobs(kv)).find((j) => j.schoolId === schoolId && j.kind === kind) ?? null;
}
