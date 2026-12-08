/**
 * Worker-level test harness — Phase 13 / 01 D2.
 *
 * Drives requests through the REAL Worker entry (worker/index.js), so the route
 * table, nodeCompat and createHandler are exercised end to end against the
 * emulators — not just library functions in isolation.
 *
 *   - pinEnv()            points every credential at the emulators BEFORE any
 *                         api/ module loads, with fake third-party secrets
 *   - installFetchGuard() emulator hosts pass through; Safaricom, Paystack and
 *                         Google OAuth/Gmail get canned responses and are
 *                         RECORDED; anything else throws. Nothing in a test
 *                         using this harness can reach a real external service.
 *   - call()              one request through worker.fetch, as Cloudflare would
 *   - userWithClaims()    an emulator user with custom claims and a real ID token
 *
 * Promoted from issues/validation/e2e/harness.js, which validated the Phase 13
 * findings.
 */

export const PROJECT = 'demo-online-tutoring';
export const FS_HOST = '127.0.0.1:8085';
export const AUTH_HOST = '127.0.0.1:9099';

export const TEST_ENV = Object.freeze({
  FIRESTORE_EMULATOR_HOST: FS_HOST,
  FIREBASE_AUTH_EMULATOR_HOST: AUTH_HOST,
  GCLOUD_PROJECT: PROJECT,
  FIREBASE_SERVICE_ACCOUNT: '',
  FIREBASE_STORAGE_BUCKET: '',
  METADATA_SERVER_DETECTION: 'none',
  GCE_METADATA_HOST: '0.0.0.0',
  PUBLIC_BASE_URL: 'https://validation.example',
  CRON_SECRET: 'test-cron-secret',
  // 013Fixes / 37: the owner console's shared signing secret (placeholder).
  CONSOLE_SECRET: 'console-harness-secret',
  APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  // 013Fixes / 32: the first-time report recipient comes from the environment (placeholder).
  REPORT_RECIPIENT: 'reports.owner@harness.example',
  PAYSTACK_MODE: 'test',
  PAYSTACK_SECRET_KEY_TEST: 'sk_test_harness_only',
  PAYSTACK_PLAN_BRONZE_TEST: 'PLN_bronze',
  PAYSTACK_PLAN_SILVER_TEST: 'PLN_silver',
  PAYSTACK_PLAN_GOLD_TEST: 'PLN_gold',
  // 013Fixes / 33: the live set, placeholders, so the superadmin's switch can be tested.
  PAYSTACK_SECRET_KEY_LIVE: 'sk_live_harness_only',
  PAYSTACK_PLAN_BRONZE_LIVE: 'PLN_bronze_live',
  PAYSTACK_PLAN_SILVER_LIVE: 'PLN_silver_live',
  PAYSTACK_PLAN_GOLD_LIVE: 'PLN_gold_live',
  DARAJA_MODE: 'sandbox',
  DARAJA_SANDBOX_SHORTCODE: '174379',
  DARAJA_SANDBOX_SHORTCODE_TYPE: 'paybill',
  DARAJA_SANDBOX_CONSUMER_KEY: 'ck_harness',
  DARAJA_SANDBOX_CONSUMER_SECRET: 'cs_harness',
  DARAJA_SANDBOX_PASSKEY: 'pk_harness',
  DARAJA_CALLBACK_IPS: '196.201.214.200',
  // 013Fixes / 30b: placeholder LIVE keys (the card's Live mode; never real).
  DARAJA_LIVE_SHORTCODE: '600123',
  DARAJA_LIVE_SHORTCODE_TYPE: 'till',
  DARAJA_LIVE_CONSUMER_KEY: 'ck_live_harness',
  DARAJA_LIVE_CONSUMER_SECRET: 'cs_live_harness',
  DARAJA_LIVE_PASSKEY: 'pk_live_harness',
  SUBREQUEST_BUDGET: '200',
  GMAIL_CLIENT_ID: 'gmail-client-harness',
  GMAIL_CLIENT_SECRET: 'gmail-secret-harness',
  GMAIL_REFRESH_TOKEN: 'gmail-refresh-harness',
  GMAIL_SENDER: 'alerts.harness@example.com',
  // 008Fixes / 01: the fake HashBack below answers; nothing real is sent.
  HASHBACK_API_KEY: 'hb_harness_only',
  SMS_DISABLED: '',
});

