// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { SETUP_CHECKS, runSetupChecks } from '../../../api/_lib/nova/setupChecks.js';

const fakeDb = (docs) => ({
  reads: [],
  doc(path) { this.reads.push(path); return { get: async () => ({ exists: path in docs, data: () => docs[path] }) }; },
});

describe('setup checks', () => {
  it('SMS needs a school name', async () => {
    expect(await SETUP_CHECKS.smsSchoolName(fakeDb({ 'config/smsSetup': { schoolName: 'Bright Stars' } }))).toBe(true);
    expect(await SETUP_CHECKS.smsSchoolName(fakeDb({ 'config/smsSetup': { schoolName: '' } }))).toBe(false);
    expect(await SETUP_CHECKS.smsSchoolName(fakeDb({}))).toBe(false);
  });
  it('fees need at least one fee amount', async () => {
    expect(await SETUP_CHECKS.feeConfig(fakeDb({ 'fees/config': { defaultFeeByClass: { 'Form 1': 1500 } } }))).toBe(true);
    expect(await SETUP_CHECKS.feeConfig(fakeDb({ 'fees/config': { defaultFeeByClass: {} } }))).toBe(false);
    expect(await SETUP_CHECKS.feeConfig(fakeDb({}))).toBe(false);
  });
  it('runs only the checks a note names, one read each', async () => {
    const db = fakeDb({ 'config/smsSetup': { schoolName: 'X' } });
    expect(await runSetupChecks(db, ['smsSchoolName'])).toEqual({ smsSchoolName: true });
    expect(db.reads).toEqual(['config/smsSetup']);
  });
  it('a failing read counts as set up, so Nova never blames the school for its own error', async () => {
    const broken = { doc: () => ({ get: async () => { throw new Error('down'); } }) };
    expect(await runSetupChecks(broken, ['feeConfig'])).toEqual({ feeConfig: true });
  });
});
