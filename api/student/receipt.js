import { isBlockedNow } from '../_lib/studentState.js';
import { createHandler } from '../_lib/handler.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { z, phoneSchema, sessionSchema, receiptSchema } from '../_lib/validate.js';
import { authenticate } from '../_lib/auth.js';
import { forbidden, notFound } from '../_lib/errors.js';
import { isEnabled } from '../_lib/flags.js';
import {
  oneUseOn, messageCode, readCode, claim, release, writeCode, refusedError, keepRefusal, useKey,
} from '../_lib/mpesaRegister.js';

/**
 * Payment receipt resubmission by a blocked student — Phase 01 D4.
 *
 * Moved off the client for the same reason as check-in: the old rule allowed an
 * unauthenticated write of three fields to any student document whose phone
 * number you could guess. Anyone could overwrite any blocked student's pending
 * receipt.
 *
 * Three invariants enforced here that a rule alone could not:
 *   - the target document must exist (a rule cannot cheaply require this on a
 *     merge write)
 *   - only a genuinely blocked student may submit
 *   - receiptStatus can only ever be set to 'pending' — a student cannot
 *     approve their own payment
 */

const schema = z
  .object({
    session: sessionSchema,
    phone: phoneSchema,
    receiptMessage: receiptSchema,
  })
  .strict();

export default createHandler({
  // Phase 13 / 02 D6: every session slug in the body must exist and be shown to students.
  sessions: 'active',
  method: 'POST',
  rateLimit: {
    bucket: 'student_receipt',
    limit: 5,
    windowSeconds: 3600,
    keyBy: 'ip',
  },
  schema,
  handle: async ({ body, req, log, waitUntil }) => {
    const { session, phone, receiptMessage } = body;

    let authorized = false;
    try {
      const user = await authenticate(req);
      if (user.role === 'student' && user.phone === phone) authorized = true;
    } catch {
      // Fall through to the legacy path.
    }

    if (!authorized && !(await isEnabled('auth.legacyStudentRead'))) {
      throw forbidden('Please verify your phone number to continue.', 'verification_required');
    }

    if (!authorized) {
      const { enforceRateLimit } = await import('../_lib/rateLimit.js');
      await enforceRateLimit({
        key: phone,
        bucket: 'student_receipt_phone',
        limit: 5,
        windowSeconds: 3600,
      });
    }

    const db = getDb();
    const ref = db.doc(`sessions/${session}/students/${phone}`);

    // 015Fixes / 02: one M-Pesa message, one use (switch on). The receipt
    // claims its code as this student's fee use: the same message re-pasted
    // while it waits is fine; one already approved, their registration
    // message, or anyone else's is refused and nothing is saved. A corrected
    // paste releases the code of the receipt it replaces.
    const oneUse = await oneUseOn();
    const paid = oneUse ? messageCode(receiptMessage) : null;
    let refusedBy = null;

    const result = await db.runTransaction(async (tx) => {
      const [snap, codeDoc] = await Promise.all([tx.get(ref), paid ? readCode(tx, db, paid.key) : null]);
      if (!snap.exists) throw notFound('No registration found for that number.');

      const data = snap.data();
      if (!isBlockedNow(data)) {
        // Nothing to resubmit against. Refusing keeps the receipt queue from
        // filling with submissions the teacher has no reason to review.
        throw forbidden('You are not currently blocked, so no receipt is needed.', 'not_blocked');
      }

      // The receipt being replaced, if it is still waiting (approval clears it).
      const old = oneUse && data.pendingReceipt ? messageCode(data.pendingReceipt) : null;
      const oldDoc = old && old.key !== paid?.key ? await readCode(tx, db, old.key) : null;
      const claimed = paid ? claim(codeDoc, { code: paid.code, kind: 'fee', session, phone, now: Date.now() }) : null;
      if (claimed && !claimed.ok) {
        refusedBy = claimed.heldBy;
        throw refusedError();
      }
      const stillWaiting = oldDoc?.uses?.[useKey('fee', session, phone)]?.state === 'pending';
      const released = stillWaiting ? release(oldDoc, { kind: 'fee', session, phone }) : null;

      tx.set(
        ref,
        {
          pendingReceipt: receiptMessage,
          receiptStatus: 'pending',
          receiptSubmittedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      if (claimed?.changed) writeCode(tx, db, paid.key, claimed.doc);
      if (released?.changed) writeCode(tx, db, old.key, released.doc);

      return { ok: true };
    }).catch((err) => {
      // Kept after the transaction (its body may run more than once).
      if (refusedBy && err?.code === 'mpesa_used') {
        waitUntil(keepRefusal(db, {
          kind: 'fee', session, phone, key: paid.key, code: paid.code, heldBy: refusedBy, log,
          submission: { action: 'fee', receiptMessage },
        }));
      }
      throw err;
    });

    log.info('Receipt resubmitted', { session });
    return { ...result, receiptStatus: 'pending' };
  },
});
