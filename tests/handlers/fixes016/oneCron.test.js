import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  pinEnv, installFetchGuard, call, getTestDb, clearFirestore, loadWorker, externalCalls,
} from '../_worker.js';

/**
 * 016Fixes / 02 — one cron trigger. When two or more groups are due (every
 * :00, :10 …, and 02:00 UTC), each is sent to its own invocation through the
 * SELF binding (POST /api/cron/group, the cron secret); one group alone runs in
 * place, as before. /api/cron/group runs one group's sweeps in order.
 */

const SECRET = () => process.env.CRON_SECRET ?? 'test-cron-secret';
let db;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
});

beforeEach(async () => {
  await clearFirestore();
  externalCalls.length = 0;
});

function fakeSelf() {
  const calls = [];
  return {
    calls,
    fetch: async (req) => {
      const r = req instanceof Request ? req : new Request(req);
      calls.push({ url: r.url, auth: r.headers.get('authorization'), method: r.method });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  };
}
const run = async (iso, env) => {
  const w = await loadWorker();
  const background = [];
  await w.scheduled({ cron: '* * * * *', scheduledTime: Date.parse(iso) }, env, { waitUntil: (p) => background.push(p) });
  await Promise.allSettled(background);
};

describe('the every-minute trigger', () => {
  it('02:00 UTC: four groups, each to its own invocation (SELF), with the cron secret', async () => {
    const self = fakeSelf();
    await run('2026-12-04T02:00:00Z', { SELF: self });
    const groups = self.calls.map((c) => new URL(c.url).searchParams.get('cron')).sort();
    expect(groups).toEqual(['* * * * *', '*/10 * * * *', '0 * * * *', '0 2 * * *'].sort());
    for (const c of self.calls) {
      expect(new URL(c.url).pathname).toBe('/api/cron/group');
      expect(c.method).toBe('POST');
      expect(c.auth).toBe(`Bearer ${SECRET()}`);
    }
  });

  it(':10: two groups (every minute, every ten minutes)', async () => {
    const self = fakeSelf();
    await run('2026-12-04T13:10:00Z', { SELF: self });
    expect(self.calls.map((c) => new URL(c.url).searchParams.get('cron')).sort()).toEqual(['* * * * *', '*/10 * * * *'].sort());
  });

  it('an ordinary minute: one group, run in place (no extra invocation)', async () => {
    const self = fakeSelf();
    await run('2026-12-04T13:37:00Z', { SELF: self });
    expect(self.calls).toHaveLength(0);
  });

  it('a legacy trigger string still runs its own group (the rollback window); an unknown one is loud', async () => {
    const w = await loadWorker();
    const errors = [];
    const logs = [];
    const origError = console.error; const origLog = console.log;
    console.error = (m) => errors.push(String(m));
    console.log = (m) => logs.push(String(m));
    try {
      await w.scheduled({ cron: '*/10 * * * *' }, {}, { waitUntil: () => {} });
      await w.scheduled({ cron: '7 7 * * *' }, {}, { waitUntil: () => {} });
    } finally {
      console.error = origError; console.log = origLog;
    }
    const finished = logs.filter((l) => l.includes('Scheduled sweep finished')).map((l) => JSON.parse(l).sweep);
    expect(finished).toEqual(['mpesaReconcile', 'notificationsSweep']);
    expect(errors.filter((e) => e.includes('no matching sweep'))).toHaveLength(1);
  });
});

describe('POST /api/cron/group', () => {
  it('needs the cron secret', async () => {
    const res = await call('/api/cron/group?cron=*%2F10%20*%20*%20*%20*', { body: {} });
    expect(res.status).toBe(401);
  });

  it('refuses a group that is not in the table', async () => {
    const res = await call('/api/cron/group?cron=5%20*%20*%20*%20*', { body: {}, headers: { authorization: `Bearer ${SECRET()}` } });
    expect(res.status).toBe(400);
  });

  it('runs the group\'s sweeps in order and says which', async () => {
    const res = await call('/api/cron/group?cron=*%20*%20*%20*%20*', { body: {}, headers: { authorization: `Bearer ${SECRET()}` } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.ran).toEqual(['scheduledBlocksSweep', 'smsDeliverySweep']);
    expect(res.body.statuses.every((s) => s < 500)).toBe(true);
  });
});
