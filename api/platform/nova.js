import { createHandler } from '../_lib/handler.js';
import { z } from '../_lib/validate.js';
import { ApiError } from '../_lib/errors.js';
import { requireConsoleSignature } from '../_lib/platformSetup.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { getFlags } from '../_lib/flags.js';
import { schoolPlan } from '../_lib/schoolPlan.js';
import { runtimeModes } from '../_lib/runtimeModes.js';
import { retrieveNotes } from '../_lib/nova/retrieve.js';
import { stripTokens } from '../_lib/nova/studentIntent.js';
import { isOpenGap } from '../_lib/nova/gapDigest.js';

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
const PHRASES = 200;
const TEACHERS = 5;
const ms = (v) => (v == null ? 0 : typeof v.toMillis === 'function' ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v) || 0);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

async function collect(db, day) {
  const [usageSnap, gapSnap, phraseSnap, flags, plan] = await Promise.all([
    db.doc(`nova/usage/days/${day}`).get(),
    // More than shown: resolved and quiet ones are dropped in code (no
    // composite index on status + count).
    db.collection('nova/gaps/items').orderBy('count', 'desc').limit(GAPS * 3).get(),
    db.collection('nova/learning/phrases').orderBy('lastAt', 'desc').limit(PHRASES).get(),
    getFlags(),
    schoolPlan(db),
  ]);
  const u = usageSnap.exists ? usageSnap.data() : {};
  // 08: a "not in the notes" gap a release now answers is resolved (the
  // other reasons had a note when recorded, so this test says nothing about
  // them: they leave the lists after 30 quiet days). It opens again if asked
  // again and still unanswered.
  const now = Date.now();
  const open = [];
  const resolve = [];
  for (const d of gapSnap.docs) {
    const g = d.data();
    if (!isOpenGap(g, now)) continue;
    if (g.reason === 'no_match' && retrieveNotes(stripTokens(String(g.sample ?? ''))).length) { resolve.push(d.ref); continue; }
    open.push(g);
  }
  if (resolve.length) await Promise.all(resolve.map((ref) => ref.set({ status: 'resolved', resolvedAt: new Date(now) }, { merge: true })));
  const feedback = u.feedback ?? {};
  return {
    date: day,
    plan: plan.tier ?? null,
    locked: flags['billing.enabled'] === true && (plan.status === 'locked' || plan.status === 'expired'),
    novaOn: flags['nova.enabled'] === true && plan.features?.nova === true,
    // 08: a demo school's chips are the owner demoing, one person: the
    // console doesn't count them towards learning.
    demo: runtimeModes().demo?.on === true,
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
    gaps: open.slice(0, GAPS).map((g) => {
      return { sample: String(g.sample ?? ''), count: num(g.count), tab: g.tab ?? null, reason: g.reason ?? null };
    }),
    // 08: wordings teachers taught by picking a chip, for the console to
    // adopt once 3 different teachers (any schools) chose the same note.
    phrases: phraseSnap.docs.map((d) => {
      const p = d.data();
      return { phrase: String(p.phrase ?? ''), noteId: String(p.noteId ?? ''), teachers: (Array.isArray(p.teachers) ? p.teachers : []).slice(0, TEACHERS), lastAt: ms(p.lastAt) };
    }).filter((p) => p.phrase && p.noteId),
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
