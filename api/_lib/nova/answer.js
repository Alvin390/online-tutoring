/**
 * The core of a Nova reply — 021Fixes / 04. Pure apart from the calls it is
 * handed (`ctx.chat`, `ctx.embed`, `ctx.setupFor`), so every teacher
 * situation is unit-tested here and the handler stays thin I/O.
 *
 * The order (phase 04 "Rulings before the build"): small talk → off-limits
 * topics → a chosen chip → retrieval (then the previous teacher turn) →
 * locked school → the meaning fallback → the model or the written answer.
 * Code decides availability, plans and locks; the model only phrases
 * answers from notes the teacher can use.
 */
import INDEX from '../../../nova/brain/index.generated.json';
import { FORBIDDEN_TOPICS, rawTokens } from '../../../nova/brain/text.js';
import { retrieveNotes, noteById } from './retrieve.js';
import { featureAvailability, requiredPlanFor } from './availability.js';
import { smallTalkKind, smallTalkLang, smallTalkReply } from './smallTalk.js';
import { redact } from './redact.js';
import { buildPrompt, MODEL_SCHEMA, HISTORY_TURNS } from './prompt.js';
import { writtenAnswer, noteRef, planLine } from './writtenAnswer.js';

const UNAVAILABLE_FOR_PLAN = new Set(['locked_plan', 'switched_off']);
const SAMPLE_CHARS = 300;

const TEXT = {
  offTopic: {
    en: "I can only help with using this dashboard, so I can't help with that one. Try asking me how to do something here, like approving students or sending an SMS.",
    sw: 'Naweza kusaidia tu na matumizi ya dashibodi hii, kwa hivyo siwezi kusaidia na hilo. Jaribu kuniuliza jinsi ya kufanya kitu hapa, kama kukubali wanafunzi au kutuma SMS.',
  },
  forbidden: {
    en: "I can only help with your school's dashboard. Is there something here I can help you with?",
    sw: 'Naweza kusaidia tu na dashibodi ya shule yako. Kuna kitu hapa ninachoweza kukusaidia nacho?',
  },
  gap: {
    en: "I don't know that one yet, sorry. I've noted your question so it can be added. If it's urgent, use Help & feedback.",
    sw: 'Bado sijui hilo, samahani. Nimeandika swali lako ili liongezwe. Kama ni la dharura, tumia Help & feedback.',
  },
  locked: {
    en: "Your account is locked right now, so I can only help with renewing it. Ask me \"How do I renew?\" and I'll walk you through it.",
    sw: 'Akaunti yako imefungwa kwa sasa, kwa hivyo naweza kusaidia tu kuilipia upya. Niulize "Nalipia aje upya?" nami nitakuelekeza.',
  },
  clarify: {
    en: 'I want to get this right. Did you mean one of these?',
    sw: 'Nataka kukupa jibu sahihi. Ulimaanisha mojawapo ya hizi?',
  },
};

/**
 * @param input { messages: [{ role: 'teacher'|'nova', text }], pick?: { noteId }, page?: { tab }, lang?: 'en'|'sw' }
 * @param ctx { plan, tier, flags, locked, coolDown, prices | priceOf(tier), shipped, learned, now, setupFor, chat, embed, index? }
 * @returns {Promise<{ reply, intent, mode: 'ai'|'written'|'none', neurons, gap, poolEmpty, picked, modelError }>}
 */