export const SAFARICOM_IP = '196.201.214.200';

export function pinEnv(overrides = {}) {
  Object.assign(process.env, TEST_ENV, overrides);
}

/** Every external call the code under test attempted, with parsed bodies. */
export const externalCalls = [];

/**
 * Knobs for the fakes. Tests mutate these to inject failures.
 *   daraja.queryResultCode  ResultCode the fake STK status query returns
 *   paystack.fail           { [pathFragment]: httpStatus } — fail matching calls
 *   paystack.verify         { [reference]: transaction } — /transaction/verify answers (013Fixes / 21)
 *   paystack.plans          { [planCode]: amountInCents } — GET /plan/:code answers (013Fixes / 25)
 *   paystack.subscriptions  { [code]: subscription } — GET /subscription/:code and its card page (019Fixes)
 *   gmail.fail              HTTP status for the next Gmail send(s), or null
 *   gmail.oauthError        error string for the token endpoint, or null
 */
export const fakes = {
  daraja: { queryResultCode: '0', seq: 0 },
  // hold: a promise every Paystack call awaits first (a slow Paystack; 013Fixes / 28).
  paystack: { fail: {}, verify: {}, plans: {}, subscriptions: {}, hold: null, seq: 0 },
  // hold: a promise the fake Gmail send awaits before answering.
  gmail: { fail: null, oauthError: null, seq: 0, hold: null },
  storage: { fail: null, objects: new Map() },
  // 008Fixes: fail = { code, status, retryAfter } for the next HashBack send(s).
  // statuses: id -> HashBack delivery status for /sms/status (default 'sent');
  // failFor: phone -> { code, status } to fail one recipient's send.
  hashback: { fail: null, balance: 500, seq: 0, sent: [], statuses: new Map(), failFor: new Map() },
};

export function resetFakes() {
  externalCalls.length = 0;
  fakes.daraja.queryResultCode = '0';
  fakes.paystack.fail = {};
  fakes.paystack.verify = {};
  fakes.paystack.plans = {};
  fakes.paystack.subscriptions = {};
  fakes.paystack.hold = null;
  fakes.gmail.fail = null;
  fakes.gmail.oauthError = null;
  fakes.gmail.hold = null;
  fakes.storage.fail = null;
  fakes.storage.objects.clear();
  fakes.hashback.fail = null;
  fakes.hashback.balance = 500;
  fakes.hashback.sent.length = 0;
  fakes.hashback.statuses.clear();
  fakes.hashback.failFor.clear();
}

/**
 * A throwaway service-account key, for code paths that SIGN (Storage signed
 * URLs, Storage OAuth). Generated per run; never a real credential. Firestore
 * and Auth still use the emulators because their emulator hosts are set.
 */
