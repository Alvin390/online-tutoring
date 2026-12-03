import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';
import { assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, deleteDoc } from 'firebase/firestore';
import { makeTestEnv, anon, teacher, superadmin, student, seed, PHONE_A } from './helpers.js';

/** 015Fixes / 00: the M-Pesa register and the kept refusals are server-only. */

let env;
const codePath = 'mpesaCodes/UKA1B2C3D4';
const refusalPath = `mpesaRefusals/reg_morning_${PHONE_A}_UKA1B2C3D4`;
beforeAll(async () => { env = await makeTestEnv(); });
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seed(env, codePath, { code: 'UKA1B2C3D4', uses: {}, holders: [], allowed: {} });
  await seed(env, refusalPath, { kind: 'reg', status: 'open' });
});

describe('mpesaCodes and mpesaRefusals', () => {
  it('denied to every client role, read and write', async () => {
    for (const db of [anon(env), teacher(env), superadmin(env), student(env, PHONE_A)]) {
      for (const path of [codePath, refusalPath]) {
        await assertFails(getDoc(doc(db, path)));
        await assertFails(setDoc(doc(db, path), { allowed: { x: true } }));
        await assertFails(deleteDoc(doc(db, path)));
      }
    }
  });
});
