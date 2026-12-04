import { createHandler } from '../_lib/handler.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { z, phoneSchema, sessionSchema, receiptSchema, studentNameSchema } from '../_lib/validate.js';
import { authenticate } from '../_lib/auth.js';
import { forbidden, notFound } from '../_lib/errors.js';
import { isEnabled } from '../_lib/flags.js';
import { enforceRateLimit } from '../_lib/rateLimit.js';
import { effectiveApprovalStatus } from '../_lib/studentState.js';
import { ApiError } from '../_lib/errors.js';
import { subjectsForClass, checkSubjectChoice, MAX_SUBJECTS, MAX_SUBJECT_NAME, MAX_SUBJECTS_TEXT } from '../_lib/subjects.js';
import {
  oneUseOn, messageCode, readCode, claim, release, writeCode, refusedError, keepRefusal,
} from '../_lib/mpesaRegister.js';

/**
 * Resubmission after a rejection — Phase 04 Part A.
 *
 * A rejected student corrects their details and re-enters the queue. Handled
 * server-side because the 3-strikes soft block has to be enforced somewhere the
 * student cannot reach, and because `firestore.rules` deliberately does not let
 * a student write `approvalStatus` at all — including back to 'pending', which
 * would otherwise be a way to spam the queue.
 */

const schema = z
  .object({
    session: sessionSchema,
    phone: phoneSchema,
    studentName: studentNameSchema,
    class: z.string().trim().min(1).max(60),
    subjects: z.union([
      z.string().trim().min(3).max(MAX_SUBJECTS_TEXT),
      z.array(z.string().trim().min(1).max(MAX_SUBJECT_NAME)).min(1).max(MAX_SUBJECTS),
    ]),
    receiptMessage: receiptSchema,
  })
  .strict();

export default createHandler({
  // Phase 13 / 02 D6: every session slug in the body must exist and be shown to students.
  sessions: 'active',
  method: 'POST',
  schema,
  rateLimit: { bucket: 'student_resubmit_ip', limit: 10, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ body, req, log, waitUntil }) => {
    const { session, phone, ...details } = body;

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

    await enforceRateLimit({
      key: phone,
      bucket: 'student_resubmit_phone',
      limit: 5,
      windowSeconds: 3600,
    });

    const db = getDb();
    const ref = db.doc(`sessions/${session}/students/${phone}`);

    // Phase 14: the same subject rules as registration, for the class given.
    const sessionSnap = await db.doc(`sessions/${session}`).get();
    const choice = checkSubjectChoice(
      subjectsForClass(sessionSnap.exists ? sessionSnap.data() : null, details.class),
      details.subjects,
      details.class
    );
    if (!choice.ok) throw new ApiError(400, 'invalid_subjects', choice.message);
    if (choice.text.length > MAX_SUBJECTS_TEXT) throw new ApiError(400, 'invalid_subjects', 'Too many subjects.');
    details.subjects = choice.text;

    // 015Fixes / 01: the resubmitted message claims its code as this
    // registration's use (its own code again is fine); a different code
    // releases the old one. Switch off: none of this runs.
    const oneUse = await oneUseOn();
    const paid = oneUse ? messageCode(details.receiptMessage) : null;
    let refusedBy = null;

    const result = await db.runTransaction(async (tx) => {
      const [snap, newDoc] = await Promise.all([tx.get(ref), paid ? readCode(tx, db, paid.key) : null]);
      if (!snap.exists) throw notFound('No registration found for that number.');

      const data = snap.data();
      const old = oneUse ? messageCode(data.receiptMessage) : null;
      const oldDoc = old && old.key !== paid?.key ? await readCode(tx, db, old.key) : null;

      if (effectiveApprovalStatus(data) !== 'rejected') {
        throw forbidden(
          'There is nothing to resubmit — your registration is not in a rejected state.',
          'not_rejected'
        );
      }

      const blockedUntil = data.resubmitBlockedUntil?.toMillis?.() ?? 0;
      if (blockedUntil > Date.now()) {
        const hours = Math.ceil((blockedUntil - Date.now()) / (60 * 60 * 1000));
        throw forbidden(
          `Too many rejected submissions. You can try again in about ${hours} hour(s), or contact your teacher directly.`,
          'resubmit_blocked'
        );
      }

      const claimed = paid ? claim(newDoc, { code: paid.code, kind: 'reg', session, phone, now: Date.now() }) : null;
      if (claimed && !claimed.ok) {
        refusedBy = claimed.heldBy;
        throw refusedError();
      }
      const released = oldDoc ? release(oldDoc, { kind: 'reg', session, phone }) : null;

      tx.set(
        ref,
        {
          ...details,
          approvalStatus: 'pending',
          rejectionReason: null,
          resubmittedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      if (claimed?.changed) writeCode(tx, db, paid.key, claimed.doc);
      if (released?.changed) writeCode(tx, db, old.key, released.doc);

      return { ok: true };
    }).catch((err) => {
      if (refusedBy && err?.code === 'mpesa_used') {
        waitUntil(keepRefusal(db, {
          kind: 'reg', session, phone, key: paid.key, code: paid.code, heldBy: refusedBy, log,
          submission: { action: 'resubmit', ...details },
        }));
      }
      throw err;
    });

    log.info('Registration resubmitted', { session });
    return { ...result, approvalStatus: 'pending' };
  },
});
