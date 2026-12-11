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
import { retrieveNotes, noteById, MIN_SCORE } from './retrieve.js';
import { featureAvailability, requiredPlanFor } from './availability.js';
import { smallTalkKind, smallTalkLang, smallTalkReply, withoutGreeting } from './smallTalk.js';
import { redact } from './redact.js';
import { buildPrompt, MODEL_SCHEMA, HISTORY_TURNS } from './prompt.js';
import { writtenAnswer, noteRef, planLine } from './writtenAnswer.js';
import { studentQuestion, countQuestion, stripTokens, STUDENT_TEXT, COUNT_TEXT } from './studentIntent.js';

const SAMPLE_CHARS = 300;
const REPLY_CHARS = 900;
// A follow-up scoring this much on its own is a new topic (see step 3).
export const NEW_TOPIC_SCORE = 6;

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
 * @param input { messages: [{ role: 'teacher'|'nova', text }], pick?: { noteId }, none?: true, page?: { tab }, lang?: 'en'|'sw' }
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

  // 0. "None of these" under the chips: the teacher's original question is a
  //    gap. Never sent on as a new message, never the AI.
  if (input.none === true) {
    return { ...out, intent: 'none_of_these', gap: gapOf('none_of_these'), reply: fixed('gap', TEXT.gap[uiLang]) };
  }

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

  // "Hi Nova, how do I...": the greeting and Nova's name are not the topic.
  const asked = withoutGreeting(question) || question;
  const previous = teacherTurns.at(-2)?.text;

  // 2b. About the students themselves (021Fixes / 06): the browser draws the
  //     card from its own roster, so code only says what is asked. No AI,
  //     so it works in a cool-down. Never on a locked school.
  let owingNote = null;
  if (!ctx.locked && input.pick === undefined) {
    // The raw text: withoutGreeting() normalises the [S1] brackets away.
    const about = studentQuestion(question, previous ?? null);
    if (about) {
      return { ...out, intent: 'student', reply: fixed('student', STUDENT_TEXT[uiLang](about.tokens), { students: about.tokens, focus: about.focus }) };
    }
    const status = countQuestion(question);
    // Who owes is a fees screen: on a plan or school without it, the usual
    // locked or switched-off answer is the right one.
    const owingOk = status !== 'owing' || (index.notes['fee-balances']
      && featureAvailability(noteById('fee-balances', index), { plan: ctx.plan, flags: ctx.flags }) === 'available');
    if (status && owingOk) {
      return { ...out, intent: 'count', reply: fixed('count', COUNT_TEXT[uiLang], { count: { status } }) };
    }
    // Otherwise the fee balances note answers it ("comes with Silver",
    // "switched off"): bare "who has not paid?" scores under the bar.
    if (status === 'owing' && index.notes['fee-balances']) owingNote = 'fee-balances';
  }

  // 3. Which notes: a chosen chip, else retrieval on this turn, else with the
  //    previous TEACHER turn (Nova's own text would pin the old topic).
  const learned = ctx.learned ?? [];
  // Tokens ([S1]) are not words: left in, they would lower every score.
  const topic = stripTokens(asked).trim() || asked;
  let ids = [];
  const pick = input.pick?.noteId;
  if (typeof pick === 'string' && noteById(pick, index) && (!ctx.locked || index.notes[pick].billing === true)) {
    ids = [pick];
    out.picked = pick;
  } else if (owingNote) {
    ids = [owingNote];
  } else {
    const opts = { index, learned, billingOnly: ctx.locked };
    // A short turn that points back ("and how do I undo it?") is read with
    // the question before it; otherwise this turn alone, then both together.
    const prevTopic = previous ? stripTokens(withoutGreeting(previous) || previous).trim() || null : null;
    const both = prevTopic ? `${prevTopic} ${topic}` : null;
    // A pointing-back turn stays on the previous topic ("for many at once"
    // after a blocking question is about blocking), unless it names a new
    // topic strongly on its own ("what about sending an SMS?"). Measured:
    // new topics score 6.6-9.1 alone, leaning follow-ups about 5.
    if (both && pointsBack(topic)) {
      const own = retrieveNotes(topic, opts);
      const prevTop = retrieveNotes(prevTopic, opts)[0]?.id;
      const combined = retrieveNotes(both, opts).map((r) => r.id);
      const ranked = (own[0]?.score ?? 0) >= NEW_TOPIC_SCORE
        ? [...own.map((r) => r.id), prevTop]
        : [prevTop, ...own.map((r) => r.id), ...combined];
      ids = [...new Set(ranked.filter(Boolean))].slice(0, 3);
    }
    if (!ids.length) ids = retrieveNotes(topic, opts).map((r) => r.id);
    if (!ids.length && both) ids = retrieveNotes(both, opts).map((r) => r.id);
  }

  // 4. A locked school: billing notes only, written, no AI.
  if (ctx.locked) {
    if (!ids.length) return { ...out, intent: 'availability', reply: { ...fixed('locked', TEXT.locked[uiLang]), starters: 'billing' } };
    const [entry] = await entriesFor([noteById(ids[0], index)], ctx);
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
      // 08: topped up with near keyword matches (over half the bar), so a
      // vague wording has more to choose from; at most 3 chips.
      const near = retrieveNotes(topic, { index, learned, min: MIN_SCORE / 2 }).map((r) => r.id);
      const chipIds = [...new Set([...meaning.notes.map((n) => n.id), ...near])].filter((id) => noteById(id, index)).slice(0, 3);
      const entries = await entriesFor(chipIds.map((id) => noteById(id, index)), ctx);
      return { ...out, intent: 'clarify', reply: { type: 'clarify', text: TEXT.clarify[uiLang], steps: [], notes: entries.map(noteRef), written: true } };
    }
    const r = await ctx.chat({ ...buildPrompt({ history, question: redactedQuestion, page: input.page, lang: uiLang, classify: true }), schema: MODEL_SCHEMA, maxTokens: 80 });
    out.neurons += r.neurons ?? 0;
    if (!r.ok) { out.modelError = r.reason; out.poolEmpty = r.reason === 'pool_empty'; }
    if (r.ok && r.json?.intent === 'off_topic') {
      return { ...out, mode: 'ai', intent: 'off_topic', reply: fixed('off_topic', TEXT.offTopic[uiLang]) };
    }
    // 08: when the AI couldn't be asked, the email says "Nova or AI problem".
    return { ...out, mode: r.ok ? 'ai' : 'none', gap: gapOf(r.ok || r.reason === 'pool_empty' ? 'no_match' : 'ai_error'), reply: fixed('gap', TEXT.gap[uiLang]) };
  }

  // 6. Availability, preferring what the teacher can use.
  const entries = await entriesFor(ids.map((id) => noteById(id, index)), ctx);
  const top = entries[0];
  let usable = entries.filter((e) => e.availability === 'available');
  let extraLine = '';
  if (top.availability !== 'available') {
    // Only a feature the PLAN lacks falls back, and only to a related note
    // the teacher can use (Bronze: fee blocks → plain blocking, plus one plan
    // line). A switch that is off is the school's choice: say so plainly.
    usable = usable.filter((e) => top.note.related.includes(e.note.id));
    if (top.availability !== 'locked_plan' || !usable.length || out.picked) {
      return { ...out, intent: 'availability', mode: 'written', reply: writtenAnswer(top) };
    }
    extraLine = planLine(top).replace(/ You can change your plan on the Billing tab\.$/, '');
  }

  // 7. Written (cool-down) or the model.
  const written = () => {
    const w = writtenAnswer(usable[0]);
    return { ...w, text: join(w.text, extraLine), notes: [noteRef(usable[0]), ...(extraLine ? [noteRef(top)] : [])], cooldown: ctx.coolDown === true };
  };
  if (ctx.coolDown) return { ...out, intent: 'how_to', mode: 'written', reply: written() };

  const r = await ctx.chat({ ...buildPrompt({ notes: usable.map((e) => e.note), lacking: extraLine ? [top.note] : [], history, question: redactedQuestion, page: input.page, lang: uiLang }), schema: MODEL_SCHEMA });
  out.neurons += r.neurons ?? 0;
  if (!r.ok) return { ...out, intent: 'how_to', mode: 'written', modelError: r.reason, poolEmpty: r.reason === 'pool_empty', reply: written() };

  const json = r.json;
  const text = clip(clean(json.reply));
  const clarify = typeof json.clarify === 'string' ? clip(clean(json.clarify)) : '';
  if (FORBIDDEN_TOPICS.test(text) || FORBIDDEN_TOPICS.test(clarify)) {
    return { ...out, intent: 'how_to', mode: 'written', gap: gapOf('forbidden_topic'), reply: written() };
  }
  if (json.intent === 'off_topic') return { ...out, mode: 'ai', intent: 'off_topic', reply: fixed('off_topic', TEXT.offTopic[uiLang]) };
  // The model read the notes and says they don't answer it: never show their
  // steps anyway. A gap, with the notes offered in case one is close.
  if (json.intent === 'unknown') {
    return { ...out, mode: 'ai', intent: 'unknown', gap: gapOf('model_unknown'), reply: { ...fixed('gap', TEXT.gap[uiLang]), notes: usable.map(noteRef) } };
  }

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

