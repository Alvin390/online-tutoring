import { createHandler } from '../_lib/handler.js';
import { z } from '../_lib/validate.js';
import { ApiError } from '../_lib/errors.js';
import { requireConsoleSignature } from '../_lib/platformSetup.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { getFlags } from '../_lib/flags.js';
import { schoolPlan } from '../_lib/schoolPlan.js';

/**
 * POST /api/platform/nova — 021Fixes / 07. The console's side of Nova on this
 * school, signed with the school's CONSOLE_SECRET over the body:
 *
 *   collect  { date }  the day's counts, the plan (for the console's
 *            weighting) and the top 20 unanswered questions, as the masked
 *            samples Nova stored: never a student name or record
 *   setDay   { date, shareNeurons, learnedWords }  the day's share, at 03:00
 *   addShare { date, extraNeurons }  spare neurons in the afternoon; ignored
 *            when the day has moved on
 *
 * With no secret: 404.
 */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const learnedWord = z.object({ phrase: z.string().trim().min(1).max(120), noteId: z.string().max(60) }).strict();
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('collect'), date }).strict(),
  z.object({ action: z.literal('setDay'), date, shareNeurons: z.number().min(0).max(1e7), learnedWords: z.array(learnedWord).max(500).default([]) }).strict(),
  z.object({ action: z.literal('addShare'), date, extraNeurons: z.number().min(0).max(1e7) }).strict(),
]);

const GAPS = 20;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

async function collect(db, day) {
  const [usageSnap, gapSnap, flags, plan] = await Promise.all([
    db.doc(`nova/usage/days/${day}`).get(),
    db.collection('nova/gaps/items').orderBy('count', 'desc').limit(GAPS).get(),
    getFlags(),
    schoolPlan(db),
  ]);
  const u = usageSnap.exists ? usageSnap.data() : {};
  const feedback = u.feedback ?? {};
  return {
    date: day,
    plan: plan.tier ?? null,
    locked: flags['billing.enabled'] === true && (plan.status === 'locked' || plan.status === 'expired'),
    novaOn: flags['nova.enabled'] === true && plan.features?.nova === true,
    questions: num(u.questions),
    aiAnswers: num(u.aiAnswers),
    writtenAnswers: num(u.writtenAnswers),
    neurons: num(u.neurons),
    up: num(feedback.up),
    down: num(feedback.down),
    mismatch: num(feedback.mismatch),
    cooldowns: num(u.cooldowns),
    unanswered: num(u.unanswered),
    poolEmptyAt: typeof u.poolEmptyAt === 'number' ? u.poolEmptyAt : null,
    gaps: gapSnap.docs.map((d) => {
      const g = d.data();
      return { sample: String(g.sample ?? ''), count: num(g.count), tab: g.tab ?? null, reason: g.reason ?? null };
    }),
    // Phase 08: wordings teachers taught Nova, for adoption.
    phrases: [],
  };
}

export default createHandler({
  method: 'POST',
  maintenance: false,
  rawBody: true,
  rateLimit: { bucket: 'platform_nova', limit: 120, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ req, raw, log }) => {
    requireConsoleSignature(req, raw, log);
    let parsed;
    try { parsed = JSON.parse(Buffer.from(raw ?? []).toString('utf8') || '{}'); } catch { throw new ApiError(400, 'bad_json', 'That was not valid JSON.'); }
    const result = schema.safeParse(parsed);
    if (!result.success) throw new ApiError(400, 'invalid_body', 'Not a valid request.', { expose: true });
    const body = result.data;
    const db = getDb();
    const ref = db.doc('nova/state');

    if (body.action === 'collect') return collect(db, body.date);
    if (body.action === 'setDay') {
      await ref.set({ date: body.date, shareNeurons: body.shareNeurons, extraNeurons: 0, learnedWords: body.learnedWords, setAt: new Date() }, { merge: true });
      return { ok: true };
    }
    // addShare: only onto the day it was meant for.
    const state = await ref.get();
    if (!state.exists || state.data().date !== body.date) return { ok: true, applied: false };
    await ref.set({ extraNeurons: FieldValue.increment(body.extraNeurons) }, { merge: true });
    return { ok: true, applied: true };
  },
});
