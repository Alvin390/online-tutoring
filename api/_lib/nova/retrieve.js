/**
 * Finds the notes a question is about — 021Fixes / 01.
 *
 * The scoring table is built ahead of time (nova/brain/index.generated.json),
 * so a question costs a few map lookups: no AI call, no Firestore read. A word
 * the brain does not know is corrected to the nearest known spelling when it
 * is close enough ("serch" → "search"), so typed questions still land.
 *
 * Learned wordings (phase 08: three teachers picked the same note for the same
 * words) only add weight to an existing note. They can change which note is
 * found, never what a note says.
 */
import INDEX from '../../../nova/brain/index.generated.json';
import { rawTokens, canon, wordMaps, editDistance, maxTypos } from '../../../nova/brain/text.js';

/**
 * Below this, a note is not a match ("I don't have verified steps for that").
 * BM25 scores grow with the number of notes; recalibrated on the full brain in
 * 021Fixes / 03 against the eval questions.
 */
// Measured on the full brain (021Fixes / 03, plan/logs/p03-calibration.txt):
// real questions 4.86–19.7, off-topic ones at most 4.17 once scores are
// scaled by known words. Below the bar, phase 08's chips take over.
export const MIN_SCORE = 4.5;
/** What a learned wording adds to its note: enough to win on its own. */
export const LEARNED_BONUS = 4;
// A note's own alias, whole in the question (021Fixes / 02). Smaller than a
// learned wording: teachers proved that one; this one is our guess.
export const ALIAS_BONUS = 2;

const prepared = new WeakMap();
function prep(index) {
  let p = prepared.get(index);
  if (!p) {
    p = { maps: wordMaps(index.words), terms: new Map(Object.entries(index.terms)), surface: index.surface };
    prepared.set(index, p);
  }
  return p;
}

/** `short` with one letter left out of `long` ("renw" in "renew"). */
const missingOne = (short, long) => {
  if (long.length !== short.length + 1) return false;
  let i = 0;
  for (const ch of long) if (ch === short[i]) i++;
  return i === short.length;
};

function nearest(word, surface) {
  const max = maxTypos(word.length);
  // A short word is only corrected for a dropped letter: a changed letter in a
  // short word is usually another real word ("good" is not "gold").
  if (max === 0) {
    if (word.length < 3) return null;
    for (const s of surface) if (s[0] === word[0] && missingOne(word, s)) return s;
    return null;
  }
  let best = null;
  let bestD = max + 1;
  for (const s of surface) {
    // A typo almost never changes the first letter; real other words often do
    // ("cook" is not "look").
    if (s[0] !== word[0]) continue;
    const d = editDistance(word, s, Math.min(max, bestD));
    if (d < bestD) { best = s; bestD = d; if (d === 1) break; }
  }
  return bestD <= max ? best : null;
}

/** Question text → index words, misspellings corrected. */
export function normalize(text, index = INDEX) {
  const { maps, terms, surface } = prep(index);
  const out = [];
  for (const w of rawTokens(text)) {
    // Numbers and student tokens ([S1], phase 06) say nothing about the topic.
    if (/^\d+$/.test(w) || /^s\d+$/.test(w)) continue;
    // A pasted M-Pesa code (10 letters and digits) means the question is
    // about an M-Pesa message (021Fixes / 04).
    if (/^(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{10}$/.test(w)) { out.push(...canon('mpesa', maps)); continue; }
    const words = canon(w, maps);
    const known = maps.swahili.has(w) || maps.synonym.has(w) || words.every((t) => terms.has(t));
    if (known || words.length === 0) { out.push(...words); continue; }
    const fix = nearest(w, surface);
    out.push(...(fix ? canon(fix, maps) : words));
  }
  return out;
}

/**
 * @returns {{ id: string, score: number }[]} best first, at most `limit`,
 *   each scoring at least `min`; empty when nothing matches.
 */
export function retrieveNotes(text, { index = INDEX, learned = [], billingOnly = false, limit = 3, min = MIN_SCORE } = {}) {
  const { maps, terms } = prep(index);
  const words = normalize(text, index);
  if (words.length === 0) return [];
  const scores = new Map();
  for (const w of new Set(words)) {
    for (const [i, weight] of terms.get(w) ?? []) {
      const id = index.ids[i];
      scores.set(id, (scores.get(id) ?? 0) + weight);
    }
  }
  // Words the brain has never seen mean the question is partly about
  // something else: scale every score by the share of known words (021Fixes
  // / 03; off-topic questions matched on one common word and scored like
  // real ones).
  const known = words.filter((w) => terms.has(w)).length / words.length;
  for (const [id, v] of scores) scores.set(id, v * known);
  const have = new Set(words);
  // Each bonus at most once per note, however many of its phrases match.
  const aliased = new Set();
  for (const [i, tokens] of index.phrases ?? []) {
    if (tokens.every((t) => have.has(t))) aliased.add(index.ids[i]);
  }
  const learnedHit = new Set();
  for (const { phrase, noteId } of learned) {
    if (!index.notes[noteId]) continue;
    const need = rawTokens(phrase).flatMap((w) => canon(w, maps));
    // 08: the wording must be most of the question, not a pair of words
    // inside a longer, different one ("the money page" learned must not take
    // over "how do I send an SMS to every parent about the money page").
    if (need.length && need.every((t) => have.has(t)) && new Set(need).size * 2 >= have.size) learnedHit.add(noteId);
  }
  for (const id of aliased) scores.set(id, (scores.get(id) ?? 0) + ALIAS_BONUS);
  // A learned wording is 3+ teachers choosing this note for these words: it
  // goes first, whatever the plain scores (021Fixes / 03). A fixed bonus was
  // outgrown as soon as the brain grew.
  if (learnedHit.size) {
    const top = Math.max(0, ...[...scores].filter(([id]) => !learnedHit.has(id)).map(([, v]) => v));
    // At least the bar: a wording of words the brain has never seen (top 0)
    // must still reach its note (owner, 2026-12-10).
    for (const id of learnedHit) scores.set(id, Math.max(min, top + LEARNED_BONUS + (scores.get(id) ?? 0)));
  }
  return [...scores]
    .filter(([id, score]) => score >= min && (!billingOnly || index.notes[id].billing === true))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id, score]) => ({ id, score: Math.round(score * 1000) / 1000 }));
}

/** The note itself, as the Worker holds it. */
export const noteById = (id, index = INDEX) => index.notes[id] ?? null;