export async function answerQuestion(input, ctx) {
  const index = ctx.index ?? INDEX;
  const turns = (input.messages ?? []).filter((m) => typeof m?.text === 'string');
  const teacherTurns = turns.filter((m) => m.role === 'teacher');
  const question = (teacherTurns.at(-1)?.text ?? '').trim();
  const tab = input.page?.tab ?? null;
  const uiLang = input.lang === 'sw' ? 'sw' : 'en';
  const out = { intent: 'unknown', mode: 'none', neurons: 0, gap: null, poolEmpty: false, picked: null, modelError: null };
  const gapOf = (reason) => ({ reason, sample: redact(question).slice(0, SAMPLE_CHARS), tab, plan: ctx.tier ?? null });

  // 1. Small talk: never a gap, never the AI.
  const kind = smallTalkKind(question);
  if (kind) {
    const nairobiHour = (new Date(ctx.now ?? Date.now()).getUTCHours() + 3) % 24;
    const reply = smallTalkReply(kind, { plan: ctx.plan, flags: ctx.flags, lang: smallTalkLang(question), nairobiHour, locked: ctx.locked, shipped: ctx.shipped });
    return { ...out, intent: kind, reply: { ...reply, steps: [], notes: [], written: true } };
  }

  // 2. How the platform is run is never discussed (owner 27).
  if (FORBIDDEN_TOPICS.test(question)) {
    return { ...out, intent: 'off_topic', gap: gapOf('forbidden_topic'), reply: fixed('off_topic', TEXT.forbidden[uiLang]) };
  }

  // 3. Which notes: a chosen chip, else retrieval on this turn, else with the
  //    previous TEACHER turn (Nova's own text would pin the old topic).
  const learned = ctx.learned ?? [];
  let ids = [];
  const pick = input.pick?.noteId;
  if (typeof pick === 'string' && noteById(pick, index) && (!ctx.locked || index.notes[pick].billing === true)) {
    ids = [pick];
    out.picked = pick;
  } else {
    const opts = { index, learned, billingOnly: ctx.locked };
    const previous = teacherTurns.at(-2)?.text;
    // A short turn that points back ("and how do I undo it?") is read with
    // the question before it; otherwise this turn alone, then both together.
    const both = previous ? `${previous} ${question}` : null;
    // A pointing-back turn stays on the previous topic first ("for many at
    // once" after a blocking question is about blocking, not plan limits).
    if (both && pointsBack(question)) {
      const ranked = [...retrieveNotes(previous, opts), ...retrieveNotes(both, opts)].map((r) => r.id);
      ids = [...new Set(ranked)].slice(0, 3);
    }
    if (!ids.length) ids = retrieveNotes(question, opts).map((r) => r.id);
    if (!ids.length && both) ids = retrieveNotes(both, opts).map((r) => r.id);
  }

  // 4. A locked school: billing notes only, written, no AI.
  if (ctx.locked) {
    if (!ids.length) return { ...out, intent: 'availability', reply: { ...fixed('locked', TEXT.locked[uiLang]), starters: 'billing' } };
    const entry = await entryFor(noteById(ids[0], index), ctx);
    return { ...out, intent: 'how_to', mode: 'written', reply: writtenAnswer(entry) };
  }

  const redactedQuestion = redact(question);
  const history = turns.slice(0, -1).slice(-HISTORY_TURNS).map((t) => ({ role: t.role, text: redact(t.text) }));

  // 5. Nothing matched by words.
  if (!ids.length) {
    if (ctx.coolDown) return { ...out, gap: gapOf('no_match'), reply: fixed('gap', TEXT.gap[uiLang], { cooldown: true }) };
    const meaning = await ctx.embed(redactedQuestion, { billingOnly: false });
    out.neurons += meaning.neurons ?? 0;
    if (meaning.notes.length) {
      const entries = await Promise.all(meaning.notes.map((n) => entryFor(noteById(n.id, index), ctx)));
      return { ...out, intent: 'clarify', reply: { type: 'clarify', text: TEXT.clarify[uiLang], steps: [], notes: entries.map(noteRef), written: true } };
    }
    const r = await ctx.chat({ ...buildPrompt({ history, question: redactedQuestion, page: input.page, lang: uiLang, classify: true }), schema: MODEL_SCHEMA, maxTokens: 60 });
    out.neurons += r.neurons ?? 0;
    if (!r.ok) { out.modelError = r.reason; out.poolEmpty = r.reason === 'pool_empty'; }
    if (r.ok && r.json?.intent === 'off_topic') {
      return { ...out, mode: 'ai', intent: 'off_topic', reply: fixed('off_topic', TEXT.offTopic[uiLang]) };
    }
    return { ...out, mode: r.ok ? 'ai' : 'none', gap: gapOf('no_match'), reply: fixed('gap', TEXT.gap[uiLang]) };
  }

  // 6. Availability, preferring what the teacher can use.
  const entries = await Promise.all(ids.map((id) => entryFor(noteById(id, index), ctx)));
  const usable = entries.filter((e) => e.availability === 'available');
  const top = entries[0];
  let extraLine = '';
  if (top.availability !== 'available') {
    if (!UNAVAILABLE_FOR_PLAN.has(top.availability) || !usable.length || out.picked) {
      return { ...out, intent: 'availability', mode: 'written', reply: writtenAnswer(top) };
    }
    if (top.availability === 'locked_plan') extraLine = planLine(top).replace(/ You can change your plan on the Billing tab\.$/, '');
  }

  // 7. Written (cool-down) or the model.
  const written = () => {
    const w = writtenAnswer(usable[0]);
    return { ...w, text: join(w.text, extraLine), notes: [noteRef(usable[0]), ...(extraLine ? [noteRef(top)] : [])], cooldown: ctx.coolDown === true };
  };
  if (ctx.coolDown) return { ...out, intent: 'how_to', mode: 'written', reply: written() };

  const r = await ctx.chat({ ...buildPrompt({ notes: usable.map((e) => e.note), history, question: redactedQuestion, page: input.page, lang: uiLang }), schema: MODEL_SCHEMA });
  out.neurons += r.neurons ?? 0;
  if (!r.ok) return { ...out, intent: 'how_to', mode: 'written', modelError: r.reason, poolEmpty: r.reason === 'pool_empty', reply: written() };

  const json = r.json;
  const text = clean(json.reply);
  const clarify = typeof json.clarify === 'string' ? clean(json.clarify) : '';
  if (FORBIDDEN_TOPICS.test(text) || FORBIDDEN_TOPICS.test(clarify)) {
    return { ...out, intent: 'how_to', mode: 'written', gap: gapOf('forbidden_topic'), reply: written() };
  }
  if (json.intent === 'off_topic') return { ...out, mode: 'ai', intent: 'off_topic', reply: fixed('off_topic', TEXT.offTopic[uiLang]) };

  const usedIds = new Set(usable.map((e) => e.note.id));
  const chosen = (Array.isArray(json.noteIds) ? json.noteIds : []).filter((id) => usedIds.has(id));
  const ordered = [...new Set([...chosen, ...usable.map((e) => e.note.id)])].map((id) => usable.find((e) => e.note.id === id));
  const notes = [...ordered.map(noteRef), ...(extraLine ? [noteRef(top)] : [])];

  if (clarify && !out.picked) {
    return { ...out, mode: 'ai', intent: 'clarify', reply: { type: 'clarify', text: clarify, steps: [], notes, written: false } };
  }
  if (!text) return { ...out, intent: 'how_to', mode: 'written', modelError: 'empty', reply: written() };
  const intent = typeof json.intent === 'string' ? json.intent : 'explain';
  return {
    ...out,
    mode: 'ai',
    intent,
    reply: { type: intent === 'how_to' ? 'steps' : 'answer', text: join(text, extraLine), steps: [], notes, written: false },
  };
}

