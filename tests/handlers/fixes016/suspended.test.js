import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, setFlags, resetFakes,
  drainWaitUntil, externalCalls,
} from '../_worker.js';

/**
 * 016Fixes / 04 — suspended by the platform owner (owner answer 9). Set and
 * cleared ONLY by the console's signed POST /api/platform/admin
 * (suspend { message? } / reactivate). While suspended:
 *   - students and teachers get 503 `suspended` (with the message);
 *   - the school's superadmin, webhooks, health, the sign-in counter and the
 *     status link keep working; the bootstrap carries `suspended`;
 *   - scheduled sends wait (renewal reminders here); they go after
 *     reactivation. Data is untouched.
 */

const HOST = 'validation.example';
const CRON = { authorization: `Bearer ${process.env.CRON_SECRET ?? 'test-cron-secret'}` };
const PHONE = '+254718300001';
const D = 86_400_000;
let db; let admin; let teacher;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  admin = await userWithClaims('fx016-susp-admin', teacherClaims.superadmin);
  teacher = await userWithClaims('fx016-susp-teacher', teacherClaims.gold, { email: 'fx016-susp-owner@harness.example' });
});

beforeEach(async () => {
  await clearFirestore();
  (await import('../../../api/_lib/runtimeModes.js')).__resetRuntimeModes();
  (await import('../../../api/_lib/sessions.js')).__resetSessionCache();
  (await import('../../../api/_lib/publicBootstrap.js')).invalidateBootstrap();
  (await import('../../../api/_lib/schoolPlan.js')).__resetPlanCache();
  (await import('../../../api/_lib/billingSettings.js')).__resetBillingSettingsCache();
  resetFakes();
  await setFlags(db, { 'billing.enabled': true, 'fees.enabled': true });
  await db.doc('sessions/evening').set({ slug: 'evening', name: 'Evening', active: true, classes: ['Form 3'] });
  await db.doc('subscription/current').set({
    tier: 'gold', status: 'active', renewalMode: 'manual', ownerUid: 'fx016-susp-teacher',
    currentPeriodStart: new Date(Date.now() - 27 * D), currentPeriodEnd: new Date(Date.now() + 2.5 * D),
  });
  await db.doc(`sessions/evening/students/${PHONE}`).set({
    studentName: 'Kid', parentPhone: PHONE, class: 'Form 3', subjects: 'English', session: 'evening',
    registeredAt: new Date(), blocked: false, approvalStatus: 'approved', feeBalance: 0,
  });
});

const sha = (s) => createHash('sha256').update(s).digest('hex');
function console016(body, { secret = process.env.CONSOLE_SECRET } = {}) {
  const ts = Date.now();
  const text = JSON.stringify(body);
  const sig = createHmac('sha256', secret).update(`POST\n${HOST}\n/api/platform/admin\n${ts}\n${sha(text)}`).digest('hex');
  return call('/api/platform/admin', { body: text, headers: { 'x-console-timestamp': String(ts), 'x-console-signature': sig } });
}
const suspend = (message) => console016(message ? { action: 'suspend', message } : { action: 'suspend' });
const reactivate = () => console016({ action: 'reactivate' });
const checkin = () => call('/api/student/checkin', { body: { session: 'evening', phone: PHONE } });
const teacherCall = (token = teacher) => call('/api/billing/status', { method: 'GET', token });
const sweep = () => call('/api/cron/subscriptionSweep', { headers: CRON, body: {} });
const gmail = () => externalCalls.filter((c) => String(c.url).includes('gmail.googleapis.com'));
const statusGet = () => {
  const ts = Date.now();
  const sig = createHmac('sha256', process.env.CONSOLE_SECRET).update(`GET\n${HOST}\n/api/platform/status\n${ts}\n${sha('')}`).digest('hex');
  return call('/api/platform/status', { method: 'GET', headers: { 'x-console-timestamp': String(ts), 'x-console-signature': sig } });
};

