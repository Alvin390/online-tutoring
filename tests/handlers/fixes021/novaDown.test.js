import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, getTestDb, clearFirestore, setFlags, resetFakes, externalCalls, decodeGmailRaw, drainWaitUntil,
} from '../_worker.js';

/**
 * 021Fixes / 07 — "Nova unreachable": when the AI has been failing (not an
 * empty pool, not a cool-down) for over an hour, the ten-minute sweep sends
 * ONE email to the report recipient for that incident.
 */
const CRON = { authorization: 'Bearer test-cron-secret' };
let db;
const sweep = async () => { const res = await call('/api/cron/notificationsSweep', { headers: CRON }); await drainWaitUntil(); return res; };
const sends = () => externalCalls.filter((c) => c.url.startsWith('https://gmail.googleapis.com') && c.url.includes('/send'));

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
});
beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  await setFlags(db, { 'nova.enabled': true });
  await db.doc('config/notifications').set({ reportRecipient: 'owner@harness.example' });
});

describe('Nova unreachable', () => {
  it('over an hour: one email; the next sweep sends none', async () => {
    await db.doc('nova/state').set({ aiDownSince: Date.now() - 61 * 60 * 1000 });
    await sweep();
    expect(sends()).toHaveLength(1);
    const mail = decodeGmailRaw(sends()[0]);
    expect(mail).toMatch(/To: owner@harness.example/);
    expect((await db.doc('nova/state').get()).data().aiDownMailed).toBe(true);
    await sweep();
    expect(sends()).toHaveLength(1);
  });
  it('under an hour, Nova switched off, or no incident: nothing', async () => {
    await db.doc('nova/state').set({ aiDownSince: Date.now() - 30 * 60 * 1000 });
    await sweep();
    await db.doc('nova/state').set({});
    await sweep();
    await db.doc('nova/state').set({ aiDownSince: Date.now() - 2 * 3600e3 });
    await setFlags(db, { 'nova.enabled': false });
    await sweep();
    expect(sends()).toHaveLength(0);
  });
  it('an AI answer since the marker (another Worker instance missed clearing it): no email, marker cleared', async () => {
    const since = Date.now() - 2 * 3600e3;
    const today = new Date().toISOString().slice(0, 10);
    await db.doc('nova/state').set({ aiDownSince: since });
    await db.doc(`nova/usage/days/${today}`).set({ date: today, lastAiAt: since + 60_000 });
    await sweep();
    expect(sends()).toHaveLength(0);
    expect((await db.doc('nova/state').get()).data().aiDownSince ?? null).toBeNull();
  });
});
