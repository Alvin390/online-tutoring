import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import {
  pinEnv, installFetchGuard, call, getTestDb, clearFirestore, resetFakes, AUTH_HOST, drainWaitUntil,
} from '../_worker.js';

/**
 * 016Fixes / 03 — the owner console's signed writes on a school.
 *   POST /api/platform/setup  one-time: three logins + the first state
 *   POST /api/platform/admin  setSuperadmin / setDeveloper
 * Signed with the school's CONSOLE_SECRET over METHOD, host, path, timestamp
 * and the SHA-256 of the body — computed HERE with node:crypto. Passwords are
 * never in a response, a log line or an audit record.
 */

const HOST = 'validation.example';
let db;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
});

beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  (await import('../../../api/_lib/schoolPlan.js')).invalidatePlanCache?.();
});

afterEach(() => { pinEnv(); });

const sha = (s) => createHash('sha256').update(s).digest('hex');
function signed(path, body, { ts = Date.now(), secret = process.env.CONSOLE_SECRET, tamper = null } = {}) {
  const text = JSON.stringify(body);
  const sig = createHmac('sha256', secret).update(`POST\n${HOST}\n${path}\n${ts}\n${sha(text)}`).digest('hex');
  return call(path, {
    body: tamper ? JSON.stringify(tamper) : text,
    headers: { 'x-console-timestamp': String(ts), 'x-console-signature': sig },
  });
}
const uniq = () => randomUUID().slice(0, 8);
const pw = () => `Pw-${randomUUID()}`;
function setupBody(state = { kind: 'gift', tier: 'silver' }) {
  const id = uniq();
  return {
    owner: { email: `owner-${id}@school.example`, password: pw() },
    superadmin: { email: `super-${id}@platform.example`, password: pw() },
    developer: { email: `dev-${id}@platform.example`, password: pw() },
    state,
  };
}
async function signIn(email, password) {
  const r = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const j = await r.json();
  if (!j.idToken) return null;
  return JSON.parse(Buffer.from(j.idToken.split('.')[1], 'base64url').toString('utf8'));
}
async function auditText() {
  await drainWaitUntil();
  const snap = await db.collection('audit').get();
  return JSON.stringify(snap.docs.map((d) => d.data()));
}

