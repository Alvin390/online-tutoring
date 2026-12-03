import { createHandler } from '../_lib/handler.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { SubrequestBudgetExceeded } from '../_lib/firestoreRest.js';
import { z, phoneSchema, sessionSchema, studentNameSchema } from '../_lib/validate.js';
import { notFound } from '../_lib/errors.js';
import { tryWriteAudit } from '../_lib/audit.js';
import { moveStudent } from '../_lib/moveStudent.js';
import {
  oneUseOn, messageCode, readCode, claim, release, writeCode, teacherRefusal,
} from '../_lib/mpesaRegister.js';

/**
 * Edit a student — Phase 13 / 03 D1.
 *
 * WHY SERVER-SIDE. The dashboard used to "edit" by re-running the open
 * registration create (`registerStudent`): a full setDoc with a fresh
 * `registeredAt` and `feeBalance: 0`. The rules (correctly) refuse a teacher
 * write to server-owned fields, so EVERY edit failed (validated:
 * PERMISSION_DENIED). Changing the phone number "worked" by deleting the record
 * and registering a new one — resetting it to pending/unblocked with balance 0,
 * leaving the private notes and the fee ledger behind under the old number.
 *
 * Here:
 *  - `changes` is a strict allowlist of the four presentation fields. Approval,
 *    block state, balance and registration time cannot be touched — they have
 *    their own endpoints and their own audit trails.
 *  - A phone change MOVES the record: the student document with all its state,
 *    every note, and the fee account with its whole ledger, then deletes the
 *    old copies LAST (copy-before-delete, as sessions/manage does for a session
 *    delete). Ledger entries are copied verbatim — the ledger is append-only and
 *    keeps the phone each entry was recorded against.
 *  - It is RESUMABLE. Writes go in batches of up to 500 (one subrequest each);
 *    if the per-invocation subrequest budget runs out, the response is
 *    `{ partial: true }` and repeating the same request finishes the move. The
 *    new record is created first with `moveInProgress` + `movedFrom`, which is
 *    how a retry — or a concurrent duplicate request — recognises its own work
 *    instead of answering 409.
 *  - M-Pesa transaction records (`mpesa/transactions`) are NOT moved: they are
 *    the history of what was sent to Safaricom, against the number used then.
 */


const changesSchema = z
  .object({
    studentName: studentNameSchema.optional(),
    class: z.string().trim().min(1).max(60).optional(),
    // Phase 14: room for every subject of a class (checkboxes, joined).
    subjects: z.string().trim().min(3).max(500).optional(),
    receiptMessage: z.string().trim().min(10).max(500).optional(),
  })
  .strict();

const schema = z
  .object({
    session: sessionSchema,
    phone: phoneSchema,
    newPhone: phoneSchema.optional(),
    changes: changesSchema.default({}),
    // 015Fixes / 03: "Use it anyway" — the teacher allows an M-Pesa message
    // another student already used (siblings, one payment for two).
    allowShared: z.boolean().optional(),
  })
  .strict();

