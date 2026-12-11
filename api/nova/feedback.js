import { createHash } from 'node:crypto';
import { createHandler } from '../_lib/handler.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { z } from '../_lib/validate.js';
import { ApiError } from '../_lib/errors.js';
import { getFlags } from '../_lib/flags.js';
import { NOTE_IDS } from '../../nova/brain/index.js';
import { redact } from '../_lib/nova/redact.js';
import { normalize } from '../_lib/nova/retrieve.js';
import { mismatchEmail } from '../_lib/nova/gapDigest.js';
import { gmailConfigured, sendGmail } from '../_lib/gmail.js';
import { getNotificationSettings } from '../_lib/reports.js';

/**
 * 👍, 👎 and "Doesn't match my screen" on a Nova answer — 021Fixes / 05.
 * Counts go on the day's usage document. Only a mismatch carries the question
 * (masked), and it becomes a gap so the note gets checked.
 */
const noteId = z.string().refine((id) => NOTE_IDS.includes(id), 'Unknown note.');
const schema = z.object({
  kind: z.enum(['up', 'down', 'mismatch']),
  noteIds: z.array(noteId).max(3),
  tab: z.string().max(40).nullable().optional(),
  intent: z.string().max(40).optional(),
  question: z.string().trim().min(1).max(600).optional(),
}).strict().refine((b) => b.kind === 'mismatch' || b.question === undefined, 'Only a mismatch carries the question.');

async function mailMismatch(db, body, today, log) {
  try {
    const to = (await getNotificationSettings(db)).reportRecipient;
    if (!to) return;
    const answer = [...body.noteIds].sort().join('+') || 'none';
    try {
      await db.doc(`nova/gaps/mailed/${createHash('sha1').update(`${answer}|${today}`).digest('hex')}`).create({ noteIds: body.noteIds, date: today, at: new Date() });
    } catch {
      return; // already emailed today for this answer
    }
    const site = String(process.env.PUBLIC_BASE_URL ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
    await sendGmail({ to, ...mismatchEmail({ site, noteIds: body.noteIds, sample: body.question ?? '', tab: body.tab }) });
  } catch (err) {
    log.warn('Nova mismatch email failed', { code: err?.code });
  }
}

export default createHandler({
  method: 'POST',
  auth: true,
  role: 'teacher',
  schema,
  rateLimit: { bucket: 'nova_feedback', limit: 60, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ body, log, waitUntil }) => {
    const flags = await getFlags();
    if (flags['nova.enabled'] !== true) throw new ApiError(403, 'nova_off', 'Nova is switched off for your school.');
    const db = getDb();
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const byNote = Object.fromEntries(body.noteIds.map((id) => [id, { [body.kind]: FieldValue.increment(1) }]));
    const writes = [db.doc(`nova/usage/days/${today}`).set({
      date: today,
      feedback: { [body.kind]: FieldValue.increment(1) },
      ...(body.noteIds.length ? { feedbackByNote: byNote } : {}),
    }, { merge: true })];
    if (body.kind === 'mismatch') {
      const sample = redact(body.question ?? '').slice(0, 300);
      const key = createHash('sha1').update(`mismatch|${body.noteIds.join(',')}|${normalize(sample).join(' ')}`).digest('hex');
      writes.push(db.doc(`nova/gaps/items/${key}`).set({
        count: FieldValue.increment(1), lastAt: now, sample, tab: body.tab ?? null, reason: 'mismatch', noteIds: body.noteIds,
        status: 'open', byDay: { [today]: FieldValue.increment(1) },
      }, { merge: true }));
    }
    await Promise.all(writes);
    // 08: the report recipient hears at once, once per answer per day. The
    // claim is a create(), so two presses at the same moment send one email.
    if (body.kind === 'mismatch' && gmailConfigured()) waitUntil(mailMismatch(db, body, today, log));
    return { ok: true };
  },
});
