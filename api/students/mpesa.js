import { createHandler } from '../_lib/handler.js';
import { getDb } from '../_lib/firebaseAdmin.js';
import { z } from '../_lib/validate.js';
import { tryWriteAudit } from '../_lib/audit.js';
import { listRefusals, acceptRefusal, dismissRefusal } from '../_lib/mpesaRefusals.js';
import { sendNumberSms } from '../_lib/numberSms.js';

/**
 * POST /api/students/mpesa — 015Fixes / 05. Teacher only.
 *
 *   { action: 'list' }               open refusals (30 days, newest first)
 *   { action: 'accept', id }         put the refused submission through, allowed
 *   { action: 'dismiss', id }        close it (the student stays refused)
 *
 * Read when the dashboard's Refused payments panel opens; nothing listens.
 */

const id = z.string().trim().min(1).max(200);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('accept'), id }).strict(),
  z.object({ action: z.literal('dismiss'), id }).strict(),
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
