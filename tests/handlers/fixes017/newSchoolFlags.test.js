import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { pinEnv, installFetchGuard, call, getTestDb, clearFirestore, resetFakes } from '../_worker.js';
import { NEW_SCHOOL_FLAGS, ensureSchoolFlags } from '../../../api/_lib/schoolFlags.js';
import { DEFAULT_FLAGS } from '../../../api/_lib/flags.js';

/**
 * 017Fixes — a new school starts with the features on (its package decides
 * which it may use; SMS and M-Pesa wait at their own setup).
 */
let db;
beforeAll(async () => { pinEnv(); installFetchGuard(); db = await getTestDb(); });
beforeEach(async () => { await clearFirestore(); resetFakes(); });

const flags = async () => { const s = await db.doc('config/flags').get(); return s.exists ? s.data() : null; };
function setup(state) {
  const id = randomUUID().slice(0, 8); const ts = Date.now(); const path = '/api/platform/setup';
  const login = (who) => ({ email: `${who}-${id}@school.example`, password: `Pw-${randomUUID()}` });
  const text = JSON.stringify({ owner: login('owner'), superadmin: login('super'), developer: login('dev'), state });
  const sig = createHmac('sha256', process.env.CONSOLE_SECRET).update(`POST\nvalidation.example\n${path}\n${ts}\n${createHash('sha256').update(text).digest('hex')}`).digest('hex');
  return call(path, { body: text, headers: { 'x-console-timestamp': String(ts), 'x-console-signature': sig } });
}

describe('a new school\'s switches', () => {
  it('every switch the code has is decided on (a new one can\'t be forgotten)', () => {
    expect(Object.keys(NEW_SCHOOL_FLAGS).sort()).toEqual(Object.keys(DEFAULT_FLAGS).sort());
  });

  it.each([[{ kind: 'gift', tier: 'gold' }], [{ kind: 'trial', tier: 'bronze', days: 14 }]])('the console\'s setup writes them (%o)', async (state) => {
    const res = await setup(state);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await flags()).toEqual(NEW_SCHOOL_FLAGS);
    expect(await flags()).toMatchObject({ 'sms.enabled': true, 'fees.enabled': true, 'billing.enabled': true, 'checkin.admissionNumbers': false });
  });

  it('the sweep gives them to a school set up before; never to one the console didn\'t set up', async () => {
    expect(await ensureSchoolFlags(db)).toBe(false);
    await db.doc('config/platform').set({ devLoginEmail: 'x@example.com' }); // the pilot: no setup record
    expect(await ensureSchoolFlags(db)).toBe(false);
    expect(await flags()).toBeNull();
    await db.doc('config/platform').set({ setup: { at: new Date() } });
    await call('/api/cron/subscriptionSweep', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, body: {} });
    expect(await flags()).toEqual(NEW_SCHOOL_FLAGS);
  });

  it('switches that exist are never touched', async () => {
    await db.doc('config/platform').set({ setup: { at: new Date() } });
    await db.doc('config/flags').set({ 'sms.enabled': false });
    expect(await ensureSchoolFlags(db)).toBe(false);
    expect(await flags()).toEqual({ 'sms.enabled': false });
  });
});
