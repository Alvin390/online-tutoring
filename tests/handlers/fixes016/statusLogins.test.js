import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, resetFakes,
} from '../_worker.js';

/**
 * 016Fixes / 07 — the status link gives the console the three logins'
 * EMAILS (superadmin, developer, school owner) for its logins panel: only to
 * the current (body-hash) signature, never to the 013 GET signature, and
 * nothing else personal (no uid, no student, no phone).
 */

const HOST = 'validation.example';
const PATH = '/api/platform/status';
const STUDENT = { name: 'Zawadi Testname', phone: '+254719400001' };
let db;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  await userWithClaims('fx016-sl-super', teacherClaims.superadmin, { email: 'fx016-sl-super@platform.example' });
  await userWithClaims('fx016-sl-owner', teacherClaims.gold, { email: 'fx016-sl-owner@school.example' });
});

beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  await db.doc('users/fx016-sl-super').set({ role: 'superadmin' });
  await db.doc('users/fx016-sl-owner').set({ role: 'teacher' });
  await db.doc('subscription/current').set({ tier: 'silver', status: 'active', renewalMode: 'manual', ownerUid: 'fx016-sl-owner', currentPeriodEnd: new Date(Date.now() + 9 * 86_400_000) });
  await db.doc('config/platform').set({ devLoginEmail: 'fx016-sl-dev@platform.example' });
  await db.doc(`sessions/evening/students/${STUDENT.phone}`).set({ studentName: STUDENT.name, parentPhone: STUDENT.phone, session: 'evening' });
});

const sha = (s) => createHash('sha256').update(s).digest('hex');
const status = (legacy = false) => {
  const ts = Date.now();
  const base = `GET\n${HOST}\n${PATH}\n${ts}`;
  const sig = createHmac('sha256', process.env.CONSOLE_SECRET).update(legacy ? base : `${base}\n${sha('')}`).digest('hex');
  return call(PATH, { method: 'GET', headers: { 'x-console-timestamp': String(ts), 'x-console-signature': sig } });
};

describe('logins on the status link', () => {
  it('the current signature: the three emails, and nothing else personal', async () => {
    const res = await status();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.logins).toEqual({
      superadmin: 'fx016-sl-super@platform.example',
      developer: 'fx016-sl-dev@platform.example',
      owner: 'fx016-sl-owner@school.example',
    });
    const text = JSON.stringify(res.body);
    expect(text.match(/@/g)).toHaveLength(3);
    for (const s of [STUDENT.name, STUDENT.phone, 'fx016-sl-super"', 'fx016-sl-owner"']) expect(text).not.toContain(s);
  });

  it('the stored superadmin uid wins over the users list', async () => {
    await userWithClaims('fx016-sl-super2', teacherClaims.superadmin, { email: 'fx016-sl-super2@platform.example' });
    await db.doc('users/fx016-sl-super2').set({ role: 'superadmin' });
    await db.doc('config/platform').set({ superadminUid: 'fx016-sl-super2' }, { merge: true });
    expect((await status()).body.logins.superadmin).toBe('fx016-sl-super2@platform.example');
  });

  it('two superadmins and none stored: unknown (null), not a guess', async () => {
    await userWithClaims('fx016-sl-super3', teacherClaims.superadmin, { email: 'fx016-sl-super3@platform.example' });
    await db.doc('users/fx016-sl-super3').set({ role: 'superadmin' });
    expect((await status()).body.logins.superadmin).toBeNull();
  });

  it('the 013 signature (the console before Release B): no logins, no email', async () => {
    const res = await status(true);
    expect(res.status).toBe(200);
    expect(res.body.logins).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toMatch(/@/);
  });
});
