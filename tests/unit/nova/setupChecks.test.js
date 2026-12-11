// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { SETUP_CHECKS, runSetupChecks } from '../../../api/_lib/nova/setupChecks.js';

const fakeDb = (docs) => ({
  reads: [],
  doc(path) { this.reads.push(path); return { get: async () => ({ exists: path in docs, data: () => docs[path] }) }; },
});

describe('setup checks', () => {
  // 021Fixes / 03: SMS stays locked until the school name is saved AND a test
  // SMS reached the teacher (api/messages/sms.js `unlockedAt`). A name alone
  // is not set up: the teacher still can't send.
  it('SMS is set up only once it is unlocked', async () => {
    expect(await SETUP_CHECKS.smsReady(fakeDb({ 'config/smsSetup': { schoolName: 'Bright Stars', unlockedAt: '2026-12-01T08:00:00Z' } }))).toBe(true);
    expect(await SETUP_CHECKS.smsReady(fakeDb({ 'config/smsSetup': { schoolName: 'Bright Stars' } }))).toBe(false);
    expect(await SETUP_CHECKS.smsReady(fakeDb({}))).toBe(false);
  });
  // No screen sets fee amounts, so Nova must never ask a teacher to.
  it('has no check a teacher cannot complete from a screen', () => {
    expect(Object.keys(SETUP_CHECKS).sort()).toEqual(['mpesaLive', 'smsReady']);
  });
  it('runs only the checks a note names, one read each', async () => {
    const db = fakeDb({ 'config/smsSetup': { schoolName: 'X', unlockedAt: 'x' } });
    expect(await runSetupChecks(db, ['smsReady'])).toEqual({ smsReady: true });
    expect(db.reads).toEqual(['config/smsSetup']);
  });
  it('a failing read counts as set up, so Nova never blames the school for its own error', async () => {
    const broken = { doc: () => ({ get: async () => { throw new Error('down'); } }) };
    expect(await runSetupChecks(broken, ['smsReady'])).toEqual({ smsReady: true });
  });
});
