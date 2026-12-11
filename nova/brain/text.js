/**
 * Nova's text rules — 021Fixes / 01. Shared by the index build (nova/brain/
 * buildIndex.js) and the Worker's retrieval (api/_lib/nova/retrieve.js), so a
 * question and a note are cut into words the same way. Plain functions, no
 * imports: the Worker and the build both load this file as it is.
 */

/**
 * Owner (2026-12-10): Nova never talks to a teacher about the superadmin page,
 * the owner console or the platform owner. Notes may not contain these (tested),
 * and a model reply that does is replaced by the written answer.
 */
export const FORBIDDEN_TOPICS = /super[\s-]?admin|\bconsole\b|platform owner|\/superadmin/i;

/** Lowercase words, accents and punctuation removed. */
export function rawTokens(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    // "can't" and "can’t" become "cant", so a contraction is one word, as
    // teachers type it either way (021Fixes / 03).
    .replace(/([a-z])['\u2019]t\b/g, '$1t')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .reduce(unpaid, []);
}

// "not", "hasn't" are stop words, so "who has not paid" lost its meaning and
// read as "pay" (021Fixes / 04, live run). A negated pay is "unpaid".
const NEGATION = new Set(['not', 'never', 'hasnt', 'havent', 'hadnt', 'didnt', 'dont', 'doesnt', 'yet', 'no']);
const PAY = new Set(['paid', 'pay', 'paying', 'payed']);

/** Folds "not (yet) paid" into "unpaid" as the tokens are collected. */
function unpaid(out, word) {
  if (PAY.has(word)) {
    let i = out.length - 1;
    while (out[i] === 'yet') i--;
    if (i >= 0 && NEGATION.has(out[i]) && out[i] !== 'yet') { out.length = i; out.push('unpaid'); return out; }
  }
  out.push(word);
  return out;
}

/** A light English stem: plurals only. "students" → "student", "class" stays. */
export function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

const cache = new WeakMap();

/** The lookup tables built from words.json, once per words object. */
export function wordMaps(words) {
  let maps = cache.get(words);
  if (maps) return maps;
  const synonym = new Map();
  for (const [canon, variants] of Object.entries(words.synonyms ?? {})) {
    const c = stem(canon);
    for (const v of variants) synonym.set(stem(v), c);
  }
  const swahili = new Map(Object.entries(words.swahili ?? {}));
  const stop = new Set((words.stop ?? []).map(stem));
  // Every spelling the brain knows before it is mapped: the fuzzy match
  // (retrieve.js) corrects a misspelling to one of these.
  const surface = new Set([...synonym.keys(), ...swahili.keys()]);
  maps = { synonym, swahili, stop, surface };
  cache.set(words, maps);
  return maps;
}

/** One raw word → its index words (none for a stop word; Swahili may expand). */
export function canon(word, maps) {
  const english = maps.swahili.has(word) ? rawTokens(maps.swahili.get(word)) : [word];
  const out = [];
  for (const w of english) {
    const s = stem(w);
    if (maps.stop.has(s) || s.length < 2) continue;
    out.push(maps.synonym.get(s) ?? s);
  }
  return out;
}

/** Text → index words. */
export function normalizeWith(text, words) {
  const maps = wordMaps(words);
  return rawTokens(text).flatMap((w) => canon(w, maps));
}

/** Optimal-string-alignment distance, stopping once it exceeds `max`. */
export function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** How far a misspelling may be from a known word, by its length. */
// 021Fixes / 03: words of 4 letters or fewer are never corrected ("good" is
// not "gold"), and 6–7 letters allow one typo ("weather" is not "teacher").
export const maxTypos = (len) => (len <= 4 ? 0 : len <= 7 ? 1 : len <= 10 ? 2 : 3);