export default createHandler({
  // Phase 13 / 02 D6: every session slug in the body must exist.
  sessions: 'any',
  method: 'POST',
  auth: true,
  role: 'teacher',
  schema,
  rateLimit: { bucket: 'student_update', limit: 120, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ body, user, log }) => {
    const { session, phone, newPhone, changes } = body;
    const db = getDb();
    // 015Fixes / 03: one M-Pesa message, one use (switch on) — an edited
    // message claims its code for this student and releases the old one.
    const editsMessage = typeof changes.receiptMessage === 'string' && (await oneUseOn());
    const force = body.allowShared === true ? user.uid : null;

    try {
      if (newPhone && newPhone !== phone) {
        // The message is settled under the old number first (refused before
        // anything moves); the move then takes every code with the student.
        // Not when the new number is someone else's (the move refuses that).
        if (editsMessage) {
          const target = await db.doc(`sessions/${session}/students/${newPhone}`).get();
          const t = target.exists ? target.data() : null;
          if (!t || (t.moveInProgress === true && t.movedFrom === phone)) {
            await claimEdit({ db, session, phone, message: changes.receiptMessage, force });
          }
        }
        return await moveStudent({ db, session, oldPhone: phone, newPhone, changes, user, log });
      }

      const ref = db.doc(`sessions/${session}/students/${phone}`);
      let current;
      let changed;
      const fieldsFor = (list) => ({
        ...Object.fromEntries(list.map((k) => [k, changes[k]])),
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });
      if (editsMessage) {
        // The record and the register in one transaction.
        ({ current, changed } = await claimEdit({
          db, session, phone, message: changes.receiptMessage, force,
          write: (tx, data) => {
            const list = Object.keys(changes).filter((k) => changes[k] !== data[k]);
            if (list.length) tx.update(ref, fieldsFor(list));
            return list;
          },
        }));
      } else {
        const snap = await ref.get();
        if (!snap.exists) throw notFound('That student no longer exists.');
        current = snap.data();
        changed = Object.keys(changes).filter((k) => changes[k] !== current[k]);
        if (changed.length) await ref.update(fieldsFor(changed));
      }
      if (changed.length === 0) return { ok: true, phone, changed: [] };

      await tryWriteAudit(
        {
          action: 'student.updated',
          actor: user.uid,
          actorRole: user.role,
          target: `${session}/${phone}`,
          before: Object.fromEntries(changed.map((k) => [k, current[k] ?? null])),
          after: Object.fromEntries(changed.map((k) => [k, changes[k]])),
          // 015Fixes / 03: "Use it anyway" on a shared M-Pesa message.
          context: { requestId: log.requestId, ...(force && editsMessage ? { allowedSharedMpesa: true } : {}) },
        },
        log
      );

      return { ok: true, phone, changed };
    } catch (err) {
      if (err instanceof SubrequestBudgetExceeded) {
        // Everything written so far is idempotent; the same request resumes.
        log.warn('Student update stopped at the subrequest budget; resumable', { session });
        return { ok: true, partial: true, resume: 'Repeat the same request to finish.' };
      }
      throw err;
    }
  },
});

/**
 * 015Fixes / 03: the teacher's edited message claims its code as this
 * student's registration use, in one transaction with the record (`write`);
 * the code of the message it replaces is released. The same code with the
 * text tidied changes nothing. Held by another student: refused with who
 * holds it, unless `force` ("Use it anyway", the teacher's uid).
 * Without `write` (before a move) only the register is written; a record
 * already moved (a resumed move) has nothing left to settle.
 */
async function claimEdit({ db, session, phone, message, force, write = null }) {
  const ref = db.doc(`sessions/${session}/students/${phone}`);
  const paid = messageCode(message);
  let refusedBy = null;
  try {
    return await db.runTransaction(async (tx) => {
      const [snap, newDoc] = await Promise.all([tx.get(ref), paid ? readCode(tx, db, paid.key) : null]);
      if (!snap.exists) {
        if (write) throw notFound('That student no longer exists.');
        return { current: null, changed: [] };
      }
      const current = snap.data();
      const old = messageCode(current.receiptMessage);
      const sameCode = old && paid && old.key === paid.key;
      const oldDoc = old && !sameCode ? await readCode(tx, db, old.key) : null;
      const claimed = paid && !sameCode
        ? claim(newDoc, { code: paid.code, kind: 'reg', session, phone, now: Date.now(), force })
        : null;
      if (claimed && !claimed.ok) {
        refusedBy = claimed.heldBy;
        throw Object.assign(new Error('mpesa_used'), { refused: true });
      }
      const released = oldDoc ? release(oldDoc, { kind: 'reg', session, phone }) : null;
      const changed = write ? write(tx, current) : [];
      if (claimed?.changed) writeCode(tx, db, paid.key, claimed.doc);
      if (released?.changed) writeCode(tx, db, old.key, released.doc);
      return { current, changed };
    });
  } catch (err) {
    if (err?.refused) throw await teacherRefusal(db, refusedBy);
    throw err;
  }
}