export async function useFakeServiceAccount() {
  const { generateKeyPairSync } = await import('node:crypto');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({
    type: 'service_account',
    project_id: PROJECT,
    client_email: 'harness@demo-online-tutoring.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  });
  process.env.FIREBASE_STORAGE_BUCKET = 'fake-bucket';
  (await import('../../api/_lib/googleAuth.js')).__resetCredentialCaches?.();
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

function parseBody(body) {
  if (body == null) return null;
  const text = typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : String(body);
  try { return JSON.parse(text); } catch { return text; }
}

let realFetch = null;

export function installFetchGuard() {
  if (realFetch) return;
  realFetch = globalThis.fetch;

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const { hostname, pathname } = new URL(url);

    if (hostname === '127.0.0.1' || hostname === 'localhost') return realFetch(input, init);

    // 013Fixes / 29: headers too (a test checks which keys signed in to M-Pesa).
    const call = { url, method: init.method ?? 'GET', body: parseBody(init.body), headers: init.headers ?? {} };
    externalCalls.push(call);

    if (hostname.endsWith('safaricom.co.ke')) {
      if (pathname.includes('/oauth/')) return json({ access_token: 'fake-daraja-token', expires_in: '3599' });
      if (pathname.includes('stkpushquery')) {
        return json({ ResponseCode: '0', ResultCode: fakes.daraja.queryResultCode, ResultDesc: 'fake' });
      }
      if (pathname.includes('stkpush')) {
        fakes.daraja.seq += 1;
        return json({
          MerchantRequestID: `m_${fakes.daraja.seq}`,
          CheckoutRequestID: `ws_CO_TEST_${fakes.daraja.seq}_${Date.now()}`,
          ResponseCode: '0',
          ResponseDescription: 'Success. Request accepted for processing',
          CustomerMessage: 'ok',
        });
      }
    }

    if (hostname === 'api.paystack.co') {
      if (fakes.paystack.hold) await fakes.paystack.hold;
      for (const [fragment, status] of Object.entries(fakes.paystack.fail)) {
        if (pathname.includes(fragment)) return json({ status: false, message: 'fake failure' }, status);
      }
      fakes.paystack.seq += 1;
      if (pathname.startsWith('/plan/') && (call.method ?? 'GET') === 'GET') {
        const code = decodeURIComponent(pathname.slice('/plan/'.length));
        if (fakes.paystack.plans[code] != null) {
          return json({ status: true, message: 'Plan retrieved', data: { plan_code: code, amount: fakes.paystack.plans[code], currency: 'KES', interval: 'monthly' } });
        }
      }
      if (pathname.startsWith('/transaction/verify/')) {
        const tx = fakes.paystack.verify[decodeURIComponent(pathname.slice('/transaction/verify/'.length))];
        if (tx) return json({ status: true, message: 'Verification successful', data: tx });
      }
      // As the real test-mode API answered, 2026-12-08: a card page only for a live one.
      const asked = /^\/subscription\/([^/]+)(\/manage\/link)?$/.exec(pathname);
      if (asked && (call.method ?? 'GET') === 'GET' && fakes.paystack.subscriptions[asked[1]]) {
        const found = fakes.paystack.subscriptions[asked[1]];
        if (!asked[2]) return json({ status: true, message: 'Subscription retrieved successfully', data: { subscription_code: asked[1], ...found } });
        if (found.status === 'cancelled') return json({ status: false, message: 'Cannot generate link for subscriptions with status: cancelled' }, 400);
        return json({ status: true, message: 'Link generated', data: { link: `https://paystack.com/manage/subscriptions/${asked[1]}x?subscription_token=fake.token.here` } });
      }
      if (pathname === '/subscription/enable') {
        return json({ status: false, message: 'Subscription has been cancelled, and cannot be reactivated' }, 400);
      }
      if (pathname === '/subscription' && call.method === 'POST') {
        return json({ status: true, data: { subscription_code: `SUB_fake_${fakes.paystack.seq}`, email_token: `tok_${fakes.paystack.seq}` } });
      }
      return json({ status: true, message: 'fake', data: {} });
    }

    if (hostname === 'storage.googleapis.com') {
      if (fakes.storage.fail) return json({ error: { code: fakes.storage.fail } }, fakes.storage.fail);
      if ((init.method ?? 'GET') === 'DELETE') {
        const name = decodeURIComponent(pathname.split('/o/')[1] ?? '');
        fakes.storage.objects.delete(name);
        return new Response(null, { status: 204 });
      }
      // Multipart upload: the object name is in the JSON metadata part.
      const raw = typeof init.body === 'string' ? init.body : Buffer.from(init.body ?? '').toString('latin1');
      const metaLine = raw.split(/\r?\n/).find((line) => line.startsWith('{') && line.includes('"name"'));
      const meta = JSON.parse(metaLine ?? '{}');
      fakes.storage.objects.set(meta.name, { contentType: meta.contentType, bytes: raw.length });
      return json({ name: meta.name, bucket: 'fake-bucket', contentType: meta.contentType });
    }

    if (hostname === 'oauth2.googleapis.com') {
      if (fakes.gmail.oauthError) return json({ error: fakes.gmail.oauthError }, 400);
      return json({ access_token: 'fake-gmail-token', expires_in: 3599, token_type: 'Bearer' });
    }

    if (hostname === 'gmail.googleapis.com') {
      if (fakes.gmail.hold) await fakes.gmail.hold;
      if (fakes.gmail.fail) return json({ error: { code: fakes.gmail.fail, message: 'fake gmail failure' } }, fakes.gmail.fail);
      fakes.gmail.seq += 1;
      return json({ id: `gmail_${fakes.gmail.seq}`, threadId: `t_${fakes.gmail.seq}`, labelIds: ['SENT'] });
    }

    if (hostname === 'api.hashback.co.ke') {
      const hb = fakes.hashback;
      const path = pathname.replace(/^\/sms/, '');
      const auth = (init.headers?.Authorization ?? init.headers?.authorization) === 'Bearer hb_harness_only';
      if (!auth) return json({ success: false, code: 'UNAUTHORIZED', message: 'bad key' }, 401);
      const unitsFor = (text) => Math.max(1, Math.ceil(String(text ?? '').length / 168));
      if ((path === '/send' || path === '/bulk') && hb.fail) {
        return new Response(JSON.stringify({ success: false, code: hb.fail.code, message: 'fake failure' }), {
          status: hb.fail.status ?? 402,
          headers: { 'content-type': 'application/json', ...(hb.fail.retryAfter ? { 'retry-after': String(hb.fail.retryAfter) } : {}) },
        });
      }
      if (path === '/send' && hb.failFor.has(call.body?.to)) {
        const f = hb.failFor.get(call.body?.to);
        return json({ success: false, code: f.code, message: 'fake failure' }, f.status ?? 400);
      }
      if (path === '/send') {
        hb.seq += 1;
        const units = unitsFor(call.body?.message);
        hb.balance = Math.round((hb.balance - units * 0.35) * 100) / 100;
        const id = `hb_${hb.seq}`;
        hb.sent.push({ id, to: call.body?.to, message: call.body?.message });
        return json({ success: true, id, to: call.body?.to, sender_id: 'HASHBACKSMS', status: 'sent', units, cost: units * 0.35, balance: hb.balance }, 201);
      }
      if (path === '/status') {
        const id = new URL(url).searchParams.get('id');
        if (!hb.sent.some((m) => m.id === id)) return json({ success: false, code: 'NOT_FOUND', message: 'No message with that id on this account.' }, 404);
        const status = hb.statuses.get(id) ?? 'sent';
        // 008Fixes / 11: HashBack's real reply (first real send, 2026-11-16)
        // wraps the report in `sms`, with `status` and `dlr_status`.
        return json({ success: true, sms: { id, status, dlr_status: status, refunded: status === 'failed', error: status === 'failed' ? 'DeliveryFailure' : null, units: 1, cost: 0.35 } });
      }
      if (path === '/balance') return json({ success: true, balance: hb.balance, currency: 'KES', rate: 0.35, sender_id: 'HASHBACKSMS', can_send: true });
      if (path === '/quote') {
        const units = unitsFor(call.body?.message);
        const recipients = Array.isArray(call.body?.to) ? call.body.to.length : 1;
        return json({ success: true, sender_id: 'HASHBACKSMS', encoding: 'GSM7', units, recipients, total_cost: units * 0.35 * recipients, balance: hb.balance, sufficient: true });
      }
      return json({ success: false, code: 'NOT_FOUND', message: 'fake: not handled' }, 404);
    }

    throw new Error(`Test fetch guard: blocked external call to ${url}`);
  };
}

/** Decodes a recorded Gmail send into its raw RFC 5322 text. */
export function decodeGmailRaw(call) {
  const raw = call?.body?.raw;
  if (!raw) return null;
  return Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

let worker;
export async function loadWorker() {
  if (!worker) worker = (await import('../../worker/index.js')).default;
  return worker;
}

let ipCounter = 10;
function nextIp() {
  ipCounter += 1;
  return `10.${Math.floor(ipCounter / 65000) % 250}.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}`;
}

/** Records every promise handed to ctx.waitUntil, so tests can await them. */
export const waitUntilPromises = [];

export async function drainWaitUntil() {
  while (waitUntilPromises.length) {
    await Promise.allSettled(waitUntilPromises.splice(0));
  }
}

/**
 * One request through the Worker, as Cloudflare would deliver it.
 *
 * Background work (waitUntil — audit writes since Phase 13 / 08 C3, emails,
 * heartbeats) is drained before returning by default, so a test can assert on
 * what the request wrote. `drain: false` returns at the moment the response
 * is ready, to prove something was NOT on the response path.
 * @returns {Promise<{status:number, body:any, headers:Headers}>}
 */
export async function call(path, { method = 'POST', body, token, ip, headers = {}, drain = true, env = {} } = {}) {
  const w = await loadWorker();
  const h = new Headers({ 'cf-connecting-ip': ip ?? nextIp(), ...headers });
  if (body !== undefined && !h.has('content-type')) h.set('content-type', 'application/json');
  if (token) h.set('authorization', `Bearer ${token}`);

  const request = new Request(`https://validation.example${path}`, {
    method,
    headers: h,
    body: body === undefined || method === 'GET' ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });

  const ctx = {
    waitUntil(promise) { waitUntilPromises.push(Promise.resolve(promise)); },
    passThroughOnException() {},
  };

  // `env` carries Worker bindings a test wants to fake (002Fixes / 07).
  const response = await w.fetch(request, env, ctx);
  const text = await response.text();
  if (drain) await drainWaitUntil();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* keep text */ }
  return { status: response.status, body: parsed, headers: response.headers };
}

/** An emulator user with custom claims, signed in for a real ID token. */
export async function userWithClaims(uid, claims, { email } = {}) {
  const authRest = await import('../../api/_lib/authRest.js');
  const address = email ?? `${uid}@harness.example`;
  const password = 'harness-pass-123';
  try {
    await authRest.createUser({ uid, email: address, password, emailVerified: true, displayName: uid });
  } catch (err) {
    if (!/exists/i.test(String(err?.code ?? err?.message))) throw err;
  }
  await authRest.setCustomUserClaims(uid, claims);

  const res = await fetch(
    `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: address, password, returnSecureToken: true }),
    }
  );
  const data = await res.json();
  if (!data.idToken) throw new Error(`sign-in failed: ${JSON.stringify(data)}`);
  return data.idToken;
}

export const teacherClaims = {
  gold: { role: 'teacher', tier: 'gold', tierRank: 3, subActive: true },
  silver: { role: 'teacher', tier: 'silver', tierRank: 2, subActive: true },
  bronze: { role: 'teacher', tier: 'bronze', tierRank: 1, subActive: true },
  superadmin: { role: 'superadmin', tier: 'gold', tierRank: 3, subActive: true },
};

export async function getTestDb() {
  const { getDb } = await import('../../api/_lib/firebaseAdmin.js');
  return getDb();
}

/** Replaces config/flags and waits out the server's 30 s flag cache. */
export async function setFlags(db, flags) {
  await db.doc('config/flags').set(flags);
  const mod = await import('../../api/_lib/flags.js');
  mod.__resetFlagCache?.();
}

/**
 * 013Fixes / 30b: M-Pesa (STK) on LIVE and TESTED (the KES 1 test confirmed
 * with the live keys in use — here the placeholder DARAJA_LIVE_* above), for
 * suites that start real payments.
 */
export async function mpesaOnline(db) {
  const daraja = await import('../../api/_lib/daraja.js');
  const live = await daraja.loadCredentials({ environment: 'production' });
  await db.doc('config/mpesaStatus').set({ mode: 'live', testedFingerprint: daraja.credentialsFingerprint(live), testCheckoutId: null });
  (await import('../../api/_lib/mpesaStatus.js')).__resetMpesaStatus();
}

/** Deletes every document in the emulator's default database for PROJECT. */
export async function clearFirestore() {
  await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  const mod = await import('../../api/_lib/flags.js');
  mod.__resetFlagCache?.();
  // 013Fixes / 00: the school's plan is cached per isolate like the flags.
  (await import('../../api/_lib/schoolPlan.js')).__resetPlanCache();
  // 013Fixes / 33: the superadmin's mode switches are cached per isolate too.
  (await import('../../api/_lib/runtimeModes.js').catch(() => ({})))?.__resetRuntimeModes?.();
}

/**
 * 013Fixes / 00: the school's plan comes from `subscription/current`, not from
 * the login's claims. A test that needs a plan seeds one here (and the plan
 * cache is reset, as the real writers do).
 */
export async function seedPlan(db, tier, extra = {}) {
  await db.doc('subscription/current').set({ tier, status: 'active', ...extra });
  (await import('../../api/_lib/schoolPlan.js')).__resetPlanCache();
}

export const phoneN = (n) => `+2547${String(n).padStart(8, '0')}`;