const BACK_WORDS = new Set(['it', 'that', 'this', 'them', 'those', 'these', 'one', 'ones', 'hiyo', 'hilo', 'huyo', 'hao', 'hicho', 'yake', 'wao', 'hii', 'je']);
const BACK_STARTS = /^(and|also|what about|how about|then|na|pia|je)\b/;

/** A short follow-up that leans on the question before it. */
export function pointsBack(text) {
  const tokens = rawTokens(text);
  if (!tokens.length || tokens.length > 8) return false;
  return BACK_STARTS.test(tokens.join(' ')) || tokens.some((t) => BACK_WORDS.has(t));
}

async function entryFor(note, ctx) {
  let setup = {};
  if (note.setup.length) setup = (await ctx.setupFor(note.setup)) ?? {};
  const availability = featureAvailability(note, { plan: ctx.plan, flags: ctx.flags, setup, isLocked: ctx.locked });
  const requiredPlan = availability === 'locked_plan' ? requiredPlanFor(note, ctx.plan?.overrides ?? null) : null;
  return {
    note,
    availability,
    requiredPlan,
    // Prices are read only when a plan is named (ctx.priceOf: the cached plan prices).
    priceKes: requiredPlan ? (ctx.priceOf ? await ctx.priceOf(requiredPlan) : ctx.prices?.[requiredPlan]) ?? null : null,
    setupMissing: note.setup.filter((s) => setup[s] === false),
  };
}

function fixed(type, text, extra = {}) {
  return { type, text, steps: [], notes: [], written: true, ...extra };
}

/** Model text as plain words: no HTML, no links, tidy spaces. */
function clean(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,!?])/g, '$1')
    .trim();
}

const join = (a, b) => (b ? `${a}\n\n${b}` : a);
