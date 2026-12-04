import { createHandler } from '../_lib/handler.js';
import { getDb } from '../_lib/firebaseAdmin.js';
import { z, sessionSchema, phoneSchema } from '../_lib/validate.js';
import { tryWriteAudit } from '../_lib/audit.js';
import {
  listRefusals, acceptRefusal, dismissRefusal, listShared, keepShared, refuseShared,
} from '../_lib/mpesaRefusals.js';
import { sendNumberSms } from '../_lib/numberSms.js';

/**
 * POST /api/students/mpesa — 015Fixes / 05. Teacher only.
 *
 *   { action: 'list' }               open refusals (30 days, newest first)
 *   { action: 'accept', id }         put the refused submission through, allowed
 *   { action: 'dismiss', id }        close it (the student stays refused)
 *   { action: 'shared' }             Shared before: codes shared when backfilled (07)
 *   { action: 'keep', key, session, phone }    reviewed, stays allowed
 *   { action: 'refuse', key, session, phone }  back to rejected (no strike)
 *
 * Read when the dashboard's Refused payments panel opens; nothing listens.
 */

const id = z.string().trim().min(1).max(200);
const key = z.string().trim().regex(/^[A-Z0-9]{10}$/);
const holder = { key, session: sessionSchema, phone: phoneSchema };
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('accept'), id }).strict(),
  z.object({ action: z.literal('dismiss'), id }).strict(),
  z.object({ action: z.literal('shared') }).strict(),
  z.object({ action: z.literal('keep'), ...holder }).strict(),
  z.object({ action: z.literal('refuse'), ...holder }).strict(),
]);

export default createHandler({
  method: 'POST',
  auth: true,
  role: 'teacher',
  schema,
  rateLimit: { bucket: 'students_mpesa', limit: 300, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ body, user, log, waitUntil }) => {
    const db = getDb();
    const audit = (action, target, after) => tryWriteAudit({
      action, actor: user.uid, actorRole: user.role, target, after, context: { requestId: log.requestId },
    }, log);

    if (body.action === 'list') return { refusals: await listRefusals(db) };
    if (body.action === 'shared') return { codes: await listShared(db) };
    if (body.action === 'keep' || body.action === 'refuse') {
      const args = { key: body.key, session: body.session, phone: body.phone, user };
      if (body.action === 'keep') await keepShared(db, args);
      else await refuseShared(db, args);
      log.info(`Shared M-Pesa message ${body.action === 'keep' ? 'kept' : 'refused'}`, { session: body.session });
      await audit(`mpesa.shared_${body.action === 'keep' ? 'kept' : 'refused'}`, `${body.session}/${body.phone}`, {});
      return { ok: true };
    }

    if (body.action === 'accept') {
      const done = await acceptRefusal(db, { id: body.id, user });
      // 014Fixes / 01: a number given is sent by SMS, once, after the answer.
      if (done.given) waitUntil(sendNumberSms({ db, session: done.session, phone: done.phone, log }));
      log.info('Refused M-Pesa payment accepted', { session: done.session, action: done.action });
      await audit('mpesa.refusal_accepted', `${done.session}/${done.phone}`, { action: done.action, numberGiven: Boolean(done.given) });
      return { ok: true, action: done.action };
    }

    const done = await dismissRefusal(db, { id: body.id, user });
    await audit('mpesa.refusal_dismissed', `${done.session}/${done.phone}`, {});
    return { ok: true };
  },
});
