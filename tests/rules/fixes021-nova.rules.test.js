import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';
import { assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { makeTestEnv, anon, teacher, superadmin, student, seed, PHONE_A } from './helpers.js';

/**
 * 021Fixes / 01 — everything under nova/ (the day's share, usage, unanswered
 * questions, learned wordings, action previews) is written and read by the
 * Worker only. No browser, whatever its role, touches it directly.
 */

let env;
beforeAll(async () => { env = await makeTestEnv(); });
afterAll(async () => { await env.cleanup(); });

const paths = ['nova/state', 'nova/usage/days/2026-12-10', 'nova/gaps/items/x', 'nova/learning/phrases/x', 'nova/previews/items/x'];

beforeEach(async () => {
  await env.clearFirestore();
  for (const p of paths) await seed(env, p, { x: 1 }); // eslint-disable-line no-await-in-loop
});

describe('nova/ is closed to every browser', () => {
  it('no reads', async () => {
    for (const db of [anon(env), teacher(env), superadmin(env), student(env, PHONE_A)]) {
      for (const p of paths) await assertFails(getDoc(doc(db, p))); // eslint-disable-line no-await-in-loop
    }
  });
  it('no writes', async () => {
    for (const db of [teacher(env), superadmin(env), student(env, PHONE_A)]) {
      for (const p of paths) await assertFails(setDoc(doc(db, p), { x: 2 })); // eslint-disable-line no-await-in-loop
    }
  });
});
