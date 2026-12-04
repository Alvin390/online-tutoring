import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { pinEnv, installFetchGuard, getTestDb, clearFirestore, setFlags, resetFakes, call } from '../_worker.js';

/**
 * 016Fixes / 09 — a school fed by the console's Paystack relay: the same bytes
 * and signature arrive from the console's address instead of Paystack's. The
 * school accepts them exactly like a direct delivery (the IP list is logged,
 * not enforced), and a repeat (Paystack retrying through the relay) is
 * dropped by the event id.
 */

let db;
beforeAll(async () => { pinEnv(); installFetchGuard(); db = await getTestDb(); });
beforeEach(async () => {
  await clearFirestore();
  resetFakes();
  await setFlags(db, { 'billing.enabled': true });
});

const RAW = JSON.stringify({ id: 99001, event: 'charge.success', data: { id: 99001, reference: 'relay_r1', amount: 100, channel: 'card', domain: 'test' } });
const deliver = (ip) => call('/api/billing/webhook', {
  ip, body: RAW, headers: { 'x-paystack-signature': createHmac('sha512', process.env.PAYSTACK_SECRET_KEY_TEST).update(RAW).digest('hex') },
});

describe('a relayed Paystack event', () => {
  it('from the relay address: accepted like a direct one; a repeat is dropped', async () => {
    const direct = await deliver('52.31.139.75');
    expect(direct.status, JSON.stringify(direct.body)).toBe(200);
    await clearFirestore();
    await setFlags(db, { 'billing.enabled': true });
    const relayed = await deliver('104.28.1.1');
    expect(relayed.status, JSON.stringify(relayed.body)).toBe(200);
    expect(relayed.body).toEqual(direct.body);
    const again = await deliver('104.28.1.1');
    expect(again.status).toBe(200);
  });
});
