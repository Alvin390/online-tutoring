import { toNodeRequest, createNodeResponse } from './nodeCompat.js';
import { resolveRoute, CRON_HANDLERS } from './routes.js';
import { refreshRuntimeModes } from '../api/_lib/runtimeModes.js';
import { runWithSubrequestBudget } from '../api/_lib/firestoreRest.js';
import { runInRequestContext } from '../api/_lib/requestContext.js';
import { safeCompare } from '../api/_lib/crypto.js';

/**
 * Cloudflare Worker entry point — Phase 12 D6.
 *
 * Replaces Vercel's filesystem routing and Vercel Cron. Two entry points:
 *
 *   fetch()      every /api/* request, via the route table in ./routes.js
 *   scheduled()  the one cron trigger declared in wrangler.jsonc (016Fixes / 02)
 *
 * Static assets are served by Cloudflare directly and never reach this code —
 * `run_worker_first: ["/api/*"]` in wrangler.jsonc is what draws that line, and
 * it is the direct parallel of the `"/((?!api/).*)"` rewrite that used to live
 * in vercel.json.
 */

/**
 * Subrequest budget armed on every invocation.
 *
 * Cloudflare's free plan allows 50 external subrequests per invocation and
 * kills anything that exceeds it. Arming slightly below that means a sweep
 * hits OUR limit first and stops cleanly with its cursor written, rather than
 * being terminated by the platform mid-write. Raise via SUBREQUEST_BUDGET on
 * Workers Paid, where the ceiling is 1,000.
 *
 * @see api/_lib/sweepCursor.js
 */
function budget() {
  const configured = Number(process.env.SUBREQUEST_BUDGET);
  return Number.isFinite(configured) && configured > 0 ? configured : 45;
}

/**
 * Security headers for API responses.
 *
 * These used to come from the `/(.*)` block in vercel.json, which covered
 * `/api/*` along with everything else. Cloudflare's `_headers` file does NOT
 * apply to Worker-generated responses — only to static assets — so without
 * this, every API response would lose HSTS, X-Frame-Options, Referrer-Policy,
 * COOP and CORP in the move.
 *
 * Applied here rather than inside createHandler because four handlers (the
 * three cron sweeps and the Daraja callback) deliberately bypass the
 * middleware chain, and a control that protects most responses is not a
 * control. `public/_headers` carries the same values for static assets.
 */
const API_SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), '
    + 'magnetometer=(), gyroscope=(), accelerometer=(), interest-cohort=()',
};

