import { createHandler } from '../_lib/handler.js';
import { getDb } from '../_lib/firebaseAdmin.js';
import { z } from '../_lib/validate.js';
import { getFlags, __resetFlagCache } from '../_lib/flags.js';
import { tryWriteAudit } from '../_lib/audit.js';
import { isOpenGap } from '../_lib/nova/gapDigest.js';

/**
 * POST /api/nova/admin — 021Fixes / 07. The superadmin's Nova tab:
 *   view        today's share, use and reset; the last 30 days; the 50 most
 *               frequent unanswered questions (masked samples)
 *   setEnabled  Nova on or off for this school (config/flags, audited)
 */
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('view') }).strict(),
  z.object({ action: z.literal('setEnabled'), enabled: z.boolean() }).strict(),
]);

const DAYS = 30;
const GAPS = 50;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const ms = (v) => (v == null ? null : typeof v.toMillis === 'function' ? v.toMillis() : v instanceof Date ? v.getTime() : typeof v === 'number' ? v : null);
const utcDate = (t) => new Date(t).toISOString().slice(0, 10);

async function view(db) {
  const now = Date.now();
  const today = utcDate(now);
  const oldest = utcDate(now - (DAYS - 1) * 86_400_000);
  const [state, daySnap, gapSnap, flags] = await Promise.all([
    db.doc('nova/state').get(),
    db.collection('nova/usage/days').where('date', '>=', oldest).orderBy('date', 'desc').limit(DAYS).get(),
    db.collection('nova/gaps/items').orderBy('count', 'desc').limit(GAPS * 2).get(),
    getFlags(),
  ]);
  const s = state.exists ? state.data() : {};
  const days = daySnap.docs.map((d) => {
    const u = d.data();
    return {
      date: u.date ?? d.id, questions: num(u.questions), aiAnswers: num(u.aiAnswers), writtenAnswers: num(u.writtenAnswers),
      neurons: num(u.neurons), up: num(u.feedback?.up), down: num(u.feedback?.down), mismatch: num(u.feedback?.mismatch), cooldowns: num(u.cooldowns),
    };
  });
  const share = s.date === today ? num(s.shareNeurons) + num(s.extraNeurons) : Number(process.env.NOVA_DEFAULT_SHARE) || 600;
  const used = days.find((d) => d.date === today)?.neurons ?? 0;
  const resetsAt = new Date(`${today}T00:00:00.000Z`).getTime() + 86_400_000;
  return {
    enabled: flags['nova.enabled'] === true,
    today: { date: today, share, used, left: Math.max(0, share - used), resetsAt: new Date(resetsAt).toISOString(), aiDownSince: typeof s.aiDownSince === 'number' ? s.aiDownSince : null },
    days,
    gaps: gapSnap.docs.map((d) => d.data()).filter((g) => isOpenGap(g, now)).slice(0, GAPS).map((g) => {
      return { sample: String(g.sample ?? ''), count: num(g.count), tab: g.tab ?? null, reason: g.reason ?? null, lastAt: ms(g.lastAt) };
    }),
  };
}

export default createHandler({
  method: 'POST',
  auth: true,
  role: 'superadmin',
  schema,
  handle: async ({ body, user, log, waitUntil }) => {
    const db = getDb();
    if (body.action === 'view') return view(db);
    const before = (await getFlags())['nova.enabled'] === true;
    await db.doc('config/flags').set({ 'nova.enabled': body.enabled }, { merge: true });
    __resetFlagCache();
    waitUntil(tryWriteAudit({
      action: 'nova.switch', actor: user.uid, actorRole: 'superadmin', target: 'nova.enabled',
      before: { enabled: before }, after: { enabled: body.enabled }, context: { requestId: log.requestId },
    }, log));
    return { ok: true, enabled: body.enabled };
  },
});
