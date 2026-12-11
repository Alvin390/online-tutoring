/**
 * Questions about students, recognised by code — 021Fixes / 06.
 *
 * The browser replaces every student name and phone number with a token
 * ([S1], [S2] …) before a question leaves it, and draws the answer card
 * itself from the roster the dashboard already holds. So the server only has
 * to say WHAT is being asked: a student card (which tokens, which field) or a
 * count (which status). Code decides both, with no AI, so these answers work
 * in a cool-down and can't be misread by the model.
 *
 * A how-to that names a student ("how do I unblock [S1]?") is not one of
 * these: it goes the usual way, with the token kept in the text.
 */

const TOKEN = /\[S(\d{1,2})\]/gi;

/** The tokens in a text, each once, in order: ['S1', 'S2']. */
export function tokensIn(text) {
  return [...new Set([...String(text ?? '').matchAll(TOKEN)].map((m) => `S${m[1]}`))];
}

/** The text with its tokens taken out (an unknown word would lower retrieval scores). */
export function stripTokens(text) {
  return String(text ?? '').replace(TOKEN, '').replace(/[ \t]{2,}/g, ' ');
}

// A greeting or Nova's name in front ("Hi Nova, is [S1] blocked?") is not the question.
const GREETING = /^\s*(?:(?:hi|hello|hey|hallo|habari|jambo|hujambo|mambo|sasa|niaje|good\s+(?:morning|afternoon|evening)|nova|please|tafadhali)\b[\s,!.:-]*)+/;
const plain = (text) => String(text ?? '').toLowerCase().replace(/[’‘`]/g, "'").replace(GREETING, '');

// A how-to, however it names a student. "How many" is a count, not a how-to.
const HOW = /^\s*(?:je,?\s+)?(?:how(?!\s+many)|where|can i|could i|should i|do i|what do i|what should i|namna gani|vipi|jinsi|nawezaje|ninawezaje|naweza|nifanye|wapi)\b/;
const LEAD = /^\s*(?:and|also|then|na|pia)\s+/;
// Doing something to a student ("unblock [S1]", "send [S1] an SMS") wants
// the steps, not the record. Not "call": that one wants the number.
const ACTION = /^\s*(?:je,?\s+)?(?:please\s+)?(?:block|unblock|approve|reject|decline|delete|remove|move|transfer|send|message|text|sms|remind|mark|add|register|edit|change|rename|zuia|mzuie|ondoa|mwondoe|idhinisha|kataa|futa|hamisha|tuma|mtumie|kumbusha|mkumbushe)\b/;

/** The field a student question is about, or null for the whole card. */
export function focusOf(text) {
  const t = plain(text);
  if (/\badmission\b|\busajili\b/.test(t)) return 'admission';
  if (/\b(phone|number|contact|call|simu|namba|nambari)\b/.test(t)) return 'phone';
  if (/\b(balance|owe|owes|owing|paid|pay|payment|payments|fee|fees|debt|arrears|deni|ada|salio|amelipa|alilipa|kulipa|malipo|hajalipa|anadaiwa)\b/.test(t)) return 'fees';
  if (/\b(blocked|block|approved|waiting|pending|rejected|status|zuiwa|amezuiwa|ameidhinishwa|anasubiri|hali)\b/.test(t)) return 'status';
  return null;
}

const HER = /\b(her|his|him|she|he|yeye|wake|yake)\b/;

/**
 * A question about the student(s) it names → { tokens, focus }, else null.
 * `previous`: the teacher's turn before, so "and her balance?" after "is
 * [S1] blocked?" stays on [S1].
 */
export function studentQuestion(text, previous = null) {
  const t = plain(text);
  const tokens = tokensIn(t).map((s) => s.toUpperCase());
  if (tokens.length) return HOW.test(t) || ACTION.test(t) ? null : { tokens, focus: focusOf(t) };
  if (!previous || HOW.test(t.replace(LEAD, ''))) return null;
  const before = studentQuestion(previous);
  const leans = LEAD.test(t) || /^\s*what about\b/.test(t) || HER.test(t);
  const focus = focusOf(t);
  return before && leans && focus && t.split(/\s+/).length <= 8 ? { tokens: before.tokens, focus } : null;
}

const COUNT = /\b(how many|number of|total number|count)\b|ngapi\b|\bidadi\b/;
// A list of PEOPLE: "who…", or "which/list/show me" + students. "Show me
// how to block a student" and "which button blocks…" are how-tos.
const LIST = /^\s*(?:je,?\s+)?(?:(?:who|nani|wepi)\b|(?:which|list|show me)\s+(?:(?:the|all|my)\s+)?(?:(?:blocked|unpaid|owing|waiting|pending|rejected|duplicate|scheduled|new)\s+)?(?:students?|learners?|pupils?|ones|kids|children|wanafunzi)\b)/;
// "How many students can I have" is about the plan, not the roster.
const NOT_COUNT = /\b(can|could|allow|allowed|allows|limit|limits|maximum|max|plan|include|includes|send|sms)\b|\bnaweza\b|\bkuruhusiwa\b/;
const STATUSES = [
  ['scheduled', /\bschedul/],
  ['duplicates', /\bduplicat|\bnakala\b/],
  ['owing', /\b(owe|owes|owing|unpaid|debt|arrears|balances?|deni|hawajalipa|hajalipa|wanadaiwa|wanaodaiwa|anadaiwa)\b|\b(?:not|never|hasn't|haven't|hasnt|havent)\s+(?:yet\s+)?paid\b|\bdidn'?t\s+pay\b/],
  ['waiting', /\b(waiting|pending|awaiting|approval|unapproved|not approved|new registrations?|wanasubiri|wanaosubiri|hawajaidhinishwa)\b/],
  ['rejected', /\breject/],
  ['blocked', /\b(blocked|blocks|block|locked out|wamezuiwa|waliozuiwa|amezuiwa|zuiwa)\b/],
  ['staff', /\b(staff|teachers?|tutors?|walimu|mwalimu)\b/],
];
const EVERYONE = /\b(students?|learners?|pupils?|wanafunzi|kids|children)\b/;

/** A count over the roster → its status ('blocked', 'owing', … or 'all'), else null. */
export function countQuestion(text) {
  const t = plain(text);
  if (HOW.test(t) || NOT_COUNT.test(t)) return null;
  const counting = COUNT.test(t);
  if (!counting && !LIST.test(t)) return null;
  const hit = STATUSES.find(([, re]) => re.test(t));
  if (hit) return hit[0];
  return counting && EVERYONE.test(t) ? 'all' : null;
}

export const STUDENT_TEXT = {
  en: (tokens) => `Here's what your dashboard shows for ${tokens.map((s) => `[${s}]`).join(' and ')}.`,
  sw: (tokens) => `Hiki ndicho dashibodi yako inaonyesha kuhusu ${tokens.map((s) => `[${s}]`).join(' na ')}.`,
};
export const COUNT_TEXT = {
  en: "Here's the count from your dashboard.",
  sw: 'Hii ndiyo idadi kutoka dashibodi yako.',
};