function applySecurityHeaders(response) {
  const headers = new Headers(response.headers);

  for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) {
    // `set` not `append`: a handler that set its own Referrer-Policy meant it.
    if (!headers.has(name)) headers.set(name, value);
  }

  // API responses are never cacheable. createHandler sets this already; the
  // handlers that bypass it do not all remember to.
  if (!headers.has('Cache-Control')) {
    headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonError(status, code, message) {
  return applySecurityHeaders(
    new Response(JSON.stringify({ error: { code, message } }), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  );
}

export default {
  // Each invocation runs in its OWN subrequest budget context (Phase 13 / 08
  // C9) — the counter used to be module-scoped and shared across requests.
  fetch(request, env, ctx) {
    return runWithSubrequestBudget(budget(), () =>
      runInRequestContext(contextFor(ctx, env), () => handleFetch(request, env, ctx)));
  },

  // One context around every sweep run in this invocation: they share its
  // budget (Phase 13 / 06), and each checks what is left. 016Fixes / 02: when
  // several groups are due, each goes to its own invocation (SELF).
  scheduled(controller, env, ctx) {
    return runWithSubrequestBudget(budget(), () =>
      runInRequestContext(contextFor(ctx), () => handleScheduled(controller, env, ctx)));
  },
};

/**
 * What background work needs from the invocation (Phase 13 / 08 C3), and the
 * check-in pass limiter binding (002Fixes / 07) — bindings are not in
 * process.env, so code without `env` in hand finds it here.
 */
function contextFor(ctx, env) {
  return {
    waitUntil: typeof ctx?.waitUntil === 'function' ? (p) => ctx.waitUntil(p) : null,
    passLimiter: env?.CHECKIN_PASS_LIMITER ?? null,
    // 021Fixes / 04: Workers AI and Nova's per-teacher burst limiter.
    ai: env?.AI ?? null,
    novaBurst: env?.NOVA_BURST ?? null,
    // 013Fixes / 37: the deployed version, for the owner console.
    version: env?.CF_VERSION_METADATA ?? null,
  };
}

async function handleFetch(request, env, ctx) {
  const url = new URL(request.url);

  // Belt and braces. With run_worker_first scoped to /api/*, a non-API
  // request should never arrive — but if the config is ever loosened, this
  // hands it back to the asset server rather than 404ing the whole site.
  if (!url.pathname.startsWith('/api/')) {
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return jsonError(404, 'not_found', 'Not found.');
  }

  // 016Fixes / 02: one group of sweeps, in its own invocation (sent by the
  // every-minute trigger through the SELF binding; the cron secret).
  if (url.pathname === CRON_GROUP_PATH) {
    await refreshRuntimeModes();
    return runGroupRequest(request, url);
  }

  const route = resolveRoute(url.pathname);
  if (!route) return jsonError(404, 'not_found', 'Not found.');

  // 013Fixes / 33: the superadmin's mode switches (one cached read per
  // isolate per 30 s; never throws, keeps the last good value).
  await refreshRuntimeModes();

  try {
    const req = await toNodeRequest(request, route.params);

    // Phase 13 / 06 D5: background work (email, audit, heartbeats) must be
    // registered with the runtime, or Cloudflare may cancel it once the
    // response has been sent.
    if (!req.tooLarge && ctx && typeof ctx.waitUntil === 'function') {
      req.waitUntil = (promise) => ctx.waitUntil(promise);
    }

    if (req.tooLarge) {
      return jsonError(413, 'payload_too_large', 'Request body too large.');
    }

    const res = createNodeResponse();
    await route.handler(req, res);

    if (!res.writableEnded) {
      // A handler that returned without answering. Better a clean 500 than a
      // hung request.
      return jsonError(500, 'internal_error', 'Something went wrong. Please try again.');
    }

    return applySecurityHeaders(res.toResponse());
  } catch (err) {
    // The handlers own their error shapes; anything reaching here escaped
    // that. Log it in full server-side, return nothing revealing.
    console.error(JSON.stringify({
      level: 'error',
      msg: 'Unhandled error in worker fetch',
      path: url.pathname,
      error: String(err?.stack ?? err),
    }));
    return jsonError(500, 'internal_error', 'Something went wrong. Please try again.');
  }
}

/**
 * Cron triggers — 016Fixes / 02: ONE trigger, every minute.
 *
 * Cloudflare's free plan allows 5 cron triggers per ACCOUNT, and every school
 * is its own Worker, so each school gets one. The groups of sweeps that used
 * to be four triggers are the table below, keyed by their old expressions;
 * each minute runs the groups whose expression matches (UTC, as Cloudflare).
 *
 * Each group keeps its OWN invocation, as when it was its own trigger: the
 * free plan's 50 subrequests and its CPU time are per invocation, and the
 * 02:00 fee sweep must not share its budget with five other sweeps. So when
 * two or more groups are due, each is sent to a new invocation of this Worker
 * through the SELF service binding (POST /api/cron/group, the cron secret);
 * one group alone (most minutes) runs in place, exactly as before.
 *
 * The sweeps keep their HTTP routes and their CRON_SECRET check, so an
 * operator can still run one by hand; this synthesises the request those
 * handlers already expect — one code path, from cron or from curl.
 *
 * A legacy trigger string (the old four, e.g. right after a rollback) still
 * runs its own group.
 */
const EVERY_MINUTE = '* * * * *';
const CRON_GROUP_PATH = '/api/cron/group';

function fieldMatches(field, value) {
  if (field === '*') return true;
  const step = /^\*\/(\d+)$/.exec(field);
  if (step) return value % Number(step[1]) === 0;
  return /^\d+$/.test(field) && Number(field) === value;
}

/** Whether a group's expression (minute and hour fields; the rest are '*') is due at `at` (UTC). */
export function cronMatches(expr, at) {
  const [minute, hour] = expr.split(' ');
  return fieldMatches(minute, at.getUTCMinutes()) && fieldMatches(hour, at.getUTCHours());
}

/** The groups due at `at`, in table order. */
export function dueGroups(at) {
  return Object.keys(CRON_SCHEDULE_TO_SWEEP).filter((expr) => cronMatches(expr, at));
}

async function handleScheduled(controller, env, ctx) {
  const at = new Date(Number.isFinite(controller?.scheduledTime) ? controller.scheduledTime : Date.now());
  const groups = controller?.cron === EVERY_MINUTE
    ? dueGroups(at)
    : (CRON_SCHEDULE_TO_SWEEP[controller?.cron] ? [controller.cron] : []);
  if (groups.length === 0) {
    console.error(JSON.stringify({
      level: 'error',
      msg: 'Cron fired with no matching sweep — check wrangler.jsonc triggers',
      cron: controller?.cron,
    }));
    return;
  }

  const secret = process.env.CRON_SECRET;

  if (!secret) {
    // The sweeps refuse to run without it, and silently doing nothing every
    // hour is exactly the failure nobody notices.
    console.error(JSON.stringify({
      level: 'error',
      msg: 'CRON_SECRET is not set — scheduled sweep cannot authorise itself',
      sweep: groups.map((g) => [CRON_SCHEDULE_TO_SWEEP[g]].flat().join(',')).join(';'),
    }));
    return;
  }

  // 013Fixes / 33: the crons see the same mode switches as requests.
  await refreshRuntimeModes();

  const self = env?.SELF;
  if (groups.length > 1 && typeof self?.fetch === 'function') {
    // Each group in its own invocation, in parallel (as the four triggers fired).
    await Promise.allSettled(groups.map((group) => dispatchGroup(self, group, secret)));
    return;
  }

  // One group (or no SELF binding: tests, local dev): in place, in order.
  for (const group of groups) await runGroup(group, secret);
}

/** Sends one group to a new invocation; if the binding itself fails, runs it here. */
async function dispatchGroup(self, group, secret) {
  let response;
  try {
    response = await self.fetch(new Request(`https://self${CRON_GROUP_PATH}?cron=${encodeURIComponent(group)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    }));
  } catch (err) {
    // The request never reached the other invocation: nothing ran there.
    console.error(JSON.stringify({ level: 'error', msg: 'Cron group dispatch failed; running it here', group, error: String(err?.message ?? err) }));
    await runGroup(group, secret);
    return;
  }
  if (!response.ok) {
    // It reached the group route, which answered with an error: not re-run
    // (the sweeps may have run). Loud, so it is seen.
    console.error(JSON.stringify({ level: 'error', msg: 'Cron group answered with an error', group, status: response.status }));
  }
}

/** Runs one group's sweeps in order, here. Returns each sweep's status. */
async function runGroup(group, secret) {
  const names = [CRON_SCHEDULE_TO_SWEEP[group] ?? []].flat();
  const statuses = [];
  for (const name of names) statuses.push(await runSweep(name, secret));
  return { ran: names, statuses };
}

/** POST /api/cron/group?cron=<expr>: one group, in this (new) invocation. */
async function runGroupRequest(request, url) {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get('authorization') ?? '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (request.method !== 'POST') return jsonError(405, 'method_not_allowed', 'POST only.');
  if (!secret || !bearer || !safeCompare(bearer, secret)) return jsonError(401, 'unauthorized', 'Unauthorized.');
  const group = url.searchParams.get('cron') ?? '';
  if (!Object.prototype.hasOwnProperty.call(CRON_SCHEDULE_TO_SWEEP, group)) {
    return jsonError(400, 'unknown_group', 'No such group of sweeps.');
  }
  const result = await runGroup(group, secret);
  return applySecurityHeaders(new Response(JSON.stringify({ group, ...result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  }));
}

/** Runs one sweep through its HTTP handler with a synthesised request. */
async function runSweep(name, secret) {
  const handler = CRON_HANDLERS[name];
  const req = {
    method: 'POST',
    url: `/api/cron/${name}`,
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    query: {},
    body: Buffer.alloc(0),
    readable: false,
    socket: null,
  };

  const res = createNodeResponse();

  try {
    await handler(req, res);

    const payload = typeof res.body === 'string' ? res.body : '';
    console.log(JSON.stringify({
      level: res.statusCode >= 500 ? 'error' : 'info',
      msg: 'Scheduled sweep finished',
      sweep: name,
      status: res.statusCode,
      result: payload.slice(0, 500),
    }));
    return res.statusCode;
  } catch (err) {
    console.error(JSON.stringify({
      level: 'error',
      msg: 'Scheduled sweep threw',
      sweep: name,
      error: String(err?.stack ?? err),
    }));
    return 500;
  }
}

/**
 * Group (its schedule, as a cron expression) -> sweeps, in order.
 *
 * 016Fixes / 02: these were the four triggers; wrangler.jsonc now has one
 * ('* * * * *') and each minute runs the groups whose expression matches.
 * Only the minute and hour fields may be set (dueGroups reads those).
 */
const CRON_SCHEDULE_TO_SWEEP = {
  // hourly — subscription state and reminders; then (013Fixes / 11) the usage
  // count, which recounts only when its stored count is about a day old.
  '0 * * * *': ['subscriptionSweep', 'usageCount'],
  '0 2 * * *': 'feesSweep',           // 02:00 UTC — overdue flags and invoice runs
  // every 10 min — recover lost M-Pesa callbacks, then retry report emails.
  // One trigger, two sweeps (money first): stays within the free plan's
  // cron-trigger allowance — Phase 13 / 06.
  '*/10 * * * *': ['mpesaReconcile', 'notificationsSweep'],
  // 003Fixes / 07: every minute — apply scheduled blocks that are due. One
  // query when nothing is due. The fourth of the free plan's five triggers.
  // 008Fixes / 07: and then SMS delivery reports for messages sent in the
  // last 30 minutes (one read when there are none) — no new trigger.
  '* * * * *': ['scheduledBlocksSweep', 'smsDeliverySweep'],
};

export { API_SECURITY_HEADERS, CRON_SCHEDULE_TO_SWEEP };