describe('POST /api/platform/setup', () => {
  it('gift (no end): three logins with the right claims, the school owner, the developer email; no password anywhere', async () => {
    const body = setupBody({ kind: 'gift', tier: 'silver' });
    const res = await signed('/api/platform/setup', body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const text = JSON.stringify(res.body);
    for (const l of [body.owner, body.superadmin, body.developer]) expect(text).not.toContain(l.password);

    const owner = await signIn(body.owner.email, body.owner.password);
    const superadmin = await signIn(body.superadmin.email, body.superadmin.password);
    const developer = await signIn(body.developer.email, body.developer.password);
    expect(owner?.role).toBe('teacher');
    expect(superadmin?.role).toBe('superadmin');
    expect(developer?.role).toBe('teacher');

    const sub = (await db.doc('subscription/current').get()).data();
    expect(sub).toMatchObject({ tier: 'silver', status: 'active', grantedBySuperadmin: true, ownerUid: res.body.owner.uid });
    const platform = (await db.doc('config/platform').get()).data();
    expect(platform.devLoginEmail).toBe(body.developer.email);
    expect(JSON.stringify(platform)).not.toContain(body.owner.password);
    expect((await db.doc('subscription/public').get()).exists).toBe(true);
    // No sessions or anything else (owner answer 6).
    expect((await db.collection('sessions').get()).size).toBe(0);

    const audits = await auditText();
    expect(audits).toContain('platform.setup');
    for (const l of [body.owner, body.superadmin, body.developer]) {
      expect(audits).not.toContain(l.password);
      expect(audits).not.toContain(l.email);
    }
  });

  it('gift until a date: open until then, not comped (the reminders and lock follow)', async () => {
    const until = Date.now() + 30 * 86_400_000;
    const res = await signed('/api/platform/setup', setupBody({ kind: 'gift', tier: 'gold', until }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const sub = (await db.doc('subscription/current').get()).data();
    expect(sub).toMatchObject({ tier: 'gold', status: 'active', grantedBySuperadmin: false });
    expect(sub.currentPeriodEnd.toMillis()).toBe(until);
  });

  it('trial: trialing for the days given', async () => {
    const before = Date.now();
    const res = await signed('/api/platform/setup', setupBody({ kind: 'trial', tier: 'bronze', days: 14 }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const sub = (await db.doc('subscription/current').get()).data();
    expect(sub).toMatchObject({ tier: 'bronze', status: 'trialing', grantedBySuperadmin: false });
    expect(sub.trialEndsAt.toMillis() - before).toBeGreaterThanOrEqual(14 * 86_400_000 - 1000);
    expect(sub.trialEndsAt.toMillis() - before).toBeLessThan(14 * 86_400_000 + 60_000);
  });

  it('paid: active for the months paid, the payment recorded', async () => {
    const res = await signed('/api/platform/setup', setupBody({ kind: 'paid', tier: 'gold', months: 2, amountKes: 29998, method: 'mpesa', code: 'QAB1C2D3E4' }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const sub = (await db.doc('subscription/current').get()).data();
    expect(sub).toMatchObject({ tier: 'gold', status: 'active', grantedBySuperadmin: false, lastPaymentAmountKes: 29998, lastPaymentMethod: 'mpesa' });
    const from = new Date(sub.currentPeriodStart.toMillis());
    const to = new Date(sub.currentPeriodEnd.toMillis());
    expect((to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth()).toBe(2);
    const pay = (await db.doc('billing/payments/items/mpesa_QAB1C2D3E4').get()).data();
    expect(pay).toMatchObject({ amountKes: 29998, method: 'mpesa', tier: 'gold', source: 'console' });
  });

  it('not started: locked until activated', async () => {
    const res = await signed('/api/platform/setup', setupBody({ kind: 'not_started', tier: 'silver' }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await db.doc('subscription/current').get()).data()).toMatchObject({ tier: 'silver', status: 'locked', grantedBySuperadmin: false });
  });

  it('once only: another setup → 409; the same setup again (a retry) → the same answer', async () => {
    const body = setupBody({ kind: 'trial', tier: 'silver', days: 7 });
    const first = await signed('/api/platform/setup', body);
    expect(first.status).toBe(200);
    const again = await signed('/api/platform/setup', body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.owner.uid).toBe(first.body.owner.uid);
    expect(again.body.repeated).toBe(true);
    const other = await signed('/api/platform/setup', setupBody());
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('already_set_up');
  });

  it('a school with a superadmin is never set up', async () => {
    const { getAdminAuth } = await import('../../../api/_lib/firebaseAdmin.js');
    const { setUserClaims } = await import('../../../api/_lib/claims.js');
    const other = await getAdminAuth().createUser({ email: `existing-super-${uniq()}@platform.example`, password: pw() });
    await setUserClaims(other.uid, { role: 'superadmin' });
    const res = await signed('/api/platform/setup', setupBody());
    expect(res.status).toBe(409);
    expect((await db.doc('subscription/current').get()).exists).toBe(false);
  });

  it('no password in any log line (setup and admin)', async () => {
    const lines = [];
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((k) => vi.spyOn(console, k).mockImplementation((...a) => { lines.push(a.map(String).join(' ')); }));
    try {
      const body = setupBody({ kind: 'paid', tier: 'silver', months: 1, amountKes: 9999, method: 'cash' });
      expect((await signed('/api/platform/setup', body)).status).toBe(200);
      const password = pw();
      expect((await signed('/api/platform/admin', { action: 'setDeveloper', password })).status).toBe(200);
      await drainWaitUntil();
      const all = lines.join(' | ');
      for (const p of [body.owner.password, body.superadmin.password, body.developer.password, password]) expect(all).not.toContain(p);
      expect(lines.length).toBeGreaterThan(0);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it('a school with a subscription (the pilot) is never set up', async () => {
    await db.doc('subscription/current').set({ tier: 'bronze', status: 'active' });
    const res = await signed('/api/platform/setup', setupBody());
    expect(res.status).toBe(409);
  });

  it('refused: unsigned, a body changed after signing, a stale or wrong signature; no secret → 404', async () => {
    const body = setupBody();
    expect((await call('/api/platform/setup', { body })).status).toBe(401);
    expect((await signed('/api/platform/setup', body, { tamper: { ...body, state: { kind: 'gift', tier: 'gold' } } })).status).toBe(401);
    expect((await signed('/api/platform/setup', body, { ts: Date.now() - 6 * 60_000 })).status).toBe(401);
    expect((await signed('/api/platform/setup', body, { secret: 'another-school' })).status).toBe(401);
    delete process.env.CONSOLE_SECRET;
    expect((await signed('/api/platform/setup', body, { secret: 'x' })).status).toBe(404);
    expect((await db.doc('subscription/current').get()).exists).toBe(false);
  });

  it('bad input: three different emails, a 12-character password, a known state', async () => {
    const body = setupBody();
    expect((await signed('/api/platform/setup', { ...body, developer: { ...body.owner } })).status).toBe(400);
    expect((await signed('/api/platform/setup', { ...body, owner: { ...body.owner, password: 'short' } })).status).toBe(400);
    expect((await signed('/api/platform/setup', { ...body, state: { kind: 'forever', tier: 'gold' } })).status).toBe(400);
  });
});

describe('POST /api/platform/admin', () => {
  async function setUp() {
    const body = setupBody({ kind: 'gift', tier: 'gold' });
    const res = await signed('/api/platform/setup', body);
    expect(res.status).toBe(200);
    return body;
  }

  it('setSuperadmin: a new email and password; the old password stops working', async () => {
    const body = await setUp();
    const email = `new-super-${uniq()}@platform.example`;
    const password = pw();
    const res = await signed('/api/platform/admin', { action: 'setSuperadmin', email, password });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ ok: true, kind: 'superadmin', email });
    expect(await signIn(body.superadmin.email, body.superadmin.password)).toBeNull();
    expect((await signIn(email, password))?.role).toBe('superadmin');
    expect(await auditText()).not.toContain(password);
  });

  it('setDeveloper: the password only; devLoginEmail follows an email change', async () => {
    const body = await setUp();
    const password = pw();
    expect((await signed('/api/platform/admin', { action: 'setDeveloper', password })).status).toBe(200);
    expect((await signIn(body.developer.email, password))?.role).toBe('teacher');
    const email = `new-dev-${uniq()}@platform.example`;
    expect((await signed('/api/platform/admin', { action: 'setDeveloper', email })).status).toBe(200);
    expect((await db.doc('config/platform').get()).data().devLoginEmail).toBe(email);
  });

  it('an email another login uses → 409; nothing to change → 400; unsigned → 401', async () => {
    const body = await setUp();
    const taken = await signed('/api/platform/admin', { action: 'setSuperadmin', email: body.owner.email });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('email_taken');
    expect((await signed('/api/platform/admin', { action: 'setDeveloper' })).status).toBe(400);
    expect((await call('/api/platform/admin', { body: { action: 'setDeveloper', password: pw() } })).status).toBe(401);
  });

  async function pilotSuperadmin() {
    const { getAdminAuth } = await import('../../../api/_lib/firebaseAdmin.js');
    const { setUserClaims } = await import('../../../api/_lib/claims.js');
    const email = `pilot-only-super-${uniq()}@platform.example`;
    const password = pw();
    const u = await getAdminAuth().createUser({ email, password });
    await setUserClaims(u.uid, { role: 'superadmin' });
    return { uid: u.uid, email, password, getAdminAuth, setUserClaims };
  }
  const superadminCount = async () => (await db.collection('users').where('role', '==', 'superadmin').get()).size;

  it('the pilot (no stored login): a new password changes its one superadmin', async () => {
    const s = await pilotSuperadmin();
    const password = pw();
    const res = await signed('/api/platform/admin', { action: 'setSuperadmin', password });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await signIn(s.email, s.password)).toBeNull();
    expect((await signIn(s.email, password))?.role).toBe('superadmin');
    expect(await superadminCount()).toBe(1);
    expect((await db.doc('config/platform').get()).data().superadminUid).toBe(s.uid);
  });

  it('the pilot: a new email moves its one superadmin (no second one; the old email stops working)', async () => {
    const s = await pilotSuperadmin();
    const email = `pilot-new-super-${uniq()}@platform.example`;
    const res = await signed('/api/platform/admin', { action: 'setSuperadmin', email });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await signIn(s.email, s.password)).toBeNull();
    expect((await signIn(email, s.password))?.role).toBe('superadmin');
    expect(await superadminCount()).toBe(1);
  });

  it('several superadmins and none stored: 409, nothing changed', async () => {
    const a = await pilotSuperadmin();
    await pilotSuperadmin();
    const res = await signed('/api/platform/admin', { action: 'setSuperadmin', password: pw() });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('several_superadmins');
    expect((await signIn(a.email, a.password))?.role).toBe('superadmin');
  });

  it('a school set up before the console (no stored login): the superadmin with that email is adopted', async () => {
    const id = uniq();
    const { getAdminAuth } = await import('../../../api/_lib/firebaseAdmin.js');
    const { setUserClaims } = await import('../../../api/_lib/claims.js');
    const existing = await getAdminAuth().createUser({ email: `pilot-super-${id}@platform.example`, password: pw() });
    await setUserClaims(existing.uid, { role: 'superadmin' });
    const password = pw();
    const res = await signed('/api/platform/admin', { action: 'setSuperadmin', email: `pilot-super-${id}@platform.example`, password });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await signIn(`pilot-super-${id}@platform.example`, password))?.role).toBe('superadmin');
    expect((await db.doc('config/platform').get()).data().superadminUid).toBe(existing.uid);
  });
});