// Not 'je': in Swahili it opens any question ("Je, ninawezaje...").
const BACK_WORDS = new Set(['it', 'that', 'this', 'them', 'those', 'these', 'one', 'ones', 'hiyo', 'hilo', 'huyo', 'hao', 'hicho', 'yake', 'wao', 'hii']);
const BACK_STARTS = /^(and|also|what about|how about|then|na|pia)\b/;

/** A short follow-up that leans on the question before it. */
export function pointsBack(text) {
  const tokens = rawTokens(text);
  if (!tokens.length || tokens.length > 8) return false;
  return BACK_STARTS.test(tokens.join(' ')) || tokens.some((t) => BACK_WORDS.has(t));
}

/** Availability for each note; the setup checks run once for all of them. */
async function entriesFor(notes, ctx) {
  const ids = [...new Set(notes.flatMap((n) => n.setup))];
  const setup = ids.length ? (await ctx.setupFor(ids)) ?? {} : {};
  return Promise.all(notes.map((note) => entryFor(note, setup, ctx)));
}

async function entryFor(note, setup, ctx) {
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

/** At most REPLY_CHARS, cut at a word. */
function clip(text) {
  if (text.length <= REPLY_CHARS) return text;
  const cut = text.slice(0, REPLY_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > 0 ? cut.slice(0, space) : cut}…`;
}

const join = (a, b) => (b ? `${a}\n\n${b}` : a);
