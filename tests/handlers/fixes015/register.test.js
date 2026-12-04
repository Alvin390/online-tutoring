import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { pinEnv, installFetchGuard, getTestDb, clearFirestore } from '../_worker.js';
import {
  readCode, writeCode, claim, keepRefusal, refusalId, codeRef, useKey,
} from '../../../api/_lib/mpesaRegister.js';

/** 015Fixes / 00: the register read and written in a transaction, and kept refusals. */

let db;
const A = { session: 'morning', phone: '+254700000001' };
const B = { session: 'evening', phone: '+254700000002' };

beforeAll(async () => {
  pinEnv();
  installFetchGuard();
  db = await getTestDb();
});
beforeEach(async () => { await clearFirestore(); });

const claimInTx = (who, kind = 'reg') => db.runTransaction(async (tx) => {
  const doc = await readCode(tx, db, 'UKA1B2C3D4');
  const r = claim(doc, { code: 'UKA1B2C3D4', kind, ...who, now: Date.now() });
  if (r.ok && r.changed) writeCode(tx, db, 'UKA1B2C3D4', r.doc);
  return r;
});

describe('the register in a transaction', () => {
  it('claims, then refuses another student, then reads back what was written', async () => {
    expect((await claimInTx(A)).ok).toBe(true);
    const second = await claimInTx(B);
    expect(second.ok).toBe(false);
    expect(second.heldBy).toEqual({ kind: 'reg', ...A });
    const saved = (await codeRef(db, 'UKA1B2C3D4').get()).data();
    expect(Object.keys(saved.uses)).toEqual([useKey('reg', A.session, A.phone)]);
    expect(saved.uses[useKey('reg', A.session, A.phone)].state).toBe('pending');
    expect(saved.holders).toEqual(['morning/+254700000001']);
  });

  it('a document read back (timestamps) can be changed and written again', async () => {
    await claimInTx(A);
    await db.runTransaction(async (tx) => {
      const doc = await readCode(tx, db, 'UKA1B2C3D4');
      const r = claim(doc, { code: 'UKA1B2C3D4', kind: 'fee', ...B, now: Date.now(), force: 'teacher-1' });
      writeCode(tx, db, 'UKA1B2C3D4', r.doc);
    });
    const saved = (await codeRef(db, 'UKA1B2C3D4').get()).data();
    expect(Object.keys(saved.uses).sort()).toEqual([useKey('fee', B.session, B.phone), useKey('reg', A.session, A.phone)].sort());
    expect(saved.allowed['evening/+254700000002'].by).toBe('teacher-1');
  });

  it('writing a document with no uses left deletes it', async () => {
    await claimInTx(A);
    await db.runTransaction(async (tx) => { writeCode(tx, db, 'UKA1B2C3D4', { uses: {} }); });
    expect((await codeRef(db, 'UKA1B2C3D4').get()).exists).toBe(false);
  });
});

describe('keepRefusal', () => {
  it('keeps one document per student, kind and code; a retry updates it', async () => {
    const args = { kind: 'reg', ...B, key: 'UKA1B2C3D4', code: 'UKA1B2C3D4', heldBy: { kind: 'reg', ...A }, submission: { studentName: 'Kid' } };
    const id = await keepRefusal(db, args);
    expect(id).toBe(refusalId(args));
    await keepRefusal(db, args);
    const saved = (await db.doc(`mpesaRefusals/${id}`).get()).data();
    expect(saved).toMatchObject({ status: 'open', tries: 2, kind: 'reg', heldBy: { kind: 'reg', ...A }, submission: { studentName: 'Kid' } });
  });
});
