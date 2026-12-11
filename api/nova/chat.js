import { createHash } from 'node:crypto';
import { createHandler } from '../_lib/handler.js';
import { getDb, getAdminApp, FieldValue } from '../_lib/firebaseAdmin.js';
import { z } from '../_lib/validate.js';
import { ApiError } from '../_lib/errors.js';
import { getFlags } from '../_lib/flags.js';
import { cachedPlan, planRefs, rememberPlan } from '../_lib/schoolPlan.js';
import { planPrices } from '../_lib/planPrices.js';
import { aiBinding, novaBurstAllows } from '../_lib/requestContext.js';
import { answerQuestion } from '../_lib/nova/answer.js';
import { askModel } from '../_lib/nova/model.js';
import { meaningCandidates } from '../_lib/nova/meaning.js';
import { normalize } from '../_lib/nova/retrieve.js';
import { TURN_CHARS } from '../_lib/nova/prompt.js';
import { runSetupChecks } from '../_lib/nova/setupChecks.js';
import { learnedPhrase } from '../_lib/nova/learn.js';

/**
 * Nova's chat — 021Fixes / 04. Thin I/O around answerQuestion
 * (api/_lib/nova/answer.js), which decides every reply.
 *
 * No `feature:` option, on purpose: requireFeature waves a superadmin through
 * every feature, but Nova must answer as THIS school's plan allows (phase 01),
 * so the handler reads schoolPlan itself.
 *
 * Reads: flags (cached), then one batched read of today's usage plus the
 * plan and nova/state when they aren't cached (30 s each). Writes: one usage commit, plus the gap and the pool state when
 * there are any.
 */

/** The release whose capabilities have shipped (moved on at each release). */
export const SHIPPED = 'A';
/** Phase 00: about 7.3 neurons a question with real notes; planned at 10. */
export const NEURONS_PER_QUESTION = 10;
const STATE_TTL_MS = 30_000;

// The teacher types at most 600 characters. Nova's own replies come back as
// history and can be longer (the model may write 900); they are cut to the
// prompt's turn length rather than refused.
const turn = z.discriminatedUnion('role', [
  z.object({ role: z.literal('teacher'), text: z.string().trim().min(1).max(600) }).strict(),
  z.object({ role: z.literal('nova'), text: z.string().trim().min(1).max(4000).transform((t) => t.slice(0, TURN_CHARS)) }).strict(),
]);
const schema = z.object({
  messages: z.array(turn).min(1).max(7).refine((m) => m.at(-1).role === 'teacher', 'The last message must be the teacher\u2019s.'),
  page: z.object({ tab: z.string().max(40).optional(), path: z.string().max(200).optional() }).strict().optional(),
  lang: z.enum(['en', 'sw']).optional(),
  pick: z.object({ noteId: z.string().max(60) }).strict().optional(),
  // "None of these" under the chips (021Fixes / 05).
  none: z.literal(true).optional(),
}).strict();

let stateCache = null; // { at, data }

/** askModel reasons that mean the AI couldn't be reached (021Fixes / 07). */
const UNREACHABLE = new Set(['timeout', 'error', 'ai_off']);

/** For tests: forget the cached nova/state. */
export function resetNovaStateCache() { stateCache = null; }

const utcDate = (now) => new Date(now).toISOString().slice(0, 10);
const nextUtcMidnight = (now) => { const d = new Date(now); d.setUTCHours(24, 0, 0, 0); return d.getTime(); };
const millis = (v) => (v == null ? 0 : typeof v.toMillis === 'function' ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v) || 0);

function modelOptions() {
  try { return JSON.parse(process.env.NOVA_MODEL_OPTIONS || '{}'); } catch { return {}; }
}

