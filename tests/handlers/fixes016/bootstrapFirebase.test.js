import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { pinEnv, installFetchGuard, call, getTestDb, clearFirestore } from '../_worker.js';

/**
 * 016Fixes / 01 — one build for every school: the public bootstrap carries the
 * school's Firebase WEB settings (public by design: they are in every Firebase
 * web page), read from the Worker's FIREBASE_WEB_* settings. Nothing else.
 */

const WEB = {
  FIREBASE_WEB_API_KEY: 'AIzaTestKey-school-b',
  FIREBASE_WEB_AUTH_DOMAIN: 'ot-school-b.firebaseapp.com',
  FIREBASE_WEB_PROJECT_ID: 'ot-school-b',
  FIREBASE_WEB_APP_ID: '1:123:web:abc',
  FIREBASE_WEB_MESSAGING_SENDER_ID: '123',
  FIREBASE_WEB_STORAGE_BUCKET: 'ot-school-b.firebasestorage.app',
};
const ALLOWED = ['apiKey', 'authDomain', 'projectId', 'appId', 'messagingSenderId', 'storageBucket', 'measurementId'];
let db;

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
});

beforeEach(async () => {
  await clearFirestore();
  (await import('../../../api/_lib/publicBootstrap.js')).invalidateBootstrap();
  await db.doc('sessions/evening').set({ slug: 'evening', name: 'Evening', active: true, classes: ['Form 3'] });
});

afterEach(() => {
  for (const k of Object.keys(WEB)) delete process.env[k];
  delete process.env.FIREBASE_WEB_MEASUREMENT_ID;
});

const boot = async () => {
  (await import('../../../api/_lib/publicBootstrap.js')).invalidateBootstrap();
  return call('/api/public/bootstrap', { method: 'GET' });
};

describe('the bootstrap carries the school\'s Firebase web settings', () => {
  it('from FIREBASE_WEB_*, exactly the web config fields', async () => {
    Object.assign(process.env, WEB);
    const res = await boot();
    expect(res.status).toBe(200);
    expect(res.body.firebase).toEqual({
      apiKey: WEB.FIREBASE_WEB_API_KEY,
      authDomain: WEB.FIREBASE_WEB_AUTH_DOMAIN,
      projectId: WEB.FIREBASE_WEB_PROJECT_ID,
      appId: WEB.FIREBASE_WEB_APP_ID,
      messagingSenderId: WEB.FIREBASE_WEB_MESSAGING_SENDER_ID,
      storageBucket: WEB.FIREBASE_WEB_STORAGE_BUCKET,
    });
  });

  it('only allowlisted keys; never the server credentials', async () => {
    Object.assign(process.env, WEB, { FIREBASE_WEB_MEASUREMENT_ID: 'G-TEST' });
    const res = await boot();
    for (const key of Object.keys(res.body.firebase)) expect(ALLOWED).toContain(key);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/private_key|client_email|BEGIN PRIVATE KEY/);
    for (const secret of ['CRON_SECRET', 'CONSOLE_SECRET', 'PAYSTACK_SECRET_KEY']) {
      if (process.env[secret]) expect(text).not.toContain(process.env[secret]);
    }
  });

  it('null when the school has no web settings (the client then decides)', async () => {
    const res = await boot();
    expect(res.status).toBe(200);
    expect(res.body.firebase).toBeNull();
  });

  it('null when a required field is missing (no half config)', async () => {
    Object.assign(process.env, WEB);
    delete process.env.FIREBASE_WEB_APP_ID;
    const res = await boot();
    expect(res.body.firebase).toBeNull();
  });
});