describe('suspended', () => {
  it('suspend: stored, audited, in the bootstrap; students and teachers get 503 suspended with the message', async () => {
    const res = await suspend('Please call the platform owner.');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.suspended).toMatchObject({ on: true, message: 'Please call the platform owner.' });
    expect((await db.doc('config/mode').get()).data().suspended).toMatchObject({ on: true, message: 'Please call the platform owner.' });
    await drainWaitUntil();
    expect((await db.collection('audit').where('action', '==', 'platform.suspended').get()).size).toBe(1);

    const boot = await call('/api/public/bootstrap', { method: 'GET' });
    expect(boot.body.modes.suspended).toEqual({ message: 'Please call the platform owner.' });

    for (const r of [await checkin(), await teacherCall()]) {
      expect(r.status, JSON.stringify(r.body)).toBe(503);
      expect(r.body.error.code).toBe('suspended');
      expect(r.body.error.message).toBe('Please call the platform owner.');
    }
  });

  it('no message: a plain one', async () => {
    await suspend();
    const r = await checkin();
    expect(r.status).toBe(503);
    expect(r.body.error.message).toMatch(/suspended/i);
  });

  it('the superadmin, health, the sign-in counter, the status link and the webhooks keep working', async () => {
    const before = await call('/api/daraja/callback/abcdefghijklmnopqrstuv', { ip: '196.201.214.200', body: { Body: { stkCallback: { CheckoutRequestID: 'none', ResultCode: 1 } } } });
    await suspend();
    expect((await teacherCall(admin)).status).toBe(200);
    expect((await call('/api/health', { method: 'GET' })).status).toBe(200);
    expect((await call('/api/auth/loginAttempt', { body: { email: 'someone@school.example', outcome: 'check' } })).status).not.toBe(503);
    const st = await statusGet();
    expect(st.status).toBe(200);
    expect(st.body.modes.suspended.on).toBe(true);
    expect(typeof st.body.modes.suspended.since).toBe('number');
    const raw = JSON.stringify({ id: 88101, event: 'charge.success', data: { id: 88101, reference: 'susp_r1', amount: 100, channel: 'card', domain: 'test' } });
    const sig = createHmac('sha512', process.env.PAYSTACK_SECRET_KEY_TEST).update(raw).digest('hex');
    expect((await call('/api/billing/webhook', { body: raw, headers: { 'x-paystack-signature': sig } })).status).toBe(200);
    const after = await call('/api/daraja/callback/abcdefghijklmnopqrstuv', { ip: '196.201.214.200', body: { Body: { stkCallback: { CheckoutRequestID: 'none', ResultCode: 1 } } } });
    expect(after.status).toBe(before.status);
  });

  it('a renewal reminder waits while suspended, and goes after reactivation; the student data is untouched', async () => {
    const studentBefore = (await db.doc(`sessions/evening/students/${PHONE}`).get()).data();
    await suspend();
    const paused = await sweep();
    expect(paused.status).toBe(200);
    expect((await db.collection('billing/reminders/queue').get()).size).toBe(0);
    expect(gmail()).toHaveLength(0);
    expect((await db.doc('subscription/current').get()).data().remindersSent ?? []).toEqual([]);

    await reactivate();
    expect((await sweep()).status).toBe(200);
    expect((await db.collection('billing/reminders/queue').get()).size).toBe(1);
    expect(gmail()).toHaveLength(1);
    expect((await db.doc(`sessions/evening/students/${PHONE}`).get()).data()).toEqual(studentBefore);
  });

  it('reactivate: everyone back; the bootstrap says no suspension; audited', async () => {
    await suspend('x');
    const res = await reactivate();
    expect(res.status).toBe(200);
    expect(res.body.suspended).toMatchObject({ on: false });
    expect((await checkin()).status).not.toBe(503);
    expect((await teacherCall()).status).toBe(200);
    expect((await call('/api/public/bootstrap', { method: 'GET' })).body.modes.suspended).toBeNull();
    await drainWaitUntil();
    expect((await db.collection('audit').where('action', '==', 'platform.reactivated').get()).size).toBe(1);
  });

  it('only the signed console sets it: unsigned → 401; the school superadmin has no such switch', async () => {
    expect((await call('/api/platform/admin', { body: { action: 'suspend' } })).status).toBe(401);
    expect((await call('/api/platform/admin', { token: admin, body: { action: 'suspend' } })).status).toBe(401);
    const modes = await call('/api/admin/modes', { token: admin, body: { action: 'setSuspended', on: true } });
    expect(modes.status).toBe(400);
    expect((await db.doc('config/mode').get()).data()?.suspended).toBeUndefined();
    expect((await checkin()).status).not.toBe(503);
  });

  it('maintenance and suspension are separate: the superadmin switching maintenance off leaves the school suspended', async () => {
    await suspend('held');
    expect((await call('/api/admin/modes', { token: admin, body: { action: 'setMaintenance', on: true } })).status).toBe(200);
    expect((await call('/api/admin/modes', { token: admin, body: { action: 'setMaintenance', on: false } })).status).toBe(200);
    const r = await checkin();
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('suspended');
  });
});