export default createHandler({
  method: 'POST',
  auth: true,
  role: 'teacher',
  schema,
  handle: async ({ body, user }) => {
    const flags = await getFlags();
    if (flags['nova.enabled'] !== true) throw new ApiError(403, 'nova_off', 'Nova is switched off for your school.');
    if (!(await novaBurstAllows(`nova:${user.uid}`))) throw new ApiError(429, 'nova_busy', 'Give me a moment, then ask again.');

    const db = getDb();
    const now = Date.now();
    const today = utcDate(now);
    // One batched read for whatever isn't cached: the plan's two documents,
    // nova/state and today's usage.
    const usageRef = db.doc(`nova/usage/days/${today}`);
    const cached = cachedPlan(now);
    const freshState = stateCache && now - stateCache.at < STATE_TTL_MS ? stateCache.data : null;
    const refs = [usageRef, ...(freshState ? [] : [db.doc('nova/state')]), ...(cached ? [] : planRefs(db))];
    const [usageSnap, ...rest] = await db.getAll(...refs);
    let state = freshState;
    if (!state) {
      const snap = rest.shift();
      state = snap.exists ? snap.data() : {};
      stateCache = { at: now, data: state };
    }
    const plan = cached ?? rememberPlan(rest[0], rest[1], now);
    if (plan.features?.nova !== true) throw new ApiError(403, 'nova_not_on_plan', 'Nova is not on your plan.');

    const defaultShare = Number(process.env.NOVA_DEFAULT_SHARE) || 600;
    const share = state.date === today ? (Number(state.shareNeurons) || 0) + (Number(state.extraNeurons) || 0) : defaultShare;
    const used = Number(usageSnap.exists ? usageSnap.data().neurons : 0) || 0;
    const poolEmpty = millis(state.poolEmptyUntil) > now;
    const locked = flags['billing.enabled'] === true && (plan.status === 'locked' || plan.status === 'expired');

    const ai = aiBinding();
    const result = await answerQuestion(body, {
      plan,
      tier: plan.tier,
      flags,
      locked,
      coolDown: used >= share || poolEmpty,
      shipped: SHIPPED,
      learned: Array.isArray(state.learnedWords) ? state.learnedWords : [],
      now,
      priceOf: async (tier) => (await planPrices(db, { background: true }).catch(() => null))?.prices?.[tier] ?? null,
      setupFor: (ids) => runSetupChecks(db, ids),
      chat: (req) => askModel(ai, { model: process.env.NOVA_MODEL, options: modelOptions(), ...req }),
      embed: (question, opts) => meaningCandidates(ai, question, undefined, opts),
    });

    // One usage commit for every question; the gap and the pool state only when needed.
    const count = {
      date: today,
      questions: FieldValue.increment(1),
      neurons: FieldValue.increment(result.neurons),
      byIntent: { [result.intent]: FieldValue.increment(1) },
      // lastAiAt: the "unreachable" sweep's proof the AI answered since (07).
      ...(result.mode === 'ai' ? { aiAnswers: FieldValue.increment(1), lastAiAt: now } : {}),
      ...(result.mode === 'written' ? { writtenAnswers: FieldValue.increment(1) } : {}),
      ...(result.modelError ? { modelErrors: { [result.modelError]: FieldValue.increment(1) } } : {}),
      // 07: answered from the notes because the day's share was used up.
      ...(result.reply?.cooldown ? { cooldowns: FieldValue.increment(1) } : {}),
      // When the pool ran dry today: the console's "ran out before 6 pm".
      ...(result.poolEmpty ? { poolEmptyAt: now } : {}),
      // The day's unanswered questions (the gaps list itself is all-time).
      ...(result.gap ? { unanswered: FieldValue.increment(1) } : {}),
    };
    const writes = [db.doc(`nova/usage/days/${today}`).set(count, { merge: true })];
    if (result.gap) {
      const key = createHash('sha1').update(`${normalize(result.gap.sample).join(' ')}|${result.gap.tab ?? ''}`).digest('hex');
      writes.push(db.doc(`nova/gaps/items/${key}`).set({
        count: FieldValue.increment(1), lastAt: new Date(now), sample: result.gap.sample, tab: result.gap.tab, plan: result.gap.plan, reason: result.gap.reason,
        // 08: open again whenever it recurs; counted per (UTC) day for the email.
        status: 'open', byDay: { [today]: FieldValue.increment(1) },
      }, { merge: true }));
    }
    // 08: a chip the teacher picked teaches Nova their wording for that note.
    // Who picked it is a hash (12 hex) salted with this school's project, so
    // the console counts different teachers without learning who they are.
    if (body.pick && result.picked) {
      const phrase = learnedPhrase(body.messages.at(-1).text);
      if (phrase) {
        const sha = (s) => createHash('sha256').update(s).digest('hex');
        writes.push(db.doc(`nova/learning/phrases/${sha(`${phrase}|${result.picked}`).slice(0, 40)}`).set({
          phrase, noteId: result.picked, teachers: FieldValue.arrayUnion(sha(`${user.uid}|${getAdminApp().projectId}`).slice(0, 12)), lastAt: new Date(now),
        }, { merge: true }));
      }
    }
    let poolEmptyUntil = millis(state.poolEmptyUntil);
    // 07: the state changes this question brings, in one write.
    const stateChange = {};
    if (result.poolEmpty) {
      poolEmptyUntil = nextUtcMidnight(now);
      stateChange.poolEmptyUntil = new Date(poolEmptyUntil);
    }
    // "Nova unreachable" (the sweep emails after an hour): marked on the first
    // failure to reach the AI, cleared by the next AI answer. An empty pool
    // and a broken reply are not "unreachable".
    if (UNREACHABLE.has(result.modelError) && !state.aiDownSince) Object.assign(stateChange, { aiDownSince: now, aiDownMailed: false });
    if (result.mode === 'ai' && state.aiDownSince) Object.assign(stateChange, { aiDownSince: null, aiDownMailed: null });
    if (Object.keys(stateChange).length) {
      writes.push(db.doc('nova/state').set(stateChange, { merge: true }));
      stateCache = { at: now, data: { ...state, ...stateChange, poolEmptyUntil } };
    }
    await Promise.all(writes);

    const leftNeurons = poolEmptyUntil > now ? 0 : Math.max(0, share - used - result.neurons);
    return {
      ...result.reply,
      intent: result.intent,
      quota: {
        left: Math.floor(leftNeurons / NEURONS_PER_QUESTION),
        share: Math.floor(share / NEURONS_PER_QUESTION),
        resetsAt: new Date(nextUtcMidnight(now)).toISOString(),
        low: leftNeurons <= share * 0.2,
      },
    };
  },
});
