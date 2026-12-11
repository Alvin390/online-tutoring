import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import {
  pinEnv, installFetchGuard, call, userWithClaims, teacherClaims, getTestDb, clearFirestore, setFlags, seedPlan, resetFakes, externalCalls, decodeGmailRaw, drainWaitUntil,
} from '../_worker.js';

/**
 * 021Fixes / 08 — layer 2: the daily email of what Nova couldn't answer
 * (after 07:00 Nairobi, once a day, none when there were none) and the
 * email straight after "Doesn't match my screen" (once per answer per day).
 */
const CRON = { authorization: 'Bearer test-cron-secret' };
let db; let token;
const sweep = async () => { const res = await call('/api/cron/notificationsSweep', { headers: CRON }); await drainWaitUntil(); return res; };
const sends = () => externalCalls.filter((c) => c.url.startsWith('https://gmail.googleapis.com') && c.url.includes('/send'));
/** A sent email as text: the subject and its parts, base64 decoded (as preclassReminder.test.js). */
function readMail(c) {
  const raw = decodeGmailRaw(c);
  const subject = (/^Subject: (.*)$/mi.exec(raw)?.[1] ?? '').replace(/=\?UTF-8\?B\?([^?]+)\?=/gi, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  const parts = raw.split(/\r?\n--alt_[^\r\n]*/).slice(1)
    .map((p) => p.split(/\r?\n\r?\n/).slice(1).join('\n').replace(/\s+/g, ''))
    .filter(Boolean)
    .map((b64) => Buffer.from(b64, 'base64').toString('utf8'));
  return `${subject}\n${parts.join('\n')}`;
}
const feedback = async (body) => { const res = await call('/api/nova/feedback', { token, body }); await drainWaitUntil(); return res; };
const gap = (id, sample, over = {}) => db.doc(`nova/gaps/items/${id}`).set({
  sample, count: 4, tab: 'fees', plan: 'silver', reason: 'no_match', status: 'open', lastAt: new Date('2026-12-11T15:00:00Z'), byDay: { '2026-12-11': 2 }, ...over,
});

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
  token = await userWithClaims('fx021-gap-owner', teacherClaims.silver);
});
beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  await setFlags(db, { 'nova.enabled': true });
  await seedPlan(db, 'silver');
  await db.doc('config/notifications').set({ reportRecipient: 'owner@harness.example' });
});
afterEach(() => vi.useRealTimers());

describe('the daily email of unanswered questions', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  it('after 07:00 Nairobi: one email for yesterday; the next sweep sends none', async () => {
    await gap('g1', 'how do I print receipts');
    await gap('g2', 'old question', { byDay: { '2026-12-01': 3 }, lastAt: new Date('2026-12-01T10:00:00Z') });
    await gap('g3', 'already answered now', { status: 'resolved' });
    vi.setSystemTime(Date.parse('2026-12-12T03:55:00Z'));
    await sweep();
    expect(sends()).toHaveLength(0);
    vi.setSystemTime(Date.parse('2026-12-12T04:05:00Z'));
    await sweep();
    expect(sends()).toHaveLength(1);
    const mail = readMail(sends()[0]);
    expect(mail).toMatch(/1 question it couldn't answer yesterday/);
    expect(mail).toMatch(/how do I print receipts/);
    expect(mail).toMatch(/2 times/);
    expect(mail).not.toMatch(/old question|already answered/);
    vi.setSystemTime(Date.parse('2026-12-12T04:15:00Z'));
    await sweep();
    expect(sends()).toHaveLength(1);
  });
  it('no unanswered questions yesterday: no email', async () => {
    vi.setSystemTime(Date.parse('2026-12-12T04:05:00Z'));
    await sweep();
    expect(sends()).toHaveLength(0);
  });
});

describe('"Doesn\u2019t match my screen"', () => {
  it('emails at once, once per answer per day', async () => {
    const m = (noteIds) => feedback({ kind: 'mismatch', noteIds, tab: 'students', question: 'the balance for 0712345678 is not there' });
    expect((await m(['fee-balances'])).status).toBe(200);
    expect(sends()).toHaveLength(1);
    expect(readMail(sends()[0])).toMatch(/didn't match the screen[\s\S]*fee-balances/);
    expect(readMail(sends()[0])).not.toMatch(/0712345678/);
    await m(['fee-balances']);
    expect(sends()).toHaveLength(1);
    await m(['blocking']);
    expect(sends()).toHaveLength(2);
  });
});
